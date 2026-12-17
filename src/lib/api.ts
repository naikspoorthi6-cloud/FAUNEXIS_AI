import type {
  AnalysisResponse,
  ConservationInfo,
  GeocodeSuggestion,
  LiveDetectionHint,
} from '../types/faunexis';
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
  liveHints?: LiveDetectionHint[];
}

export async function analyzeAnimalImage(
  payload: AnalyzeImageRequest,
  signal?: AbortSignal,
): Promise<AnalysisResponse> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error(
      'You are currently offline. Detailed image analysis requires an internet connection, while live camera detection continues to work on-device once loaded.',
    );
  }

  let response: Response;
  try {
    response = await fetch('/api/analyze-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Analysis was cancelled.');
    }
    throw new Error(
      'Could not reach the FAUNEXIS AI analysis service. Please check your connection and try again.',
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Unexpected server response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const message =
      (data as { error?: string })?.error ||
      `Image analysis failed (HTTP ${response.status}). Please try again.`;
    throw new Error(message);
  }

  return sanitizeAnalysisResponse(data);
}

export async function fetchConservationInfo(
  params: { scientificName?: string | null; commonName?: string | null },
  signal?: AbortSignal,
): Promise<ConservationInfo> {
  const sci = (params.scientificName || '').trim();
  const common = (params.commonName || '').trim();
  if (!sci && !common) {
    throw new Error('Provide a species name to check conservation status.');
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('You appear to be offline. Conservation lookup requires an internet connection.');
  }

  const query = new URLSearchParams();
  if (sci) query.set('scientificName', sci);
  if (common) query.set('commonName', common);

  const response = await fetch(`/api/conservation?${query.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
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

  return {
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
