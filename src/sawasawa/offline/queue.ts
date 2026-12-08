// Offline entry queue for Sawa Sawa field forms (brief §2.9, Phase 3).
//
// What may be queued: dialogue sessions with a headcount, coordination
// meetings, anonymous awareness surveys, and training attendance and
// scores. That is the list in QUEUEABLE_KINDS and nothing else.
// What is never queued: cases, case events, referrals, survivor identity,
// and named attendee lists. Those need a connection, so no survivor detail
// and no list of names ever sits on the phone waiting to be sent.
//
// How it works:
//   - Every entry gets its id on the phone (crypto.randomUUID) and the
//     phone's time (queuedAt). Sending is therefore idempotent: if a send
//     reached the server but the answer was lost, the resend hits the same
//     primary key and is treated as "already sent".
//   - The same send function is used online and offline: a form first
//     tries to send; only if the network fails is the entry queued.
//   - A network failure keeps the entry and retries later with growing
//     waits (RETRY_DELAYS_MS). Any other failure (the server said no, e.g.
//     a permission or validation error) marks it 'failed' and keeps it, so
//     the user can see it and retry or discard; nothing is dropped silently.
//   - Conflicts: last writer wins, and the sender reports what it found
//     (a value someone else had changed, or a likely duplicate). Those are
//     flagged on the server (core_flag_sync_conflict) for a supervisor.
//   - Entries belong to the user who made them and are only sent while
//     that user is signed in.
//
// This file has no browser or Supabase dependencies; see idbStore.ts and
// handlers.ts for those. Tested by src/test/sscOffline.test.ts.

export const QUEUEABLE_KINDS = ['session', 'meeting', 'survey', 'attendance', 'score'] as const;
export type QueueKind = (typeof QUEUEABLE_KINDS)[number];

export interface QueueItem {
  id: string;
  userId: string;
  kind: QueueKind;
  payload: Record<string, unknown>;
  /** Phone time when the entry was saved. */
  queuedAt: string;
  attempts: number;
  /** Epoch ms; not tried again before this. */
  nextAttemptAt: number;
  status: 'pending' | 'failed';
  lastError?: string;
}

export interface QueueStore {
  all(): Promise<QueueItem[]>;
  put(item: QueueItem): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface Conflict {
  kind: 'overwritten' | 'possible_duplicate';
  entityType: string;
  entityId: string;
  organisationId: string | null;
  details?: Record<string, unknown>;
}

/** Sends one entry. Returns conflicts it noticed; throws on failure. */
export type Sender = (item: QueueItem) => Promise<Conflict[] | void>;

export interface FlushDeps {
  senders: Record<QueueKind, Sender>;
  isNetworkError: (err: unknown) => boolean;
  flagConflict: (conflict: Conflict, item: QueueItem) => Promise<void>;
  now?: () => number;
}

export interface FlushResult {
  sent: number;
  waiting: number;
  failed: number;
  conflicts: number;
}

export const RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000];

export function retryDelay(attempts: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1];
}

/** Fields whose values must never go into the queue, whatever the kind. */
const FORBIDDEN_FIELDS = /survivor|pseudonym|full_name|attendees|contact|phone|email/i;

export function assertQueueable(kind: string, payload: Record<string, unknown>): asserts kind is QueueKind {
  if (!(QUEUEABLE_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`offline queue: ${kind} entries need a connection`);
  }
  const walk = (value: unknown, path: string) => {
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (FORBIDDEN_FIELDS.test(k)) throw new Error(`offline queue: ${path}${k} may not be stored on the phone`);
        walk(v, `${path}${k}.`);
      }
    }
  };
  walk(payload, '');
}

export function newQueueItem(
  userId: string,
  kind: QueueKind,
  payload: Record<string, unknown>,
  opts: { id?: string; now?: number } = {}
): QueueItem {
  assertQueueable(kind, payload);
  const now = opts.now ?? Date.now();
  return {
    id: opts.id ?? crypto.randomUUID(),
    userId,
    kind,
    payload,
    queuedAt: new Date(now).toISOString(),
    attempts: 0,
    nextAttemptAt: now,
    status: 'pending',
  };
}

const messageOf = (err: unknown) =>
  (err as { message?: unknown } | null)?.message ? String((err as { message: unknown }).message).slice(0, 300) : String(err).slice(0, 300);

/**
 * Sends the signed-in user's due entries, oldest first. `force` also
 * retries entries that failed or are waiting for their next attempt.
 */
export async function flushQueue(
  store: QueueStore,
  userId: string,
  deps: FlushDeps,
  opts: { force?: boolean } = {}
): Promise<FlushResult> {
  const now = deps.now ?? Date.now;
  const result: FlushResult = { sent: 0, waiting: 0, failed: 0, conflicts: 0 };
  const items = (await store.all())
    .filter((i) => i.userId === userId)
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));

  let offline = false;
  for (const item of items) {
    const due = opts.force || (item.status === 'pending' && item.nextAttemptAt <= now());
    if (offline || !due) {
      if (item.status === 'failed') result.failed++;
      else result.waiting++;
      continue;
    }
    try {
      const conflicts = (await deps.senders[item.kind](item)) ?? [];
      await store.remove(item.id);
      result.sent++;
      for (const c of conflicts) {
        try {
          await deps.flagConflict(c, item);
          result.conflicts++;
        } catch {
          // The entry itself is saved; a lost flag is not worth resending it.
        }
      }
    } catch (err) {
      const attempts = item.attempts + 1;
      if (deps.isNetworkError(err)) {
        // Still offline: leave this and the rest for later.
        offline = true;
        await store.put({ ...item, attempts, nextAttemptAt: now() + retryDelay(attempts), status: 'pending', lastError: undefined });
        result.waiting++;
      } else {
        await store.put({ ...item, attempts, status: 'failed', lastError: messageOf(err) });
        result.failed++;
      }
    }
  }
  return result;
}

/** In-memory store, used in tests and where IndexedDB is unavailable. */
export function memoryStore(initial: QueueItem[] = []): QueueStore & { items: Map<string, QueueItem> } {
  const items = new Map(initial.map((i) => [i.id, i]));
  return {
    items,
    all: async () => [...items.values()].map((i) => ({ ...i })),
    put: async (item) => void items.set(item.id, { ...item }),
    remove: async (id) => void items.delete(id),
  };
}

/** Last writer wins; report a conflict only if someone changed the value after the phone last saw it. */
export function upsertConflict<T>(seen: T | null | undefined, current: T | null | undefined, next: T): boolean {
  if (current === undefined || current === null) return false;
  if (current === next) return false;
  return (seen ?? null) !== current;
}
