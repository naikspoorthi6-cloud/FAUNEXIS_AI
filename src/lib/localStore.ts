import {
  DEFAULT_PREFERENCES,
  type AnalysisResponse,
  type DetectionRecord,
  type UserPreferences,
} from '../types/faunexis';
import { sanitizeAnalysisResponse, sanitizePreferences } from './schemaLimits';

const DB_NAME = 'faunexis_local_v1';
const DB_VERSION = 2;
const STORE_PHOTOS = 'photos';
const STORE_RECORDS = 'local_records';
const STORE_ANALYSIS_CACHE = 'analysis_cache';
const PREFS_KEY = 'faunexis_preferences_v1';
const ANALYSIS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ANALYSIS_CACHE_MAX_ENTRIES = 60;
export const SIGHTING_PHOTO_PREFIX = 'sighting_';

export function isSightingPhotoKey(id: string): boolean {
  return id.startsWith(SIGHTING_PHOTO_PREFIX);
}

interface StoredPhoto {
  id: string;
  thumbnailDataUrl: string;
  imageDataUrl: string;
  savedAtMs: number;
}

export interface CachedAnalysisEntry {
  hash: string;
  analysis: AnalysisResponse;
  model: string;
  cachedAtMs: number;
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
      if (!db.objectStoreNames.contains(STORE_ANALYSIS_CACHE)) {
        db.createObjectStore(STORE_ANALYSIS_CACHE, { keyPath: 'hash' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open local database.'));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('Local database upgrade is blocked by another open tab.'));
    };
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
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeName, mode);
        } catch (err) {
          dbPromise = null;
          reject(err);
          return;
        }
        const store = tx.objectStore(storeName);
        const req = executor(store);
        let result: T;
        let hasResult = false;
        let settled = false;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          reject(err || new Error('IndexedDB transaction failed.'));
        };
        req.onsuccess = () => {
          result = req.result;
          hasResult = true;
          if (mode === 'readonly' && !settled) {
            settled = true;
            resolve(result);
          }
        };
        req.onerror = () => fail(req.error);
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error || new Error('IndexedDB transaction aborted.'));
        if (mode !== 'readonly') {
          tx.oncomplete = () => {
            if (settled) return;
            settled = true;
            resolve(hasResult ? result : (undefined as T));
          };
        }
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

/**
 * Clears locally cached detection/scan photos without deleting wildlife sighting
 * photographs (keyed with "sighting_"), so pending or saved sighting photos are
 * never accidentally wiped when clearing detection history.
 */
export async function clearDetectionLocalPhotos(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PHOTOS, 'readwrite');
      const store = tx.objectStore(STORE_PHOTOS);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        for (const key of keysReq.result) {
          if (typeof key === 'string' && !isSightingPhotoKey(key)) {
            store.delete(key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear detection photos.'));
    });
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

export async function getDetectionLocalPhotoCount(): Promise<number> {
  try {
    const keys = await runTx<IDBValidKey[]>(STORE_PHOTOS, 'readonly', (store) => store.getAllKeys());
    return keys.filter((k) => typeof k === 'string' && !isSightingPhotoKey(k)).length;
  } catch {
    return 0;
  }
}

export async function getCachedAnalysis(hash: string): Promise<CachedAnalysisEntry | null> {
  if (!hash) return null;
  try {
    const entry = await runTx<CachedAnalysisEntry | undefined>(
      STORE_ANALYSIS_CACHE,
      'readonly',
      (store) => store.get(hash),
    );
    if (!entry) return null;
    if (Date.now() - entry.cachedAtMs > ANALYSIS_CACHE_TTL_MS) {
      await runTx(STORE_ANALYSIS_CACHE, 'readwrite', (store) => store.delete(hash)).catch(() => {});
      return null;
    }
    return {
      ...entry,
      analysis: sanitizeAnalysisResponse(entry.analysis),
    };
  } catch {
    return null;
  }
}

export async function saveCachedAnalysis(
  hash: string,
  analysis: AnalysisResponse,
  model: string,
): Promise<void> {
  if (!hash) return;
  try {
    const entry: CachedAnalysisEntry = {
      hash,
      analysis: sanitizeAnalysisResponse(analysis),
      model,
      cachedAtMs: Date.now(),
    };
    await runTx(STORE_ANALYSIS_CACHE, 'readwrite', (store) => store.put(entry));
    const all = await runTx<CachedAnalysisEntry[]>(STORE_ANALYSIS_CACHE, 'readonly', (store) =>
      store.getAll(),
    );
    if (all.length > ANALYSIS_CACHE_MAX_ENTRIES) {
      const sorted = all.sort((a, b) => a.cachedAtMs - b.cachedAtMs);
      const excess = sorted.slice(0, all.length - ANALYSIS_CACHE_MAX_ENTRIES);
      for (const item of excess) {
        await runTx(STORE_ANALYSIS_CACHE, 'readwrite', (store) => store.delete(item.hash));
      }
    }
  } catch {
    // Ignore cache write errors in restricted storage modes
  }
}

export async function clearAnalysisCache(): Promise<void> {
  try {
    await runTx(STORE_ANALYSIS_CACHE, 'readwrite', (store) => store.clear());
  } catch {
    // Ignore
  }
}
