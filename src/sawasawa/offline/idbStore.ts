// IndexedDB storage for the offline queue (see queue.ts), with an in-memory
// fallback where IndexedDB is unavailable (some private-browsing modes):
// entries then survive only until the tab closes, which the status bar
// says.
//
// Also a small "last known copy" cache for reference lists the field forms
// need when there is no connection (dialogue guides, entities, providers,
// districts, organisations, champion names, the user's own roles). Lists
// only: no case data. Everything for a user is removed on sign-out
// (clearOfflineCaches).

import { memoryStore, type QueueItem, type QueueStore } from './queue';

const DB_NAME = 'sawasawa-offline';
const DB_VERSION = 1;
const QUEUE = 'queue';
const CACHE = 'cache';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CACHE)) db.createObjectStore(CACHE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? req.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  }));
}

const fallback = memoryStore();
let persistent: boolean | null = null;

/** True once we know entries are kept in IndexedDB (survive closing the app). */
export async function queueIsPersistent(): Promise<boolean> {
  if (persistent === null) persistent = await openDb().then(() => true, () => false);
  return persistent;
}

export const queueStore: QueueStore = {
  async all() {
    if (!(await queueIsPersistent())) return fallback.all();
    return run<QueueItem[]>(QUEUE, 'readonly', (s) => s.getAll() as IDBRequest<QueueItem[]>);
  },
  async put(item) {
    if (!(await queueIsPersistent())) return fallback.put(item);
    await run(QUEUE, 'readwrite', (s) => s.put(item));
  },
  async remove(id) {
    if (!(await queueIsPersistent())) return fallback.remove(id);
    await run(QUEUE, 'readwrite', (s) => s.delete(id));
  },
};

const cacheKey = (userId: string, key: string) => `${userId}:${key}`;

export async function cachePut(userId: string, key: string, value: unknown): Promise<void> {
  try {
    await run(CACHE, 'readwrite', (s) => s.put({ savedAt: Date.now(), value }, cacheKey(userId, key)));
  } catch {
    // A cache is a convenience.
  }
}

export async function cacheGet<T>(userId: string, key: string): Promise<T | null> {
  try {
    const hit = await run<{ value: T } | undefined>(CACHE, 'readonly', (s) => s.get(cacheKey(userId, key)) as IDBRequest<{ value: T } | undefined>);
    return hit ? hit.value : null;
  } catch {
    return null;
  }
}

/**
 * On sign-out (Navbar): forget every cached list. Entries still waiting to
 * be sent are kept: they are the user's unsent work, and are only sent once
 * the same user signs in again. The user can discard them from the status
 * bar.
 */
export async function clearOfflineCaches(): Promise<void> {
  try {
    await run(CACHE, 'readwrite', (s) => s.clear());
  } catch {
    // Nothing stored.
  }
}

/** Removes every queued entry of a user (the "discard all" button). */
export async function discardQueue(userId: string): Promise<void> {
  for (const item of await queueStore.all()) if (item.userId === userId) await queueStore.remove(item.id);
}
