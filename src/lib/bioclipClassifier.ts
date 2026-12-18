import type { BiologicalCategory } from '../types/faunexis';
import { halfToFloat, type BioClipMatch } from './wildlifeFusion';

/**
 * BioCLIP (Stevens et al., CVPR 2024, Imageomics Institute, MIT license)
 * Trained on TreeOfLife-10M (iNaturalist, BIOSCAN, Encyclopedia of Life).
 * Pinned to an immutable commit SHA for reproducible, verifiable downloads.
 */
const BIOCLIP_ONNX_REVISION = 'ca2ac3d62d33c341c3b97ea638428c9bb8f4e195';
const BIOCLIP_MODEL_URL = `https://huggingface.co/TomHarteveld/bioclip-vision-onnx/resolve/${BIOCLIP_ONNX_REVISION}/onnx/vision_model_quantized.onnx`;
const BIOCLIP_INDEX_META_URL = '/data/bioclip-wildlife-v1.json';
const BIOCLIP_INDEX_BIN_URL = '/data/bioclip-wildlife-v1.f16';
const BIOCLIP_EXPECTED_BYTES = 89_102_795;

/** Matches MODEL_CACHE_NAME in public/sw.js so service worker activation preserves the cached model. */
const MODEL_CACHE_NAME = 'faunexis-models-v1';

const CLIP_IMAGE_SIZE = 224;
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073] as const;
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711] as const;
const TTA_ASPECT_RATIO_THRESHOLD = 1.3;

export const BIOCLIP_MODEL_NAME = 'BioCLIP (TreeOfLife-10M)';

export type BioClipProgressCallback = (message: string, percent: number | null) => void;

interface SpeciesIndexMeta {
  version: number;
  dim: number;
  count: number;
  categories: BiologicalCategory[];
  species: Array<[string, string, number, string]>;
}

interface LoadedSpeciesIndex {
  dim: number;
  count: number;
  entries: Array<{
    commonName: string;
    scientificName: string;
    category: BiologicalCategory;
    family: string;
  }>;
  matrix: Float32Array;
}

type OrtModule = typeof import('onnxruntime-web/wasm');
type OrtSession = import('onnxruntime-web/wasm').InferenceSession;

let cachedOrt: OrtModule | null = null;
let cachedSession: OrtSession | null = null;
let sessionPromise: Promise<OrtSession> | null = null;
let cachedIndex: LoadedSpeciesIndex | null = null;
let indexPromise: Promise<LoadedSpeciesIndex> | null = null;
let modelBytesPromise: Promise<ArrayBuffer> | null = null;

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(0);
}

export async function isWildlifeModelCached(): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open(MODEL_CACHE_NAME);
    const match = await cache.match(BIOCLIP_MODEL_URL);
    return Boolean(match && match.ok);
  } catch {
    return false;
  }
}

async function fetchModelBytesWithCache(
  onProgress?: BioClipProgressCallback,
): Promise<ArrayBuffer> {
  if (modelBytesPromise) {
    onProgress?.('Downloading wildlife recognition model…', null);
    return modelBytesPromise;
  }

  modelBytesPromise = (async () => {
    // 1. Check Cache API first (instant, zero bandwidth, works completely offline)
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        const cached = await cache.match(BIOCLIP_MODEL_URL);
        if (cached && cached.ok) {
          onProgress?.('Loading cached wildlife recognition model…', 95);
          const buf = await cached.arrayBuffer();
          if (buf.byteLength > 10_000_000) {
            return buf;
          }
        }
      } catch {
        // Proceed to network fetch if Cache API is restricted (e.g. private browsing)
      }
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error(
        'The on-device wildlife recognition model (~85 MB) has not been downloaded yet. Connect briefly to download it once for offline use, or retry Cloud AI when back online.',
      );
    }

    onProgress?.(`Downloading wildlife recognition model (0 / ${formatMb(BIOCLIP_EXPECTED_BYTES)} MB)…`, 1);
    const response = await fetch(BIOCLIP_MODEL_URL, { mode: 'cors', credentials: 'omit' });
    if (!response.ok) {
      throw new Error(`Could not download the on-device wildlife model (HTTP ${response.status}).`);
    }

    const headerTotal = Number(response.headers.get('content-length') || '0');
    const totalBytes = headerTotal > 0 ? headerTotal : BIOCLIP_EXPECTED_BYTES;

    let buffer: ArrayBuffer;
    if (response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      let lastReportPct = -1;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          const pct = Math.min(99, Math.round((loaded / Math.max(1, totalBytes)) * 100));
          if (pct !== lastReportPct && (pct - lastReportPct >= 2 || pct === 99)) {
            lastReportPct = pct;
            onProgress?.(
              `Downloading wildlife model (${pct}% · ${formatMb(loaded)} / ${formatMb(totalBytes)} MB)…`,
              pct,
            );
          }
        }
      }

      const merged = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      buffer = merged.buffer;
    } else {
      buffer = await response.arrayBuffer();
    }

    if (headerTotal > 0 && buffer.byteLength !== headerTotal) {
      throw new Error('Wildlife model download was interrupted. Please try again.');
    }

    // Store completed model in Cache API for instant offline reuse on future scans
    if (typeof caches !== 'undefined') {
      try {
        const cache = await caches.open(MODEL_CACHE_NAME);
        await cache.put(
          BIOCLIP_MODEL_URL,
          new Response(buffer.slice(0), {
            status: 200,
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(buffer.byteLength),
            },
          }),
        );
      } catch {
        // Storage quota full — still usable in memory for this session
      }
    }

    return buffer;
  })().finally(() => {
    modelBytesPromise = null;
  });

  return modelBytesPromise;
}

async function loadSpeciesIndex(): Promise<LoadedSpeciesIndex> {
  if (cachedIndex) return cachedIndex;
  if (indexPromise) return indexPromise;

  indexPromise = (async () => {
    const [metaResp, binResp] = await Promise.all([
      fetch(BIOCLIP_INDEX_META_URL, { credentials: 'same-origin' }),
      fetch(BIOCLIP_INDEX_BIN_URL, { credentials: 'same-origin' }),
    ]);
    if (!metaResp.ok || !binResp.ok) {
      throw new Error('Could not load the wildlife species taxonomy index.');
    }
    const meta = (await metaResp.json()) as SpeciesIndexMeta;
    const raw = await binResp.arrayBuffer();
    const u16 = new Uint16Array(raw);
    if (u16.length !== meta.count * meta.dim) {
      throw new Error('Wildlife species index integrity check failed.');
    }
    const matrix = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i += 1) {
      matrix[i] = halfToFloat(u16[i]);
    }
    const entries = meta.species.map(([commonName, scientificName, catIdx, family]) => ({
      commonName,
      scientificName,
      category: meta.categories[catIdx] ?? 'Unknown',
      family,
    }));
    const loaded: LoadedSpeciesIndex = {
      dim: meta.dim,
      count: meta.count,
      entries,
      matrix,
    };
    cachedIndex = loaded;
    return loaded;
  })().catch((err) => {
    indexPromise = null;
    throw err;
  });

  return indexPromise;
}

async function loadBioClipSession(
  onProgress?: BioClipProgressCallback,
): Promise<{ ort: OrtModule; session: OrtSession }> {
  if (cachedOrt && cachedSession) {
    return { ort: cachedOrt, session: cachedSession };
  }
  if (sessionPromise) {
    onProgress?.('Initializing wildlife recognition model…', null);
    const session = await sessionPromise;
    return { ort: cachedOrt!, session };
  }

  sessionPromise = (async () => {
    const [ort, modelBytes] = await Promise.all([
      import('onnxruntime-web/wasm'),
      fetchModelBytesWithCache(onProgress),
    ]);
    cachedOrt = ort;
    // Serve WASM locally from /ort/ and force single-threaded SIMD so no COOP/COEP headers are needed
    ort.env.wasm.wasmPaths = '/ort/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;

    onProgress?.('Preparing wildlife recognition model…', null);
    const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    cachedSession = session;
    return session;
  })().catch((err) => {
    sessionPromise = null;
    throw err;
  });

  const session = await sessionPromise;
  return { ort: cachedOrt!, session };
}

function getSourceDimensions(source: HTMLImageElement | HTMLCanvasElement): { w: number; h: number } {
  if (source instanceof HTMLImageElement) {
    return { w: source.naturalWidth || source.width, h: source.naturalHeight || source.height };
  }
  return { w: source.width, h: source.height };
}

function renderClipViewToTensorData(
  source: HTMLImageElement | HTMLCanvasElement,
  mode: 'cover' | 'contain',
): Float32Array {
  const { w, h } = getSourceDimensions(source);
  const size = CLIP_IMAGE_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for wildlife preprocessing.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (mode === 'cover') {
    // Standard CLIP preprocessing: resize shortest edge to 224 and center-crop
    const scale = Math.max(size / Math.max(1, w), size / Math.max(1, h));
    const drawW = w * scale;
    const drawH = h * scale;
    const dx = (size - drawW) / 2;
    const dy = (size - drawH) / 2;
    ctx.drawImage(source, dx, dy, drawW, drawH);
  } else {
    // Aspect-ratio-preserving letterbox padded with CLIP mean RGB so wide/tall animals are not clipped
    ctx.fillStyle = 'rgb(123, 117, 104)';
    ctx.fillRect(0, 0, size, size);
    const scale = Math.min(size / Math.max(1, w), size / Math.max(1, h));
    const drawW = w * scale;
    const drawH = h * scale;
    const dx = (size - drawW) / 2;
    const dy = (size - drawH) / 2;
    ctx.drawImage(source, dx, dy, drawW, drawH);
  }

  const rgba = ctx.getImageData(0, 0, size, size).data;
  const hw = size * size;
  const nchw = new Float32Array(3 * hw);
  for (let i = 0; i < hw; i += 1) {
    const p = i * 4;
    nchw[i] = (rgba[p] / 255 - CLIP_MEAN[0]) / CLIP_STD[0];
    nchw[hw + i] = (rgba[p + 1] / 255 - CLIP_MEAN[1]) / CLIP_STD[1];
    nchw[2 * hw + i] = (rgba[p + 2] / 255 - CLIP_MEAN[2]) / CLIP_STD[2];
  }
  return nchw;
}

function l2Normalize(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const inv = 1 / (Math.sqrt(sumSq) || 1);
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i] * inv;
  }
  return out;
}

export async function embedImageWithBioClip(
  source: HTMLImageElement | HTMLCanvasElement,
  onProgress?: BioClipProgressCallback,
): Promise<Float32Array> {
  const { ort, session } = await loadBioClipSession(onProgress);
  const { w, h } = getSourceDimensions(source);
  const aspect = Math.max(w, h) / Math.max(1, Math.min(w, h));
  const modes: Array<'cover' | 'contain'> =
    aspect > TTA_ASPECT_RATIO_THRESHOLD ? ['cover', 'contain'] : ['cover'];

  const inputName = session.inputNames[0] || 'pixel_values';
  const outputName = session.outputNames[0] || 'image_embeds';

  let accumulated: Float32Array | null = null;
  for (const mode of modes) {
    const data = renderClipViewToTensorData(source, mode);
    const tensor = new ort.Tensor('float32', data, [1, 3, CLIP_IMAGE_SIZE, CLIP_IMAGE_SIZE]);
    const outputs = await session.run({ [inputName]: tensor });
    const rawVec = outputs[outputName].data as Float32Array;
    const normed = l2Normalize(rawVec);
    if (!accumulated) {
      accumulated = new Float32Array(normed.length);
    }
    for (let i = 0; i < normed.length; i += 1) {
      accumulated[i] += normed[i];
    }
  }

  return l2Normalize(accumulated!);
}

export async function classifyImageWithBioClip(
  source: HTMLImageElement | HTMLCanvasElement,
  options?: {
    topK?: number;
    onProgress?: BioClipProgressCallback;
    /** Optional secondary close-up crop whose embedding is blended with the full image. */
    blendCrop?: HTMLCanvasElement | null;
  },
): Promise<{ matches: BioClipMatch[]; catalogSize: number }> {
  const topK = options?.topK ?? 12;
  const [index, _ready] = await Promise.all([
    loadSpeciesIndex(),
    loadBioClipSession(options?.onProgress),
  ]);
  void _ready;

  options?.onProgress?.(`Comparing against ${index.count.toLocaleString()} wildlife species…`, null);
  let embedding = await embedImageWithBioClip(source);

  if (options?.blendCrop) {
    try {
      const cropEmb = await embedImageWithBioClip(options.blendCrop);
      const blended = new Float32Array(embedding.length);
      for (let i = 0; i < embedding.length; i += 1) {
        blended[i] = embedding[i] * 0.55 + cropEmb[i] * 0.45;
      }
      embedding = l2Normalize(blended);
    } catch {
      // Keep full-image embedding
    }
  }

  const { count, dim, matrix, entries } = index;
  const bestScores = new Float32Array(topK).fill(-2);
  const bestIndices = new Int32Array(topK).fill(-1);

  for (let i = 0; i < count; i += 1) {
    const base = i * dim;
    let dot = 0;
    for (let j = 0; j < dim; j += 1) {
      dot += embedding[j] * matrix[base + j];
    }
    if (dot <= bestScores[topK - 1]) continue;
    let pos = topK - 1;
    while (pos > 0 && dot > bestScores[pos - 1]) {
      bestScores[pos] = bestScores[pos - 1];
      bestIndices[pos] = bestIndices[pos - 1];
      pos -= 1;
    }
    bestScores[pos] = dot;
    bestIndices[pos] = i;
  }

  const matches: BioClipMatch[] = [];
  for (let k = 0; k < topK; k += 1) {
    const idx = bestIndices[k];
    if (idx < 0) continue;
    const entry = entries[idx];
    matches.push({
      commonName: entry.commonName,
      scientificName: entry.scientificName,
      category: entry.category,
      family: entry.family,
      cosine: bestScores[k],
    });
  }

  return { matches, catalogSize: count };
}

export async function preloadWildlifeModel(onProgress?: BioClipProgressCallback): Promise<number> {
  const [index] = await Promise.all([loadSpeciesIndex(), loadBioClipSession(onProgress)]);
  return index.count;
}
