/**
 * Storage on this computer (IndexedDB, kept by the desktop app's window
 * between runs):
 *   cache    last response of each GET, keyed by school + user + path
 *   outbox   changes the server has not answered yet (keyed by opId)
 *   reviews  changes that were not saved in full, until someone decides
 *   meta     small values, e.g. when the server was last reached
 */

const DB_NAME = 'sms-offline'
const STORES = ['cache', 'outbox', 'reviews', 'meta'] as const
type StoreName = (typeof STORES)[number]

/** People's work: on the disk before a save counts as done, so a power cut can't lose it. */
const WORK = new Set<StoreName>(['outbox', 'reviews'])

let opening: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  // No IndexedDB (e.g. tests, or a locked-down browser): offline mode is just unavailable.
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Offline storage is not available'))
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => { opening = null; reject(req.error) }
  })
  return opening
}

function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | undefined): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode, WORK.has(store) ? { durability: 'strict' } : undefined)
    const req = fn(tx.objectStore(store))
    tx.oncomplete = () => resolve(req?.result as T)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  }))
}

export const local = {
  get: <T>(store: StoreName, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key)),
  set: (store: StoreName, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key)).then(() => undefined),
  /** Several at once: all of them are kept, or none. */
  setAll: (store: StoreName, values: [key: string, value: unknown][]) => run<void>(store, 'readwrite', (s) => {
    for (const [key, value] of values) s.put(value, key)
    return undefined
  }),
  delete: (store: StoreName, key: string) => run(store, 'readwrite', (s) => s.delete(key)).then(() => undefined),
  all: <T>(store: StoreName) => run<T[]>(store, 'readonly', (s) => s.getAll()),
  clear: (store: StoreName) => run(store, 'readwrite', (s) => s.clear()).then(() => undefined),
}

/** For tests: forget the open connection so a fresh database can be used. */
export function resetLocalStoreForTests() {
  opening = null
}
