const IDB_NAME = 'alongside';
const IDB_VERSION = 9;

let _db: IDBDatabase | null = null;

export function getDB(): Promise<IDBDatabase> {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending_ops')) {
        db.createObjectStore('pending_ops', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('canonical_meta')) {
        db.createObjectStore('canonical_meta', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('canonical_entities')) {
        db.createObjectStore('canonical_entities', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('landed_ops')) {
        db.createObjectStore('landed_ops', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('retained_ops')) {
        db.createObjectStore('retained_ops', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('calendar_cache')) {
        db.createObjectStore('calendar_cache', { keyPath: 'id' });
      }
      // Drop legacy mirror stores retired in v7.
      for (const legacy of ['tasks', 'projects', 'links']) {
        if (db.objectStoreNames.contains(legacy)) db.deleteObjectStore(legacy);
      }
    };
    req.onblocked = () => console.warn('[idb] upgrade blocked by another open tab; close it to continue');
    req.onsuccess = () => {
      const opened = req.result;
      // Let a newer tab upgrade the schema instead of blocking on this connection.
      opened.onversionchange = () => { opened.close(); if (_db === opened) _db = null; };
      _db = opened;
      resolve(_db);
    };
    req.onerror = () => reject(req.error);
  });
}

/** Run work inside a single-store IndexedDB transaction and resolve on commit. */
export async function idbTx<T = void>(
  storeName: string,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await getDB();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = work(tx.objectStore(storeName));
    tx.oncomplete = () => resolve((req ? req.result : undefined) as T);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function closeDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
