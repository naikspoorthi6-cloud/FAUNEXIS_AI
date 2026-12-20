import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  DEFAULT_PREFERENCES,
  type AnalysisResponse,
  type DetectionRecord,
  type DetectionSource,
  type IdentifiedAnimal,
  type UserPreferences,
} from '../types/faunexis';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  clearAllGuestRecords,
  clearDetectionLocalPhotos,
  clearAnalysisCache,
  deleteGuestRecord,
  deleteLocalPhoto,
  getAllLocalPhotosMap,
  getLocalPhoto,
  listGuestRecords,
  loadLocalPreferences,
  saveGuestRecord,
  saveLocalPhoto,
  saveLocalPreferences,
} from './localStore';
import {
  clampString,
  deriveRecordSummary,
  generateSafeId,
  isImageKitDetectionUrl,
  isSafeDetectionPhotoUrl,
  isValidDocumentId,
  isValidSightingPhotoFileId,
  sanitizeAnalysisResponse,
  sanitizePreferences,
  SCHEMA_LIMITS,
} from './schemaLimits';
import {
  classifyStorageError,
  runDedupedUploadWithRetry,
  type StorageUploadError,
  type StorageUploadOutcome,
} from './sightingPhotoUpload';
import { blobToBase64, dataUrlToCompactJpegBlob } from './sightingsService';

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

const ensuredProfileUids = new Set<string>();

export async function ensureUserProfile(user: User, forceCheck = false): Promise<UserPreferences> {
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const localPrefs = loadLocalPreferences();

  if (!forceCheck && ensuredProfileUids.has(user.uid)) {
    return localPrefs;
  }

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Partial<UserPreferences>;
      const merged = sanitizePreferences(data);
      saveLocalPreferences(merged);
      ensuredProfileUids.add(user.uid);
      return merged;
    }
    ensuredProfileUids.delete(user.uid);
  } catch (error) {
    ensuredProfileUids.delete(user.uid);
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const displayName = clampString(
    user.displayName || user.email?.split('@')[0] || 'Explorer',
    SCHEMA_LIMITS.displayNameMaxLength,
    'Explorer',
  );

  try {
    await setDoc(ref, {
      ownerId: user.uid,
      displayName,
      ...sanitizePreferences(localPrefs),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    ensuredProfileUids.add(user.uid);
    return localPrefs;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }
}

export async function saveUserPreferences(
  user: User | null,
  nextPrefs: UserPreferences,
): Promise<UserPreferences> {
  const clean = sanitizePreferences(nextPrefs);
  saveLocalPreferences(clean);

  if (!user || !user.emailVerified) {
    return clean;
  }

  const userPath = `users/${user.uid}`;
  try {
    await ensureUserProfile(user);
    await updateDoc(doc(db, 'users', user.uid), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
    return clean;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

async function getDocsPreferServer(q: ReturnType<typeof query>) {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!isOffline) {
    try {
      return await getDocsFromServer(q);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '').toLowerCase()
          : '';
      if (code === 'unavailable' || code === 'failed-precondition') {
        return getDocs(q);
      }
      throw err;
    }
  }
  return getDocs(q);
}

const DETECTION_UPLOAD_TIMEOUT_MS = 35_000;
const DETECTION_CHECK_TIMEOUT_MS = 10_000;

async function deleteDetectionCloudPhotoQuietly(
  photoUrl: string | null | undefined,
  photoFileId: string | null | undefined,
  user?: User | null,
): Promise<void> {
  if (!photoUrl || !isImageKitDetectionUrl(photoUrl) || !photoFileId || !user || typeof fetch !== 'function') {
    return;
  }
  try {
    const token = await user.getIdToken();
    await fetch(`/api/detections/photo?fileId=${encodeURIComponent(photoFileId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Ignore cleanup errors
  }
}

async function uploadDetectionPhotoViaApi(params: {
  idToken: string;
  detectionId: string;
  blob: Blob;
}): Promise<{ url: string; fileId: string }> {
  const imageBase64 = await blobToBase64(params.blob);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DETECTION_UPLOAD_TIMEOUT_MS);
  try {
    const res = await fetch('/api/detections/upload-photo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.idToken}`,
      },
      body: JSON.stringify({
        detectionId: params.detectionId,
        mimeType: params.blob.type || 'image/jpeg',
        imageBase64,
      }),
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as {
      url?: unknown;
      fileId?: unknown;
      error?: unknown;
      code?: unknown;
      httpStatus?: unknown;
      serverMessage?: unknown;
    } | null;
    if (!res.ok) {
      const retryAfterHeader = res.headers.get('retry-after');
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : null;
      const errObj = new Error(
        typeof body?.error === 'string' && body.error
          ? body.error
          : `ImageKit upload failed (HTTP ${res.status}).`,
      ) as Error & {
        code?: string;
        status?: number;
        serverResponse?: string;
        retryAfterSec?: number | null;
      };
      errObj.code = typeof body?.code === 'string' ? body.code : undefined;
      errObj.status = typeof body?.httpStatus === 'number' ? body.httpStatus : res.status;
      errObj.serverResponse =
        typeof body?.serverMessage === 'string'
          ? body.serverMessage
          : typeof body?.error === 'string'
            ? body.error
            : '';
      if (retryAfterSec && Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
        errObj.retryAfterSec = Math.ceil(retryAfterSec);
      }
      throw errObj;
    }
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    const fileId = typeof body?.fileId === 'string' ? body.fileId.trim() : '';
    if (!url || !fileId) {
      throw new Error('ImageKit upload succeeded but did not return a permanent URL and file ID.');
    }
    return { url, fileId };
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadDetectionPhoto(
  user: User,
  detectionId: string,
  dataUrl: string,
  options?: { onProgress?: (percent: number) => void; force?: boolean },
): Promise<StorageUploadOutcome> {
  const storagePath = `faunexis/detections/${user.uid}/${detectionId}`;
  const bucket = 'imagekit';

  if (!user.emailVerified) {
    const err = classifyStorageError(
      { code: 'storage/unauthorized', status: 403, message: 'Email verification is required.' },
      { bucket, storagePath, provider: 'imagekit' },
    );
    return { uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: err };
  }

  let blob: Blob;
  try {
    blob = await dataUrlToCompactJpegBlob(dataUrl);
  } catch (err) {
    const classified = classifyStorageError(err, { bucket, storagePath, provider: 'imagekit' });
    return { uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: classified };
  }

  return runDedupedUploadWithRetry({
    dedupeKey: `detection:${user.uid}:${detectionId}`,
    expectedOwnerUid: user.uid,
    expectedSightingId: detectionId,
    bucket,
    storagePath,
    maxRetries: 2,
    baseDelayMs: 800,
    force: Boolean(options?.force),
    validateUrl: (url) => isSafeDetectionPhotoUrl(url, user.uid, detectionId),
    performAttempt: async (attempt) => {
      options?.onProgress?.(attempt > 0 ? 15 : 10);
      const idToken = await user.getIdToken(Boolean(options?.force) || attempt > 0);
      options?.onProgress?.(35);
      const uploaded = await uploadDetectionPhotoViaApi({ idToken, detectionId, blob });
      if (!isSafeDetectionPhotoUrl(uploaded.url, user.uid, detectionId)) {
        throw new Error('Returned ImageKit URL failed path validation.');
      }
      if (!isValidSightingPhotoFileId(uploaded.fileId)) {
        throw new Error('Returned ImageKit file ID failed validation.');
      }
      options?.onProgress?.(100);
      return { url: uploaded.url, fileId: uploaded.fileId, provider: 'imagekit' as const };
    },
  });
}

export interface FindDetectionCloudPhotoResult {
  found: boolean;
  url: string | null;
  fileId: string | null;
  error: string | null;
}

export async function findAndLinkDetectionCloudPhoto(
  user: User,
  record: DetectionRecord,
): Promise<FindDetectionCloudPhotoResult> {
  if (!user.emailVerified || record.storageScope !== 'cloud' || record.ownerId !== user.uid) {
    return { found: false, url: null, fileId: null, error: 'Sign in with the record owner account to check cloud storage.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DETECTION_CHECK_TIMEOUT_MS);
  try {
    const token = await user.getIdToken();
    const res = await fetch(
      `/api/detections/cloud-photo?detectionId=${encodeURIComponent(record.id)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      },
    );
    const body = (await res.json().catch(() => null)) as {
      found?: unknown;
      url?: unknown;
      fileId?: unknown;
      error?: unknown;
    } | null;
    if (!res.ok) {
      return {
        found: false,
        url: null,
        fileId: null,
        error: typeof body?.error === 'string' ? body.error : `Cloud check failed (HTTP ${res.status}).`,
      };
    }
    const url = typeof body?.url === 'string' ? body.url.trim() : '';
    const fileId = typeof body?.fileId === 'string' ? body.fileId.trim() : '';
    if (body?.found !== true || !url || !fileId) {
      return { found: false, url: null, fileId: null, error: null };
    }
    if (
      !isSafeDetectionPhotoUrl(url, user.uid, record.id) ||
      !isValidSightingPhotoFileId(fileId)
    ) {
      return { found: false, url: null, fileId: null, error: 'Cloud photo reference failed validation.' };
    }

    await updateDoc(doc(db, 'users', user.uid, 'detections', record.id), {
      photoUrl: url,
      photoFileId: fileId,
      updatedAt: serverTimestamp(),
    });
    return { found: true, url, fileId, error: null };
  } catch (err) {
    return {
      found: false,
      url: null,
      fileId: null,
      error: err instanceof Error ? err.message : 'Could not check cloud storage right now.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface DetectionPhotoActionResult {
  record: DetectionRecord;
  error: StorageUploadError | null;
}

export async function retryDetectionPhotoUpload(
  user: User,
  record: DetectionRecord,
  options?: { onProgress?: (percent: number) => void },
): Promise<DetectionPhotoActionResult> {
  // First check whether the photo already reached ImageKit before re-uploading
  const existing = await findAndLinkDetectionCloudPhoto(user, record);
  if (existing.found && existing.url && existing.fileId) {
    return {
      record: {
        ...record,
        photoUrl: existing.url,
        photoFileId: existing.fileId,
        updatedAtMs: Date.now(),
      },
      error: null,
    };
  }

  const localSource = record.imageDataUrl || record.thumbnailDataUrl;
  if (!localSource) {
    return {
      record,
      error: {
        code: 'INVALID_IMAGE',
        retryable: false,
        setupRequired: false,
        message: 'No local photograph is stored on this device. Use Attach photo to upload it from your gallery.',
      },
    };
  }

  const outcome = await uploadDetectionPhoto(user, record.id, localSource, {
    ...options,
    force: true,
  });
  if (!outcome.uploaded || !outcome.photoUrl || !outcome.photoFileId) {
    return { record, error: outcome.error };
  }

  const docPath = `users/${user.uid}/detections/${record.id}`;
  try {
    await updateDoc(doc(db, 'users', user.uid, 'detections', record.id), {
      photoUrl: outcome.photoUrl,
      photoFileId: outcome.photoFileId,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    await deleteDetectionCloudPhotoQuietly(outcome.photoUrl, outcome.photoFileId, user);
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }

  return {
    record: {
      ...record,
      photoUrl: outcome.photoUrl,
      photoFileId: outcome.photoFileId,
      updatedAtMs: Date.now(),
    },
    error: null,
  };
}

export async function attachPreuploadedPhotoToRecord(
  user: User,
  recordId: string,
  photo: { photoUrl: string; photoFileId: string },
): Promise<void> {
  if (!user.emailVerified || !isValidDocumentId(recordId)) return;
  const docPath = `users/${user.uid}/detections/${recordId}`;
  try {
    await withWriteTimeout(
      updateDoc(doc(db, 'users', user.uid, 'detections', recordId), {
        photoUrl: photo.photoUrl,
        photoFileId: photo.photoFileId,
        updatedAt: serverTimestamp(),
      }),
      NOTE_SAVE_TIMEOUT_MS,
    );
  } catch (err) {
    if (isWriteTimeoutError(err)) {
      throw err;
    }
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }
}

export async function attachDetectionPhoto(params: {
  user: User;
  record: DetectionRecord;
  imageDataUrl: string;
  thumbnailDataUrl: string;
  savePhotoLocally: boolean;
  onProgress?: (percent: number) => void;
}): Promise<DetectionPhotoActionResult> {
  const { user, record, imageDataUrl, thumbnailDataUrl, savePhotoLocally, onProgress } = params;
  const outcome = await uploadDetectionPhoto(user, record.id, imageDataUrl, {
    onProgress,
    force: true,
  });
  if (!outcome.uploaded || !outcome.photoUrl || !outcome.photoFileId) {
    return { record, error: outcome.error };
  }

  let hasLocalPhoto = record.hasLocalPhoto;
  if (savePhotoLocally) {
    const saved = await saveLocalPhoto(record.id, imageDataUrl, thumbnailDataUrl);
    if (saved) hasLocalPhoto = true;
  }

  const previousUrl = record.photoUrl ?? null;
  const previousFileId = record.photoFileId ?? null;
  const docPath = `users/${user.uid}/detections/${record.id}`;
  try {
    await updateDoc(doc(db, 'users', user.uid, 'detections', record.id), {
      photoUrl: outcome.photoUrl,
      photoFileId: outcome.photoFileId,
      hasLocalPhoto,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    await deleteDetectionCloudPhotoQuietly(outcome.photoUrl, outcome.photoFileId, user);
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }

  if (previousUrl && previousUrl !== outcome.photoUrl) {
    void deleteDetectionCloudPhotoQuietly(previousUrl, previousFileId, user);
  }

  return {
    record: {
      ...record,
      photoUrl: outcome.photoUrl,
      photoFileId: outcome.photoFileId,
      hasLocalPhoto,
      imageDataUrl,
      thumbnailDataUrl,
      updatedAtMs: Date.now(),
    },
    error: null,
  };
}

export async function loadDetectionHistory(user: User | null): Promise<DetectionRecord[]> {
  const photosMap = await getAllLocalPhotosMap();

  if (user && user.emailVerified) {
    const colPath = `users/${user.uid}/detections`;
    try {
      const q = query(
        collection(db, 'users', user.uid, 'detections'),
        where('ownerId', '==', user.uid),
        limit(100),
      );
      const snap = await getDocsPreferServer(q);
      const records: DetectionRecord[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        const ownerId = String(data.ownerId ?? user.uid);
        const photo = photosMap.get(d.id);
        const rawPhotoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.trim() : null;
        const photoUrl =
          rawPhotoUrl && isSafeDetectionPhotoUrl(rawPhotoUrl, ownerId, d.id) ? rawPhotoUrl : null;
        const rawFileId = typeof data.photoFileId === 'string' ? data.photoFileId.trim() : null;
        const photoFileId = rawFileId && isValidSightingPhotoFileId(rawFileId) ? rawFileId : null;
        return {
          id: d.id,
          ownerId,
          status: data.status as DetectionRecord['status'],
          summaryMessage: String(data.summaryMessage ?? ''),
          source: (data.source === 'camera' ? 'camera' : 'upload') as DetectionSource,
          animalCount: Number(data.animalCount ?? 0),
          primaryName: String(data.primaryName ?? 'Detection'),
          primaryCategory: (data.primaryCategory ?? 'None') as DetectionRecord['primaryCategory'],
          primaryConfidence: Number(data.primaryConfidence ?? 0),
          hasLocalPhoto: Boolean(photo || data.hasLocalPhoto),
          photoUrl,
          photoFileId,
          animals: Array.isArray(data.animals) ? (data.animals as IdentifiedAnimal[]) : [],
          isSaved: Boolean(data.isSaved),
          userNotes: typeof data.userNotes === 'string' ? data.userNotes : '',
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
          thumbnailDataUrl: photo?.thumbnailDataUrl ?? null,
          imageDataUrl: photo?.imageDataUrl ?? null,
          storageScope: 'cloud',
        };
      });
      return records.sort((a, b) => b.createdAtMs - a.createdAtMs);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  }

  const localRecords = await listGuestRecords();
  return localRecords.map((rec) => {
    const photo = photosMap.get(rec.id);
    return {
      ...rec,
      hasLocalPhoto: Boolean(photo),
      thumbnailDataUrl: photo?.thumbnailDataUrl ?? null,
      imageDataUrl: photo?.imageDataUrl ?? null,
      storageScope: 'local',
    };
  });
}

export async function createDetectionRecord(params: {
  user: User | null;
  analysis: AnalysisResponse;
  source: DetectionSource;
  imageDataUrl?: string | null;
  thumbnailDataUrl?: string | null;
  savePhotoLocally: boolean;
  isSaved: boolean;
  userNotes?: string;
  recordId?: string;
  preuploadedPhoto?: { photoUrl: string; photoFileId: string } | null;
  skipAutoUpload?: boolean;
  onPhotoUploadError?: (message: string) => void;
  onTimings?: (timings: { profileMs: number; uploadMs: number; firestoreMs: number }) => void;
}): Promise<DetectionRecord> {
  const {
    user,
    analysis,
    source,
    imageDataUrl,
    thumbnailDataUrl,
    savePhotoLocally,
    isSaved,
    userNotes = '',
    recordId,
    preuploadedPhoto,
    skipAutoUpload = false,
    onPhotoUploadError,
    onTimings,
  } = params;

  const id = recordId && isValidDocumentId(recordId) ? recordId : generateSafeId('det');
  const nowMs = Date.now();

  let photoStored = false;
  if (savePhotoLocally && imageDataUrl && thumbnailDataUrl) {
    photoStored = await saveLocalPhoto(id, imageDataUrl, thumbnailDataUrl);
  }

  const isCloud = Boolean(user && user.emailVerified);
  const ownerId = isCloud && user ? user.uid : 'local';
  const clampedNotes = clampUtf8Length(
    userNotes.trim().slice(0, SCHEMA_LIMITS.userNotesMaxLength),
    SCHEMA_LIMITS.userNotesMaxLength,
  );
  const payload = deriveRecordSummary(analysis, source, ownerId, photoStored, isSaved, clampedNotes);

  if (isCloud && user) {
    const profileStart = performance.now();
    await ensureUserProfile(user);
    const profileMs = Math.round(performance.now() - profileStart);

    let photoUrl: string | null = preuploadedPhoto?.photoUrl ?? null;
    let photoFileId: string | null = preuploadedPhoto?.photoFileId ?? null;
    let uploadMs = 0;

    if (!photoUrl && !skipAutoUpload && imageDataUrl) {
      const uploadStart = performance.now();
      const uploadOutcome = await uploadDetectionPhoto(user, id, imageDataUrl);
      uploadMs = Math.round(performance.now() - uploadStart);
      if (uploadOutcome.uploaded && uploadOutcome.photoUrl && uploadOutcome.photoFileId) {
        photoUrl = uploadOutcome.photoUrl;
        photoFileId = uploadOutcome.photoFileId;
      } else if (uploadOutcome.error) {
        onPhotoUploadError?.(uploadOutcome.error.message);
      }
    }

    const docPath = `users/${user.uid}/detections/${id}`;
    const fsStart = performance.now();
    try {
      await setDoc(doc(db, 'users', user.uid, 'detections', id), {
        ...payload,
        ...(photoUrl ? { photoUrl, photoFileId } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (photoStored) await deleteLocalPhoto(id);
      if (photoUrl) await deleteDetectionCloudPhotoQuietly(photoUrl, photoFileId, user);
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
    const firestoreMs = Math.round(performance.now() - fsStart);
    onTimings?.({ profileMs, uploadMs, firestoreMs });

    return {
      id,
      ...payload,
      photoUrl,
      photoFileId,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      imageDataUrl: imageDataUrl ?? null,
      thumbnailDataUrl: thumbnailDataUrl ?? null,
      storageScope: 'cloud',
    };
  }

  const localRecord: DetectionRecord = {
    id,
    ...payload,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    storageScope: 'local',
  };
  await saveGuestRecord(localRecord);
  return {
    ...localRecord,
    imageDataUrl: imageDataUrl ?? null,
    thumbnailDataUrl: thumbnailDataUrl ?? null,
  };
}

const NOTE_SAVE_TIMEOUT_MS = 12_000;

export function clampUtf8Length(input: string, maxBytes: number): string {
  if (!input) return '';
  if (typeof TextEncoder === 'undefined') {
    return input.slice(0, maxBytes);
  }
  const encoder = new TextEncoder();
  if (encoder.encode(input).length <= maxBytes) return input;
  let out = '';
  let used = 0;
  for (const ch of input) {
    const size = encoder.encode(ch).length;
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

class FirestoreWriteTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FirestoreWriteTimeoutError';
  }
}

export async function withWriteTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new FirestoreWriteTimeoutError(
              'Saving your note took too long. Check your connection and try again — your text is preserved.',
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function isWriteTimeoutError(error: unknown): boolean {
  return error instanceof FirestoreWriteTimeoutError;
}

export async function updateDetectionMeta(
  user: User | null,
  record: DetectionRecord,
  updates: { isSaved: boolean; userNotes?: string },
): Promise<DetectionRecord> {
  const rawNextNotes =
    typeof updates.userNotes === 'string'
      ? updates.userNotes.trim()
      : record.userNotes;
  const nextNotes = clampUtf8Length(
    rawNextNotes.slice(0, SCHEMA_LIMITS.userNotesMaxLength),
    SCHEMA_LIMITS.userNotesMaxLength,
  );
  const nowMs = Date.now();

  // Skip no-op writes when neither bookmark state nor note text changed
  if (updates.isSaved === record.isSaved && nextNotes === (record.userNotes || '')) {
    return record;
  }

  if (record.storageScope === 'cloud' && user && user.emailVerified) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error(
        'You appear to be offline. Reconnect to save this note to your account — your text is still here.',
      );
    }

    const docPath = `users/${user.uid}/detections/${record.id}`;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    try {
      await withWriteTimeout(
        updateDoc(doc(db, 'users', user.uid, 'detections', record.id), {
          isSaved: updates.isSaved,
          userNotes: nextNotes,
          updatedAt: serverTimestamp(),
        }),
        NOTE_SAVE_TIMEOUT_MS,
      );
    } catch (error) {
      if (isWriteTimeoutError(error)) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
    const durationMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    );
    console.info(
      `[FAUNEXIS Perf] save-note scope=cloud recordId=${record.id} chars=${nextNotes.length} durationMs=${durationMs}`,
    );
    return {
      ...record,
      isSaved: updates.isSaved,
      userNotes: nextNotes,
      updatedAtMs: nowMs,
    };
  }

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const updated: DetectionRecord = {
    ...record,
    isSaved: updates.isSaved,
    userNotes: nextNotes,
    updatedAtMs: nowMs,
  };
  await saveGuestRecord(updated);
  const durationMs = Math.round(
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  );
  console.info(
    `[FAUNEXIS Perf] save-note scope=local recordId=${record.id} chars=${nextNotes.length} durationMs=${durationMs}`,
  );
  return updated;
}

export async function removeDetectionRecord(
  user: User | null,
  record: DetectionRecord,
): Promise<void> {
  if (record.storageScope === 'cloud' && user && user.emailVerified) {
    const docPath = `users/${user.uid}/detections/${record.id}`;
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'detections', record.id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, docPath);
    }
    void deleteDetectionCloudPhotoQuietly(record.photoUrl, record.photoFileId, user);
  } else {
    await deleteGuestRecord(record.id);
  }
  await deleteLocalPhoto(record.id);
}

export async function clearAllDetectionHistory(
  user: User | null,
  records: DetectionRecord[],
): Promise<void> {
  if (user && user.emailVerified) {
    const colPath = `users/${user.uid}/detections`;
    try {
      const cloudRecords = records.filter((r) => r.storageScope === 'cloud');
      const chunkSize = 400;
      for (let i = 0; i < cloudRecords.length; i += chunkSize) {
        const batch = writeBatch(db);
        const slice = cloudRecords.slice(i, i + chunkSize);
        for (const rec of slice) {
          batch.delete(doc(db, 'users', user.uid, 'detections', rec.id));
        }
        await batch.commit();
      }
      for (const rec of cloudRecords) {
        if (rec.photoUrl && rec.photoFileId) {
          void deleteDetectionCloudPhotoQuietly(rec.photoUrl, rec.photoFileId, user);
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, colPath);
    }
  }
  await clearAllGuestRecords();
  await clearDetectionLocalPhotos();
  await clearAnalysisCache();
}

export interface SyncGuestResult {
  migrated: number;
  failed: number;
  lastError: string | null;
}

export async function getPendingGuestRecordCount(): Promise<number> {
  const guests = await listGuestRecords();
  return guests.length;
}

let syncInFlight: { uid: string; promise: Promise<SyncGuestResult> } | null = null;

function isPermissionDeniedError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  if (code === 'permission-denied') return true;
  const msg = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return msg.includes('missing or insufficient permissions') || msg.includes('permission-denied');
}

function diagnoseDetectionForRules(
  payload: ReturnType<typeof deriveRecordSummary>,
  uid: string,
  docId: string,
): string {
  const idRe = /^[a-zA-Z0-9_\-]+$/;
  const validStatuses = new Set(['no_animal', 'identified', 'multiple_identified', 'uncertain', 'poor_quality']);
  const validCategories = new Set(['Mammals', 'Birds', 'Reptiles', 'Amphibians', 'Fish', 'Invertebrates', 'Unknown']);
  const cpLen = (s: string) => [...s].length;
  const nonEmpty = (v: unknown, max: number) => typeof v === 'string' && cpLen(v) >= 1 && cpLen(v) <= max;
  const nullableStr = (v: unknown, max: number) => v === null || (typeof v === 'string' && cpLen(v) <= max);
  if (!idRe.test(uid) || uid.length > 128) return 'badUid';
  if (!idRe.test(docId) || docId.length > 128) return 'badDocId';
  const keyCount = Object.keys(payload).length;
  if (keyCount < 12 || keyCount > 14) return `keys:${keyCount}`;
  if (payload.ownerId !== uid) return 'ownerMismatch';
  if (!validStatuses.has(payload.status)) return 'status';
  if (!nonEmpty(payload.summaryMessage, 240)) return 'summaryMsg';
  if (payload.source !== 'upload' && payload.source !== 'camera') return 'source';
  if (!Number.isInteger(payload.animalCount) || payload.animalCount < 0 || payload.animalCount > 15) return 'animalCount';
  if (!nonEmpty(payload.primaryName, 120)) return 'primaryName';
  if (!validCategories.has(payload.primaryCategory) && payload.primaryCategory !== 'None') return 'primaryCategory';
  if (!Number.isInteger(payload.primaryConfidence) || payload.primaryConfidence < 0 || payload.primaryConfidence > 100) return 'primaryConf';
  if (typeof payload.hasLocalPhoto !== 'boolean') return 'hasLocalPhoto';
  if (typeof payload.isSaved !== 'boolean') return 'isSaved';
  if (!Array.isArray(payload.animals) || payload.animals.length !== payload.animalCount) return 'animalsLen';
  if (typeof payload.userNotes !== 'string' || cpLen(payload.userNotes) > 500) return 'userNotes';
  if (payload.animals.length > 0) {
    const a = payload.animals[0];
    if (Object.keys(a).length !== 12) return `a.keys:${Object.keys(a).length}`;
    if (!nonEmpty(a.id, 128)) return 'a.id';
    if (!nonEmpty(a.commonName, 100)) return 'a.commonName';
    if (!nullableStr(a.scientificName, 120)) return 'a.sciName';
    if (!nullableStr(a.species, 120)) return 'a.species';
    if (!nullableStr(a.breedOrSubspecies, 120)) return 'a.breed';
    if (a.identificationStatus !== 'identified' && a.identificationStatus !== 'uncertain') return 'a.idStatus';
    if (!Number.isInteger(a.confidence) || a.confidence < 0 || a.confidence > 100) return 'a.conf';
    if (!nonEmpty(a.confidenceNote, 240)) return 'a.confNote';
    if (!validCategories.has(a.biologicalCategory)) return 'a.category';
    if (!Array.isArray(a.boundingBox) || a.boundingBox.length !== 4) return 'a.bbox';
    if (!a.physicalCharacteristics || Object.keys(a.physicalCharacteristics).length !== 5) return 'a.physKeys';
    const infoLen = a.additionalInfo ? Object.keys(a.additionalInfo).length : 0;
    if (infoLen < 5 || infoLen > 8) return `a.infoKeys:${infoLen}`;
  }
  return 'ok';
}

function buildSanitizedDetectionPayload(rec: DetectionRecord, uid: string) {
  const source: DetectionSource = rec.source === 'camera' ? 'camera' : 'upload';
  const cleanAnalysis = sanitizeAnalysisResponse({
    status: rec.status,
    summaryMessage: rec.summaryMessage,
    imageQualityNotes: null,
    animals: Array.isArray(rec.animals) ? rec.animals : [],
  });
  return deriveRecordSummary(
    cleanAnalysis,
    source,
    uid,
    Boolean(rec.hasLocalPhoto),
    Boolean(rec.isSaved),
    typeof rec.userNotes === 'string' ? rec.userNotes : '',
  );
}

async function moveLocalPhotoKey(fromId: string, toId: string): Promise<void> {
  if (fromId === toId) return;
  const existing = await getLocalPhoto(fromId);
  if (!existing) return;
  const saved = await saveLocalPhoto(toId, existing.imageDataUrl, existing.thumbnailDataUrl);
  if (saved) {
    await deleteLocalPhoto(fromId);
  }
}

async function runGuestSync(user: User): Promise<SyncGuestResult> {
  const guests = await listGuestRecords();
  if (guests.length === 0) {
    return { migrated: 0, failed: 0, lastError: null };
  }

  // Ensure the ID token includes the latest email_verified claim before writing
  try {
    const tokenResult = await user.getIdTokenResult();
    if (tokenResult.claims.email_verified !== true) {
      await user.getIdToken(true);
    }
  } catch {
    // Proceed; Firestore will reject if the token is invalid
  }

  // Force-verify against the server so a deleted/uncached profile doc is recreated
  await ensureUserProfile(user, true);

  // Fetch already-synced IDs once so we never invoke setDoc as an overwrite/update
  const existingIds = new Set<string>();
  try {
    const existingSnap = await getDocs(
      query(
        collection(db, 'users', user.uid, 'detections'),
        where('ownerId', '==', user.uid),
        limit(200),
      ),
    );
    for (const d of existingSnap.docs) {
      existingIds.add(d.id);
    }
  } catch {
    // If listing fails, proceed and let individual writes report exact errors
  }

  let migrated = 0;
  let failed = 0;
  let lastError: string | null = null;

  for (const rec of guests) {
    const candidateId = isValidDocumentId(rec.id) ? rec.id : generateSafeId('det');

    // Already present in Firestore — remove the stale local duplicate
    if (existingIds.has(candidateId)) {
      await deleteGuestRecord(rec.id);
      migrated += 1;
      continue;
    }

    const basePayload = buildSanitizedDetectionPayload(rec, user.uid);
    const payload = {
      ...basePayload,
      ownerId: user.uid,
      primaryName: clampString(
        rec.primaryName || basePayload.primaryName,
        SCHEMA_LIMITS.primaryNameMaxLength,
        basePayload.primaryName,
      ),
    };
    let targetId = candidateId;
    const localPhoto = await getLocalPhoto(rec.id);
    const localDataUrl = localPhoto?.imageDataUrl || localPhoto?.thumbnailDataUrl || null;
    const writePayload = async (docId: string) => {
      let photoUrl: string | null = null;
      let photoFileId: string | null = null;
      if (localDataUrl) {
        const uploadOutcome = await uploadDetectionPhoto(user, docId, localDataUrl);
        if (uploadOutcome.uploaded && uploadOutcome.photoUrl && uploadOutcome.photoFileId) {
          photoUrl = uploadOutcome.photoUrl;
          photoFileId = uploadOutcome.photoFileId;
        }
      }
      try {
        await setDoc(doc(db, 'users', user.uid, 'detections', docId), {
          ...payload,
          ...(photoUrl ? { photoUrl, photoFileId } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (photoUrl) await deleteDetectionCloudPhotoQuietly(photoUrl, photoFileId, user);
        throw err;
      }
    };

    let profileServer: string | null = null;
    try {
      try {
        await writePayload(targetId);
      } catch (firstErr) {
        if (!isPermissionDeniedError(firstErr)) {
          throw firstErr;
        }
        // Only recreate the parent profile if the server confirms it is missing,
        // then retry once with a fresh ID in case the original ID already existed remotely.
        ensuredProfileUids.delete(user.uid);
        try {
          const userRef = doc(db, 'users', user.uid);
          const serverSnap = await getDocFromServer(userRef);
          if (serverSnap.exists()) {
            profileServer = 'exists';
            ensuredProfileUids.add(user.uid);
          } else {
            const displayName = clampString(
              user.displayName || user.email?.split('@')[0] || 'Explorer',
              SCHEMA_LIMITS.displayNameMaxLength,
              'Explorer',
            );
            await setDoc(userRef, {
              ownerId: user.uid,
              displayName,
              ...sanitizePreferences(loadLocalPreferences()),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            profileServer = 'created';
            ensuredProfileUids.add(user.uid);
          }
        } catch (pErr) {
          profileServer = `err:${(pErr as { code?: string })?.code || 'fail'}`;
        }
        targetId = generateSafeId('det');
        await writePayload(targetId);
      }

      if (targetId !== rec.id) {
        await moveLocalPhotoKey(rec.id, targetId);
      }
      existingIds.add(targetId);
      await deleteGuestRecord(rec.id);
      migrated += 1;
    } catch (error) {
      failed += 1;
      const rawMsg = error instanceof Error ? error.message : String(error);
      let reason = rawMsg;
      if (isPermissionDeniedError(error)) {
        if (!profileServer) {
          try {
            const serverSnap = await getDocFromServer(doc(db, 'users', user.uid));
            profileServer = serverSnap.exists() ? 'exists' : 'missing';
          } catch (psErr) {
            profileServer = `err:${(psErr as { code?: string })?.code || 'fail'}`;
          }
        }
        let tokVerified = 'unknown';
        try {
          const tr = await user.getIdTokenResult();
          tokVerified = String(Boolean(tr.claims.email_verified));
        } catch {
          tokVerified = 'err';
        }
        const jsCheck = diagnoseDetectionForRules(payload, user.uid, targetId);
        reason = `Missing or insufficient permissions (profile=${profileServer}, verified=${tokVerified}, check=${jsCheck}, status=${payload.status}, count=${payload.animalCount}).`;
      }
      lastError = reason;
      console.error(`Could not sync local record ${targetId}:`, {
        error: rawMsg,
        reason,
        signedIn: Boolean(user.uid),
        emailVerified: user.emailVerified,
        status: payload.status,
        animalCount: payload.animalCount,
      });
    }
  }
  return { migrated, failed, lastError };
}

export async function syncGuestRecordsToCloud(user: User): Promise<SyncGuestResult> {
  if (!user.emailVerified) {
    return { migrated: 0, failed: 0, lastError: null };
  }
  if (syncInFlight && syncInFlight.uid === user.uid) {
    return syncInFlight.promise;
  }
  const promise = runGuestSync(user).finally(() => {
    if (syncInFlight?.promise === promise) {
      syncInFlight = null;
    }
  });
  syncInFlight = { uid: user.uid, promise };
  return promise;
}

export function getDefaultPreferences(): UserPreferences {
  return { ...DEFAULT_PREFERENCES };
}
