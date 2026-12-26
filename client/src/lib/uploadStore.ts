// src/lib/uploadStore.ts — the upload queue on disk (IndexedDB), so uploads
// survive a closed page, a crash or a reload.
//
// Two stores: `items` (small records, rewritten often) and `blobs` (the photo
// bytes, written once and deleted as soon as the photo is uploaded). Finished
// records stay for a while without their bytes: they are how picking the same
// photos again skips what is already uploaded.

import type { UploadItem } from '@/lib/uploadQueue';

const DB_NAME = 'faceo-uploads';
const ITEMS = 'items';
const BLOBS = 'blobs';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(ITEMS, { keyPath: 'id' }).createIndex('userId', 'userId');
      req.result.createObjectStore(BLOBS);
    };
    req.onsuccess = () => {
      // The browser can drop the connection (storage cleared, phone suspended): reopen next time.
      req.result.onclose = () => {
        dbPromise = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

/** Runs `work` in one transaction; resolves once it is committed. */
async function tx<T>(stores: string[], mode: IDBTransactionMode, work: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = work(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new DOMException('Aborted', 'AbortError'));
  });
}

export const uploadStore = {
  async listItems(userId: string): Promise<UploadItem[]> {
    return (await tx<UploadItem[]>([ITEMS], 'readonly', (t) => t.objectStore(ITEMS).index('userId').getAll(userId))) ?? [];
  },
  async putItems(items: UploadItem[]): Promise<void> {
    if (!items.length) return;
    await tx([ITEMS], 'readwrite', (t) => {
      const store = t.objectStore(ITEMS);
      items.forEach((item) => store.put(item));
    });
  },
  async remove(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await tx([ITEMS, BLOBS], 'readwrite', (t) => {
      for (const id of ids) {
        t.objectStore(ITEMS).delete(id);
        t.objectStore(BLOBS).delete(id);
      }
    });
  },
  async blobIds(): Promise<Set<string>> {
    const keys = await tx<IDBValidKey[]>([BLOBS], 'readonly', (t) => t.objectStore(BLOBS).getAllKeys());
    return new Set((keys ?? []).map(String));
  },
  async getBlob(id: string): Promise<Blob | undefined> {
    return tx<Blob | undefined>([BLOBS], 'readonly', (t) => t.objectStore(BLOBS).get(id));
  },
  /** Rejects with QuotaExceededError when the device has no room. */
  async putBlob(id: string, blob: Blob): Promise<void> {
    await tx([BLOBS], 'readwrite', (t) => {
      t.objectStore(BLOBS).put(blob, id);
    });
  },
  async deleteBlob(id: string): Promise<void> {
    await tx([BLOBS], 'readwrite', (t) => {
      t.objectStore(BLOBS).delete(id);
    });
  },
};
