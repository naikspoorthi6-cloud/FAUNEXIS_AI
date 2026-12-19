import { computeBackoffMs, createInFlightDeduplicator } from './apiResilience';
import { isSafeSightingPhotoUrl } from './schemaLimits';

export type StorageUploadErrorCode =
  | 'STORAGE_NOT_CONFIGURED'
  | 'BUCKET_NOT_FOUND'
  | 'BUCKET_NOT_SETUP'
  | 'UNAUTHORIZED'
  | 'APP_CHECK'
  | 'UNAUTHENTICATED'
  | 'QUOTA_EXCEEDED'
  | 'OFFLINE'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'INVALID_IMAGE'
  | 'UNKNOWN';

export interface StorageUploadError {
  code: StorageUploadErrorCode;
  retryable: boolean;
  setupRequired: boolean;
  setupTarget?: 'imagekit' | 'storage' | 'rules';
  message: string;
  rawCode?: string;
  httpStatus?: number;
  retryAfterSec?: number;
  serverResponse?: string;
  detail?: string;
}

export interface StorageUploadOutcome {
  uploaded: boolean;
  photoUrl: string | null;
  photoFileId: string | null;
  provider?: 'imagekit' | 'firebase' | null;
  error: StorageUploadError | null;
}

export interface ClassifyStorageErrorOptions {
  isOffline?: boolean;
  bucket?: string;
  storagePath?: string;
  provider?: 'imagekit' | 'firebase';
}

const BUCKET_UNAVAILABLE_COOLDOWN_MS = 2 * 60 * 1000;
const inFlightUploads = createInFlightDeduplicator<StorageUploadOutcome>();
let bucketUnavailableState: { untilMs: number; error: StorageUploadError } | null = null;

export function buildSightingStoragePath(userId: string, sightingId: string): string {
  return `sightings/${userId}/${sightingId}.jpg`;
}

/**
 * Decodes a base64 image data URL directly into bytes without calling fetch(),
 * avoiding CSP connect-src errors or misleading "Failed to fetch" exceptions.
 */
export function base64DataUrlToBytes(dataUrl: string): { mimeType: string; bytes: Uint8Array<ArrayBuffer> } {
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) {
    throw new Error('Only JPEG, PNG, or WebP images are supported.');
  }
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const cleaned = match[2].replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw new Error('Could not decode sighting photograph.');
  }
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { mimeType, bytes };
}

export function extractStoragePathFromDownloadUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const marker = '/o/';
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    const encoded = parsed.pathname.slice(idx + marker.length);
    if (!encoded) return null;
    const decoded = decodeURIComponent(encoded);
    if (!decoded.startsWith('sightings/') || decoded.includes('..')) return null;
    return decoded;
  } catch {
    return null;
  }
}

function extractServerMessage(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: unknown }; message?: unknown };
    const msg = parsed?.error?.message ?? parsed?.message;
    if (typeof msg === 'string' && msg.trim()) {
      return msg.trim().slice(0, 180);
    }
  } catch {
    // Plain-text response
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, 180);
}

function buildErrorDetail(params: {
  rawCode?: string;
  httpStatus?: number;
  bucket?: string;
  storagePath?: string;
  serverMessage?: string;
}): string | undefined {
  const parts: string[] = [];
  if (params.rawCode) parts.push(params.rawCode);
  if (params.httpStatus && params.httpStatus > 0) parts.push(`HTTP ${params.httpStatus}`);
  if (params.bucket) parts.push(`bucket: ${params.bucket}`);
  if (params.storagePath) parts.push(`path: ${params.storagePath}`);
  if (params.serverMessage) parts.push(params.serverMessage);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function classifyStorageError(
  err: unknown,
  options?: ClassifyStorageErrorOptions,
): StorageUploadError {
  if (err && typeof err === 'object' && 'setupRequired' in err && 'code' in err && 'retryable' in err) {
    const existing = err as StorageUploadError;
    if (existing.detail || (!options?.bucket && !options?.storagePath)) {
      return existing;
    }
    return {
      ...existing,
      detail: buildErrorDetail({
        rawCode: existing.rawCode,
        httpStatus: existing.httpStatus,
        bucket: options.bucket,
        storagePath: options.storagePath,
        serverMessage: existing.serverResponse ? extractServerMessage(existing.serverResponse) : undefined,
      }),
    };
  }

  const obj = (err && typeof err === 'object' ? err : {}) as {
    code?: unknown;
    message?: unknown;
    status_?: unknown;
    status?: unknown;
    retryAfterSec?: unknown;
    serverResponse?: unknown;
    customData?: { serverResponse?: unknown };
  };
  const providerLabel =
    options?.provider === 'imagekit' || options?.bucket === 'imagekit'
      ? 'ImageKit cloud storage'
      : 'Firebase Storage';
  const rawCode = typeof obj.code === 'string' && obj.code.trim() ? obj.code.trim() : '';
  const code = rawCode.toLowerCase();
  const message = typeof obj.message === 'string' ? obj.message : String(err ?? '');
  const lower = message.toLowerCase();
  const rawServerResp =
    typeof obj.serverResponse === 'string' && obj.serverResponse.trim()
      ? obj.serverResponse
      : typeof obj.customData?.serverResponse === 'string'
        ? obj.customData.serverResponse
        : '';
  const serverRespLower = rawServerResp.toLowerCase();
  const serverMessage = extractServerMessage(rawServerResp);
  const httpStatus =
    typeof obj.status_ === 'number' && obj.status_ > 0
      ? obj.status_
      : typeof obj.status === 'number' && obj.status > 0
        ? obj.status
        : 0;
  const retryAfterSec =
    typeof obj.retryAfterSec === 'number' && Number.isFinite(obj.retryAfterSec) && obj.retryAfterSec > 0
      ? obj.retryAfterSec
      : undefined;

  const meta = {
    rawCode: rawCode || undefined,
    httpStatus: httpStatus || undefined,
    serverResponse: rawServerResp || undefined,
    detail: buildErrorDetail({
      rawCode: rawCode || undefined,
      httpStatus: httpStatus || undefined,
      bucket: options?.bucket,
      storagePath: options?.storagePath,
      serverMessage: serverMessage || undefined,
    }),
  };

  if (options?.isOffline) {
    return {
      ...meta,
      code: 'OFFLINE',
      retryable: true,
      setupRequired: false,
      message:
        'You appear to be offline. Your photograph is saved on this device and can be uploaded once reconnected.',
    };
  }

  if (code === 'storage/canceled' || code === 'storage/cancelled' || lower.includes('canceled by user')) {
    return {
      ...meta,
      code: 'CANCELLED',
      retryable: false,
      setupRequired: false,
      message: 'Photo upload was cancelled.',
    };
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return {
      ...meta,
      code: 'TIMEOUT',
      retryable: true,
      setupRequired: false,
      message: `Photo upload timed out before ${providerLabel} responded. Your photograph is saved on this device — retry when your connection is stable.`,
    };
  }

  if (
    code === 'storage/bucket-not-setup' ||
    (httpStatus === 400 &&
      (serverRespLower.includes('not been set up properly') || lower.includes('not been set up properly')))
  ) {
    return {
      ...meta,
      code: 'BUCKET_NOT_SETUP',
      retryable: false,
      setupRequired: true,
      setupTarget: 'rules',
      message:
        'This bucket exists in Google Cloud, but it is not linked and configured for Firebase Storage yet. Open Firebase Console > Storage > Rules to initialize and publish storage.rules, then click Retry upload.',
    };
  }

  if (code === 'storage_not_configured' || code === 'storage/not-configured') {
    const custom = message && !lower.includes('[object object]') ? message.trim() : '';
    const bucketLabel = options?.bucket ? ` (${options.bucket})` : '';
    return {
      ...meta,
      code: 'STORAGE_NOT_CONFIGURED',
      retryable: false,
      setupRequired: true,
      setupTarget: 'imagekit',
      message:
        custom ||
        `No cloud photo storage is active yet — Firebase Storage bucket${bucketLabel} is not enabled (HTTP 404). Add free ImageKit credentials (IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT) in AI Studio Settings > Secrets, or enable Firebase Storage in Firebase Console, then click Retry upload.`,
    };
  }

  if (
    code === 'storage/bucket-not-found' ||
    code === 'storage/project-not-found' ||
    code === 'storage/object-not-found' ||
    httpStatus === 404 ||
    serverRespLower.includes('bucket does not exist') ||
    serverRespLower.includes('"code": 404') ||
    serverRespLower.includes('"code":404') ||
    lower.includes('bucket does not exist') ||
    lower.includes('bucket-not-found')
  ) {
    const bucketLabel = options?.bucket ? ` (${options.bucket})` : '';
    return {
      ...meta,
      code: 'BUCKET_NOT_FOUND',
      retryable: false,
      setupRequired: true,
      setupTarget: 'storage',
      message: `Firebase Storage is not enabled yet for this project — the storage bucket${bucketLabel} does not exist (HTTP 404). Either add free ImageKit keys (IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT) in AI Studio Settings > Secrets, or open Firebase Console > Storage, click Get started, publish storage.rules, then click Retry upload.`,
    };
  }

  if (code === 'storage/unauthorized-app') {
    return {
      ...meta,
      code: 'APP_CHECK',
      retryable: false,
      setupRequired: true,
      setupTarget: 'rules',
      message:
        'Firebase App Check blocked this Storage upload. Register a valid App Check provider or relax enforcement for Storage in Firebase Console.',
    };
  }

  if (code === 'storage/unauthorized' || httpStatus === 403) {
    return {
      ...meta,
      code: 'UNAUTHORIZED',
      retryable: false,
      setupRequired: true,
      setupTarget: 'rules',
      message:
        'Firebase Storage rejected this upload (permission denied / HTTP 403). Publish the project storage.rules file in Firebase Console > Storage > Rules and make sure you are signed in with a verified Google account.',
    };
  }

  if (code === 'storage/unauthenticated' || httpStatus === 401) {
    return {
      ...meta,
      code: 'UNAUTHENTICATED',
      retryable: false,
      setupRequired: false,
      message: 'Your Firebase sign-in session is missing or expired (HTTP 401). Sign out, sign back in with Google, and retry uploading.',
    };
  }

  if (code === 'storage/quota-exceeded' || httpStatus === 402 || lower.includes('quota')) {
    return {
      ...meta,
      code: 'QUOTA_EXCEEDED',
      retryable: false,
      setupRequired: false,
      message: `${providerLabel} quota has been reached. Your photograph stays saved on this device until storage space is available.`,
    };
  }

  if (code === 'throttled' || httpStatus === 429) {
    return {
      ...meta,
      code: 'NETWORK',
      retryable: true,
      setupRequired: false,
      retryAfterSec,
      message: `${providerLabel} is temporarily rate-limiting uploads. Retrying shortly…`,
    };
  }

  if (
    code === 'storage/invalid-argument' ||
    code === 'storage/invalid-format' ||
    lower.includes('only jpeg, png, or webp') ||
    lower.includes('could not decode') ||
    lower.includes('too large')
  ) {
    return {
      ...meta,
      code: 'INVALID_IMAGE',
      retryable: false,
      setupRequired: false,
      message: message || 'The photograph could not be processed. Please choose a valid JPEG, PNG, or WebP image.',
    };
  }

  if (
    code === 'storage/retry-limit-exceeded' ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('load failed') ||
    httpStatus >= 500
  ) {
    return {
      ...meta,
      code: 'NETWORK',
      retryable: true,
      setupRequired: false,
      message: `Could not reach ${providerLabel} due to a network error${httpStatus ? ` (HTTP ${httpStatus})` : ''}. Your photograph is saved on this device — retry shortly.`,
    };
  }

  const fallbackReason = serverMessage || message.trim().slice(0, 180) || `Unexpected ${providerLabel} error.`;
  return {
    ...meta,
    code: 'UNKNOWN',
    retryable: true,
    setupRequired: false,
    message: `${providerLabel} upload failed: ${fallbackReason}`,
  };
}

export function getCachedBucketUnavailableError(nowMs = Date.now()): StorageUploadError | null {
  if (!bucketUnavailableState) return null;
  if (nowMs >= bucketUnavailableState.untilMs) {
    bucketUnavailableState = null;
    return null;
  }
  return bucketUnavailableState.error;
}

export function markBucketUnavailable(error: StorageUploadError, nowMs = Date.now()): void {
  if (
    error.code === 'STORAGE_NOT_CONFIGURED' ||
    error.code === 'BUCKET_NOT_FOUND' ||
    error.code === 'BUCKET_NOT_SETUP' ||
    error.code === 'UNAUTHORIZED'
  ) {
    bucketUnavailableState = { untilMs: nowMs + BUCKET_UNAVAILABLE_COOLDOWN_MS, error };
  }
}

export function clearBucketUnavailableState(): void {
  bucketUnavailableState = null;
}

export type UploadAttemptResult =
  | string
  | { url: string; fileId: string | null; provider: 'imagekit' | 'firebase' };

export interface RetryUploadOptions {
  dedupeKey: string;
  expectedOwnerUid: string;
  expectedSightingId: string;
  bucket?: string;
  storagePath?: string;
  performAttempt: (attempt: number) => Promise<UploadAttemptResult>;
  maxRetries?: number;
  baseDelayMs?: number;
  force?: boolean;
  nowFn?: () => number;
  sleep?: (ms: number) => Promise<void>;
  jitterFn?: () => number;
  isOffline?: () => boolean;
  validateUrl?: (url: string) => boolean;
  resolveAmbiguousError?: (classified: StorageUploadError) => Promise<StorageUploadError>;
  onError?: (rawErr: unknown, classified: StorageUploadError, attempt: number) => void;
}

/**
 * Executes a single sighting photo upload with:
 * - In-flight deduplication keyed by sighting (prevents duplicate concurrent uploads)
 * - Short cooldown memo when the bucket is missing/unauthorized (bypassed on explicit force retry)
 * - Single forced-token retry on 401 UNAUTHENTICATED, plus exponential backoff for transient errors
 * - Strict validation that the returned download URL belongs to the expected user and sighting ID
 */
export function runDedupedUploadWithRetry(options: RetryUploadOptions): Promise<StorageUploadOutcome> {
  const {
    dedupeKey,
    expectedOwnerUid,
    expectedSightingId,
    bucket,
    storagePath,
    performAttempt,
    maxRetries = 2,
    baseDelayMs = 800,
    force = false,
    nowFn = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    jitterFn = Math.random,
    isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false,
    validateUrl,
    resolveAmbiguousError,
    onError,
  } = options;

  if (force) {
    clearBucketUnavailableState();
  } else {
    const cached = getCachedBucketUnavailableError(nowFn());
    if (cached) {
      return Promise.resolve({ uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: cached });
    }
  }

  return inFlightUploads.run(dedupeKey, async (): Promise<StorageUploadOutcome> => {
    let attempt = 0;
    let lastError: StorageUploadError | null = null;
    let retriedAuth = false;

    while (attempt <= maxRetries) {
      if (isOffline()) {
        return {
          uploaded: false,
          photoUrl: null,
          photoFileId: null,
          provider: null,
          error: classifyStorageError(new Error('offline'), { isOffline: true, bucket, storagePath }),
        };
      }
      try {
        const attemptRes = await performAttempt(attempt);
        const downloadUrl = typeof attemptRes === 'string' ? attemptRes : attemptRes.url;
        const photoFileId = typeof attemptRes === 'string' ? (storagePath ?? null) : attemptRes.fileId;
        const provider = typeof attemptRes === 'string' ? 'firebase' : attemptRes.provider;
        const isUrlValid = validateUrl
          ? validateUrl(downloadUrl)
          : isSafeSightingPhotoUrl(downloadUrl, expectedOwnerUid, expectedSightingId);
        if (!isUrlValid) {
          return {
            uploaded: false,
            photoUrl: null,
            photoFileId: null,
            provider: null,
            error: {
              code: 'UNKNOWN',
              retryable: false,
              setupRequired: false,
              message: 'Cloud storage returned an unexpected download URL. Please retry upload.',
              detail: buildErrorDetail({ bucket, storagePath }),
            },
          };
        }
        clearBucketUnavailableState();
        return { uploaded: true, photoUrl: downloadUrl, photoFileId, provider, error: null };
      } catch (err) {
        let classified = classifyStorageError(err, {
          isOffline: isOffline(),
          bucket,
          storagePath,
        });
        if (
          resolveAmbiguousError &&
          (classified.code === 'UNKNOWN' ||
            classified.code === 'NETWORK' ||
            classified.code === 'TIMEOUT' ||
            classified.code === 'BUCKET_NOT_FOUND') &&
          !isOffline()
        ) {
          try {
            classified = await resolveAmbiguousError(classified);
          } catch {
            // Keep initial classification
          }
        }
        onError?.(err, classified, attempt);
        lastError = classified;

        if (
          classified.code === 'STORAGE_NOT_CONFIGURED' ||
          classified.code === 'BUCKET_NOT_FOUND' ||
          classified.code === 'BUCKET_NOT_SETUP' ||
          classified.code === 'UNAUTHORIZED'
        ) {
          markBucketUnavailable(classified, nowFn());
          return { uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: classified };
        }
        if (classified.code === 'UNAUTHENTICATED' && !retriedAuth) {
          retriedAuth = true;
          attempt += 1;
          await sleep(250);
          continue;
        }
        if (!classified.retryable || attempt >= maxRetries) {
          return { uploaded: false, photoUrl: null, photoFileId: null, provider: null, error: classified };
        }
        attempt += 1;
        const delayMs = computeBackoffMs(attempt, classified.retryAfterSec ?? null, baseDelayMs, 5000, jitterFn);
        await sleep(delayMs);
      }
    }

    return {
      uploaded: false,
      photoUrl: null,
      photoFileId: null,
      provider: null,
      error: lastError ?? classifyStorageError(new Error('Upload failed'), { bucket, storagePath }),
    };
  });
}

export function resetUploadTestState(): void {
  clearBucketUnavailableState();
}
