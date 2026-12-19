import type {
  AnalysisErrorCategory,
  AnalysisMeta,
  AnalysisResponse,
  ConservationInfo,
  GeocodeSuggestion,
  IdentifiedAnimal,
  LiveDetectionHint,
  SpeciesDetailsEntry,
} from '../types/faunexis';
import {
  createInFlightDeduplicator,
  createTtlCache,
  parseRetryAfterSeconds,
  type VisionErrorCode,
} from './apiResilience';
import { getCachedAnalysis, saveCachedAnalysis } from './localStore';
import {
  CONSERVATION_STATUS_META,
  isSafeHttpsUrl,
  isSensitiveConservationStatus,
  normalizeConservationCode,
  sanitizeAnalysisResponse,
} from './schemaLimits';

export interface AnalyzeImageRequest {
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  imageHash?: string;
  liveHints?: LiveDetectionHint[];
  forceCloud?: boolean;
}

export interface AnalyzeAnimalResult {
  analysis: AnalysisResponse;
  meta: AnalysisMeta;
}

export class AnalysisRequestError extends Error {
  readonly category: AnalysisErrorCategory;
  readonly code: VisionErrorCode;
  readonly retryAfterSec: number | null;
  readonly retryAtMs: number | null;
  readonly canRetry: boolean;
  readonly fallbackRecommended: boolean;
  readonly status: number;

  constructor(params: {
    message: string;
    category: AnalysisErrorCategory;
    code: VisionErrorCode;
    retryAfterSec?: number | null;
    retryAtMs?: number | null;
    canRetry?: boolean;
    fallbackRecommended?: boolean;
    status?: number;
  }) {
    super(params.message);
    this.name = 'AnalysisRequestError';
    this.category = params.category;
    this.code = params.code;
    this.retryAfterSec = params.retryAfterSec ?? null;
    this.retryAtMs = params.retryAtMs ?? null;
    this.canRetry = params.canRetry ?? true;
    this.fallbackRecommended = params.fallbackRecommended ?? false;
    this.status = params.status ?? 0;
  }
}

const CLIENT_CACHE_TTL_MS = 30 * 60 * 1000;
const SPECIES_DETAILS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CLIENT_MIN_REQUEST_GAP_MS = 1500;
const ANALYZE_CLIENT_TIMEOUT_MS = 38_000;
const SPECIES_DETAILS_CLIENT_TIMEOUT_MS = 15_000;

const clientMemoryCache = createTtlCache<{ analysis: AnalysisResponse; model: string }>(
  40,
  CLIENT_CACHE_TTL_MS,
);
const CONSERVATION_CACHE_TTL_MS = 30 * 60 * 1000;
const speciesDetailsMemoryCache = createTtlCache<SpeciesDetailsEntry>(
  200,
  SPECIES_DETAILS_CACHE_TTL_MS,
);
const conservationMemoryCache = createTtlCache<ConservationInfo>(
  100,
  CONSERVATION_CACHE_TTL_MS,
);
const clientInFlight = createInFlightDeduplicator<AnalyzeAnimalResult>();
const speciesDetailsInFlight = createInFlightDeduplicator<Record<string, SpeciesDetailsEntry>>();
const conservationInFlight = createInFlightDeduplicator<ConservationInfo>();

export function makeSpeciesDetailsKey(
  scientificName?: string | null,
  commonName?: string | null,
  biologicalCategory?: string | null,
): string {
  return `${(scientificName || '').trim().toLowerCase()}|${(commonName || '').trim().toLowerCase()}|${(biologicalCategory || '').trim().toLowerCase()}`;
}

export function isAnimalDetailsPopulated(animal: IdentifiedAnimal): boolean {
  if (animal.identificationStatus !== 'identified') return true;
  const habitat = (animal.additionalInfo?.naturalHabitat || '').trim();
  const diet = (animal.additionalInfo?.diet || '').trim();
  const isDefaultPlaceholder =
    habitat.startsWith('Not reliably determinable') &&
    diet.startsWith('Not reliably determinable');
  return !isDefaultPlaceholder && habitat.length > 0 && diet.length > 0;
}

export function updateCachedAnimalAnalysis(
  imageHash: string,
  analysis: AnalysisResponse,
  model: string,
): void {
  if (!imageHash) return;
  clientMemoryCache.set(imageHash, { analysis, model });
  void saveCachedAnalysis(imageHash, analysis, model);
}

let cloudCooldownUntilMs = 0;
let cloudCooldownCode: VisionErrorCode = 'QUOTA_EXHAUSTED';
let cloudCooldownMessage = '';
let lastNetworkRequestMs = 0;

export function getCloudCooldownState(): {
  active: boolean;
  retryAfterSec: number;
  retryAtMs: number;
  code: VisionErrorCode;
} {
  const now = Date.now();
  if (cloudCooldownUntilMs <= now) {
    return { active: false, retryAfterSec: 0, retryAtMs: 0, code: cloudCooldownCode };
  }
  return {
    active: true,
    retryAfterSec: Math.max(1, Math.ceil((cloudCooldownUntilMs - now) / 1000)),
    retryAtMs: cloudCooldownUntilMs,
    code: cloudCooldownCode,
  };
}

export function clearClientAnalysisCaches(): void {
  clientMemoryCache.clear();
  speciesDetailsMemoryCache.clear();
  conservationMemoryCache.clear();
  cloudCooldownUntilMs = 0;
  cloudCooldownMessage = '';
}

function mapCodeToCategory(code: VisionErrorCode, status: number): AnalysisErrorCategory {
  if (code === 'QUOTA_EXHAUSTED') return 'quota';
  if (code === 'RATE_LIMITED') return 'rate_limit';
  if (code === 'THROTTLED') return 'throttled';
  if (code === 'INVALID_IMAGE' || status === 400) return 'invalid_image';
  if (code === 'NETWORK_ERROR' || code === 'TIMEOUT') return 'network';
  return 'server';
}

export async function lookupCachedAnimalAnalysis(
  imageHash: string,
): Promise<AnalyzeAnimalResult | null> {
  if (!imageHash) return null;
  const mem = clientMemoryCache.get(imageHash);
  if (mem) {
    return {
      analysis: mem.analysis,
      meta: { engine: 'cloud', cached: true, model: mem.model },
    };
  }
  const stored = await getCachedAnalysis(imageHash);
  if (stored) {
    clientMemoryCache.set(imageHash, { analysis: stored.analysis, model: stored.model });
    return {
      analysis: stored.analysis,
      meta: { engine: 'cloud', cached: true, model: stored.model },
    };
  }
  return null;
}

export async function analyzeAnimalImage(
  payload: AnalyzeImageRequest,
  signal?: AbortSignal,
): Promise<AnalyzeAnimalResult> {
  const cacheKey = payload.imageHash || '';

  // 1. Check client memory + IndexedDB cache first (instant, zero network/quota cost)
  if (cacheKey && !payload.forceCloud) {
    const cached = await lookupCachedAnimalAnalysis(cacheKey);
    if (cached) return cached;
  }

  // 2. Offline check (never call fetch when browser knows it is offline)
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new AnalysisRequestError({
      message: 'You are currently offline. Cloud vision requires an internet connection.',
      category: 'network',
      code: 'NETWORK_ERROR',
      fallbackRecommended: true,
    });
  }

  // 3. Respect server-reported cooldown so we do not spam an exhausted API
  const cooldown = getCloudCooldownState();
  if (cooldown.active) {
    throw new AnalysisRequestError({
      message:
        cloudCooldownMessage ||
        `Cloud vision is cooling down after hitting its usage limit. Retry in ${cooldown.retryAfterSec}s.`,
      category: mapCodeToCategory(cooldown.code, 429),
      code: cooldown.code,
      retryAfterSec: cooldown.retryAfterSec,
      retryAtMs: cooldown.retryAtMs,
      canRetry: true,
      fallbackRecommended: true,
      status: 429,
    });
  }

  // 4. Deduplicate concurrent identical requests on the client
  const dedupeKey = cacheKey || `raw_${payload.imageBase64.length}_${payload.imageBase64.slice(0, 64)}`;
  if (!clientInFlight.has(dedupeKey)) {
    const now = Date.now();
    const gap = now - lastNetworkRequestMs;
    if (gap < CLIENT_MIN_REQUEST_GAP_MS) {
      const waitSec = Math.max(1, Math.ceil((CLIENT_MIN_REQUEST_GAP_MS - gap) / 1000));
      throw new AnalysisRequestError({
        message: 'Please wait a moment before sending another request.',
        category: 'throttled',
        code: 'THROTTLED',
        retryAfterSec: waitSec,
        retryAtMs: now + CLIENT_MIN_REQUEST_GAP_MS - gap,
        canRetry: true,
        fallbackRecommended: false,
      });
    }
    lastNetworkRequestMs = now;
  }

  const executeFetch = async (): Promise<AnalyzeAnimalResult> => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, ANALYZE_CLIENT_TIMEOUT_MS);
    const onCallerAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutId);
        throw new AnalysisRequestError({
          message: 'Analysis was cancelled.',
          category: 'network',
          code: 'CANCELLED',
          canRetry: true,
          fallbackRecommended: false,
        });
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    let response: Response;
    try {
      response = await fetch('/api/analyze-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: payload.imageBase64,
          mimeType: payload.mimeType,
          liveHints: payload.liveHints,
        }),
        signal: timeoutController.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new AnalysisRequestError({
          message: 'Identification timed out. Please try again or use a clearer, smaller image.',
          category: 'network',
          code: 'TIMEOUT',
          canRetry: true,
          fallbackRecommended: true,
        });
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new AnalysisRequestError({
          message: 'Analysis was cancelled.',
          category: 'network',
          code: 'CANCELLED',
          canRetry: true,
          fallbackRecommended: false,
        });
      }
      throw new AnalysisRequestError({
        message: 'Could not reach the cloud vision service. Check your connection and try again.',
        category: 'network',
        code: 'NETWORK_ERROR',
        canRetry: true,
        fallbackRecommended: true,
      });
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onCallerAbort);
    }

    let data: Record<string, unknown> | null = null;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new AnalysisRequestError({
        message: `Unexpected server response (HTTP ${response.status}). Please try again.`,
        category: 'server',
        code: 'SERVER_ERROR',
        canRetry: true,
        fallbackRecommended: response.status >= 500,
        status: response.status,
      });
    }

    if (!response.ok || !data) {
      const code = (typeof data?.code === 'string' ? data.code : 'SERVER_ERROR') as VisionErrorCode;
      const headerRetry = parseRetryAfterSeconds(response.headers.get('Retry-After'));
      const bodyRetry =
        typeof data?.retryAfterSec === 'number' && Number.isFinite(data.retryAfterSec)
          ? data.retryAfterSec
          : null;
      const retryAfterSec = bodyRetry ?? headerRetry;
      const retryAtMs =
        typeof data?.retryAtMs === 'number' && Number.isFinite(data.retryAtMs)
          ? data.retryAtMs
          : retryAfterSec !== null
            ? Date.now() + retryAfterSec * 1000
            : null;
      const fallbackRecommended =
        typeof data?.fallbackRecommended === 'boolean'
          ? data.fallbackRecommended
          : response.status === 429 || response.status >= 500;
      const message =
        typeof data?.error === 'string'
          ? data.error
          : `Image analysis failed (HTTP ${response.status}). Please try again.`;

      if (
        (code === 'QUOTA_EXHAUSTED' || code === 'RATE_LIMITED' || code === 'MISSING_KEY' || code === 'AUTH_ERROR') &&
        retryAtMs !== null
      ) {
        cloudCooldownUntilMs = Math.max(cloudCooldownUntilMs, retryAtMs);
        cloudCooldownCode = code;
        cloudCooldownMessage = message;
      }

      throw new AnalysisRequestError({
        message,
        category: mapCodeToCategory(code, response.status),
        code,
        retryAfterSec,
        retryAtMs,
        canRetry: code !== 'INVALID_IMAGE',
        fallbackRecommended,
        status: response.status,
      });
    }

    // Successful cloud call clears any prior cooldown
    cloudCooldownUntilMs = 0;
    cloudCooldownMessage = '';

    const clientRoundTripMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    );
    const rawMeta = (data._meta && typeof data._meta === 'object' ? data._meta : {}) as Record<
      string,
      unknown
    >;
    const rawTimings = (
      rawMeta.timings && typeof rawMeta.timings === 'object' ? rawMeta.timings : {}
    ) as Record<string, unknown>;
    const cachedOnServer =
      Boolean(rawMeta.cached) || response.headers.get('X-Faunexis-Cache') === 'HIT';
    const model =
      typeof rawMeta.model === 'string'
        ? rawMeta.model
        : response.headers.get('X-Faunexis-Model') || 'gemini-helium';

    // Strip runtime _meta before sanitizing so DetectionRecord/Firestore schema remains unchanged
    const analysis = sanitizeAnalysisResponse(data);

    // Only persist to client cache immediately when no supplementary enrichment is still pending
    const needsDetails = analysis.animals.some((a) => !isAnimalDetailsPopulated(a));
    if (cacheKey && !needsDetails) {
      clientMemoryCache.set(cacheKey, { analysis, model });
      void saveCachedAnalysis(cacheKey, analysis, model);
    }

    const timings = {
      geminiMs: typeof rawTimings.geminiMs === 'number' ? rawTimings.geminiMs : undefined,
      parseMs: typeof rawTimings.parseMs === 'number' ? rawTimings.parseMs : undefined,
      serverTotalMs: typeof rawTimings.totalMs === 'number' ? rawTimings.totalMs : undefined,
      clientRoundTripMs,
    };

    console.info(
      `[FAUNEXIS Perf] primary-id model=${model} cache=${cachedOnServer ? 'HIT' : 'MISS'} geminiMs=${timings.geminiMs ?? 'n/a'} serverTotalMs=${timings.serverTotalMs ?? 'n/a'} clientRoundTripMs=${clientRoundTripMs}`,
    );

    return {
      analysis,
      meta: {
        engine: 'cloud',
        cached: cachedOnServer,
        model,
        timings,
      },
    };
  };

  return clientInFlight.run(dedupeKey, executeFetch);
}

export async function fetchSpeciesDetails(
  animals: IdentifiedAnimal[],
  signal?: AbortSignal,
): Promise<{ detailsByKey: Record<string, SpeciesDetailsEntry>; durationMs: number; cached: boolean }> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const candidates = animals.filter((a) => a.identificationStatus === 'identified');
  if (candidates.length === 0) {
    return { detailsByKey: {}, durationMs: 0, cached: true };
  }

  const out: Record<string, SpeciesDetailsEntry> = {};
  const missing: Array<{
    key: string;
    scientificName: string;
    commonName: string;
    biologicalCategory: string;
  }> = [];
  const seen = new Set<string>();

  for (const animal of candidates) {
    const key = makeSpeciesDetailsKey(
      animal.scientificName,
      animal.commonName,
      animal.biologicalCategory,
    );
    if (seen.has(key)) continue;
    seen.add(key);
    const cached = speciesDetailsMemoryCache.get(key);
    if (cached) {
      out[key] = cached;
    } else {
      missing.push({
        key,
        scientificName: animal.scientificName || '',
        commonName: animal.commonName || '',
        biologicalCategory: animal.biologicalCategory || 'Unknown',
      });
    }
  }

  if (missing.length === 0) {
    const durationMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    );
    return { detailsByKey: out, durationMs, cached: true };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Offline — habitat and biology details could not be loaded.');
  }

  const batchKey = missing
    .map((m) => m.key)
    .sort()
    .join('||');

  const fetched = await speciesDetailsInFlight.run(batchKey, async () => {
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, SPECIES_DETAILS_CLIENT_TIMEOUT_MS);
    const onCallerAbort = () => timeoutController.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timeoutId);
        throw new DOMException('Cancelled', 'AbortError');
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    try {
      const response = await fetch('/api/species-details', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          species: missing.map((m) => ({
            scientificName: m.scientificName,
            commonName: m.commonName,
            biologicalCategory: m.biologicalCategory,
          })),
        }),
        signal: timeoutController.signal,
      });

      const data = (await response.json().catch(() => null)) as {
        detailsByKey?: Record<string, SpeciesDetailsEntry>;
        error?: string;
      } | null;

      if (!response.ok || !data?.detailsByKey) {
        throw new Error(data?.error || 'Could not load species habitat and biology details right now.');
      }

      const map: Record<string, SpeciesDetailsEntry> = {};
      for (const [k, entry] of Object.entries(data.detailsByKey)) {
        if (!entry || typeof entry !== 'object') continue;
        speciesDetailsMemoryCache.set(k, entry);
        map[k] = entry;
      }
      return map;
    } catch (err) {
      if (timedOut) {
        throw new Error('Species details took too long to load. Tap Retry to try again.');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  });

  Object.assign(out, fetched);
  const durationMs = Math.round(
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  );
  console.info(
    `[FAUNEXIS Perf] species-details count=${missing.length} durationMs=${durationMs}`,
  );
  return { detailsByKey: out, durationMs, cached: false };
}

export async function fetchConservationInfo(
  params: { scientificName?: string | null; commonName?: string | null },
  _signal?: AbortSignal,
): Promise<ConservationInfo> {
  const sci = (params.scientificName || '').trim();
  const common = (params.commonName || '').trim();
  if (!sci && !common) {
    throw new Error('Provide a species name to check conservation status.');
  }

  const cacheKey = `${sci.toLowerCase()}|${common.toLowerCase()}`;
  const cached = conservationMemoryCache.get(cacheKey);
  if (cached) return cached;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('You appear to be offline. Conservation lookup requires an internet connection.');
  }

  return conservationInFlight.run(cacheKey, async () => {
    const query = new URLSearchParams();
    if (sci) query.set('scientificName', sci);
    if (common) query.set('commonName', common);

    const response = await fetch(`/api/conservation?${query.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    let data: Record<string, unknown>;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new Error(`Unexpected response from conservation service (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      const message =
        typeof data.error === 'string'
          ? data.error
          : `Conservation lookup failed (HTTP ${response.status}).`;
      throw new Error(message);
    }

    const code = normalizeConservationCode(data.statusCode);
    const meta = CONSERVATION_STATUS_META[code];

    const result: ConservationInfo = {
      queryName: typeof data.queryName === 'string' ? data.queryName : sci || common,
      matchedScientificName:
        typeof data.matchedScientificName === 'string' ? data.matchedScientificName : null,
      matchedCommonName: typeof data.matchedCommonName === 'string' ? data.matchedCommonName : null,
      statusCode: code,
      statusLabel: typeof data.statusLabel === 'string' ? data.statusLabel : meta.label,
      isThreatened: Boolean(data.isThreatened),
      isSensitive: isSensitiveConservationStatus(code),
      authority: typeof data.authority === 'string' ? data.authority : null,
      assessmentSource: typeof data.assessmentSource === 'string' ? data.assessmentSource : null,
      sourceUrl: isSafeHttpsUrl(data.sourceUrl) ? data.sourceUrl : null,
      wikipediaUrl: isSafeHttpsUrl(data.wikipediaUrl) ? data.wikipediaUrl : null,
      summary: typeof data.summary === 'string' ? data.summary : null,
      threats: Array.isArray(data.threats)
        ? data.threats.filter((t): t is string => typeof t === 'string')
        : [],
      protectionActions: Array.isArray(data.protectionActions)
        ? data.protectionActions.filter((a): a is string => typeof a === 'string')
        : [],
      retrievedAtMs: typeof data.retrievedAtMs === 'number' ? data.retrievedAtMs : Date.now(),
    };
    conservationMemoryCache.set(cacheKey, result);
    return result;
  });
}

export async function searchGeneralLocation(
  rawQuery: string,
  signal?: AbortSignal,
): Promise<GeocodeSuggestion[]> {
  const q = rawQuery.trim();
  if (q.length < 2) return [];

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Location search requires an internet connection.');
  }

  const response = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  let data: { results?: unknown; error?: string; code?: string };
  try {
    data = (await response.json()) as { results?: unknown; error?: string; code?: string };
  } catch {
    throw new Error(`Unexpected response from location service (HTTP ${response.status}).`);
  }

  if (response.status === 429 && data.code === 'RESOURCE_EXHAUSTED') {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    throw new Error('Google Maps Platform quota reached. You can click directly on the map instead.');
  }

  if (!response.ok) {
    throw new Error(data.error || 'Could not look up that location right now.');
  }

  if (!Array.isArray(data.results)) return [];
  return data.results
    .filter(
      (item): item is GeocodeSuggestion =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as GeocodeSuggestion).displayName === 'string' &&
        typeof (item as GeocodeSuggestion).lat === 'number' &&
        typeof (item as GeocodeSuggestion).lng === 'number',
    )
    .slice(0, 5);
}
