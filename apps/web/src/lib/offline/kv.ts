// Minimal async key-value storage for the offline read cache. IndexedDB is used
// because a cache snapshot can exceed what localStorage holds; the memory
// fallback keeps the app working where IndexedDB is blocked (private windows,
// locked-down webviews) at the cost of not surviving a restart.

export interface KV {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

export function memoryKV(): KV {
  const values = new Map<string, unknown>()
  return {
    get: async (key) => values.get(key),
    set: async (key, value) => { values.set(key, value) },
    delete: async (key) => { values.delete(key) },
    keys: async () => [...values.keys()],
  }
}

const STORE = "snapshots"

export function indexedDbKV(name: string): KV {
  let opening: Promise<IDBDatabase> | null = null
  const open = () => opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error("Offline storage is blocked"))
  })
  const run = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const request = action(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error("Offline storage write was aborted"))
    })
  }
  return {
    get: (key) => run("readonly", (store) => store.get(key)),
    set: async (key, value) => { await run("readwrite", (store) => store.put(value, key)) },
    delete: async (key) => { await run("readwrite", (store) => store.delete(key)) },
    keys: async () => (await run("readonly", (store) => store.getAllKeys())).map(String),
  }
}

/** IndexedDB when the platform has it, otherwise memory. Failures degrade to memory. */
export function durableKV(name: string): KV {
  if (typeof indexedDB === "undefined") return memoryKV()
  const disk = indexedDbKV(name)
  const memory = memoryKV()
  let broken = false
  const guard = <T>(onDisk: () => Promise<T>, inMemory: () => Promise<T>) =>
    broken ? inMemory() : onDisk().catch(() => { broken = true; return inMemory() })
  return {
    get: (key) => guard(() => disk.get(key), () => memory.get(key)),
    set: (key, value) => guard(() => disk.set(key, value), () => memory.set(key, value)),
    delete: (key) => guard(() => disk.delete(key), () => memory.delete(key)),
    keys: () => guard(() => disk.keys(), () => memory.keys()),
  }
}
