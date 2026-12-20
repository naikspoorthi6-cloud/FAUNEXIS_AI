import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
const MAX_SIGHTING_PHOTO_BYTES = 5 * 1024 * 1024;
const MIN_IMAGE_BYTES = 100;
const ADMIN_BOOTSTRAP_EMAIL = 'tech.operations123@gmail.com';
const ADMIN_BOOTSTRAP_EMAILS = new Set([ADMIN_BOOTSTRAP_EMAIL.toLowerCase()]);
function isBootstrapAdminEmail(email: string | null | undefined): boolean {
  return Boolean(email && ADMIN_BOOTSTRAP_EMAILS.has(email.trim().toLowerCase()));
}
const SIGHTING_ID_PATTERN = /^sgt_[a-zA-Z0-9_\-]{4,120}$/;
const DETECTION_ID_PATTERN = /^det_[a-zA-Z0-9_\-]{4,120}$/;
const FIREBASE_UID_PATTERN = /^[a-zA-Z0-9_\-]{1,128}$/;
const IMAGEKIT_ENDPOINT_PATTERN = /^https:\/\/ik\.imagekit\.io\/[a-zA-Z0-9_\-]+$/;
const IMAGEKIT_FILE_ID_PATTERN = /^[a-zA-Z0-9_\-]{1,180}$/;

const FIREBASE_APPLET_CONFIG = (() => {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8');
    return JSON.parse(raw) as { projectId?: string; storageBucket?: string };
  } catch {
    return {} as { projectId?: string; storageBucket?: string };
  }
})();
const FIREBASE_PROJECT_ID = (FIREBASE_APPLET_CONFIG.projectId || '').trim();
const FIREBASE_STORAGE_BUCKET = (FIREBASE_APPLET_CONFIG.storageBucket || '').trim();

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

const VISION_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;
const DETAILS_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;
const PRIMARY_VISION_TIMEOUT_MS = 16_000;
const DETAILS_TIMEOUT_MS = 12_000;

const analyzeBurstLimiter = createRateLimiter(60, RATE_WINDOW_MS);
const analyzeUpstreamLimiter = createRateLimiter(12, RATE_WINDOW_MS);
const speciesDetailsLimiter = createRateLimiter(60, RATE_WINDOW_MS);
const conservationLimiter = createRateLimiter(60, RATE_WINDOW_MS);
const geocodeLimiter = createRateLimiter(30, RATE_WINDOW_MS);
const photoUploadLimiter = createRateLimiter(20, RATE_WINDOW_MS);
const photoDeleteLimiter = createRateLimiter(30, RATE_WINDOW_MS);
const storageStatusLimiter = createRateLimiter(40, RATE_WINDOW_MS);

interface SpeciesDetailsEntry {
  naturalHabitat: string;
  geographicDistribution: string;
  diet: string;
  behaviour: string;
  generalCharacteristics: string;
  interestingFacts: string[];
  generalThreats: string[];
  protectionNotes: string;
}

const analysisCache = createTtlCache<{ analysis: AnalysisResponse; model: string }>(
  120,
  60 * 60 * 1000,
);
const analysisInFlight = createInFlightDeduplicator<{ analysis: AnalysisResponse; model: string }>();
const speciesDetailsCache = createTtlCache<SpeciesDetailsEntry>(400, 24 * 60 * 60 * 1000);
const speciesDetailsInFlight = createInFlightDeduplicator<{
  detailsByKey: Record<string, SpeciesDetailsEntry>;
  model: string;
}>();
const visionBreaker = createModelCircuitBreaker();
const detailsBreaker = createModelCircuitBreaker();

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

function cleanEnvSecret(raw: string | undefined, envName: string): string {
  let value = (raw || '').replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim();
  const prefixRe = new RegExp(`^${envName}\\s*=\\s*`, 'i');
  if (prefixRe.test(value)) {
    value = value.replace(prefixRe, '').trim();
  }
  for (let i = 0; i < 2; i += 1) {
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return value;
}

function getImageKitConfig(): {
  configured: boolean;
  privateKey: string;
  urlEndpoint: string;
  configError: string | null;
} {
  const rawKey = cleanEnvSecret(process.env.IMAGEKIT_PRIVATE_KEY, 'IMAGEKIT_PRIVATE_KEY').replace(/:+$/, '');
  const rawEndpoint = cleanEnvSecret(process.env.IMAGEKIT_URL_ENDPOINT, 'IMAGEKIT_URL_ENDPOINT');
  const hasKey =
    Boolean(rawKey) &&
    !rawKey.startsWith('MY_') &&
    !rawKey.startsWith('YOUR_') &&
    !rawKey.startsWith('private_your');
  const hasEndpoint =
    Boolean(rawEndpoint) &&
    !rawEndpoint.startsWith('MY_') &&
    !rawEndpoint.startsWith('YOUR_') &&
    !rawEndpoint.includes('your_imagekit_id');
  if (!hasKey && !hasEndpoint) {
    return { configured: false, privateKey: '', urlEndpoint: '', configError: null };
  }
  if (!hasKey) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: rawEndpoint,
      configError: 'IMAGEKIT_PRIVATE_KEY is missing in server environment secrets.',
    };
  }
  if (rawKey.startsWith('public_')) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_PRIVATE_KEY starts with "public_". Paste your Private Key (starts with "private_") from ImageKit Developer Options > API Keys.',
    };
  }
  if (/^https?:\/\//i.test(rawKey) || /^ik\.imagekit\.io/i.test(rawKey)) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_PRIVATE_KEY looks like a URL endpoint. Put your URL endpoint in IMAGEKIT_URL_ENDPOINT and your Private Key (starts with "private_") in IMAGEKIT_PRIVATE_KEY.',
    };
  }
  if (!rawKey.startsWith('private_')) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_PRIVATE_KEY does not start with "private_". In ImageKit Developer Options > API Keys, click the copy button next to Private Key (it starts with "private_") and paste it into Settings > Secrets.',
    };
  }
  if (!hasEndpoint) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError: 'IMAGEKIT_URL_ENDPOINT is missing (expected https://ik.imagekit.io/<your_id>).',
    };
  }
  if (rawEndpoint.includes('<') || rawEndpoint.includes('>')) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_URL_ENDPOINT still contains angle brackets (like <your_id>). Replace it with your actual URL endpoint from ImageKit Developer Options > API Keys, without < or >.',
    };
  }
  if (rawEndpoint.startsWith('public_') || rawEndpoint.startsWith('private_')) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_URL_ENDPOINT contains an ImageKit API key instead of a URL endpoint. Copy the URL endpoint starting with https://ik.imagekit.io/ from Developer Options > API Keys.',
    };
  }

  let candidate = rawEndpoint.replace(/\/+$/, '');
  if (/^ik\.imagekit\.io(?:\/|$)/i.test(candidate)) {
    candidate = `https://${candidate}`;
  } else if (/^http:\/\/ik\.imagekit\.io(?:\/|$)/i.test(candidate)) {
    candidate = `https://${candidate.slice('http://'.length)}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    const PLACEHOLDER_IDS = new Set([
      'none',
      'null',
      'undefined',
      'test',
      'testing',
      'placeholder',
      'example',
      'changeme',
      'todo',
      'false',
      'true',
      'empty',
      'na',
      'n_a',
      'your_id',
      'your-id',
      'imagekit_id',
      'default',
    ]);
    const bareId =
      /^[a-zA-Z0-9_\-]{3,64}$/.test(rawEndpoint) && !PLACEHOLDER_IDS.has(rawEndpoint.toLowerCase());
    if (bareId) {
      const normalized = `https://ik.imagekit.io/${rawEndpoint}`;
      return { configured: true, privateKey: rawKey, urlEndpoint: normalized, configError: null };
    }
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_URL_ENDPOINT is not a valid URL. Paste the exact URL endpoint starting with https://ik.imagekit.io/ from ImageKit Developer Options > API Keys.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'ik.imagekit.io') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return {
        configured: false,
        privateKey: '',
        urlEndpoint: '',
        configError:
          'IMAGEKIT_URL_ENDPOINT is missing your ImageKit ID after https://ik.imagekit.io/. Copy the full URL endpoint from Developer Options > API Keys.',
      };
    }
    if (segments.length > 1 || parsed.search || parsed.hash) {
      return {
        configured: false,
        privateKey: '',
        urlEndpoint: '',
        configError:
          'IMAGEKIT_URL_ENDPOINT includes an extra folder path or query string. Use only https://ik.imagekit.io/<your_id>.',
      };
    }
    const normalized = `https://ik.imagekit.io/${segments[0]}`;
    if (!IMAGEKIT_ENDPOINT_PATTERN.test(normalized)) {
      return {
        configured: false,
        privateKey: '',
        urlEndpoint: '',
        configError:
          'IMAGEKIT_URL_ENDPOINT contains unexpected characters in the ImageKit ID. Expected https://ik.imagekit.io/<your_id>.',
      };
    }
    return { configured: true, privateKey: rawKey, urlEndpoint: normalized, configError: null };
  }

  if (host === 'imagekit.io' || host.endsWith('.imagekit.io')) {
    return {
      configured: false,
      privateKey: '',
      urlEndpoint: '',
      configError:
        'IMAGEKIT_URL_ENDPOINT points to the ImageKit dashboard instead of your image delivery endpoint. Copy the URL starting with https://ik.imagekit.io/ from Developer Options > API Keys.',
    };
  }

  return {
    configured: false,
    privateKey: '',
    urlEndpoint: '',
    configError:
      'IMAGEKIT_URL_ENDPOINT must use the host https://ik.imagekit.io/<your_id> (from ImageKit Developer Options > API Keys).',
  };
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let cachedGoogleCerts: { certs: Record<string, string>; fetchedAtMs: number; expiresAtMs: number } | null = null;

async function getGoogleFirebaseCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (cachedGoogleCerts && !forceRefresh && now < cachedGoogleCerts.expiresAtMs) {
    return cachedGoogleCerts.certs;
  }
  if (cachedGoogleCerts && forceRefresh && now - cachedGoogleCerts.fetchedAtMs < 30_000) {
    return cachedGoogleCerts.certs;
  }
  const res = await fetch(GOOGLE_CERTS_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(7_000),
  });
  if (!res.ok) {
    if (cachedGoogleCerts) return cachedGoogleCerts.certs;
    throw new Error(`Could not fetch Firebase signing certificates (HTTP ${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cc);
  const maxAgeSec = maxAgeMatch ? Math.min(86_400, Math.max(60, Number(maxAgeMatch[1]))) : 3_600;
  cachedGoogleCerts = { certs, fetchedAtMs: now, expiresAtMs: now + maxAgeSec * 1000 };
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4);
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf8')) as T;
  } catch {
    return null;
  }
}

interface VerifiedFirebaseUser {
  uid: string;
  email: string | null;
  hasAdminClaim: boolean;
  isBootstrapAdmin: boolean;
  isAdmin: boolean;
}

async function verifyFirebaseBearerToken(
  authHeader: string | undefined,
): Promise<{ user: VerifiedFirebaseUser | null; status: number; error: string }> {
  if (!FIREBASE_PROJECT_ID) {
    return { user: null, status: 503, error: 'Firebase project configuration is missing on the server.' };
  }
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { user: null, status: 401, error: 'Sign in with a verified Google account to upload photographs.' };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) {
    return { user: null, status: 401, error: 'Invalid authentication token format.' };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown }>(headerB64);
  const payload = decodeBase64UrlJson<{
    aud?: unknown;
    iss?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
    admin?: unknown;
  }>(payloadB64);
  if (!header || !payload || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return { user: null, status: 401, error: 'Unsupported or malformed authentication token.' };
  }

  let certs: Record<string, string>;
  try {
    certs = await getGoogleFirebaseCerts(false);
    if (!certs[header.kid]) {
      certs = await getGoogleFirebaseCerts(true);
    }
  } catch (err) {
    console.warn('[auth] Cert fetch failed:', err instanceof Error ? err.message : err);
    return { user: null, status: 503, error: 'Could not verify your sign-in session right now. Please retry.' };
  }

  const certPem = certs[header.kid];
  if (typeof certPem !== 'string') {
    return { user: null, status: 401, error: 'Authentication token key is not recognized. Please sign in again.' };
  }

  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const sigPad = sigB64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (sigB64.length % 4)) % 4);
    const validSig = verifier.verify(certPem, Buffer.from(sigPad, 'base64'));
    if (!validSig) {
      return { user: null, status: 401, error: 'Authentication token signature is invalid.' };
    }
  } catch {
    return { user: null, status: 401, error: 'Could not verify authentication token signature.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
  if (payload.aud !== FIREBASE_PROJECT_ID || payload.iss !== expectedIssuer) {
    return { user: null, status: 401, error: 'Authentication token does not belong to this project.' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { user: null, status: 401, error: 'Your sign-in session has expired. Please retry or sign in again.' };
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    return { user: null, status: 401, error: 'Authentication token issue time is invalid.' };
  }
  if (payload.auth_time !== undefined && (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + 300)) {
    return { user: null, status: 401, error: 'Authentication time claim is invalid.' };
  }
  if (typeof payload.sub !== 'string' || !FIREBASE_UID_PATTERN.test(payload.sub)) {
    return { user: null, status: 401, error: 'Authentication token subject is invalid.' };
  }
  if (payload.email_verified !== true) {
    return { user: null, status: 403, error: 'A verified Google email address is required to upload photographs.' };
  }

  const email = typeof payload.email === 'string' ? payload.email : null;
  const hasAdminClaim = payload.admin === true;
  const isBootstrapAdmin = isBootstrapAdminEmail(email);
  return {
    user: {
      uid: payload.sub,
      email,
      hasAdminClaim,
      isBootstrapAdmin,
      isAdmin: hasAdminClaim || isBootstrapAdmin,
    },
    status: 200,
    error: '',
  };
}

let cachedBucketProbe: { checkedAtMs: number; ready: boolean; httpStatus: number | null } | null = null;
const BUCKET_PROBE_CACHE_MS = 60_000;

let cachedImageKitProbe: {
  checkedAtMs: number;
  cacheKey: string;
  ok: boolean | null;
  httpStatus: number | null;
  endpointMismatch: boolean;
} | null = null;

async function probeImageKitAuthServerSide(
  privateKey: string,
  urlEndpoint: string,
  forceRefresh = false,
): Promise<{ ok: boolean | null; httpStatus: number | null; endpointMismatch: boolean }> {
  const cacheKey = crypto
    .createHash('sha256')
    .update(`${privateKey}|${urlEndpoint}`)
    .digest('hex')
    .slice(0, 16);
  const now = Date.now();
  if (
    cachedImageKitProbe &&
    cachedImageKitProbe.cacheKey === cacheKey &&
    !forceRefresh &&
    now - cachedImageKitProbe.checkedAtMs < BUCKET_PROBE_CACHE_MS
  ) {
    return {
      ok: cachedImageKitProbe.ok,
      httpStatus: cachedImageKitProbe.httpStatus,
      endpointMismatch: cachedImageKitProbe.endpointMismatch,
    };
  }
  try {
    const basicAuth = Buffer.from(`${privateKey}:`).toString('base64');
    const res = await fetch('https://api.imagekit.io/v1/files?limit=1', {
      method: 'GET',
      headers: { Authorization: `Basic ${basicAuth}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (res.status === 401 || res.status === 403) {
      cachedImageKitProbe = {
        checkedAtMs: now,
        cacheKey,
        ok: false,
        httpStatus: res.status,
        endpointMismatch: false,
      };
      return { ok: false, httpStatus: res.status, endpointMismatch: false };
    }
    if (!res.ok) {
      cachedImageKitProbe = {
        checkedAtMs: now,
        cacheKey,
        ok: null,
        httpStatus: res.status,
        endpointMismatch: false,
      };
      return { ok: null, httpStatus: res.status, endpointMismatch: false };
    }
    let endpointMismatch = false;
    const files = (await res.json().catch(() => null)) as Array<{ url?: unknown }> | null;
    if (Array.isArray(files) && files.length > 0 && typeof files[0]?.url === 'string') {
      try {
        const sampleUrl = new URL(files[0].url);
        if (sampleUrl.hostname.toLowerCase() === 'ik.imagekit.io') {
          const sampleId = sampleUrl.pathname.split('/').filter(Boolean)[0] || '';
          const configuredId = new URL(urlEndpoint).pathname.split('/').filter(Boolean)[0] || '';
          if (sampleId && configuredId && sampleId !== configuredId) {
            endpointMismatch = true;
          }
        }
      } catch {
        // Ignore unparseable sample URL
      }
    }
    const ok = !endpointMismatch;
    cachedImageKitProbe = { checkedAtMs: now, cacheKey, ok, httpStatus: res.status, endpointMismatch };
    return { ok, httpStatus: res.status, endpointMismatch };
  } catch {
    return { ok: null, httpStatus: null, endpointMismatch: false };
  }
}

async function probeFirebaseBucketServerSide(forceRefresh = false): Promise<{
  ready: boolean;
  httpStatus: number | null;
}> {
  if (!FIREBASE_STORAGE_BUCKET) return { ready: false, httpStatus: null };
  const now = Date.now();
  if (cachedBucketProbe && !forceRefresh && now - cachedBucketProbe.checkedAtMs < BUCKET_PROBE_CACHE_MS) {
    return { ready: cachedBucketProbe.ready, httpStatus: cachedBucketProbe.httpStatus };
  }
  try {
    const url = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(FIREBASE_STORAGE_BUCKET)}/o?maxResults=1`;
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5_000) });
    // An active bucket with allow list: if false returns HTTP 403 (or 200/401); 404 means bucket does not exist.
    const body = res.status === 400 ? (await res.text().catch(() => '')).toLowerCase() : '';
    const notSetup = res.status === 400 && body.includes('not been set up properly');
    const ready = res.status !== 404 && !notSetup;
    cachedBucketProbe = { checkedAtMs: now, ready, httpStatus: res.status };
    return { ready, httpStatus: res.status };
  } catch {
    return { ready: false, httpStatus: null };
  }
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

  const iucnToken = (process.env.IUCN_API_TOKEN || '').trim();

  // Run independent upstream lookups concurrently (iNaturalist, optional IUCN v4, and GBIF match)
  const iNatPromise = (async () => {
    const iNatUrl = `https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent(queryName)}&rank=species,subspecies&per_page=5&is_active=true`;
    return fetchJsonFromHost<{ results?: INatTaxon[] }>(iNatUrl, 'api.inaturalist.org', {}, 5500);
  })();

  const directIucnPromise =
    scientificNameInput && iucnToken
      ? lookupIucnDirect(scientificNameInput, iucnToken)
      : Promise.resolve(null);

  const gbifMatchPromise = scientificNameInput
    ? fetchJsonFromHost<GbifMatch>(
        `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(scientificNameInput)}&kingdom=Animalia&strict=false`,
        'api.gbif.org',
        {},
        5500,
      )
    : Promise.resolve(null);

  const [iNatSettled, directIucnSettled, gbifMatchSettled] = await Promise.allSettled([
    iNatPromise,
    directIucnPromise,
    gbifMatchPromise,
  ]);

  if (iNatSettled.status === 'fulfilled') {
    const iNatRes = iNatSettled.value;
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
  } else {
    console.warn(
      '[/api/conservation] iNaturalist lookup skipped:',
      iNatSettled.reason instanceof Error ? iNatSettled.reason.message : iNatSettled.reason,
    );
  }

  const candidateScientific = scientificNameInput || matchedScientificName || '';

  // Apply direct IUCN v4 result (either already fetched in parallel or run now using iNaturalist scientific name)
  let direct = directIucnSettled.status === 'fulfilled' ? directIucnSettled.value : null;
  if (!direct && !scientificNameInput && candidateScientific && iucnToken) {
    direct = await lookupIucnDirect(candidateScientific, iucnToken);
  }
  if (direct) {
    statusCode = direct.code;
    authority = 'IUCN Red List';
    assessmentSource = 'IUCN Red List API v4';
    sourceUrl =
      direct.url ||
      `https://www.iucnredlist.org/search?query=${encodeURIComponent(candidateScientific)}`;
    matchedScientificName = matchedScientificName || candidateScientific;
  }

  // Follow-up GBIF IUCN lookup + Wikipedia summary fallback in parallel when still needed
  const followUpTasks: Promise<void>[] = [];

  if (candidateScientific && assessmentSource !== 'IUCN Red List API v4') {
    followUpTasks.push(
      (async () => {
        try {
          const gbifMatch =
            scientificNameInput && gbifMatchSettled.status === 'fulfilled'
              ? gbifMatchSettled.value
              : await fetchJsonFromHost<GbifMatch>(
                  `https://api.gbif.org/v1/species/match?name=${encodeURIComponent(candidateScientific)}&kingdom=Animalia&strict=false`,
                  'api.gbif.org',
                  {},
                  5500,
                );
          const m = gbifMatch?.data;
          const isStrongAnimalMatch =
            gbifMatch?.ok &&
            m &&
            m.kingdom === 'Animalia' &&
            typeof m.usageKey === 'number' &&
            (m.rank === 'SPECIES' || m.rank === 'SUBSPECIES') &&
            (m.matchType === 'EXACT' || (m.matchType === 'FUZZY' && (m.confidence ?? 0) >= 94));

          if (isStrongAnimalMatch && m.usageKey) {
            matchedScientificName = m.canonicalName || matchedScientificName || candidateScientific;
            const iucnUrl = `https://api.gbif.org/v1/species/${m.usageKey}/iucnRedListCategory`;
            const gbifIucn = await fetchJsonFromHost<GbifIucn>(iucnUrl, 'api.gbif.org', {}, 5500);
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
      })(),
    );
  }

  if (wikipediaUrl && !summary) {
    const match = EN_WIKIPEDIA_URL_PATTERN.exec(wikipediaUrl);
    if (match && match[1]) {
      followUpTasks.push(
        (async () => {
          try {
            const title = decodeURIComponent(match[1]);
            const wikiApiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
            const wikiRes = await fetchJsonFromHost<{ extract?: string }>(
              wikiApiUrl,
              'en.wikipedia.org',
              {},
              4500,
            );
            if (wikiRes.ok && typeof wikiRes.data?.extract === 'string' && wikiRes.data.extract.trim()) {
              summary = wikiRes.data.extract.trim().slice(0, 600);
            }
          } catch {
            // Optional enrichment; ignore errors
          }
        })(),
      );
    }
  }

  if (followUpTasks.length > 0) {
    await Promise.allSettled(followUpTasks);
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

let sharedAiClient: GoogleGenAI | null = null;
let sharedAiKey = '';

function createAiClient(timeoutMs = PRIMARY_VISION_TIMEOUT_MS): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'GEMINI_API_KEY is missing. Add it in Settings > Secrets to run image analysis.',
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  if (sharedAiClient && sharedAiKey === apiKey) {
    return sharedAiClient;
  }
  sharedAiKey = apiKey;
  sharedAiClient = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: timeoutMs,
    },
  });
  return sharedAiClient;
}

function getThinkingLevelForModel(modelName: string): 'minimal' | 'low' {
  return modelName === 'gemini-4-hydrogen' ? 'low' : 'minimal';
}

function makeSpeciesDetailsKey(scientificName: string, commonName: string, category: string): string {
  return `${(scientificName || '').trim().toLowerCase()}|${(commonName || '').trim().toLowerCase()}|${(category || '').trim().toLowerCase()}`;
}

const PRIMARY_SYSTEM_PROMPT = [
  'You inspect photographs for FAUNEXIS AI, an animal identification and conservation platform.',
  'First verify whether any real animal is visible.',
  'Choose one overall status:',
  '- no_animal: No real animal visible (exclude people, toys, stuffed animals, statues, drawings, logos, vehicles, plants, furniture, food, scenery). Return summaryMessage "No Animal Found in This Image." and empty animals array.',
  '- poor_quality: Too blurry, dark, overexposed, or degraded to inspect reliably. Return empty animals array.',
  '- identified: One real animal clearly present and identifiable.',
  '- multiple_identified: Two or more distinct real animals present (same or different species), with at least one identifiable. List up to 15 individuals separately.',
  '- uncertain: Real animal(s) visible, but distance, blur, lighting, or obstruction prevents reliable species identification. Return summaryMessage "Animal Detected, but Identification Uncertain." and set identificationStatus to "uncertain" without guessing a species.',
  'Never invent a species, breed, or scientific name when unsure; leave optional taxonomy fields empty.',
  'Describe only colors, markings, and appearance visible in the photo, using #RRGGBB hex codes. Keep text concise.',
  'Classify biologicalCategory as Mammals, Birds, Reptiles, Amphibians, Fish, Invertebrates, or Unknown.',
  'Provide tight boundingBox coordinates [ymin, xmin, ymax, xmax] scaled 0 to 1000.',
  'Provide calibrated integer confidence 0 to 100 with a short confidenceNote.',
  'Focus purely on fast, accurate identification and visible features. Habitat, diet, conservation, and facts are loaded separately.',
].join('\n');

const SPECIES_DETAILS_SYSTEM_PROMPT = [
  'You provide accurate, concise natural history notes for FAUNEXIS AI.',
  'For each requested animal species (matched by its exact key), return:',
  '- naturalHabitat (1 concise sentence)',
  '- geographicDistribution (1 concise sentence)',
  '- diet (1 concise sentence)',
  '- behaviour (1 concise sentence)',
  '- generalCharacteristics (1-2 concise sentences)',
  '- interestingFacts (3 concise factual bullet strings)',
  '- generalThreats (up to 4 short well-established threats; empty array for domesticated species)',
  '- protectionNotes (1 concise conservation/protection note; empty string for domesticated species)',
  'Do NOT assign an IUCN Red List category code; the server verifies IUCN status separately.',
  'Copy each input key verbatim in the response.',
].join('\n');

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

const PRIMARY_RESPONSE_SCHEMA = {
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
        ],
      },
    },
  },
  required: ['status', 'summaryMessage', 'imageQualityNotes', 'animals'],
};

const SPECIES_DETAILS_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: { type: 'string' },
          naturalHabitat: { type: 'string' },
          geographicDistribution: { type: 'string' },
          diet: { type: 'string' },
          behaviour: { type: 'string' },
          generalCharacteristics: { type: 'string' },
          interestingFacts: { type: 'array', items: { type: 'string' } },
          generalThreats: { type: 'array', items: { type: 'string' } },
          protectionNotes: { type: 'string' },
        },
        required: [
          'key',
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
  },
  required: ['items'],
};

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
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Phase 1 security headers compatible with AI Studio iframe embedding, camera, and geolocation.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  // Scope the 15 MB JSON body limit strictly to image upload and analysis endpoints.
  const smallJsonParser = express.json({ limit: '100kb' });
  const imageJsonParser = express.json({ limit: '15mb' });
  const LARGE_JSON_POST_PATHS = new Set([
    '/api/analyze-image',
    '/api/sightings/upload-photo',
    '/api/detections/upload-photo',
  ]);
  app.use((req, res, next) => {
    const normalizedPath = req.path.replace(/\/+$/, '');
    if (req.method === 'POST' && LARGE_JSON_POST_PATHS.has(normalizedPath)) {
      imageJsonParser(req, res, next);
      return;
    }
    smallJsonParser(req, res, next);
  });
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err && typeof err === 'object') {
        const status = (err as { status?: unknown }).status;
        const type = (err as { type?: unknown }).type;
        if (type === 'entity.too.large' || status === 413) {
          res.status(413).json({ error: 'Request payload is too large.' });
          return;
        }
        if (err instanceof SyntaxError && status === 400) {
          res.status(400).json({ error: 'Malformed JSON request body.' });
          return;
        }
      }
      next(err);
    },
  );

  app.get('/api/health', (_req, res) => {
    const geminiConfigured =
      Boolean(process.env.GEMINI_API_KEY) && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY';
    const mapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
    const mapsConfigured = Boolean(mapsKey) && !mapsKey.startsWith('MY_');
    const iucnTokenConfigured = Boolean((process.env.IUCN_API_TOKEN || '').trim());
    const ik = getImageKitConfig();
    const recovery = visionBreaker.getEarliestRecovery(VISION_MODELS);
    const ikReady = ik.configured && cachedImageKitProbe?.ok !== false;
    res.json({
      ok: true,
      geminiConfigured,
      mapsConfigured,
      iucnTokenConfigured,
      imagekitConfigured: ikReady,
      storageProvider: ikReady ? 'imagekit' : cachedBucketProbe?.ready ? 'firebase' : 'unconfigured',
      visionCooldownUntilMs: recovery.allOpen ? recovery.openUntilMs : null,
    });
  });

  app.get('/api/storage-status', async (req, res) => {
    const limitDecision = storageStatusLimiter(req.ip || 'unknown');
    if (!limitDecision.allowed) {
      res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
      res.status(429).json({ error: 'Too many storage status checks.' });
      return;
    }
    const authHeader = req.headers.authorization;
    const isAuthenticated =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? Boolean((await verifyFirebaseBearerToken(authHeader).catch(() => null))?.user)
        : false;
    const refresh = req.query.refresh === '1';
    const ik = getImageKitConfig();
    if (ik.configured) {
      const authProbe = await probeImageKitAuthServerSide(ik.privateKey, ik.urlEndpoint, refresh);
      if (authProbe.ok === false) {
        const detailedError = authProbe.endpointMismatch
          ? 'IMAGEKIT_URL_ENDPOINT does not match the ImageKit account for IMAGEKIT_PRIVATE_KEY. Copy the full URL endpoint (https://ik.imagekit.io/<your_id>) from Developer Options > API Keys.'
          : 'ImageKit rejected IMAGEKIT_PRIVATE_KEY (HTTP ' +
            String(authProbe.httpStatus) +
            '). Confirm you copied the exact Private Key (starts with "private_") from Developer Options > API Keys.';
        const publicError = authProbe.endpointMismatch
          ? 'Cloud photo storage endpoint does not match the configured account.'
          : 'Cloud photo storage credentials could not be verified.';
        res.json({
          provider: 'unconfigured',
          imagekitConfigured: false,
          imagekitAuthVerified: !authProbe.endpointMismatch ? false : true,
          imagekitConfigError: isAuthenticated ? detailedError : publicError,
          firebaseBucketReady: false,
          firebaseBucket: isAuthenticated ? FIREBASE_STORAGE_BUCKET : '',
          firebaseHttpStatus: null,
        });
        return;
      }
      res.json({
        provider: 'imagekit',
        imagekitConfigured: true,
        imagekitAuthVerified: authProbe.ok,
        imagekitConfigError: null,
        firebaseBucketReady: false,
        firebaseBucket: isAuthenticated ? FIREBASE_STORAGE_BUCKET : '',
        firebaseHttpStatus: null,
      });
      return;
    }
    const probe = await probeFirebaseBucketServerSide(refresh);
    const publicConfigError = ik.configError
      ? 'Cloud photo storage configuration is incomplete.'
      : null;
    res.json({
      provider: probe.ready ? 'firebase' : 'unconfigured',
      imagekitConfigured: false,
      imagekitAuthVerified: false,
      imagekitConfigError: isAuthenticated ? ik.configError : publicConfigError,
      firebaseBucketReady: probe.ready,
      firebaseBucket: isAuthenticated ? FIREBASE_STORAGE_BUCKET : '',
      firebaseHttpStatus: isAuthenticated ? probe.httpStatus : probe.ready ? 200 : null,
    });
  });

  app.post('/api/sightings/upload-photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({
          error: authResult.error,
          code: authResult.status === 401 ? 'UNAUTHENTICATED' : authResult.status === 403 ? 'UNAUTHORIZED' : 'SERVER_ERROR',
        });
        return;
      }
      const user = authResult.user;

      const limitDecision = photoUploadLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many photo uploads in a short window. Please wait a moment and retry.',
          code: 'THROTTLED',
        });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({
          error:
            ik.configError ||
            'ImageKit is not configured on the server. Add IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT in Settings > Secrets, or enable Firebase Cloud Storage.',
          code: 'STORAGE_NOT_CONFIGURED',
        });
        return;
      }

      const payload = req.body as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({ error: 'Invalid upload request body.', code: 'INVALID_IMAGE' });
        return;
      }
      const sightingId = typeof payload.sightingId === 'string' ? payload.sightingId.trim() : '';
      if (!SIGHTING_ID_PATTERN.test(sightingId)) {
        res.status(400).json({ error: 'Invalid sighting identifier.', code: 'INVALID_IMAGE' });
        return;
      }

      const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.trim().toLowerCase() : '';
      const rawImage = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: 'Only JPEG, PNG, or WebP images are supported.', code: 'INVALID_IMAGE' });
        return;
      }
      const cleanBase64 = rawImage.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
      if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
        res.status(400).json({ error: 'Invalid base64 image payload.', code: 'INVALID_IMAGE' });
        return;
      }
      const byteLength = Math.floor((cleanBase64.length * 3) / 4);
      if (byteLength < MIN_IMAGE_BYTES || byteLength > MAX_SIGHTING_PHOTO_BYTES) {
        res.status(400).json({ error: 'Photograph must be between 100 bytes and 5 MB.', code: 'INVALID_IMAGE' });
        return;
      }
      const imageBytes = Buffer.from(cleanBase64, 'base64');
      if (!matchesImageSignature(imageBytes, mimeType)) {
        res.status(400).json({ error: 'File bytes do not match the declared image format.', code: 'INVALID_IMAGE' });
        return;
      }

      const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
      const folder = `/faunexis/sightings/${user.uid}`;
      const form = new FormData();
      form.append('file', `data:${mimeType};base64,${cleanBase64}`);
      form.append('fileName', `${sightingId}.${ext}`);
      form.append('folder', folder);
      form.append('useUniqueFileName', 'true');
      form.append('isPrivateFile', 'false');

      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const uploadRes = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
        method: 'POST',
        headers: { Authorization: `Basic ${basicAuth}` },
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      const uploadBody = (await uploadRes.json().catch(() => null)) as {
        url?: unknown;
        fileId?: unknown;
        message?: unknown;
      } | null;

      if (!uploadRes.ok) {
        const msg = typeof uploadBody?.message === 'string' ? uploadBody.message.slice(0, 180) : `HTTP ${uploadRes.status}`;
        console.warn('[/api/sightings/upload-photo] ImageKit rejected upload:', {
          sightingId,
          status: uploadRes.status,
          msg,
        });
        const retryAfter = uploadRes.headers.get('retry-after');
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        const mappedStatus =
          uploadRes.status === 401 || uploadRes.status === 403
            ? 502
            : uploadRes.status === 429
              ? 429
              : uploadRes.status >= 400 && uploadRes.status < 500
                ? 400
                : 502;
        res.status(mappedStatus).json({
          error:
            uploadRes.status === 401 || uploadRes.status === 403
              ? 'ImageKit rejected the configured IMAGEKIT_PRIVATE_KEY. Verify it in Settings > Secrets.'
              : uploadRes.status === 429
                ? 'ImageKit rate limit reached temporarily. Please wait a moment and retry.'
                : `ImageKit upload failed (${msg}).`,
          code:
            uploadRes.status === 401 || uploadRes.status === 403
              ? 'UNAUTHORIZED'
              : uploadRes.status === 429
                ? 'THROTTLED'
                : 'NETWORK',
          provider: 'imagekit',
          httpStatus: uploadRes.status,
          serverMessage: msg,
        });
        return;
      }

      const returnedUrl = typeof uploadBody?.url === 'string' ? uploadBody.url.trim() : '';
      const returnedFileId = typeof uploadBody?.fileId === 'string' ? uploadBody.fileId.trim() : '';
      const expectedEndpoint = ik.urlEndpoint.toLowerCase();
      const expectedPathPrefix = `${folder}/${sightingId}`;
      const returnedEndpointMatches = returnedUrl.toLowerCase().startsWith(expectedEndpoint);
      const returnedAfterEndpoint = returnedEndpointMatches ? returnedUrl.slice(expectedEndpoint.length) : '';
      const urlValid =
        returnedUrl.length > 0 &&
        returnedUrl.length <= 1000 &&
        returnedEndpointMatches &&
        returnedAfterEndpoint.startsWith(expectedPathPrefix) &&
        /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(
          returnedAfterEndpoint.slice(expectedPathPrefix.length),
        );

      if (!urlValid || !IMAGEKIT_FILE_ID_PATTERN.test(returnedFileId)) {
        console.warn('[/api/sightings/upload-photo] ImageKit URL did not match expected endpoint/path.', {
          sightingId,
        });
        res.status(502).json({
          error:
            'ImageKit returned a URL that does not match IMAGEKIT_URL_ENDPOINT. Confirm IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT belong to the same ImageKit account.',
          code: 'UNKNOWN',
          provider: 'imagekit',
        });
        return;
      }

      res.json({ url: returnedUrl, fileId: returnedFileId, provider: 'imagekit' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const isTimeout = msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort');
      console.error('[/api/sightings/upload-photo]', msg);
      res.status(isTimeout ? 504 : 502).json({
        error: isTimeout
          ? 'Photo upload timed out waiting for ImageKit. Please retry.'
          : 'Could not reach ImageKit to upload the photograph. Please retry.',
        code: isTimeout ? 'TIMEOUT' : 'NETWORK',
        provider: 'imagekit',
      });
    }
  });

  app.get('/api/sightings/cloud-photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({ error: authResult.error });
        return;
      }
      const user = authResult.user;
      const limitDecision = storageStatusLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({ error: 'Too many cloud photo checks.' });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({ error: 'ImageKit is not configured.', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }

      const sightingId = typeof req.query.sightingId === 'string' ? req.query.sightingId.trim() : '';
      if (!SIGHTING_ID_PATTERN.test(sightingId)) {
        res.status(400).json({ error: 'Invalid sightingId.' });
        return;
      }

      const requestedOwnerUid = typeof req.query.ownerUid === 'string' ? req.query.ownerUid.trim() : '';
      const targetOwnerUid = requestedOwnerUid || user.uid;
      if (!FIREBASE_UID_PATTERN.test(targetOwnerUid)) {
        res.status(400).json({ error: 'Invalid ownerUid.' });
        return;
      }
      if (targetOwnerUid !== user.uid && !user.isAdmin) {
        res.status(403).json({ error: 'You do not have permission to inspect another user’s uploads.' });
        return;
      }

      const folder = `/faunexis/sightings/${targetOwnerUid}`;
      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const listUrl = `https://api.imagekit.io/v1/files?path=${encodeURIComponent(folder)}&sort=DESC_CREATED&limit=100`;
      const listRes = await fetch(listUrl, {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!listRes.ok) {
        res.status(502).json({ error: `Could not query ImageKit (HTTP ${listRes.status}).` });
        return;
      }
      const files = (await listRes.json().catch(() => null)) as Array<{
        fileId?: unknown;
        filePath?: unknown;
        url?: unknown;
        isPrivateFile?: unknown;
      }> | null;
      if (!Array.isArray(files)) {
        res.json({ found: false });
        return;
      }

      const expectedEndpoint = ik.urlEndpoint.toLowerCase();
      const expectedPathPrefix = `${folder}/${sightingId}`;
      const matched = files.find((item) => {
        if (!item || item.isPrivateFile === true) return false;
        const fp = typeof item.filePath === 'string' ? item.filePath : '';
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        const fileId = typeof item.fileId === 'string' ? item.fileId.trim() : '';
        if (!fp.startsWith(expectedPathPrefix) || !IMAGEKIT_FILE_ID_PATTERN.test(fileId)) return false;
        const pathTail = fp.slice(expectedPathPrefix.length);
        if (!/^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)$/i.test(pathTail)) return false;
        if (!url.toLowerCase().startsWith(expectedEndpoint)) return false;
        const afterEndpoint = url.slice(expectedEndpoint.length);
        if (!afterEndpoint.startsWith(expectedPathPrefix)) return false;
        return /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(
          afterEndpoint.slice(expectedPathPrefix.length),
        );
      });

      if (!matched || typeof matched.url !== 'string' || typeof matched.fileId !== 'string') {
        res.json({ found: false });
        return;
      }

      res.json({
        found: true,
        url: matched.url.trim(),
        fileId: matched.fileId.trim(),
        provider: 'imagekit',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      console.warn('[/api/sightings/cloud-photo]', msg);
      res.status(502).json({ error: 'Could not check ImageKit for this sighting photo.' });
    }
  });

  app.delete('/api/sightings/photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({ error: authResult.error });
        return;
      }
      const user = authResult.user;
      const limitDecision = photoDeleteLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({ error: 'Too many delete requests.' });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({ error: 'ImageKit is not configured.' });
        return;
      }

      const rawFileId =
        typeof req.query.fileId === 'string'
          ? req.query.fileId.trim()
          : typeof (req.body as { fileId?: unknown } | null)?.fileId === 'string'
            ? ((req.body as { fileId: string }).fileId || '').trim()
            : '';
      if (!IMAGEKIT_FILE_ID_PATTERN.test(rawFileId)) {
        res.status(400).json({ error: 'Invalid fileId.' });
        return;
      }

      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const detailsRes = await fetch(
        `https://api.imagekit.io/v1/files/${encodeURIComponent(rawFileId)}/details`,
        {
          method: 'GET',
          headers: { Authorization: `Basic ${basicAuth}` },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (detailsRes.status === 404) {
        res.json({ deleted: true, alreadyGone: true });
        return;
      }
      if (!detailsRes.ok) {
        res.status(502).json({ error: 'Could not verify photo ownership before deletion.' });
        return;
      }
      const details = (await detailsRes.json().catch(() => null)) as { filePath?: unknown } | null;
      const filePath = typeof details?.filePath === 'string' ? details.filePath : '';
      const isOwnerPath = filePath.startsWith(`/faunexis/sightings/${user.uid}/`);
      const isAnySightingPath = filePath.startsWith('/faunexis/sightings/');
      if (!isOwnerPath && !(user.isAdmin && isAnySightingPath)) {
        res.status(403).json({ error: 'You do not have permission to delete this photograph.' });
        return;
      }

      const delRes = await fetch(
        `https://api.imagekit.io/v1/files/${encodeURIComponent(rawFileId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Basic ${basicAuth}` },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (!delRes.ok && delRes.status !== 404) {
        res.status(502).json({ error: 'Could not delete photograph from ImageKit.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      console.warn('[/api/sightings/photo DELETE]', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Could not delete photograph right now.' });
    }
  });

  app.post('/api/detections/upload-photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({
          error: authResult.error,
          code: authResult.status === 401 ? 'UNAUTHENTICATED' : authResult.status === 403 ? 'UNAUTHORIZED' : 'SERVER_ERROR',
        });
        return;
      }
      const user = authResult.user;

      const limitDecision = photoUploadLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many photo uploads in a short window. Please wait a moment and retry.',
          code: 'THROTTLED',
        });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({
          error:
            ik.configError ||
            'ImageKit is not configured on the server. Add IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT in Settings > Secrets.',
          code: 'STORAGE_NOT_CONFIGURED',
        });
        return;
      }

      const payload = req.body as Record<string, unknown> | null;
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({ error: 'Invalid upload request body.', code: 'INVALID_IMAGE' });
        return;
      }
      const detectionId = typeof payload.detectionId === 'string' ? payload.detectionId.trim() : '';
      if (!DETECTION_ID_PATTERN.test(detectionId)) {
        res.status(400).json({ error: 'Invalid detection identifier.', code: 'INVALID_IMAGE' });
        return;
      }

      const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.trim().toLowerCase() : '';
      const rawImage = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: 'Only JPEG, PNG, or WebP images are supported.', code: 'INVALID_IMAGE' });
        return;
      }
      const cleanBase64 = rawImage.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
      if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
        res.status(400).json({ error: 'Invalid base64 image payload.', code: 'INVALID_IMAGE' });
        return;
      }
      const byteLength = Math.floor((cleanBase64.length * 3) / 4);
      if (byteLength < MIN_IMAGE_BYTES || byteLength > MAX_SIGHTING_PHOTO_BYTES) {
        res.status(400).json({ error: 'Photograph must be between 100 bytes and 5 MB.', code: 'INVALID_IMAGE' });
        return;
      }
      const imageBytes = Buffer.from(cleanBase64, 'base64');
      if (!matchesImageSignature(imageBytes, mimeType)) {
        res.status(400).json({ error: 'File bytes do not match the declared image format.', code: 'INVALID_IMAGE' });
        return;
      }

      const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
      const folder = `/faunexis/detections/${user.uid}`;
      const form = new FormData();
      form.append('file', `data:${mimeType};base64,${cleanBase64}`);
      form.append('fileName', `${detectionId}.${ext}`);
      form.append('folder', folder);
      form.append('useUniqueFileName', 'true');
      form.append('isPrivateFile', 'false');

      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const uploadRes = await fetch('https://upload.imagekit.io/api/v1/files/upload', {
        method: 'POST',
        headers: { Authorization: `Basic ${basicAuth}` },
        body: form,
        signal: AbortSignal.timeout(20_000),
      });
      const uploadBody = (await uploadRes.json().catch(() => null)) as {
        url?: unknown;
        fileId?: unknown;
        message?: unknown;
      } | null;

      if (!uploadRes.ok) {
        const msg = typeof uploadBody?.message === 'string' ? uploadBody.message.slice(0, 180) : `HTTP ${uploadRes.status}`;
        console.warn('[/api/detections/upload-photo] ImageKit rejected upload:', {
          detectionId,
          status: uploadRes.status,
          msg,
        });
        const retryAfter = uploadRes.headers.get('retry-after');
        if (retryAfter) res.setHeader('Retry-After', retryAfter);
        const mappedStatus =
          uploadRes.status === 401 || uploadRes.status === 403
            ? 502
            : uploadRes.status === 429
              ? 429
              : uploadRes.status >= 400 && uploadRes.status < 500
                ? 400
                : 502;
        res.status(mappedStatus).json({
          error:
            uploadRes.status === 401 || uploadRes.status === 403
              ? 'ImageKit rejected the configured IMAGEKIT_PRIVATE_KEY. Verify it in Settings > Secrets.'
              : uploadRes.status === 429
                ? 'ImageKit rate limit reached temporarily. Please wait a moment and retry.'
                : `ImageKit upload failed (${msg}).`,
          code:
            uploadRes.status === 401 || uploadRes.status === 403
              ? 'UNAUTHORIZED'
              : uploadRes.status === 429
                ? 'THROTTLED'
                : 'NETWORK',
          provider: 'imagekit',
          httpStatus: uploadRes.status,
          serverMessage: msg,
        });
        return;
      }

      const returnedUrl = typeof uploadBody?.url === 'string' ? uploadBody.url.trim() : '';
      const returnedFileId = typeof uploadBody?.fileId === 'string' ? uploadBody.fileId.trim() : '';
      const expectedEndpoint = ik.urlEndpoint.toLowerCase();
      const expectedPathPrefix = `${folder}/${detectionId}`;
      const returnedEndpointMatches = returnedUrl.toLowerCase().startsWith(expectedEndpoint);
      const returnedAfterEndpoint = returnedEndpointMatches ? returnedUrl.slice(expectedEndpoint.length) : '';
      const urlValid =
        returnedUrl.length > 0 &&
        returnedUrl.length <= 1000 &&
        returnedEndpointMatches &&
        returnedAfterEndpoint.startsWith(expectedPathPrefix) &&
        /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(
          returnedAfterEndpoint.slice(expectedPathPrefix.length),
        );

      if (!urlValid || !IMAGEKIT_FILE_ID_PATTERN.test(returnedFileId)) {
        console.warn('[/api/detections/upload-photo] ImageKit URL did not match expected endpoint/path.', {
          detectionId,
        });
        res.status(502).json({
          error:
            'ImageKit returned a URL that does not match IMAGEKIT_URL_ENDPOINT. Confirm IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT belong to the same ImageKit account.',
          code: 'UNKNOWN',
          provider: 'imagekit',
        });
        return;
      }

      res.json({ url: returnedUrl, fileId: returnedFileId, provider: 'imagekit' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const isTimeout = msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort');
      console.error('[/api/detections/upload-photo]', msg);
      res.status(isTimeout ? 504 : 502).json({
        error: isTimeout
          ? 'Photo upload timed out waiting for ImageKit. Please retry.'
          : 'Could not reach ImageKit to upload the photograph. Please retry.',
        code: isTimeout ? 'TIMEOUT' : 'NETWORK',
        provider: 'imagekit',
      });
    }
  });

  app.get('/api/detections/cloud-photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({ error: authResult.error });
        return;
      }
      const user = authResult.user;
      const limitDecision = storageStatusLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({ error: 'Too many cloud photo checks.' });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({ error: 'ImageKit is not configured.', code: 'STORAGE_NOT_CONFIGURED' });
        return;
      }

      const detectionId = typeof req.query.detectionId === 'string' ? req.query.detectionId.trim() : '';
      if (!DETECTION_ID_PATTERN.test(detectionId)) {
        res.status(400).json({ error: 'Invalid detectionId.' });
        return;
      }

      // Strictly owner-only: detections are private user records and never accessible to other accounts
      const folder = `/faunexis/detections/${user.uid}`;
      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const listUrl = `https://api.imagekit.io/v1/files?path=${encodeURIComponent(folder)}&sort=DESC_CREATED&limit=100`;
      const listRes = await fetch(listUrl, {
        method: 'GET',
        headers: { Authorization: `Basic ${basicAuth}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!listRes.ok) {
        res.status(502).json({ error: `Could not query ImageKit (HTTP ${listRes.status}).` });
        return;
      }
      const files = (await listRes.json().catch(() => null)) as Array<{
        fileId?: unknown;
        filePath?: unknown;
        url?: unknown;
        isPrivateFile?: unknown;
      }> | null;
      if (!Array.isArray(files)) {
        res.json({ found: false });
        return;
      }

      const expectedEndpoint = ik.urlEndpoint.toLowerCase();
      const expectedPathPrefix = `${folder}/${detectionId}`;
      const matched = files.find((item) => {
        if (!item || item.isPrivateFile === true) return false;
        const fp = typeof item.filePath === 'string' ? item.filePath : '';
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        const fileId = typeof item.fileId === 'string' ? item.fileId.trim() : '';
        if (!fp.startsWith(expectedPathPrefix) || !IMAGEKIT_FILE_ID_PATTERN.test(fileId)) return false;
        const pathTail = fp.slice(expectedPathPrefix.length);
        if (!/^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)$/i.test(pathTail)) return false;
        if (!url.toLowerCase().startsWith(expectedEndpoint)) return false;
        const afterEndpoint = url.slice(expectedEndpoint.length);
        if (!afterEndpoint.startsWith(expectedPathPrefix)) return false;
        return /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(
          afterEndpoint.slice(expectedPathPrefix.length),
        );
      });

      if (!matched || typeof matched.url !== 'string' || typeof matched.fileId !== 'string') {
        res.json({ found: false });
        return;
      }

      res.json({
        found: true,
        url: matched.url.trim(),
        fileId: matched.fileId.trim(),
        provider: 'imagekit',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      console.warn('[/api/detections/cloud-photo]', msg);
      res.status(502).json({ error: 'Could not check ImageKit for this detection photo.' });
    }
  });

  app.delete('/api/detections/photo', async (req, res) => {
    try {
      const authResult = await verifyFirebaseBearerToken(req.headers.authorization);
      if (!authResult.user) {
        res.status(authResult.status).json({ error: authResult.error });
        return;
      }
      const user = authResult.user;
      const limitDecision = photoDeleteLimiter(`${user.uid}:${req.ip || 'unknown'}`);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({ error: 'Too many delete requests.' });
        return;
      }

      const ik = getImageKitConfig();
      if (!ik.configured) {
        res.status(503).json({ error: 'ImageKit is not configured.' });
        return;
      }

      const rawFileId =
        typeof req.query.fileId === 'string'
          ? req.query.fileId.trim()
          : typeof (req.body as { fileId?: unknown } | null)?.fileId === 'string'
            ? ((req.body as { fileId: string }).fileId || '').trim()
            : '';
      if (!IMAGEKIT_FILE_ID_PATTERN.test(rawFileId)) {
        res.status(400).json({ error: 'Invalid fileId.' });
        return;
      }

      const basicAuth = Buffer.from(`${ik.privateKey}:`).toString('base64');
      const detailsRes = await fetch(
        `https://api.imagekit.io/v1/files/${encodeURIComponent(rawFileId)}/details`,
        {
          method: 'GET',
          headers: { Authorization: `Basic ${basicAuth}` },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (detailsRes.status === 404) {
        res.json({ deleted: true, alreadyGone: true });
        return;
      }
      if (!detailsRes.ok) {
        res.status(502).json({ error: 'Could not verify photo ownership before deletion.' });
        return;
      }
      const details = (await detailsRes.json().catch(() => null)) as { filePath?: unknown } | null;
      const filePath = typeof details?.filePath === 'string' ? details.filePath : '';
      // Strictly owner-only: detections are private user data
      if (!filePath.startsWith(`/faunexis/detections/${user.uid}/`)) {
        res.status(403).json({ error: 'You do not have permission to delete this photograph.' });
        return;
      }

      const delRes = await fetch(
        `https://api.imagekit.io/v1/files/${encodeURIComponent(rawFileId)}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Basic ${basicAuth}` },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (!delRes.ok && delRes.status !== 404) {
        res.status(502).json({ error: 'Could not delete photograph from ImageKit.' });
        return;
      }
      res.json({ deleted: true });
    } catch (err) {
      console.warn('[/api/detections/photo DELETE]', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Could not delete photograph right now.' });
    }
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
        res.setHeader('X-Faunexis-Cache', 'HIT');
        res.setHeader('Server-Timing', 'conservation;dur=0');
        res.json(cached);
        return;
      }

      const t0 = performance.now();
      const info = await lookupConservationData(rawSci, rawCommon);
      const durationMs = Math.round(performance.now() - t0);
      conservationCache.set(cacheKey, info);
      res.setHeader('X-Faunexis-Cache', 'MISS');
      res.setHeader('Server-Timing', `conservation;dur=${durationMs}`);
      console.info(
        `[FAUNEXIS Perf] /api/conservation queryLen=${(rawSci || rawCommon).length} cache=MISS status=${info.statusCode} durationMs=${durationMs}`,
      );
      res.json(info);
    } catch (err) {
      console.error('[/api/conservation]', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Could not retrieve conservation status right now.' });
    }
  });

  app.post('/api/species-details', async (req, res) => {
    const reqStart = performance.now();
    const clientIp = req.ip || 'unknown';
    try {
      const limitDecision = speciesDetailsLimiter(clientIp);
      if (!limitDecision.allowed) {
        res.setHeader('Retry-After', String(limitDecision.retryAfterSec));
        res.status(429).json({
          error: 'Too many species details requests. Please wait briefly.',
          retryAfterSec: limitDecision.retryAfterSec,
        });
        return;
      }

      const payload = req.body as { species?: unknown } | null;
      const rawSpecies = Array.isArray(payload?.species) ? payload.species : [];
      if (rawSpecies.length === 0 || rawSpecies.length > 15) {
        res.status(400).json({ error: 'Provide between 1 and 15 species entries.' });
        return;
      }

      const requested: Array<{
        key: string;
        scientificName: string;
        commonName: string;
        biologicalCategory: string;
      }> = [];
      const seen = new Set<string>();

      for (const item of rawSpecies) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const sci = typeof obj.scientificName === 'string' ? obj.scientificName.trim().slice(0, 120) : '';
        const common = typeof obj.commonName === 'string' ? obj.commonName.trim().slice(0, 100) : '';
        const category =
          typeof obj.biologicalCategory === 'string' ? obj.biologicalCategory.trim().slice(0, 40) : 'Unknown';
        if (!sci && !common) continue;
        if ((sci && !TAXON_NAME_PATTERN.test(sci)) || (common && !TAXON_NAME_PATTERN.test(common))) {
          continue;
        }
        const key = makeSpeciesDetailsKey(sci, common, category);
        if (seen.has(key)) continue;
        seen.add(key);
        requested.push({ key, scientificName: sci, commonName: common, biologicalCategory: category });
      }

      if (requested.length === 0) {
        res.status(400).json({ error: 'No valid species names were provided.' });
        return;
      }

      const detailsByKey: Record<string, SpeciesDetailsEntry> = {};
      const missing: typeof requested = [];
      for (const sp of requested) {
        const cached = speciesDetailsCache.get(sp.key);
        if (cached) {
          detailsByKey[sp.key] = cached;
        } else {
          missing.push(sp);
        }
      }

      let modelUsed = 'cache';
      let geminiMs = 0;

      if (missing.length > 0) {
        const batchKey = missing
          .map((m) => m.key)
          .sort()
          .join('||');
        const geminiStart = performance.now();
        const batchOutcome = await speciesDetailsInFlight.run(batchKey, async () => {
          const ai = createAiClient(DETAILS_TIMEOUT_MS);
          const promptList = missing
            .map(
              (m, i) =>
                `${i + 1}. key="${m.key}" | commonName="${m.commonName || 'Unknown'}" | scientificName="${m.scientificName || ''}" | category="${m.biologicalCategory}"`,
            )
            .join('\n');

          const { result: interaction, model } = await executeVisionWithFailover({
            models: DETAILS_MODELS,
            breaker: detailsBreaker,
            maxRetriesPerModel: 0,
            maxInlineWaitSec: 3,
            onFallback: (fromModel, toModel, classified) => {
              console.warn(
                `[/api/species-details] ${fromModel} returned ${classified.code}; switching to ${toModel}.`,
              );
            },
            callModel: (modelName) =>
              ai.interactions.create(
                {
                  model: modelName,
                  system_instruction: SPECIES_DETAILS_SYSTEM_PROMPT,
                  store: false,
                  generation_config: {
                    thinking_level: getThinkingLevelForModel(modelName),
                  },
                  response_format: {
                    type: 'text',
                    mime_type: 'application/json',
                    schema: SPECIES_DETAILS_SCHEMA,
                  },
                  input: [
                    {
                      type: 'text',
                      text: `Return concise natural history details for each animal below:\n${promptList}`,
                    },
                  ],
                },
                { maxRetries: 0, timeout: DETAILS_TIMEOUT_MS },
              ),
          });

          const text = interaction.output_text?.trim();
          if (!text) {
            throw new Error('Empty response from species details service.');
          }
          const cleaned = text
            .replace(/^```json\s*/i, '')
            .replace(/^```\s*/i, '')
            .replace(/\s*```$/i, '')
            .trim();
          const parsed = JSON.parse(cleaned) as { items?: unknown[] };
          const out: Record<string, SpeciesDetailsEntry> = {};
          const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
          for (const raw of rawItems) {
            if (!raw || typeof raw !== 'object') continue;
            const r = raw as Record<string, unknown>;
            const rawKey = typeof r.key === 'string' ? r.key.trim().toLowerCase() : '';
            if (!rawKey) continue;
            const matched = missing.find((m) => m.key === rawKey);
            if (!matched) continue;
            const entry: SpeciesDetailsEntry = {
              naturalHabitat:
                typeof r.naturalHabitat === 'string' && r.naturalHabitat.trim()
                  ? r.naturalHabitat.trim().slice(0, 600)
                  : 'Natural habitat varies by region.',
              geographicDistribution:
                typeof r.geographicDistribution === 'string' && r.geographicDistribution.trim()
                  ? r.geographicDistribution.trim().slice(0, 600)
                  : 'Geographic distribution varies by population.',
              diet:
                typeof r.diet === 'string' && r.diet.trim()
                  ? r.diet.trim().slice(0, 500)
                  : 'Diet depends on species and local food availability.',
              behaviour:
                typeof r.behaviour === 'string' && r.behaviour.trim()
                  ? r.behaviour.trim().slice(0, 500)
                  : '',
              generalCharacteristics:
                typeof r.generalCharacteristics === 'string' && r.generalCharacteristics.trim()
                  ? r.generalCharacteristics.trim().slice(0, 800)
                  : 'No additional morphological notes available.',
              interestingFacts: Array.isArray(r.interestingFacts)
                ? r.interestingFacts
                    .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
                    .slice(0, 5)
                    .map((f) => f.trim().slice(0, 300))
                : [],
              generalThreats: Array.isArray(r.generalThreats)
                ? r.generalThreats
                    .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
                    .slice(0, 4)
                    .map((t) => t.trim().slice(0, 220))
                : [],
              protectionNotes:
                typeof r.protectionNotes === 'string' ? r.protectionNotes.trim().slice(0, 500) : '',
            };
            out[matched.key] = entry;
            speciesDetailsCache.set(matched.key, entry);
          }
          return { detailsByKey: out, model };
        });

        geminiMs = Math.round(performance.now() - geminiStart);
        modelUsed = batchOutcome.model;
        Object.assign(detailsByKey, batchOutcome.detailsByKey);
      }

      const totalMs = Math.round(performance.now() - reqStart);
      res.setHeader('Server-Timing', `gemini;dur=${geminiMs}, total;dur=${totalMs}`);
      res.setHeader('X-Faunexis-Cache', missing.length === 0 ? 'HIT' : 'MISS');
      console.info(
        `[FAUNEXIS Perf] /api/species-details requested=${requested.length} cached=${requested.length - missing.length} fetched=${missing.length} model=${modelUsed} geminiMs=${geminiMs} totalMs=${totalMs}`,
      );
      res.json({
        detailsByKey,
        _meta: {
          cachedCount: requested.length - missing.length,
          fetchedCount: missing.length,
          model: modelUsed,
          geminiMs,
          totalMs,
        },
      });
    } catch (err) {
      const classified = classifyUpstreamError(err);
      console.error('[/api/species-details]', classified.httpStatus, classified.code, classified.message);
      if (classified.retryAfterSec !== null) {
        res.setHeader('Retry-After', String(classified.retryAfterSec));
      }
      res.status(classified.httpStatus).json({
        error: classified.message,
        code: classified.code,
        retryable: classified.retryable,
      });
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
      const reqStart = performance.now();
      const imageHash = crypto.createHash('sha256').update(imageBytes).digest('hex');
      const includeDetails = payload.includeDetails === true;
      const cacheKey = includeDetails ? `${imageHash}:full` : `${imageHash}:fast`;
      const cached = analysisCache.get(cacheKey);
      if (cached) {
        const totalMs = Math.round(performance.now() - reqStart);
        res.setHeader('X-Faunexis-Cache', 'HIT');
        res.setHeader('X-Faunexis-Engine', 'cloud');
        res.setHeader('X-Faunexis-Model', cached.model);
        res.setHeader('Server-Timing', `gemini;dur=0, parse;dur=0, total;dur=${totalMs}`);
        res.json({
          ...cached.analysis,
          _meta: {
            engine: 'cloud',
            cached: true,
            model: cached.model,
            timings: { geminiMs: 0, parseMs: 0, totalMs },
          },
        });
        return;
      }

      // Only count new upstream calls against the per-IP upstream throttle (deduplicated requests share one call)
      if (!analysisInFlight.has(cacheKey)) {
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
        const items = payload.liveHints
          .slice(0, 15)
          .map((entry) => {
            const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
            const rawLabel = typeof item.label === 'string' ? item.label : '';
            const safeLabel = rawLabel
              .replace(/[^a-zA-Z0-9\s\-']/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 40);
            if (!safeLabel) return null;
            const rawConf =
              typeof item.confidence === 'number' && Number.isFinite(item.confidence)
                ? Math.min(1, Math.max(0, item.confidence))
                : 0;
            const pct = Math.round(rawConf * 100);
            return `${safeLabel} (${pct}%)`;
          })
          .filter((entry): entry is string => entry !== null);
        if (items.length > 0) {
          hintLine = ` Unverified on-device camera hints: ${items.join(', ')}. Verify independently and reject any false positives.`;
        }
      }

      let geminiMs = 0;
      let parseMs = 0;
      const outcome = await analysisInFlight.run(cacheKey, async () => {
        const ai = createAiClient(PRIMARY_VISION_TIMEOUT_MS);
        const gStart = performance.now();
        const { result: interaction, model } = await executeVisionWithFailover({
          models: VISION_MODELS,
          breaker: visionBreaker,
          maxRetriesPerModel: 0,
          maxInlineWaitSec: 3,
          onFallback: (fromModel, toModel, classified) => {
            console.warn(
              `[/api/analyze-image] ${fromModel} returned ${classified.code}; switching to ${toModel}.`,
            );
          },
          callModel: (modelName) =>
            ai.interactions.create(
              {
                model: modelName,
                system_instruction: includeDetails ? SYSTEM_PROMPT : PRIMARY_SYSTEM_PROMPT,
                store: false,
                generation_config: {
                  thinking_level: getThinkingLevelForModel(modelName),
                },
                response_format: {
                  type: 'text',
                  mime_type: 'application/json',
                  schema: includeDetails ? RESPONSE_SCHEMA : PRIMARY_RESPONSE_SCHEMA,
                },
                input: [
                  {
                    type: 'image',
                    mime_type: mimeType,
                    data: strippedBase64,
                  },
                  {
                    type: 'text',
                    text: includeDetails
                      ? `Check whether any real animal appears in this photograph. If present, locate and describe each distinct animal.${hintLine}`
                      : `Check whether any real animal appears in this photograph. If present, identify each distinct animal with bounding box and visible markings.${hintLine}`,
                  },
                ],
              },
              { maxRetries: 0, timeout: PRIMARY_VISION_TIMEOUT_MS },
            ),
        });
        geminiMs = Math.round(performance.now() - gStart);

        const pStart = performance.now();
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
        parseMs = Math.round(performance.now() - pStart);
        const entry = { analysis: sanitized, model };
        analysisCache.set(cacheKey, entry);
        return entry;
      });

      const totalMs = Math.round(performance.now() - reqStart);
      console.info(
        `[FAUNEXIS Perf] /api/analyze-image mode=${includeDetails ? 'full' : 'fast'} bytes=${byteLength} model=${outcome.model} status=${outcome.analysis.status} animals=${outcome.analysis.animals.length} geminiMs=${geminiMs} parseMs=${parseMs} totalMs=${totalMs}`,
      );

      res.setHeader('X-Faunexis-Cache', 'MISS');
      res.setHeader('X-Faunexis-Engine', 'cloud');
      res.setHeader('X-Faunexis-Model', outcome.model);
      res.setHeader('Server-Timing', `gemini;dur=${geminiMs}, parse;dur=${parseMs}, total;dur=${totalMs}`);
      res.json({
        ...outcome.analysis,
        _meta: {
          engine: 'cloud',
          cached: false,
          model: outcome.model,
          timings: { geminiMs, parseMs, totalMs },
        },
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
