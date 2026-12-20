import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref as storageRef,
  uploadBytes,
} from 'firebase/storage';
import type {
  ConservationStatusCode,
  SightingModerationStatus,
  SightingReport,
} from '../types/faunexis';
import {
  isBootstrapAdminEmail,
  auth,
  db,
  FIREBASE_PROJECT_ID,
  FIREBASE_STORAGE_BUCKET,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
  storage,
} from './firebase';
import {
  deleteLocalPhoto,
  getAllLocalPhotosMap,
  getLocalPhoto,
  saveLocalPhoto,
} from './localStore';
import { ensureUserProfile } from './recordsService';
import {
  clampNullableString,
  clampString,
  generateSafeId,
  getTodayIsoDate,
  isImageKitSightingUrl,
  isSafeSightingPhotoUrl,
  isSensitiveConservationStatus,
  isValidIsoDate,
  isValidSightingPhotoFileId,
  normalizeConservationCode,
  obfuscateCoordinates,
  SCHEMA_LIMITS,
} from './schemaLimits';
import {
  base64DataUrlToBytes,
  buildSightingStoragePath,
  classifyStorageError,
  extractStoragePathFromDownloadUrl,
  getCachedBucketUnavailableError,
  markBucketUnavailable,
  runDedupedUploadWithRetry,
  type StorageUploadError,
  type StorageUploadOutcome,
} from './sightingPhotoUpload';

export type { StorageUploadError, StorageUploadOutcome } from './sightingPhotoUpload';

export const IMAGEKIT_KEYS_CONSOLE_URL = 'https://imagekit.io/dashboard/developer/api-keys';

export interface CloudStorageStatus {
  provider: 'imagekit' | 'firebase' | 'unconfigured';
  imagekitConfigured: boolean;
  imagekitConfigError: string | null;
  firebaseBucketReady: boolean;
  firebaseBucket: string;
  firebaseHttpStatus: number | null;
}

const MAX_SIGHTING_UPLOAD_BYTES = 1_500_000;
const STORAGE_INACTIVITY_TIMEOUT_MS = 35_000;
const BUCKET_PROBE_TIMEOUT_MS = 10_000;
const STORAGE_STATUS_CACHE_MS = 60_000;

let cachedStorageStatus: { fetchedAtMs: number; authed: boolean; status: CloudStorageStatus } | null = null;

export async function getCloudStorageStatus(forceRefresh = false): Promise<CloudStorageStatus | null> {
  if (typeof fetch !== 'function') return null;
  let authHeader: string | null = null;
  if (auth.currentUser) {
    try {
      const token = await auth.currentUser.getIdToken();
      if (token) authHeader = `Bearer ${token}`;
    } catch {
      authHeader = null;
    }
  }
  const authed = Boolean(authHeader);
  const now = Date.now();
  if (
    cachedStorageStatus &&
    !forceRefresh &&
    cachedStorageStatus.authed === authed &&
    now - cachedStorageStatus.fetchedAtMs < STORAGE_STATUS_CACHE_MS
  ) {
    return cachedStorageStatus.status;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUCKET_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/storage-status${forceRefresh ? '?refresh=1' : ''}`, {
      method: 'GET',
      cache: 'no-store',
      headers: authHeader ? { Authorization: authHeader } : undefined,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<CloudStorageStatus>;
    if (data.provider !== 'imagekit' && data.provider !== 'firebase' && data.provider !== 'unconfigured') {
      return null;
    }
    const status: CloudStorageStatus = {
      provider: data.provider,
      imagekitConfigured: Boolean(data.imagekitConfigured),
      imagekitConfigError: typeof data.imagekitConfigError === 'string' ? data.imagekitConfigError : null,
      firebaseBucketReady: Boolean(data.firebaseBucketReady),
      firebaseBucket: typeof data.firebaseBucket === 'string' ? data.firebaseBucket : FIREBASE_STORAGE_BUCKET,
      firebaseHttpStatus: typeof data.firebaseHttpStatus === 'number' ? data.firebaseHttpStatus : null,
    };
    cachedStorageStatus = { fetchedAtMs: now, authed, status };
    return status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

export function localPhotoKey(sightingId: string): string {
  return `sighting_${sightingId}`;
}

function mapDocToSighting(
  id: string,
  data: Record<string, unknown>,
  localPhotoUrl: string | null,
): SightingReport {
  const statusRaw = data.moderationStatus;
  const moderationStatus: SightingModerationStatus =
    statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
  const conservationStatus = normalizeConservationCode(data.conservationStatus);
  const rawPhotoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.trim() : '';
  const photoUrl = isSafeSightingPhotoUrl(rawPhotoUrl) ? rawPhotoUrl : null;
  const photoFileId = isValidSightingPhotoFileId(data.photoFileId) ? data.photoFileId : null;
  const hasLocalFlag = Boolean(localPhotoUrl || data.hasLocalPhoto);
  const photoIssue: SightingReport['photoIssue'] = photoUrl
    ? null
    : rawPhotoUrl
      ? 'invalid_url'
      : localPhotoUrl
        ? 'local_only'
        : data.hasLocalPhoto
          ? 'missing'
          : null;

  return {
    id,
    reporterId: String(data.reporterId ?? ''),
    reporterName: String(data.reporterName ?? 'Community Member'),
    animalName: String(data.animalName ?? 'Wildlife Sighting'),
    scientificName: typeof data.scientificName === 'string' ? data.scientificName : null,
    sightingDate: typeof data.sightingDate === 'string' ? data.sightingDate : getTodayIsoDate(),
    generalLocation: String(data.generalLocation ?? ''),
    description: typeof data.description === 'string' ? data.description : '',
    photoUrl,
    photoFileId,
    hasLocalPhoto: hasLocalFlag,
    conservationStatus,
    isSensitive: Boolean(data.isSensitive),
    locationObfuscated: Boolean(data.locationObfuscated),
    publicLat: typeof data.publicLat === 'number' ? data.publicLat : 0,
    publicLng: typeof data.publicLng === 'number' ? data.publicLng : 0,
    uncertaintyRadiusKm:
      typeof data.uncertaintyRadiusKm === 'number'
        ? data.uncertaintyRadiusKm
        : SCHEMA_LIMITS.standardUncertaintyKm,
    moderationStatus,
    moderationNote: typeof data.moderationNote === 'string' ? data.moderationNote : '',
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : null,
    reviewedAtMs: data.reviewedAt ? timestampToMs(data.reviewedAt) : null,
    createdAtMs: timestampToMs(data.createdAt),
    updatedAtMs: timestampToMs(data.updatedAt),
    localPhotoDataUrl: localPhotoUrl,
    photoIssue,
  };
}

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (isBootstrapAdminEmail(user.email)) {
    return true;
  }
  try {
    const tokenResult = await user.getIdTokenResult();
    if (tokenResult.claims.admin === true) {
      return true;
    }
  } catch {
    // Fall through to Firestore /admins check if token claims cannot be read
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

function encodeCanvasJpeg(
  img: HTMLImageElement,
  maxDim: number,
  quality: number,
): Promise<Blob | null> {
  const nw = img.naturalWidth || img.width || 1;
  const nh = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxDim / Math.max(nw, nh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(nw * scale));
  canvas.height = Math.max(1, Math.round(nh * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

export async function dataUrlToCompactJpegBlob(dataUrl: string): Promise<Blob> {
  const { mimeType, bytes } = base64DataUrlToBytes(dataUrl);
  const blob = new Blob([bytes], { type: mimeType });
  if (blob.size >= 100 && blob.size <= MAX_SIGHTING_UPLOAD_BYTES && mimeType === 'image/jpeg') {
    return blob;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode sighting photograph.'));
      el.src = objectUrl;
    });
    const steps: [number, number][] = [
      [1280, 0.84],
      [960, 0.78],
      [800, 0.7],
    ];
    for (const [maxDim, quality] of steps) {
      const encoded = await encodeCanvasJpeg(img, maxDim, quality);
      if (encoded && encoded.size >= 100 && encoded.size <= MAX_SIGHTING_UPLOAD_BYTES) {
        return encoded;
      }
    }
    throw new Error('Photograph is too large to upload. Choose a smaller image.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchBucketProbeStatus(bucket: string): Promise<{ status: number; body: string } | null> {
  if (!bucket || typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUCKET_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(
      `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket)}/o?maxResults=1`,
      { method: 'GET', signal: controller.signal },
    );
    const body = await res.text().catch(() => '');
    return { status: res.status, body };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Distinguishes a missing Firebase Storage bucket (HTTP 404) or an unlinked GCS bucket (HTTP 400)
 * from an active bucket with security rules (HTTP 403 on unauthenticated list) when the SDK reports
 * an ambiguous error. Note: HTTP 403 on unauthenticated list is expected with allow list: if false.
 */
async function probeBucketExists(
  bucket: string,
  storagePath: string,
  fallback: StorageUploadError,
): Promise<StorageUploadError> {
  const probe = await fetchBucketProbeStatus(bucket);
  if (!probe) return fallback;

  if (probe.status === 404) {
    let legacyHint = '';
    const legacyBucket = `${FIREBASE_PROJECT_ID}.appspot.com`;
    if (bucket !== legacyBucket) {
      const legacyProbe = await fetchBucketProbeStatus(legacyBucket);
      if (legacyProbe && legacyProbe.status !== 404) {
        legacyHint = ` Note: legacy bucket ${legacyBucket} responded with HTTP ${legacyProbe.status} — update storageBucket in firebase-applet-config.json if that is your active bucket.`;
      }
    }
    const base = classifyStorageError(
      {
        code: fallback.rawCode || 'storage/bucket-not-found',
        status: 404,
        serverResponse: probe.body || fallback.serverResponse,
      },
      { bucket, storagePath },
    );
    return legacyHint ? { ...base, message: `${base.message}${legacyHint}` } : base;
  }

  if (probe.status === 400 && probe.body.toLowerCase().includes('not been set up properly')) {
    return classifyStorageError(
      {
        code: 'storage/bucket-not-setup',
        status: 400,
        serverResponse: probe.body,
      },
      { bucket, storagePath },
    );
  }

  return fallback;
}

function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Uploads a compact sighting JPEG (<= 1.5 MB) using Firebase's single-request uploadBytes
 * and retrieves its permanent tokenized download URL, with hard timeouts on both calls so
 * a stalled upload or getDownloadURL call can never hang the UI indefinitely.
 */
async function uploadBlobWithTimeout(
  fileRef: ReturnType<typeof storageRef>,
  blob: Blob,
  metadata: {
    contentType: string;
    cacheControl: string;
    customMetadata: Record<string, string>;
  },
  onProgress?: (percent: number) => void,
): Promise<string> {
  onProgress?.(10);
  const snapshot = await withHardTimeout(
    uploadBytes(fileRef, blob, metadata),
    STORAGE_INACTIVITY_TIMEOUT_MS,
    'Storage upload',
  );
  onProgress?.(90);
  const url = await withHardTimeout(
    getDownloadURL(snapshot.ref),
    STORAGE_INACTIVITY_TIMEOUT_MS,
    'Fetching download URL',
  );
  onProgress?.(100);
  return url;
}

async function deleteStorageObjectQuietly(pathOrUrl: string | null | undefined): Promise<void> {
  if (!pathOrUrl) return;
  try {
    const path = pathOrUrl.startsWith('https://')
      ? extractStoragePathFromDownloadUrl(pathOrUrl)
      : pathOrUrl;
    if (!path) return;
    await deleteObject(storageRef(storage, path));
  } catch {
    // Ignore missing object / permission errors during cleanup
  }
}

async function deleteCloudPhotoQuietly(
  photoUrl: string | null | undefined,
  photoFileId: string | null | undefined,
  user?: User | null,
): Promise<void> {
  if (photoUrl && isImageKitSightingUrl(photoUrl)) {
    if (!photoFileId || !user || typeof fetch !== 'function') return;
    try {
      const token = await user.getIdToken();
      await fetch(`/api/sightings/photo?fileId=${encodeURIComponent(photoFileId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Ignore cleanup errors
    }
    return;
  }
  await deleteStorageObjectQuietly(photoUrl || photoFileId);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function uploadViaImageKit(params: {
  idToken: string;
  sightingId: string;
  blob: Blob;
  onProgress?: (percent: number) => void;
}): Promise<{ url: string; fileId: string; provider: 'imagekit' }> {
  const { idToken, sightingId, blob, onProgress } = params;
  onProgress?.(15);
  const imageBase64 = await blobToBase64(blob);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STORAGE_INACTIVITY_TIMEOUT_MS);
  try {
    const res = await fetch('/api/sightings/upload-photo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        sightingId,
        mimeType: blob.type || 'image/jpeg',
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
      const errCode = typeof body?.code === 'string' ? body.code : undefined;
      const errMsg = typeof body?.error === 'string' ? body.error : `ImageKit upload failed (HTTP ${res.status}).`;
      const upstreamStatus = typeof body?.httpStatus === 'number' ? body.httpStatus : res.status;
      if (errCode === 'STORAGE_NOT_CONFIGURED') {
        throw classifyStorageError(
          { code: 'STORAGE_NOT_CONFIGURED', status: upstreamStatus, message: errMsg },
          { bucket: 'imagekit', provider: 'imagekit' },
        );
      }
      if (errCode === 'UNAUTHENTICATED' || res.status === 401) {
        throw Object.assign(new Error(errMsg), { code: 'storage/unauthenticated', status: 401 });
      }
      if (errCode === 'UNAUTHORIZED') {
        throw {
          code: 'UNAUTHORIZED',
          retryable: false,
          setupRequired: true,
          setupTarget: 'imagekit',
          httpStatus: upstreamStatus,
          message: errMsg,
        } satisfies StorageUploadError;
      }
      if (errCode === 'QUOTA_EXCEEDED') {
        throw Object.assign(new Error(errMsg), { code: 'storage/quota-exceeded', status: 402 });
      }
      if (errCode === 'THROTTLED' || res.status === 429) {
        const retryHeader = res.headers.get('Retry-After');
        const parsedRetry = retryHeader ? Number(retryHeader) : NaN;
        const retryAfterSec = Number.isFinite(parsedRetry) && parsedRetry > 0 ? parsedRetry : undefined;
        throw Object.assign(new Error(errMsg), {
          code: 'throttled',
          status: 429,
          retryAfterSec,
          serverResponse: typeof body?.serverMessage === 'string' ? body.serverMessage : undefined,
        });
      }
      if (errCode === 'INVALID_IMAGE' || res.status === 400) {
        throw Object.assign(new Error(errMsg), { code: 'storage/invalid-argument', status: 400 });
      }
      throw Object.assign(new Error(errMsg), {
        code: errCode || 'storage/unknown',
        status: upstreamStatus,
        serverResponse: typeof body?.serverMessage === 'string' ? body.serverMessage : undefined,
      });
    }
    const url = typeof body?.url === 'string' ? body.url : '';
    const fileId = typeof body?.fileId === 'string' ? body.fileId : '';
    onProgress?.(100);
    return { url, fileId, provider: 'imagekit' };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('ImageKit upload timed out. Please retry.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadSightingPhoto(
  user: User,
  sightingId: string,
  dataUrl: string,
  options?: { onProgress?: (percent: number) => void; force?: boolean },
): Promise<StorageUploadOutcome> {
  if (!user.emailVerified) {
    return {
      uploaded: false,
      photoUrl: null,
      photoFileId: null,
      provider: null,
      error: classifyStorageError({ code: 'storage/unauthenticated', status: 401 }),
    };
  }

  let blob: Blob;
  try {
    blob = await dataUrlToCompactJpegBlob(dataUrl);
  } catch (err) {
    return {
      uploaded: false,
      photoUrl: null,
      photoFileId: null,
      provider: null,
      error: classifyStorageError(err),
    };
  }

  const storagePath = buildSightingStoragePath(user.uid, sightingId);
  const status = await getCloudStorageStatus(Boolean(options?.force));
  if (status?.provider === 'unconfigured') {
    const err = classifyStorageError(
      {
        code: 'STORAGE_NOT_CONFIGURED',
        status: status.firebaseHttpStatus ?? 404,
        message: status.imagekitConfigError || undefined,
      },
      { bucket: status.firebaseBucket || FIREBASE_STORAGE_BUCKET, storagePath },
    );
    markBucketUnavailable(err);
    console.warn('[FAUNEXIS Storage] Upload skipped (no cloud storage configured):', {
      sightingId,
      code: err.code,
      detail: err.detail ?? null,
    });
    return { uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: err };
  }

  // Never silently fall back to the dead Firebase Storage bucket when /api/storage-status
  // times out or fails transiently on mobile cellular networks — only use Firebase Storage
  // when the status endpoint explicitly reports provider === 'firebase'.
  const useImageKit = status?.provider !== 'firebase';
  if (!useImageKit && !FIREBASE_STORAGE_BUCKET) {
    return {
      uploaded: false,
      photoUrl: null,
      photoFileId: null,
      provider: null,
      error: classifyStorageError({ code: 'STORAGE_NOT_CONFIGURED', status: 404 }),
    };
  }

  return runDedupedUploadWithRetry({
    dedupeKey: storagePath,
    expectedOwnerUid: user.uid,
    expectedSightingId: sightingId,
    bucket: useImageKit ? 'imagekit' : FIREBASE_STORAGE_BUCKET,
    storagePath,
    maxRetries: 2,
    baseDelayMs: 800,
    force: Boolean(options?.force),
    performAttempt: async (attempt) => {
      let idToken: string;
      try {
        // Force-refresh ID token on explicit user retries or subsequent attempts so a stale
        // session or newly verified email claim does not reject an otherwise valid upload.
        idToken = await user.getIdToken(Boolean(options?.force) || attempt > 0);
      } catch (tokenErr) {
        const rawMsg = tokenErr instanceof Error ? tokenErr.message : String(tokenErr ?? '');
        throw Object.assign(new Error(`Could not refresh Firebase Auth token: ${rawMsg}`), {
          code: 'storage/unauthenticated',
          status: 401,
        });
      }

      if (useImageKit) {
        const res = await uploadViaImageKit({
          idToken,
          sightingId,
          blob,
          onProgress: options?.onProgress,
        });
        if (!isSafeSightingPhotoUrl(res.url, user.uid, sightingId)) {
          const preview = String(res.url).slice(0, 120);
          throw {
            code: 'UNKNOWN',
            retryable: false,
            setupRequired: false,
            message: `ImageKit returned an invalid download URL: ${preview}`,
          } satisfies StorageUploadError;
        }
        return res;
      }

      const fileRef = storageRef(storage, storagePath);
      const url = await uploadBlobWithTimeout(
        fileRef,
        blob,
        {
          contentType: 'image/jpeg',
          cacheControl: 'public, max-age=31536000',
          customMetadata: {
            sightingId,
            reporterId: user.uid,
          },
        },
        options?.onProgress,
      );
      if (!isSafeSightingPhotoUrl(url, user.uid, sightingId)) {
        const preview = String(url).slice(0, 120);
        throw {
          code: 'UNKNOWN',
          retryable: false,
          setupRequired: false,
          message: `Firebase Storage returned an invalid download URL: ${preview}`,
        } satisfies StorageUploadError;
      }
      return { url, fileId: storagePath, provider: 'firebase' as const };
    },
    resolveAmbiguousError: useImageKit
      ? undefined
      : (classified) => probeBucketExists(FIREBASE_STORAGE_BUCKET, storagePath, classified),
    onError: (rawErr, classified, attempt) => {
      const logPayload = {
        attempt: attempt + 1,
        provider: useImageKit ? 'imagekit' : 'firebase',
        sightingId,
        bucket: useImageKit ? 'imagekit' : FIREBASE_STORAGE_BUCKET,
        storagePath: storagePath.replace(/^sightings\/[^/]+\//, 'sightings/<uid>/'),
        code: classified.code,
        rawCode: classified.rawCode ?? null,
        httpStatus: classified.httpStatus ?? null,
        detail: classified.detail ?? null,
        message: classified.message,
        serverResponse: classified.serverResponse ?? null,
        rawError: rawErr instanceof Error ? rawErr.message : String(rawErr ?? ''),
      };
      if (classified.setupRequired || classified.code === 'OFFLINE') {
        console.warn('[FAUNEXIS Storage] Upload requires configuration or connectivity:', logPayload);
      } else {
        console.error('[FAUNEXIS Storage] Upload failed:', logPayload);
      }
    },
  });
}

export interface CreateSightingInput {
  animalName: string;
  scientificName: string | null;
  sightingDate: string;
  generalLocation: string;
  description: string;
  conservationStatus: ConservationStatusCode;
  isSensitive: boolean;
  lat: number;
  lng: number;
}

export async function createSightingReport(params: {
  user: User;
  input: CreateSightingInput;
  imageDataUrl?: string | null;
  thumbnailDataUrl?: string | null;
  submissionId?: string | null;
  onUploadProgress?: (percent: number) => void;
}): Promise<{
  report: SightingReport;
  photoUploadedToCloud: boolean;
  photoUploadError: StorageUploadError | null;
}> {
  const { user, input, imageDataUrl, thumbnailDataUrl, submissionId, onUploadProgress } = params;
  if (!user.emailVerified) {
    throw new Error('Please sign in with a verified Google account to submit a wildlife sighting.');
  }

  const animalName = clampString(input.animalName, SCHEMA_LIMITS.sightingAnimalNameMaxLength);
  if (!animalName) {
    throw new Error('Enter the name of the animal you observed.');
  }
  const generalLocation = clampString(
    input.generalLocation,
    SCHEMA_LIMITS.sightingLocationMaxLength,
  );
  if (!generalLocation) {
    throw new Error('Enter a general location (such as a park, district, or region).');
  }
  const sightingDate = isValidIsoDate(input.sightingDate) ? input.sightingDate : getTodayIsoDate();
  const conservationStatus = normalizeConservationCode(input.conservationStatus);
  const isSensitive = Boolean(input.isSensitive) || isSensitiveConservationStatus(conservationStatus);
  const scientificName = clampNullableString(
    input.scientificName,
    SCHEMA_LIMITS.scientificNameMaxLength,
  );
  const description = (input.description || '').trim().slice(0, SCHEMA_LIMITS.sightingDescriptionMaxLength);
  const reporterName = clampString(
    user.displayName || user.email?.split('@')[0] || 'Community Member',
    SCHEMA_LIMITS.displayNameMaxLength,
    'Community Member',
  );

  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) {
    throw new Error('Select an approximate location on the map before submitting.');
  }

  await ensureUserProfile(user);

  const coords = obfuscateCoordinates(input.lat, input.lng, isSensitive);
  const validSubmissionId =
    typeof submissionId === 'string' && /^sgt_[a-zA-Z0-9_\-]{4,120}$/.test(submissionId)
      ? submissionId
      : null;
  const id = validSubmissionId ?? generateSafeId('sgt');

  let hasLocalPhoto = false;
  if (imageDataUrl) {
    hasLocalPhoto = await saveLocalPhoto(
      localPhotoKey(id),
      imageDataUrl,
      thumbnailDataUrl || imageDataUrl,
    );
  }

  let photoUrl: string | null = null;
  let photoFileId: string | null = null;
  let photoUploadedToCloud = false;
  let photoUploadError: StorageUploadError | null = null;
  if (imageDataUrl) {
    const outcome = await uploadSightingPhoto(user, id, imageDataUrl, {
      onProgress: onUploadProgress,
      force: true,
    });
    photoUrl = outcome.uploaded ? outcome.photoUrl : null;
    photoFileId = outcome.uploaded ? outcome.photoFileId : null;
    photoUploadedToCloud = outcome.uploaded;
    photoUploadError = outcome.error;
  }

  const nowMs = Date.now();
  const docPath = `sightings/${id}`;
  const docPayload: Record<string, unknown> = {
    reporterId: user.uid,
    reporterName,
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    photoUrl,
    photoFileId,
    hasLocalPhoto,
    conservationStatus,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    moderationStatus: 'pending' as SightingModerationStatus,
    moderationNote: '',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'sightings', id), docPayload);
  } catch (error) {
    if (hasLocalPhoto) await deleteLocalPhoto(localPhotoKey(id));
    if (photoUploadedToCloud && photoUrl) {
      await deleteCloudPhotoQuietly(photoUrl, photoFileId, user);
    }
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }

  if (isSensitive) {
    try {
      await setDoc(doc(db, 'sightings', id, 'private', 'location'), {
        reporterId: user.uid,
        exactLat: Number(input.lat.toFixed(5)),
        exactLng: Number(input.lng.toFixed(5)),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Could not save private exact coordinates:', err);
    }
  }

  const report: SightingReport = {
    id,
    reporterId: user.uid,
    reporterName,
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    photoUrl,
    photoFileId,
    hasLocalPhoto,
    conservationStatus,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    moderationStatus: 'pending',
    moderationNote: '',
    reviewedBy: null,
    reviewedAtMs: null,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    localPhotoDataUrl: imageDataUrl || thumbnailDataUrl || null,
    photoIssue: photoUrl ? null : imageDataUrl ? 'local_only' : null,
  };

  return { report, photoUploadedToCloud, photoUploadError };
}

export interface AttachPhotoResult {
  updated: SightingReport | null;
  uploaded: boolean;
  requeuedForReview: boolean;
  error: StorageUploadError | null;
}

export async function attachSightingPhoto(params: {
  user: User;
  sighting: SightingReport;
  imageDataUrl: string;
  thumbnailDataUrl?: string | null;
  isAdmin: boolean;
  onProgress?: (percent: number) => void;
  force?: boolean;
}): Promise<AttachPhotoResult> {
  const { user, sighting, imageDataUrl, thumbnailDataUrl, isAdmin, onProgress, force = true } = params;
  if (!user.emailVerified) {
    return {
      updated: null,
      uploaded: false,
      requeuedForReview: false,
      error: classifyStorageError({ code: 'storage/unauthenticated', status: 401 }),
    };
  }

  const isOwner = sighting.reporterId === user.uid;
  const canEditPending = isOwner && sighting.moderationStatus === 'pending';
  const canRepairApproved = isOwner && sighting.moderationStatus === 'approved' && !sighting.photoUrl;
  if (!canEditPending && !canRepairApproved && !isAdmin) {
    return {
      updated: null,
      uploaded: false,
      requeuedForReview: false,
      error: {
        code: 'UNAUTHORIZED',
        retryable: false,
        setupRequired: false,
        message: 'Only pending sightings or approved sightings missing a photograph can be updated.',
      },
    };
  }

  // Always preserve the photo locally first so it is never silently discarded on failure
  const savedLocal = await saveLocalPhoto(
    localPhotoKey(sighting.id),
    imageDataUrl,
    thumbnailDataUrl || imageDataUrl,
  );
  const localReport: SightingReport = {
    ...sighting,
    hasLocalPhoto: savedLocal || sighting.hasLocalPhoto,
    localPhotoDataUrl: imageDataUrl,
  };

  const outcome = await uploadSightingPhoto(user, sighting.id, imageDataUrl, {
    onProgress,
    force,
  });
  if (!outcome.uploaded || !outcome.photoUrl) {
    return {
      updated: localReport,
      uploaded: false,
      requeuedForReview: false,
      error: outcome.error,
    };
  }

  const docPath = `sightings/${sighting.id}`;
  const nowMs = Date.now();
  const requeuedForReview = !canEditPending && !isAdmin && canRepairApproved;
  const previousPhotoUrl = sighting.photoUrl;
  const previousPhotoFileId = sighting.photoFileId ?? null;
  const nextPhotoFileId = outcome.photoFileId ?? null;

  try {
    if (canEditPending) {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: outcome.photoUrl,
        photoFileId: nextPhotoFileId,
        hasLocalPhoto: savedLocal || sighting.hasLocalPhoto,
        updatedAt: serverTimestamp(),
      });
    } else if (isAdmin) {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: outcome.photoUrl,
        photoFileId: nextPhotoFileId,
        hasLocalPhoto: savedLocal || sighting.hasLocalPhoto,
        moderationStatus: sighting.moderationStatus,
        moderationNote: sighting.moderationNote,
        reviewedBy: user.uid,
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: outcome.photoUrl,
        photoFileId: nextPhotoFileId,
        hasLocalPhoto: savedLocal || sighting.hasLocalPhoto,
        moderationStatus: 'pending',
        reviewedBy: null,
        reviewedAt: null,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    if (outcome.photoUrl !== previousPhotoUrl) {
      await deleteCloudPhotoQuietly(outcome.photoUrl, nextPhotoFileId, user);
    }
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  // Clean up replaced cloud photo only after Firestore confirms the new URL
  if (
    previousPhotoUrl &&
    previousPhotoUrl !== outcome.photoUrl &&
    (previousPhotoFileId !== nextPhotoFileId || isImageKitSightingUrl(previousPhotoUrl))
  ) {
    await deleteCloudPhotoQuietly(previousPhotoUrl, previousPhotoFileId, user);
  }

  return {
    updated: {
      ...localReport,
      photoUrl: outcome.photoUrl,
      photoFileId: nextPhotoFileId,
      photoIssue: null,
      moderationStatus: requeuedForReview ? 'pending' : sighting.moderationStatus,
      reviewedBy: requeuedForReview ? null : isAdmin ? user.uid : sighting.reviewedBy,
      reviewedAtMs: requeuedForReview ? null : isAdmin ? nowMs : sighting.reviewedAtMs,
      updatedAtMs: nowMs,
    },
    uploaded: true,
    requeuedForReview,
    error: null,
  };
}

export interface FindCloudPhotoResult {
  updated: SightingReport | null;
  linked: boolean;
  requeuedForReview: boolean;
  error: StorageUploadError | null;
}

/**
 * Checks ImageKit cloud storage for an already-uploaded photograph belonging to this
 * sighting (for example, if a mobile upload reached ImageKit right before a dropped
 * Firestore write) and links its permanent URL and fileId back into Firestore.
 */
export async function findAndLinkExistingCloudPhoto(params: {
  user: User;
  sighting: SightingReport;
  isAdmin: boolean;
}): Promise<FindCloudPhotoResult> {
  const { user, sighting, isAdmin } = params;
  if (!user.emailVerified) {
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: classifyStorageError({ code: 'storage/unauthenticated', status: 401 }),
    };
  }

  const isOwner = sighting.reporterId === user.uid;
  const canEditPending = isOwner && sighting.moderationStatus === 'pending';
  const canRepairApproved = isOwner && sighting.moderationStatus === 'approved' && !sighting.photoUrl;
  if (!canEditPending && !canRepairApproved && !isAdmin) {
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: {
        code: 'UNAUTHORIZED',
        retryable: false,
        setupRequired: false,
        message: 'Only pending sightings or approved sightings missing a photograph can be linked.',
      },
    };
  }

  let idToken: string;
  try {
    idToken = await user.getIdToken(true);
  } catch (tokenErr) {
    const rawMsg = tokenErr instanceof Error ? tokenErr.message : String(tokenErr ?? '');
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: classifyStorageError(
        Object.assign(new Error(`Could not refresh Firebase Auth token: ${rawMsg}`), {
          code: 'storage/unauthenticated',
          status: 401,
        }),
        { bucket: 'imagekit', provider: 'imagekit' },
      ),
    };
  }

  const queryParams = new URLSearchParams({ sightingId: sighting.id });
  if (isAdmin && !isOwner) {
    queryParams.set('ownerUid', sighting.reporterId);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUCKET_PROBE_TIMEOUT_MS);
  type CloudPhotoLookupBody = {
    found?: unknown;
    url?: unknown;
    fileId?: unknown;
    error?: unknown;
    code?: unknown;
  };
  let res: Response;
  let body: CloudPhotoLookupBody | null = null;
  try {
    res = await fetch(`/api/sightings/cloud-photo?${queryParams.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
      cache: 'no-store',
      signal: controller.signal,
    });
    const parsed: unknown = await res.json().catch(() => null);
    body = parsed && typeof parsed === 'object' ? (parsed as CloudPhotoLookupBody) : null;
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: classifyStorageError(
        isAbort ? new Error('Cloud photo check timed out. Please retry.') : err,
        { bucket: 'imagekit', provider: 'imagekit' },
      ),
    };
  } finally {
    clearTimeout(timer);
  }

  const lookup = body as CloudPhotoLookupBody | null;
  if (!res.ok) {
    const errMsg =
      typeof lookup?.error === 'string'
        ? lookup.error
        : `Could not check ImageKit cloud storage (HTTP ${res.status}).`;
    const errCode = typeof lookup?.code === 'string' ? lookup.code : undefined;
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: classifyStorageError(
        Object.assign(new Error(errMsg), { code: errCode, status: res.status }),
        { bucket: 'imagekit', provider: 'imagekit' },
      ),
    };
  }

  if (!lookup?.found) {
    return { updated: null, linked: false, requeuedForReview: false, error: null };
  }

  const foundUrl = typeof lookup.url === 'string' ? lookup.url.trim() : '';
  const foundFileId = typeof lookup.fileId === 'string' ? lookup.fileId.trim() : '';
  if (!isSafeSightingPhotoUrl(foundUrl, sighting.reporterId, sighting.id) || !isValidSightingPhotoFileId(foundFileId)) {
    return {
      updated: null,
      linked: false,
      requeuedForReview: false,
      error: {
        code: 'UNKNOWN',
        retryable: false,
        setupRequired: false,
        message: 'ImageKit returned an invalid photograph reference for this sighting.',
      },
    };
  }

  const docPath = `sightings/${sighting.id}`;
  const nowMs = Date.now();
  const requeuedForReview = !canEditPending && !isAdmin && canRepairApproved;
  try {
    if (canEditPending) {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: foundUrl,
        photoFileId: foundFileId,
        updatedAt: serverTimestamp(),
      });
    } else if (isAdmin) {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: foundUrl,
        photoFileId: foundFileId,
        moderationStatus: sighting.moderationStatus,
        moderationNote: sighting.moderationNote,
        reviewedBy: user.uid,
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'sightings', sighting.id), {
        photoUrl: foundUrl,
        photoFileId: foundFileId,
        moderationStatus: 'pending',
        reviewedBy: null,
        reviewedAt: null,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  return {
    updated: {
      ...sighting,
      photoUrl: foundUrl,
      photoFileId: foundFileId,
      photoIssue: null,
      moderationStatus: requeuedForReview ? 'pending' : sighting.moderationStatus,
      reviewedBy: requeuedForReview ? null : isAdmin ? user.uid : sighting.reviewedBy,
      reviewedAtMs: requeuedForReview ? null : isAdmin ? nowMs : sighting.reviewedAtMs,
      updatedAtMs: nowMs,
    },
    linked: true,
    requeuedForReview,
    error: null,
  };
}

export async function retrySightingPhotoUpload(params: {
  user: User;
  sighting: SightingReport;
  isAdmin: boolean;
  onProgress?: (percent: number) => void;
}): Promise<AttachPhotoResult> {
  const { user, sighting, isAdmin, onProgress } = params;
  const local = await getLocalPhoto(localPhotoKey(sighting.id));
  const sourceDataUrl =
    local?.imageDataUrl || local?.thumbnailDataUrl || sighting.localPhotoDataUrl || null;
  if (!sourceDataUrl) {
    const cloudRes = await findAndLinkExistingCloudPhoto({ user, sighting, isAdmin });
    if (cloudRes.linked && cloudRes.updated) {
      return {
        updated: cloudRes.updated,
        uploaded: true,
        requeuedForReview: cloudRes.requeuedForReview,
        error: null,
      };
    }
    if (cloudRes.error) {
      return {
        updated: null,
        uploaded: false,
        requeuedForReview: false,
        error: cloudRes.error,
      };
    }
    return {
      updated: null,
      uploaded: false,
      requeuedForReview: false,
      error: {
        code: 'INVALID_IMAGE',
        retryable: false,
        setupRequired: false,
        message:
          'No copy of this photograph was found in ImageKit or on this device. Use "Re-upload photo" to attach it again.',
      },
    };
  }
  return attachSightingPhoto({
    user,
    sighting,
    imageDataUrl: sourceDataUrl,
    thumbnailDataUrl: local?.thumbnailDataUrl || sourceDataUrl,
    isAdmin,
    onProgress,
    force: true,
  });
}

/**
 * Automatically uploads pending sighting photographs that are still cached locally
 * on this device. Never reverts already-approved sightings without an explicit user click,
 * and stops immediately if Firebase Storage is unavailable or unauthorized.
 */
export async function recoverLocalSightingPhotos(params: {
  user: User;
  sightings: SightingReport[];
  allowApproved?: boolean;
  isAdmin?: boolean;
  force?: boolean;
}): Promise<{ recovered: SightingReport[]; lastError: StorageUploadError | null }> {
  const { user, sightings, allowApproved = false, isAdmin = false, force = false } = params;
  if (!user.emailVerified || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return { recovered: [], lastError: null };
  }
  if (!force) {
    const cachedUnavailable = getCachedBucketUnavailableError();
    if (cachedUnavailable) {
      return { recovered: [], lastError: cachedUnavailable };
    }
  }

  const candidates = sightings.filter(
    (s) =>
      !s.photoUrl &&
      Boolean(s.localPhotoDataUrl) &&
      (s.moderationStatus === 'pending' || (allowApproved && s.moderationStatus === 'approved')) &&
      s.reporterId === user.uid,
  );
  if (candidates.length === 0) {
    return { recovered: [], lastError: null };
  }

  const status = await getCloudStorageStatus(force);
  if (status?.provider === 'unconfigured') {
    const err = classifyStorageError(
      {
        code: 'STORAGE_NOT_CONFIGURED',
        status: status.firebaseHttpStatus ?? 404,
        message: status.imagekitConfigError || undefined,
      },
      { bucket: status.firebaseBucket || FIREBASE_STORAGE_BUCKET },
    );
    markBucketUnavailable(err);
    return { recovered: [], lastError: err };
  }

  const recovered: SightingReport[] = [];
  let lastError: StorageUploadError | null = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (i > 0 && getCachedBucketUnavailableError()) break;
    const local = await getLocalPhoto(localPhotoKey(item.id));
    const sourceDataUrl = local?.imageDataUrl || local?.thumbnailDataUrl || item.localPhotoDataUrl || null;
    if (!sourceDataUrl) continue;
    try {
      const res = await attachSightingPhoto({
        user,
        sighting: item,
        imageDataUrl: sourceDataUrl,
        thumbnailDataUrl: local?.thumbnailDataUrl || sourceDataUrl,
        isAdmin,
        force: force && i === 0,
      });
      if (res.uploaded && res.updated) {
        recovered.push(res.updated);
      } else if (res.error) {
        lastError = res.error;
        if (res.error.setupRequired) break;
      }
    } catch {
      break;
    }
  }

  return { recovered, lastError };
}

function normalizeKeyPart(val: string | null | undefined): string {
  return (val ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function getSightingDuplicateKey(item: {
  reporterId: string;
  animalName: string;
  scientificName?: string | null;
  sightingDate: string;
  generalLocation: string;
  description?: string;
  publicLat: number;
  publicLng: number;
  locationObfuscated?: boolean;
}): string {
  return [
    item.reporterId,
    normalizeKeyPart(item.animalName),
    normalizeKeyPart(item.scientificName),
    item.sightingDate,
    normalizeKeyPart(item.generalLocation),
    normalizeKeyPart(item.description),
    item.publicLat.toFixed(3),
    item.publicLng.toFixed(3),
    item.locationObfuscated ? '1' : '0',
  ].join('|');
}

function pickPreferredSighting(a: SightingReport, b: SightingReport): SightingReport {
  const aHasPhoto = Boolean(a.photoUrl);
  const bHasPhoto = Boolean(b.photoUrl);
  if (aHasPhoto !== bHasPhoto) return aHasPhoto ? a : b;
  const aHasLocal = Boolean(a.localPhotoDataUrl);
  const bHasLocal = Boolean(b.localPhotoDataUrl);
  if (aHasLocal !== bHasLocal) return aHasLocal ? a : b;
  if (a.updatedAtMs !== b.updatedAtMs) return a.updatedAtMs > b.updatedAtMs ? a : b;
  return a.createdAtMs >= b.createdAtMs ? a : b;
}

export function dedupeSightingsById(items: SightingReport[]): SightingReport[] {
  const byId = new Map<string, SightingReport>();
  for (const item of items) {
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
    } else {
      byId.set(item.id, pickPreferredSighting(existing, item));
    }
  }
  return Array.from(byId.values());
}

/**
 * Collapses exact duplicate approved sightings submitted by the same reporter
 * (e.g., from a double-click before idempotent submission guards were added),
 * while preserving the entry with a cloud photograph and latest update time.
 */
export function dedupeApprovedSightings(items: SightingReport[]): SightingReport[] {
  const byId = dedupeSightingsById(items);
  const byContent = new Map<string, SightingReport>();
  for (const item of byId) {
    const key = getSightingDuplicateKey(item);
    const existing = byContent.get(key);
    if (!existing) {
      byContent.set(key, item);
    } else {
      byContent.set(key, pickPreferredSighting(existing, item));
    }
  }
  return Array.from(byContent.values());
}

function sortSightingsNewest(items: SightingReport[]): SightingReport[] {
  return items.sort((a, b) => {
    const dateDiff = b.sightingDate.localeCompare(a.sightingDate);
    if (dateDiff !== 0) return dateDiff;
    return b.createdAtMs - a.createdAtMs;
  });
}

async function getDocsPreferServer(q: ReturnType<typeof query>) {
  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (isOffline) {
    return getDocs(q);
  }
  try {
    return await getDocsFromServer(q);
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      return getDocs(q);
    }
    throw err;
  }
}

export async function listApprovedSightings(currentUserUid?: string | null): Promise<SightingReport[]> {
  const photosMap = currentUserUid ? await getAllLocalPhotosMap() : new Map();
  try {
    const q = query(
      collection(db, 'sightings'),
      where('moderationStatus', '==', 'approved'),
      limit(100),
    );
    const snap = await getDocsPreferServer(q);
    const items = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      // Only attach local device cache when viewing your own sighting so other accounts
      // never see a false-positive preview of an un-uploaded local photograph.
      const isOwn = Boolean(currentUserUid && String(data.reporterId ?? '') === currentUserUid);
      const local = isOwn ? photosMap.get(localPhotoKey(d.id)) : undefined;
      return mapDocToSighting(
        d.id,
        data,
        local?.imageDataUrl || local?.thumbnailDataUrl || null,
      );
    });
    return sortSightingsNewest(dedupeSightingsById(items));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function listMySightings(user: User): Promise<SightingReport[]> {
  if (!user.emailVerified) return [];
  const photosMap = await getAllLocalPhotosMap();
  try {
    const q = query(
      collection(db, 'sightings'),
      where('reporterId', '==', user.uid),
      limit(100),
    );
    const snap = await getDocsPreferServer(q);
    const items = snap.docs.map((d) => {
      const local = photosMap.get(localPhotoKey(d.id));
      return mapDocToSighting(
        d.id,
        d.data() as Record<string, unknown>,
        local?.imageDataUrl || local?.thumbnailDataUrl || null,
      );
    });
    return dedupeSightingsById(items).sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function listAllSightingsForAdmin(currentUserUid?: string | null): Promise<SightingReport[]> {
  const photosMap = currentUserUid ? await getAllLocalPhotosMap() : new Map();
  try {
    const q = query(collection(db, 'sightings'), limit(100));
    const snap = await getDocsPreferServer(q);
    const items = snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const isOwn = Boolean(currentUserUid && String(data.reporterId ?? '') === currentUserUid);
      const local = isOwn ? photosMap.get(localPhotoKey(d.id)) : undefined;
      return mapDocToSighting(
        d.id,
        data,
        local?.imageDataUrl || local?.thumbnailDataUrl || null,
      );
    });
    const order: Record<SightingModerationStatus, number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
    };
    return dedupeSightingsById(items).sort((a, b) => {
      const diff = order[a.moderationStatus] - order[b.moderationStatus];
      if (diff !== 0) return diff;
      return b.createdAtMs - a.createdAtMs;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function updatePendingSighting(
  existing: SightingReport,
  updates: {
    animalName: string;
    scientificName: string | null;
    sightingDate: string;
    generalLocation: string;
    description: string;
    isSensitive: boolean;
  },
  photoOptions?: {
    user: User;
    imageDataUrl: string;
    thumbnailDataUrl?: string | null;
    onUploadProgress?: (percent: number) => void;
  },
): Promise<{ report: SightingReport; photoUploadError: StorageUploadError | null }> {
  if (existing.moderationStatus !== 'pending') {
    throw new Error('Only pending sighting reports can be edited.');
  }
  const animalName = clampString(
    updates.animalName,
    SCHEMA_LIMITS.sightingAnimalNameMaxLength,
    existing.animalName,
  );
  const scientificName = clampNullableString(
    updates.scientificName,
    SCHEMA_LIMITS.scientificNameMaxLength,
  );
  const sightingDate = isValidIsoDate(updates.sightingDate)
    ? updates.sightingDate
    : existing.sightingDate;
  const generalLocation = clampString(
    updates.generalLocation,
    SCHEMA_LIMITS.sightingLocationMaxLength,
    existing.generalLocation,
  );
  const description = updates.description
    .trim()
    .slice(0, SCHEMA_LIMITS.sightingDescriptionMaxLength);
  const isSensitive =
    updates.isSensitive || isSensitiveConservationStatus(existing.conservationStatus);

  const coords =
    isSensitive && !existing.locationObfuscated
      ? obfuscateCoordinates(existing.publicLat, existing.publicLng, true)
      : {
          publicLat: existing.publicLat,
          publicLng: existing.publicLng,
          uncertaintyRadiusKm: isSensitive
            ? Math.max(existing.uncertaintyRadiusKm, SCHEMA_LIMITS.sensitiveUncertaintyKm)
            : existing.uncertaintyRadiusKm,
          locationObfuscated: isSensitive ? true : existing.locationObfuscated,
        };

  let nextPhotoUrl = existing.photoUrl;
  let nextPhotoFileId = existing.photoFileId ?? null;
  let nextHasLocalPhoto = existing.hasLocalPhoto;
  let nextLocalDataUrl = existing.localPhotoDataUrl ?? null;
  let photoUploadError: StorageUploadError | null = null;
  let uploadedNewPhoto = false;

  if (photoOptions) {
    const saved = await saveLocalPhoto(
      localPhotoKey(existing.id),
      photoOptions.imageDataUrl,
      photoOptions.thumbnailDataUrl || photoOptions.imageDataUrl,
    );
    nextHasLocalPhoto = saved || nextHasLocalPhoto;
    nextLocalDataUrl = photoOptions.imageDataUrl;
    const outcome = await uploadSightingPhoto(
      photoOptions.user,
      existing.id,
      photoOptions.imageDataUrl,
      { onProgress: photoOptions.onUploadProgress, force: true },
    );
    if (outcome.uploaded && outcome.photoUrl) {
      nextPhotoUrl = outcome.photoUrl;
      nextPhotoFileId = outcome.photoFileId ?? null;
      uploadedNewPhoto = true;
    } else {
      photoUploadError = outcome.error;
    }
  }

  const docPath = `sightings/${existing.id}`;
  const patch: Record<string, unknown> = {
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    updatedAt: serverTimestamp(),
  };
  if (nextPhotoUrl !== existing.photoUrl) {
    patch.photoUrl = nextPhotoUrl;
    patch.photoFileId = nextPhotoFileId;
  }
  if (nextHasLocalPhoto !== existing.hasLocalPhoto) {
    patch.hasLocalPhoto = nextHasLocalPhoto;
  }

  try {
    await updateDoc(doc(db, 'sightings', existing.id), patch);
  } catch (error) {
    if (uploadedNewPhoto && nextPhotoUrl && nextPhotoUrl !== existing.photoUrl) {
      await deleteCloudPhotoQuietly(nextPhotoUrl, nextPhotoFileId, photoOptions?.user);
    }
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  if (uploadedNewPhoto && existing.photoUrl && existing.photoUrl !== nextPhotoUrl) {
    await deleteCloudPhotoQuietly(existing.photoUrl, existing.photoFileId ?? null, photoOptions?.user);
  }

  return {
    report: {
      ...existing,
      animalName,
      scientificName,
      sightingDate,
      generalLocation,
      description,
      photoUrl: nextPhotoUrl,
      photoFileId: nextPhotoFileId,
      photoIssue: nextPhotoUrl ? null : nextLocalDataUrl ? 'local_only' : existing.photoIssue ?? null,
      hasLocalPhoto: nextHasLocalPhoto,
      localPhotoDataUrl: nextLocalDataUrl,
      isSensitive,
      locationObfuscated: coords.locationObfuscated,
      publicLat: coords.publicLat,
      publicLng: coords.publicLng,
      uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
      updatedAtMs: Date.now(),
    },
    photoUploadError,
  };
}

export async function moderateSighting(params: {
  adminUser: User;
  existing: SightingReport;
  decision: SightingModerationStatus;
  note: string;
  forceSensitive?: boolean;
}): Promise<SightingReport> {
  const { adminUser, existing, decision, note, forceSensitive } = params;
  const cleanNote = note.trim().slice(0, SCHEMA_LIMITS.sightingModerationNoteMaxLength);
  const nextSensitive =
    Boolean(forceSensitive) ||
    existing.isSensitive ||
    isSensitiveConservationStatus(existing.conservationStatus);

  const coords =
    nextSensitive && !existing.locationObfuscated
      ? obfuscateCoordinates(existing.publicLat, existing.publicLng, true)
      : {
          publicLat: existing.publicLat,
          publicLng: existing.publicLng,
          uncertaintyRadiusKm: nextSensitive
            ? Math.max(existing.uncertaintyRadiusKm, SCHEMA_LIMITS.sensitiveUncertaintyKm)
            : existing.uncertaintyRadiusKm,
          locationObfuscated: nextSensitive ? true : existing.locationObfuscated,
        };

  const nowMs = Date.now();
  const docPath = `sightings/${existing.id}`;
  try {
    await updateDoc(doc(db, 'sightings', existing.id), {
      moderationStatus: decision,
      moderationNote: cleanNote,
      reviewedBy: adminUser.uid,
      reviewedAt: serverTimestamp(),
      isSensitive: nextSensitive,
      locationObfuscated: coords.locationObfuscated,
      publicLat: coords.publicLat,
      publicLng: coords.publicLng,
      uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  return {
    ...existing,
    moderationStatus: decision,
    moderationNote: cleanNote,
    reviewedBy: adminUser.uid,
    reviewedAtMs: nowMs,
    isSensitive: nextSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    updatedAtMs: nowMs,
  };
}

export async function deleteSightingReport(sighting: SightingReport, user?: User | null): Promise<void> {
  const docPath = `sightings/${sighting.id}`;
  try {
    await deleteDoc(doc(db, 'sightings', sighting.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
  await deleteLocalPhoto(localPhotoKey(sighting.id));
  try {
    await deleteDoc(doc(db, 'sightings', sighting.id, 'private', 'location'));
  } catch {
    // May not exist
  }
  if (sighting.photoUrl) {
    if (isImageKitSightingUrl(sighting.photoUrl)) {
      await deleteCloudPhotoQuietly(sighting.photoUrl, sighting.photoFileId ?? null, user);
    } else {
      const paths = new Set<string>();
      const extracted = extractStoragePathFromDownloadUrl(sighting.photoUrl);
      if (extracted) {
        paths.add(extracted);
      } else if (sighting.reporterId) {
        paths.add(buildSightingStoragePath(sighting.reporterId, sighting.id));
      }
      paths.add(`sightings/${sighting.id}.jpg`);
      await Promise.all([...paths].map((p) => deleteStorageObjectQuietly(p)));
    }
  }
}
