import { describe, it, expect, vi } from 'vitest';
import {
  assertQueueable, flushQueue, memoryStore, newQueueItem, retryDelay, upsertConflict, RETRY_DELAYS_MS,
  type Conflict, type QueueItem, type QueueKind, type Sender,
} from '../sawasawa/offline/queue';
import { isNetworkError } from '../lib/networkErrors';

const ME = 'user-me';
const OTHER = 'user-other';
const networkDown = () => Object.assign(new Error('TypeError: Failed to fetch'));
const refused = (message: string) => Object.assign(new Error(message), { code: '42501' });

function senders(impl: Partial<Record<QueueKind, Sender>>): Record<QueueKind, Sender> {
  const none: Sender = async () => [];
  return { session: none, meeting: none, survey: none, attendance: none, score: none, ...impl };
}

const item = (kind: QueueKind, at: number, userId = ME, payload: Record<string, unknown> = {}) =>
  newQueueItem(userId, kind, payload, { id: `${kind}-${at}`, now: at });

describe('what may be stored on the phone', () => {
  it('refuses cases, survivor details and lists of names', () => {
    expect(() => assertQueueable('case', {})).toThrow(/need a connection/);
    expect(() => assertQueueable('survey', { survey: { survivor_pseudonym_id: 'SV-1' } })).toThrow(/may not be stored/);
    expect(() => assertQueueable('session', { attendees: [] })).toThrow(/may not be stored/);
    expect(() => assertQueueable('session', { session: { rows: [{ full_name: 'Jane' }] } })).toThrow(/may not be stored/);
    expect(() => assertQueueable('meeting', { meeting: { contact: 'x' } })).toThrow(/may not be stored/);
  });

  it('accepts the field forms as they are sent', () => {
    expect(() => assertQueueable('session', {
      session: { id: 'x', organisation_id: 'o', session_date: '2026-12-01', notes: null },
      headcounts: [{ sex: 'female', age_band: '20_24', count: 3 }], facilitatorIds: ['c1'],
    })).not.toThrow();
    expect(() => assertQueueable('survey', { survey: { services: [{ provider_id: null, name: 'Police', correct: true }] } })).not.toThrow();
  });

  it('stamps the phone time and keeps a given id', () => {
    const i = newQueueItem(ME, 'survey', {}, { id: 'abc', now: Date.UTC(2026, 11, 1, 8) });
    expect(i).toMatchObject({ id: 'abc', userId: ME, queuedAt: '2026-12-01T08:00:00.000Z', attempts: 0, status: 'pending' });
  });
});

describe('flushQueue', () => {
  const deps = (s: Record<QueueKind, Sender>, flag = vi.fn(async () => {}), now = () => 10_000) =>
    ({ senders: s, isNetworkError, flagConflict: flag, now });

  it('sends the user\'s entries oldest first and leaves other users\' alone', async () => {
    const order: string[] = [];
    const store = memoryStore([item('survey', 3), item('session', 1), item('meeting', 2), item('survey', 0, OTHER)]);
    const record: Sender = async (i) => void order.push(i.id);
    const result = await flushQueue(store, ME, deps(senders({ survey: record, session: record, meeting: record })));
    expect(order).toEqual(['session-1', 'meeting-2', 'survey-3']);
    expect(result).toMatchObject({ sent: 3, waiting: 0, failed: 0 });
    expect([...store.items.keys()]).toEqual(['survey-0']);
  });

  it('keeps an entry when the network is down, waits longer each time, and stops trying the rest', async () => {
    const store = memoryStore([item('session', 1), item('survey', 2)]);
    const survey = vi.fn(async () => {});
    let now = 10_000;
    const d = deps(senders({ session: async () => { throw networkDown(); }, survey }), undefined, () => now);

    expect(await flushQueue(store, ME, d)).toMatchObject({ sent: 0, waiting: 2 });
    expect(survey).not.toHaveBeenCalled();
    let kept = store.items.get('session-1')!;
    expect(kept).toMatchObject({ status: 'pending', attempts: 1, nextAttemptAt: now + RETRY_DELAYS_MS[0] });

    // Not due yet: nothing is tried.
    now += 1000;
    await flushQueue(store, ME, d);
    expect(store.items.get('session-1')!.attempts).toBe(1);

    now += RETRY_DELAYS_MS[0];
    await flushQueue(store, ME, d);
    kept = store.items.get('session-1')!;
    expect(kept.attempts).toBe(2);
    expect(kept.nextAttemptAt).toBe(now + RETRY_DELAYS_MS[1]);
  });

  it('marks a refused entry as needing attention, keeps it, and carries on', async () => {
    const store = memoryStore([item('meeting', 1), item('survey', 2)]);
    const result = await flushQueue(store, ME, deps(senders({ meeting: async () => { throw refused('new row violates row-level security policy'); } })));
    expect(result).toMatchObject({ sent: 1, failed: 1 });
    expect(store.items.get('meeting-1')).toMatchObject({ status: 'failed', lastError: 'new row violates row-level security policy' });
    // A failed entry is only retried when asked.
    const meeting = vi.fn(async () => {});
    await flushQueue(store, ME, deps(senders({ meeting })));
    expect(meeting).not.toHaveBeenCalled();
    await flushQueue(store, ME, deps(senders({ meeting })), { force: true });
    expect(meeting).toHaveBeenCalledTimes(1);
    expect(store.items.size).toBe(0);
  });

  it('flags the conflicts a send reports, and a lost flag never resends the entry', async () => {
    const conflict: Conflict = { kind: 'overwritten', entityType: 'ssc_assessments', entityId: 'p1', organisationId: 'o1' };
    const flag = vi.fn(async () => {});
    const store = memoryStore([item('score', 1), item('attendance', 2)]);
    const s = senders({ score: async () => [conflict], attendance: async () => [{ ...conflict, entityType: 'ssc_training_attendance' }] });
    flag.mockRejectedValueOnce(new Error('flag failed'));
    const result = await flushQueue(store, ME, deps(s, flag));
    expect(result).toMatchObject({ sent: 2, conflicts: 1 });
    expect(flag).toHaveBeenCalledTimes(2);
    expect((flag.mock.calls[1] as unknown as [Conflict, QueueItem])[1].id).toBe('attendance-2');
    expect(store.items.size).toBe(0);
  });
});

describe('retries and conflicts', () => {
  it('waits longer after each failure, up to half an hour', () => {
    expect(retryDelay(1)).toBe(5_000);
    expect(retryDelay(2)).toBe(30_000);
    expect(retryDelay(50)).toBe(1_800_000);
  });

  it('reports a conflict only when someone else changed the value after the phone saw it', () => {
    expect(upsertConflict(null, undefined, true)).toBe(false); // nothing on the server yet
    expect(upsertConflict(false, false, true)).toBe(false); // unchanged since seen
    expect(upsertConflict(false, true, true)).toBe(false); // already the same value
    expect(upsertConflict(false, true, false)).toBe(true); // someone ticked it meanwhile
    expect(upsertConflict(null, 60, 70)).toBe(true); // a score appeared meanwhile
    expect(upsertConflict(60, 60, 70)).toBe(false);
  });
});
