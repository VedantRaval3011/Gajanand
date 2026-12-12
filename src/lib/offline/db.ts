// Tiny IndexedDB wrapper: a cache of API GET responses and an outbox of queued changes.
const DB_NAME = 'gajanand-offline';
const DB_VERSION = 1;

export interface CachedResponse {
  key: string; // path + query, e.g. /api/daybook?from=2026-12-12&to=2026-12-12
  status: number;
  contentType: string;
  body: string;
  savedAt: number;
}

export interface OutboxItem {
  id?: number;
  method: string;
  url: string; // path + query
  body: string | null;
  tempId?: string; // id we made up for a record created offline
  createdAt: number;
  error?: string; // set when the server refused this change on sync
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('cache')) db.createObjectStore('cache', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}

async function run<T>(store: 'cache' | 'outbox', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(store, mode).objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export const cacheGet = (key: string) => run<CachedResponse | undefined>('cache', 'readonly', (s) => s.get(key));
export const cachePut = (rec: CachedResponse) => run('cache', 'readwrite', (s) => s.put(rec));
export const cacheDelete = (key: string) => run('cache', 'readwrite', (s) => s.delete(key));
export const cacheAll = () => run<CachedResponse[]>('cache', 'readonly', (s) => s.getAll());

export const outboxAdd = (item: OutboxItem) => run<IDBValidKey>('outbox', 'readwrite', (s) => s.add(item)).then((k) => k as number);
export const outboxPut = (item: OutboxItem) => run('outbox', 'readwrite', (s) => s.put(item));
export const outboxRemove = (id: number) => run('outbox', 'readwrite', (s) => s.delete(id));
export const outboxAll = () => run<OutboxItem[]>('outbox', 'readonly', (s) => s.getAll());
