import {
  DEFAULT_PREFERENCES,
  type DetectionRecord,
  type UserPreferences,
} from '../types/faunexis';
import { sanitizePreferences } from './schemaLimits';

const DB_NAME = 'faunexis_local_v1';
const DB_VERSION = 1;
const STORE_PHOTOS = 'photos';
const STORE_RECORDS = 'local_records';
const PREFS_KEY = 'faunexis_preferences_v1';

interface StoredPhoto {
  id: string;
  thumbnailDataUrl: string;
  imageDataUrl: string;
  savedAtMs: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser.'));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
        db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local database.'));
  });
  return dbPromise;
}

function runTx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const req = executor(store);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB request failed.'));
      }),
  );
}

export async function saveLocalPhoto(
  id: string,
  imageDataUrl: string,
  thumbnailDataUrl: string,
): Promise<boolean> {
  try {
    const entry: StoredPhoto = {
      id,
      imageDataUrl,
      thumbnailDataUrl,
      savedAtMs: Date.now(),
    };
    await runTx(STORE_PHOTOS, 'readwrite', (store) => store.put(entry));
    return true;
  } catch (err) {
    console.warn('Could not save photo locally:', err);
    return false;
  }
}

export async function getLocalPhoto(id: string): Promise<StoredPhoto | null> {
  try {
    const result = await runTx<StoredPhoto | undefined>(STORE_PHOTOS, 'readonly', (store) =>
      store.get(id),
    );
    return result ?? null;
  } catch {
    return null;
  }
}

export async function getAllLocalPhotosMap(): Promise<Map<string, StoredPhoto>> {
  const map = new Map<string, StoredPhoto>();
  try {
    const list = await runTx<StoredPhoto[]>(STORE_PHOTOS, 'readonly', (store) => store.getAll());
    for (const item of list) {
      map.set(item.id, item);
    }
  } catch {
    // Ignore storage read issues
  }
  return map;
}

export async function deleteLocalPhoto(id: string): Promise<void> {
  try {
    await runTx(STORE_PHOTOS, 'readwrite', (store) => store.delete(id));
  } catch {
    // Ignore
  }
}

export async function clearAllLocalPhotos(): Promise<void> {
  try {
    await runTx(STORE_PHOTOS, 'readwrite', (store) => store.clear());
  } catch {
    // Ignore
  }
}

export async function saveGuestRecord(record: DetectionRecord): Promise<void> {
  const { thumbnailDataUrl: _t, imageDataUrl: _i, ...compact } = record;
  await runTx(STORE_RECORDS, 'readwrite', (store) => store.put(compact));
}

export async function listGuestRecords(): Promise<DetectionRecord[]> {
  try {
    const list = await runTx<DetectionRecord[]>(STORE_RECORDS, 'readonly', (store) =>
      store.getAll(),
    );
    return list.sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch {
    return [];
  }
}

export async function deleteGuestRecord(id: string): Promise<void> {
  try {
    await runTx(STORE_RECORDS, 'readwrite', (store) => store.delete(id));
  } catch {
    // Ignore
  }
}

export async function clearAllGuestRecords(): Promise<void> {
  try {
    await runTx(STORE_RECORDS, 'readwrite', (store) => store.clear());
  } catch {
    // Ignore
  }
}

export function loadLocalPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return sanitizePreferences(parsed);
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function saveLocalPreferences(prefs: UserPreferences): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(sanitizePreferences(prefs)));
  } catch {
    // Ignore quota errors
  }
}

export async function getLocalPhotoCount(): Promise<number> {
  try {
    return await runTx<number>(STORE_PHOTOS, 'readonly', (store) => store.count());
  } catch {
    return 0;
  }
}
