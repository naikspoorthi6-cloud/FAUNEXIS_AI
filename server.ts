import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import {
  classifyUpstreamError,
  createInFlightDeduplicator,
  createModelCircuitBreaker,
  createRateLimiter,
  createTtlCache,
  executeVisionWithFailover,
} from './src/lib/apiResilience.ts';
import {
  CONSERVATION_STATUS_META,
  isSensitiveConservationStatus,
  normalizeConservationCode,
  sanitizeAnalysisResponse,
} from './src/lib/schemaLimits.ts';
import type {
  AnalysisResponse,
  ConservationInfo,
  ConservationStatusCode,
  GeocodeSuggestion,
} from './src/types/faunexis.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_IMAGE_BYTES = 100;

const RATE_WINDOW_MS = 60_000;
const TAXON_NAME_PATTERN = /^[\p{L}\s'\-().]+$/u;
const EN_WIKIPEDIA_URL_PATTERN = /^https:\/\/en\.wikipedia\.org\/wiki\/([^#?]+)$/;
const ANIMAL_ICONIC_TAXA = new Set([
  'Mammalia',
  'Aves',
  'Reptilia',
  'Amphibia',
  'Actinopterygii',
  'Insecta',
  'Arachnida',
  'Mollusca',
  'Animalia',
]);

const VISION_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'] as const;

const analyzeBurstLimiter = createRateLimiter(60, RATE_WINDOW_MS);
const analyzeUpstreamLimiter = createRateLimiter(12, RATE_WINDOW_MS);
const conservationLimiter = createRateLimiter(60, RATE_WINDOW_MS);
const geocodeLimiter = createRateLimiter(30, RATE_WINDOW_MS);

const analysisCache = createTtlCache<{ analysis: AnalysisResponse; model: string }>(
  120,
  60 * 60 * 1000,
);
const analysisInFlight = createInFlightDeduplicator<{ analysis: AnalysisResponse; model: string }>();
const visionBreaker = createModelCircuitBreaker();

const conservationCache = createTtlCache<ConservationInfo>(300, 6 * 60 * 60 * 1000);
const geocodeCache = createTtlCache<GeocodeSuggestion[]>(200, 60 * 60 * 1000);

function matchesImageSignature(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mimeType === 'image/webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function fetchJsonFromHost<T>(
  url: string,
  allowedHost: string,
  headers: Record<string, string> = {},
  timeoutMs = 7000,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== allowedHost) {
    throw new Error('Blocked request to disallowed host.');
  }
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'FaunexisAI/1.0 (wildlife conservation lookup)',
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.url) {
    const finalHost = new URL(res.url).hostname;
    if (finalHost !== allowedHost) {
      throw new Error('Blocked cross-host redirect.');
    }
  }
  let data: T | null = null;
  try {
    data = (await res.json()) as T;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

interface GbifMatch {
  usageKey?: number;
  canonicalName?: string;
  scientificName?: string;
  rank?: string;
  kingdom?: string;
  matchType?: string;
  confidence?: number;
}

interface GbifIucn {
  code?: string;
  category?: string;
  iucnTaxonID?: string;
  scientificName?: string;
}

interface INatTaxon {
  id?: number;
  name?: string;
  rank?: string;
  preferred_common_name?: string;
  matched_term?: string;
  iconic_taxon_name?: string;
  ancestor_ids?: number[];
  wikipedia_url?: string | null;
  wikipedia_summary?: string | null;
  conservation_status?: {
    status?: string;
    authority?: string;
    place?: unknown;
  } | null;
}

async function lookupIucnDirect(
  scientificName: string,
  token: string,
): Promise<{ code: ConservationStatusCode; url: string | null } | null> {
  const parts = scientificName.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const genus = parts[0];
  const species = parts[1];
  const url = `https://api.iucnredlist.org/api/v4/taxa/scientific_name?genus_name=${encodeURIComponent(genus)}&species_name=${encodeURIComponent(species)}`;
  try {
    const res = await fetchJsonFromHost<{
      assessments?: Array<{
        latest?: boolean;
        scopes?: Array<{ code?: string }>;
        red_list_category_code?: string;
        url?: string;
      }>;
    }>(url, 'api.iucnredlist.org', { Authorization: `Bearer ${token}` }, 7000);
    if (!res.ok || !res.data?.assessments?.length) return null;
    const globalLatest =
      res.data.assessments.find(
        (a) => a.latest && a.scopes?.some((s) => s.code === '1'),
      ) ?? res.data.assessments.find((a) => a.latest);
    if (!globalLatest) return null;
    const code = normalizeConservationCode(globalLatest.red_list_category_code);
    if (code === 'UNAVAILABLE') return null;
    const safeUrl =
      typeof globalLatest.url === 'string' &&
      globalLatest.url.startsWith('https://www.iucnredlist.org/')
        ? globalLatest.url
        : null;
    return { code, url: safeUrl };
  } catch {
    return null;
  }
}

async function lookupConservationData(
  scientificNameInput: string,
  commonNameInput: string,
): Promise<ConservationInfo> {
  const queryName = scientificNameInput || commonNameInput;
  let matchedScientificName: string | null = null;
  let matchedCommonName: string | null = null;
  let statusCode: ConservationStatusCode = 'UNAVAILABLE';
  let authority: string | null = null;
  let assessmentSource: string | null = null;
  let sourceUrl: string | null = null;
  let wikipediaUrl: string | null = null;
  let summary: string | null = null;

  // 1. Check iNaturalist to normalize common/scientific name & find Wikipedia + global IUCN fallback
  try {
    const iNatUrl = `https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(queryName)}&rank=species,subspecies&per_page=5&is_active=true`;
    const iNatRes = await fetchJsonFromHost<{ results?: INatTaxon[] }>(
      iNatUrl,
      'api.inaturalist.org',
      {},
      6500,
    );
    if (iNatRes.ok && Array.isArray(iNatRes.data?.results)) {
      const target = queryName.toLowerCase();
      const sciTarget = scientificNameInput.toLowerCase();
      const match = iNatRes.data.results.find((t) => {
        const isAnimal =
          (t.iconic_taxon_name && ANIMAL_ICONIC_TAXA.has(t.iconic_taxon_name)) ||
          (Array.isArray(t.ancestor_ids) && t.ancestor_ids.includes(1));
        if (!isAnimal || !t.name) return false;
        const nameLow = t.name.toLowerCase();
        const commonLow = (t.preferred_common_name || '').toLowerCase();
        const matchedLow = (t.matched_term || '').toLowerCase();
        if (sciTarget && (nameLow === sciTarget || nameLow.startsWith(`${sciTarget} `))) {
          return true;
        }
        return nameLow === target || commonLow === target || matchedLow === target;
      });
      if (match && match.name) {
        matchedScientificName = match.name;
        matchedCommonName = match.preferred_common_name || null;
        if (typeof match.wikipedia_url === 'string' && EN_WIKIPEDIA_URL_PATTERN.test(match.wikipedia_url)) {
          wikipediaUrl = match.wikipedia_url;
        }
        if (typeof match.wikipedia_summary === 'string' && match.wikipedia_summary.trim()) {
          summary = stripHtmlTags(match.wikipedia_summary).slice(0, 600);
        }
        const cs = match.conservation_status;
        if (cs && !cs.place && typeof cs.authority === 'string' && cs.authority.toUpperCase().includes('IUCN')) {
          const parsed = normalizeConservationCode(cs.status);
          if (parsed !== 'UNAVAILABLE') {
            statusCode = parsed;
            authority = cs.authority;
            assessmentSource = 'iNaturalist (IUCN Red List record)';
            sourceUrl = `https://www.iucnredlist.org/search?query=${encodeURIComponent(match.name)}`;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[/api/conservation] iNaturalist lookup skipped:', err instanceof Error ? err.message : err);
  }

  const candidateScientific = scientificNameInput || matchedScientificName || '';

  // 2. Optional direct IUCN Red List v4 API when token is provided
  const iucnToken = (process.env.IUCN_API_TOKEN || '').trim();
  if (candidateScientific && iucnToken) {
    const direct = await lookupIucnDirect(candidateScientific, iucnToken);
    if (direct) {
      statusCode = direct.code;
      authority = 'IUCN Red List';
      assessmentSource = 'IUCN Red List API v4';
      sourceUrl =
        direct.url ||
        `https://www.iucnredlist.org/search?query=${encodeURIComponent(candidateScientific)}`;
      matchedScientificName = matchedScientificName || candidateScientific;
    }
  }

  // 3. Authoritative GBIF backbone match + IUCN Red List category
  if (candidateScientific && assessmentSource !== 'IUCN Red List API v4') {
    try {
      const matchUrl = `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(candidateScientific)}&kingdom=Animalia&strict=false`;
      const gbifMatch = await fetchJsonFromHost<GbifMatch>(matchUrl, 'api.gbif.org', {}, 6500);
      const m = gbifMatch.data;
      const isStrongAnimalMatch =
        gbifMatch.ok &&
        m &&
        m.kingdom === 'Animalia' &&
        typeof m.usageKey === 'number' &&
        (m.rank === 'SPECIES' || m.rank === 'SUBSPECIES') &&
        (m.matchType === 'EXACT' || (m.matchType === 'FUZZY' && (m.confidence ?? 0) >= 94));

      if (isStrongAnimalMatch && m.usageKey) {
        matchedScientificName = m.canonicalName || matchedScientificName || candidateScientific;
        const iucnUrl = `https://api.gbif.org/v1/species/${m.usageKey}/iucnRedListCategory`;
        const gbifIucn = await fetchJsonFromHost<GbifIucn>(iucnUrl, 'api.gbif.org', {}, 6500);
        if (gbifIucn.ok && gbifIucn.data) {
          const parsed = normalizeConservationCode(gbifIucn.data.code || gbifIucn.data.category);
          if (parsed !== 'UNAVAILABLE') {
            statusCode = parsed;
            authority = 'IUCN Red List';
            assessmentSource = 'GBIF Backbone (IUCN Red List)';
            sourceUrl = `https://www.iucnredlist.org/search?query=${encodeURIComponent(matchedScientificName)}`;
          } else if (!sourceUrl) {
            sourceUrl = `https://www.gbif.org/species/${m.usageKey}`;
          }
        } else if (!sourceUrl) {
          sourceUrl = `https://www.gbif.org/species/${m.usageKey}`;
        }
      }
    } catch (err) {
      console.warn('[/api/conservation] GBIF lookup skipped:', err instanceof Error ? err.message : err);
    }
  }

  // 4. Plain-text Wikipedia summary fallback if iNaturalist didn't include one
  if (wikipediaUrl && !summary) {
    const match = EN_WIKIPEDIA_URL_PATTERN.exec(wikipediaUrl);
    if (match && match[1]) {
      try {
        const title = decodeURIComponent(match[1]);
        const wikiApiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
        const wikiRes = await fetchJsonFromHost<{ extract?: string }>(
          wikiApiUrl,
          'en.wikipedia.org',
          {},
          5000,
        );
        if (wikiRes.ok && typeof wikiRes.data?.extract === 'string' && wikiRes.data.extract.trim()) {
          summary = wikiRes.data.extract.trim().slice(0, 600);
        }
      } catch {
        // Optional enrichment; ignore errors
      }
    }
  }

  const meta = CONSERVATION_STATUS_META[statusCode];
  return {
    queryName,
    matchedScientificName,
    matchedCommonName,
    statusCode,
    statusLabel: meta.label,
    isThreatened: meta.isThreatened,
    isSensitive: isSensitiveConservationStatus(statusCode),
    authority,
    assessmentSource,
    sourceUrl,
    wikipediaUrl,
    summary,
    threats: [],
    protectionActions: [],
    retrievedAtMs: Date.now(),
  };
}

function createAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is missing. Add it in Settings > Secrets to run image analysis.',
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: 35_000,
    },
  });
}

const SYSTEM_PROMPT = [
  'You inspect photographs for FAUNEXIS AI, an animal identification and conservation platform.',
  'Always verify presence of a real animal before identifying anything.',
  'Choose one overall status:',
  '- no_animal: No real animal is visible. Exclude people, toys, stuffed animals, statues, drawings, logos, vehicles, plants, furniture, food, and empty scenery. Return summaryMessage "No Animal Found in This Image." and an empty animals array.',
  '- poor_quality: Image is too blurry, dark, overexposed, or degraded to inspect reliably. Return an empty animals array.',
  '- identified: One real animal is clearly present and identifiable.',
  '- multiple_identified: Two or more distinct real animals are present (same or different species), with at least one identifiable. List up to 15 individuals separately.',
  '- uncertain: One or more real animals are visible, but distance, blur, lighting, or obstruction prevents reliable identification. Return summaryMessage "Animal Detected, but Identification Uncertain." and set identificationStatus to "uncertain" without guessing a species.',
  'Never invent a species, breed, or scientific name when unsure; leave optional taxonomy fields empty.',
  'Describe only colors, markings, and appearance visible in the photo, using #RRGGBB hex codes.',
  'Classify biologicalCategory as one of Mammals, Birds, Reptiles, Amphibians, Fish, Invertebrates, or Unknown.',
  'Provide tight boundingBox coordinates as [ymin, xmin, ymax, xmax] scaled 0 to 1000.',
  'Provide calibrated integer confidence from 0 to 100 with a short confidenceNote explaining visible evidence or uncertainty.',
  'For identified animals, provide concise naturalHabitat, geographicDistribution, diet, behaviour, generalCharacteristics, and 3 to 5 interestingFacts.',
  'Also provide up to 4 well-established generalThreats (empty array if uncertain or domesticated) and concise protectionNotes (empty string if uncertain). Do NOT assign an IUCN Red List status category; the server verifies conservation status separately from authoritative databases.',
].join('\n');

const RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    status: {
      type: 'string',
      enum: ['no_animal', 'identified', 'multiple_identified', 'uncertain', 'poor_quality'],
    },
    summaryMessage: { type: 'string' },
    imageQualityNotes: { type: 'string' },
    animals: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          commonName: { type: 'string' },
          scientificName: { type: 'string' },
          species: { type: 'string' },
          breedOrSubspecies: { type: 'string' },
          identificationStatus: { type: 'string', enum: ['identified', 'uncertain'] },
          confidence: { type: 'integer' },
          confidenceNote: { type: 'string' },
          biologicalCategory: {
            type: 'string',
            enum: ['Mammals', 'Birds', 'Reptiles', 'Amphibians', 'Fish', 'Invertebrates', 'Unknown'],
          },
          boundingBox: {
            type: 'array',
            items: { type: 'number' },
          },
          physicalCharacteristics: {
            type: 'object',
            properties: {
              primaryColor: { type: 'string' },
              primaryColorHex: { type: 'string' },
              secondaryColors: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    hex: { type: 'string' },
                  },
                  required: ['name', 'hex'],
                },
              },
              patternsAndMarkings: { type: 'string' },
              approximateAppearance: { type: 'string' },
            },
            required: [
              'primaryColor',
              'primaryColorHex',
              'secondaryColors',
              'patternsAndMarkings',
              'approximateAppearance',
            ],
          },
          additionalInfo: {
            type: 'object',
            properties: {
              naturalHabitat: { type: 'string' },
              geographicDistribution: { type: 'string' },
              diet: { type: 'string' },
              behaviour: { type: 'string' },
              generalCharacteristics: { type: 'string' },
              interestingFacts: {
                type: 'array',
                items: { type: 'string' },
              },
              generalThreats: {
                type: 'array',
                items: { type: 'string' },
              },
              protectionNotes: { type: 'string' },
            },
            required: [
              'naturalHabitat',
              'geographicDistribution',
              'diet',
              'behaviour',
              'generalCharacteristics',
              'interestingFacts',
              'generalThreats',
              'protectionNotes',
            ],
          },
        },
        required: [
          'id',
          'commonName',
          'scientificName',
          'species',
          'breedOrSubspecies',
          'identificationStatus',
          'confidence',
          'confidenceNote',
          'biologicalCategory',
          'boundingBox',
          'physicalCharacteristics',
          'additionalInfo',
        ],
      },
    },
  },
  required: ['status', 'summaryMessage', 'imageQualityNotes', 'animals'],
};

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    const geminiConfigured =
      Boolean(process.env.GEMINI_API_KEY) && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY';
    const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    const mapsConfigured = Boolean(mapsKey) && !mapsKey.startsWith('MY_');
    const iucnTokenConfigured = Boolean((process.env.IUCN_API_TOKEN || '').trim());
    const recovery = visionBreaker.getEarliestRecovery(VISION_MODELS);
    res.json({
      ok: true,
      geminiConfigured,
      mapsConfigured,
      iucnTokenConfigured,
      visionCooldownUntilMs: recovery.allOpen ? recovery.openUntilMs : null,
    });
  });

  app.get('/api/conservation', async (req, res) => {
    try {
      const limitDecision = conservationLimiter(req.ip || 'unknown');
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many conservation lookup requests. Please wait a minute.',
          retryAfterSec: limitDecision.retryAfterSec,
        });
        return;
      }

      const rawSci = typeof req.query.scientificName === 'string' ? req.query.scientificName.trim() : '';
      const rawCommon = typeof req.query.commonName === 'string' ? req.query.commonName.trim() : '';

      if (!rawSci && !rawCommon) {
        res.status(400).json({ error: 'Provide scientificName or commonName.' });
        return;
      }
      if (rawSci.length > 120 || rawCommon.length > 100) {
        res.status(400).json({ error: 'Species name exceeds maximum allowed length.' });
        return;
      }
      if ((rawSci && !TAXON_NAME_PATTERN.test(rawSci)) || (rawCommon && !TAXON_NAME_PATTERN.test(rawCommon))) {
        res.status(400).json({ error: 'Species name contains unsupported characters.' });
        return;
      }

      const cacheKey = `${rawSci.toLowerCase()}|${rawCommon.toLowerCase()}`;
      const cached = conservationCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const info = await lookupConservationData(rawSci, rawCommon);
      conservationCache.set(cacheKey, info);
      res.json(info);
    } catch (err) {
      console.error('[/api/conservation]', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Could not retrieve conservation status right now.' });
    }
  });

  app.get('/api/geocode', async (req, res) => {
    try {
      const limitDecision = geocodeLimiter(req.ip || 'unknown');
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many location lookup requests. Please wait a minute.',
          retryAfterSec: limitDecision.retryAfterSec,
        });
        return;
      }

      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 2 || q.length > 140) {
        res.status(400).json({ error: 'Enter a location query between 2 and 140 characters.' });
        return;
      }
      if (/[<>]/.test(q)) {
        res.status(400).json({ error: 'Location query contains unsupported characters.' });
        return;
      }

      const cacheKey = q.toLowerCase();
      const cached = geocodeCache.get(cacheKey);
      if (cached) {
        res.json({ results: cached });
        return;
      }

      const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
      if (!mapsKey || mapsKey.startsWith('MY_')) {
        res.status(503).json({
          error:
            'Location search is not configured on the server. Click directly on the map or use your approximate device location.',
        });
        return;
      }

      // Google Maps Platform Geocoding API v4 (see geocoding-api-web-api)
      const url = `https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(q)}?languageCode=en`;
      const geoRes = await fetchJsonFromHost<{
        results?: Array<{
          formattedAddress?: string;
          location?: { latitude?: number; longitude?: number };
        }>;
        error?: { status?: string; message?: string };
      }>(
        url,
        'geocode.googleapis.com',
        {
          'X-Goog-Api-Key': mapsKey,
          'X-Goog-FieldMask': 'results.location,results.formattedAddress',
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        },
        7000,
      );

      if (geoRes.status === 429 || geoRes.data?.error?.status === 'RESOURCE_EXHAUSTED') {
        res.status(429).json({
          error: 'Google Maps Platform quota reached.',
          code: 'RESOURCE_EXHAUSTED',
        });
        return;
      }

      if (!geoRes.ok) {
        console.warn('[/api/geocode] Upstream error:', geoRes.status, geoRes.data?.error?.status);
        res.status(502).json({
          error:
            'Location lookup is unavailable right now. You can click directly on the map or use your approximate device location.',
        });
        return;
      }

      const results: GeocodeSuggestion[] = Array.isArray(geoRes.data?.results)
        ? geoRes.data.results
            .filter(
              (r) =>
                typeof r.location?.latitude === 'number' &&
                typeof r.location?.longitude === 'number' &&
                Number.isFinite(r.location.latitude) &&
                Number.isFinite(r.location.longitude),
            )
            .slice(0, 5)
            .map((r) => ({
              displayName: (r.formattedAddress || q).slice(0, 140),
              lat: r.location!.latitude!,
              lng: r.location!.longitude!,
            }))
        : [];

      geocodeCache.set(cacheKey, results);
      res.json({ results });
    } catch (err) {
      console.error('[/api/geocode]', err instanceof Error ? err.message : err);
      res.status(502).json({
        error: 'Could not look up that location right now. Click directly on the map instead.',
      });
    }
  });

  app.post('/api/analyze-image', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    try {
      const burstDecision = analyzeBurstLimiter(clientIp);
      if (!burstDecision.allowed) {
        res.setHeader('Retry-After', String(burstDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many requests in a short window. Please wait a moment and try again.',
          code: 'THROTTLED',
          retryable: true,
          retryAfterSec: burstDecision.retryAfterSec,
          retryAtMs: Date.now() + burstDecision.retryAfterSec * 1000,
          fallbackRecommended: true,
        });
        return;
      }

      const payload = req.body as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({
          error: 'Invalid request body.',
          code: 'INVALID_IMAGE',
          retryable: false,
          fallbackRecommended: false,
        });
        return;
      }

      const mimeType =
        typeof payload.mimeType === 'string' ? payload.mimeType.trim().toLowerCase() : '';
      const rawImage = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';

      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({
          error: 'Please upload a JPEG, PNG, or WebP photograph.',
          code: 'INVALID_IMAGE',
          retryable: false,
          fallbackRecommended: false,
        });
        return;
      }

      const cleanBase64 = rawImage.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
      if (!cleanBase64 || !/^[A-Za-z0-9+/=\r\n]+$/.test(cleanBase64)) {
        res.status(400).json({
          error: 'Invalid image payload. Please choose another photograph.',
          code: 'INVALID_IMAGE',
          retryable: false,
          fallbackRecommended: false,
        });
        return;
      }

      const strippedBase64 = cleanBase64.replace(/\s+/g, '');
      const byteLength = Math.floor((strippedBase64.length * 3) / 4);
      if (byteLength < MIN_IMAGE_BYTES || byteLength > MAX_IMAGE_BYTES) {
        res.status(400).json({
          error: 'Image size must be between 100 bytes and 10 MB.',
          code: 'INVALID_IMAGE',
          retryable: false,
          fallbackRecommended: false,
        });
        return;
      }

      const imageBytes = Buffer.from(strippedBase64, 'base64');
      if (!matchesImageSignature(imageBytes, mimeType)) {
        res.status(400).json({
          error: 'File contents do not match the declared JPEG, PNG, or WebP image format.',
          code: 'INVALID_IMAGE',
          retryable: false,
          fallbackRecommended: false,
        });
        return;
      }

      // Reuse cached cloud analysis for identical images without counting against upstream quota
      const imageHash = crypto.createHash('sha256').update(imageBytes).digest('hex');
      const cached = analysisCache.get(imageHash);
      if (cached) {
        res.setHeader('X-Faunexis-Cache', 'HIT');
        res.setHeader('X-Faunexis-Engine', 'cloud');
        res.setHeader('X-Faunexis-Model', cached.model);
        res.json({
          ...cached.analysis,
          _meta: { engine: 'cloud', cached: true, model: cached.model },
        });
        return;
      }

      // Only count new upstream calls against the per-IP upstream throttle (deduplicated requests share one call)
      if (!analysisInFlight.has(imageHash)) {
        const upstreamDecision = analyzeUpstreamLimiter(clientIp);
        if (!upstreamDecision.allowed) {
          res.setHeader('Retry-After', String(upstreamDecision.retryAfterSec));
          res.status(429).json({
            error: `Please wait ${upstreamDecision.retryAfterSec}s before analyzing another new image.`,
            code: 'THROTTLED',
            retryable: true,
            retryAfterSec: upstreamDecision.retryAfterSec,
            retryAtMs: Date.now() + upstreamDecision.retryAfterSec * 1000,
            fallbackRecommended: true,
          });
          return;
        }
      }

      let hintLine = '';
      if (Array.isArray(payload.liveHints) && payload.liveHints.length > 0) {
        const items = payload.liveHints.slice(0, 15).map((entry) => {
          const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
          const label = typeof item.label === 'string' ? item.label.slice(0, 40) : 'animal';
          const pct = typeof item.confidence === 'number' ? Math.round(item.confidence * 100) : 0;
          return `${label} (${pct}%)`;
        });
        hintLine = ` Unverified on-device camera hints: ${items.join(', ')}. Verify independently and reject any false positives.`;
      }

      const outcome = await analysisInFlight.run(imageHash, async () => {
        const ai = createAiClient();
        const { result: interaction, model } = await executeVisionWithFailover({
          models: VISION_MODELS,
          breaker: visionBreaker,
          maxRetriesPerModel: 1,
          maxInlineWaitSec: 5,
          onFallback: (fromModel, toModel, classified) => {
            console.warn(
              `[/api/analyze-image] ${fromModel} returned ${classified.code}; switching to ${toModel}.`,
            );
          },
          callModel: (modelName) =>
            ai.interactions.create({
              model: modelName,
              system_instruction: SYSTEM_PROMPT,
              store: false,
              generation_config: {
                thinking_level: modelName === 'gemini-4-hydrogen' ? 'medium' : 'low',
              },
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: RESPONSE_SCHEMA,
              },
              input: [
                {
                  type: 'image',
                  mime_type: mimeType,
                  data: strippedBase64,
                },
                {
                  type: 'text',
                  text: `Check whether any real animal appears in this photograph. If present, locate and describe each distinct animal.${hintLine}`,
                },
              ],
            }),
        });

        const text = interaction.output_text?.trim();
        if (!text) {
          throw new Error('Empty response from vision service.');
        }

        const cleaned = text
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();

        let parsed: unknown;
        try {
          parsed = JSON.parse(cleaned);
        } catch {
          throw new Error('Unexpected analysis format from vision service.');
        }

        const sanitized = sanitizeAnalysisResponse(parsed);
        const entry = { analysis: sanitized, model };
        analysisCache.set(imageHash, entry);
        return entry;
      });

      res.setHeader('X-Faunexis-Cache', 'MISS');
      res.setHeader('X-Faunexis-Engine', 'cloud');
      res.setHeader('X-Faunexis-Model', outcome.model);
      res.json({
        ...outcome.analysis,
        _meta: { engine: 'cloud', cached: false, model: outcome.model },
      });
    } catch (err: unknown) {
      const classified = classifyUpstreamError(err);
      console.error('[/api/analyze-image]', classified.httpStatus, classified.code, classified.message);

      if (classified.retryAfterSec !== null) {
        res.setHeader('Retry-After', String(classified.retryAfterSec));
      }
      res.status(classified.httpStatus).json({
        error: classified.message,
        code: classified.code,
        retryable: classified.retryable,
        retryAfterSec: classified.retryAfterSec,
        retryAtMs:
          classified.retryAfterSec !== null ? Date.now() + classified.retryAfterSec * 1000 : null,
        fallbackRecommended: classified.fallbackRecommended,
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const ortDistDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
    const allowedOrtFiles = new Set([
      'ort-wasm-simd-threaded.wasm',
      'ort-wasm-simd-threaded.mjs',
    ]);
    app.get('/ort/:file', (req, res) => {
      const file = req.params.file;
      if (!allowedOrtFiles.has(file)) {
        res.status(404).end();
        return;
      }
      if (file.endsWith('.wasm')) {
        res.setHeader('Content-Type', 'application/wasm');
      } else {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      }
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(path.join(ortDistDir, file));
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FAUNEXIS AI listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
