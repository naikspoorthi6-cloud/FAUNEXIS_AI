import type { ColorSwatch } from '../types/faunexis';

export interface PreparedImage {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  thumbnailDataUrl: string;
  width: number;
  height: number;
  /** Deterministic SHA-256 hex digest of the normalized image bytes (populated lazily if needed). */
  hash?: string;
  /** Client-side preprocessing duration in milliseconds (runtime telemetry only). */
  preprocessMs?: number;
}

const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_DIMENSION = 960;
const COMPACT_UPLOAD_DIMENSION = 800;
const TARGET_MAX_BASE64_CHARS = 380_000;
const HARD_MAX_BASE64_CHARS = 580_000;
const THUMB_DIMENSION = 320;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024;

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode this image file.'));
    img.src = src;
  });
}

function renderResizedToCanvas(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
): HTMLCanvasElement {
  const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight, 1));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function renderAdaptiveUploadWithThumb(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  srcWidth: number,
  srcHeight: number,
  initialQuality: number,
  thumbQuality: number,
): {
  dataUrl: string;
  base64: string;
  thumbnailDataUrl: string;
  width: number;
  height: number;
} {
  let uploadCanvas = renderResizedToCanvas(source, srcWidth, srcHeight, MAX_UPLOAD_DIMENSION);
  let dataUrl = uploadCanvas.toDataURL('image/jpeg', initialQuality);
  let base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');

  if (base64.length > TARGET_MAX_BASE64_CHARS) {
    dataUrl = uploadCanvas.toDataURL('image/jpeg', 0.7);
    base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  }
  if (base64.length > HARD_MAX_BASE64_CHARS) {
    const compactCanvas = renderResizedToCanvas(
      uploadCanvas,
      uploadCanvas.width,
      uploadCanvas.height,
      COMPACT_UPLOAD_DIMENSION,
    );
    releaseCanvas(uploadCanvas);
    uploadCanvas = compactCanvas;
    dataUrl = uploadCanvas.toDataURL('image/jpeg', 0.66);
    base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  }

  // Downscale thumbnail from the already-resized canvas instead of resampling the full original image
  const thumbCanvas = renderResizedToCanvas(
    uploadCanvas,
    uploadCanvas.width,
    uploadCanvas.height,
    THUMB_DIMENSION,
  );
  const thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', thumbQuality);
  const width = uploadCanvas.width;
  const height = uploadCanvas.height;
  releaseCanvas(thumbCanvas);
  releaseCanvas(uploadCanvas);

  return { dataUrl, base64, thumbnailDataUrl, width, height };
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function fnvFallbackHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `fnv_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${input.length}`;
}

export async function computeSha256HexFromBase64(base64: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof atob === 'function') {
      const bytes = base64ToBytes(base64);
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const view = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < view.length; i += 1) {
        hex += view[i].toString(16).padStart(2, '0');
      }
      return hex;
    }
  } catch {
    // Fall back when Web Crypto is unavailable in restricted contexts
  }
  return fnvFallbackHash(base64);
}

export async function ensureImageHash(image: PreparedImage): Promise<string> {
  if (image.hash) return image.hash;
  const hash = await computeSha256HexFromBase64(image.base64);
  image.hash = hash;
  return hash;
}

export async function prepareImageFile(file: File): Promise<PreparedImage> {
  const mime = (file.type || '').toLowerCase();
  const hasSupportedExt = /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '');
  if (!mime) {
    if (!hasSupportedExt) {
      throw new Error('Please choose a valid JPEG, PNG, or WebP photograph.');
    }
  } else if (!ACCEPTED_TYPES.has(mime) && mime !== 'image/jpg' && !mime.startsWith('image/')) {
    throw new Error('Please choose a valid JPEG, PNG, or WebP photograph.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Image file is larger than 20 MB. Please choose a smaller photograph.');
  }

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const prepared = renderAdaptiveUploadWithThumb(img, natW, natH, 0.78, 0.68);
    const hash = await computeSha256HexFromBase64(prepared.base64);
    const preprocessMs = Math.round(
      (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    );
    console.info(
      `[FAUNEXIS Perf] preprocess rawBytes=${file.size} outBase64Chars=${prepared.base64.length} dims=${prepared.width}x${prepared.height} preprocessMs=${preprocessMs}`,
    );
    return {
      dataUrl: prepared.dataUrl,
      base64: prepared.base64,
      mimeType: 'image/jpeg',
      thumbnailDataUrl: prepared.thumbnailDataUrl,
      width: prepared.width,
      height: prepared.height,
      hash,
      preprocessMs,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function captureVideoFrame(video: HTMLVideoElement): PreparedImage {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error('Camera feed is not ready yet.');
  }
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const prepared = renderAdaptiveUploadWithThumb(video, vw, vh, 0.78, 0.7);
  const preprocessMs = Math.round(
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
  );
  return {
    dataUrl: prepared.dataUrl,
    base64: prepared.base64,
    mimeType: 'image/jpeg',
    thumbnailDataUrl: prepared.thumbnailDataUrl,
    width: prepared.width,
    height: prepared.height,
    preprocessMs,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

function describeRgbColor(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lum = (max + min) / 2;
  const delta = max - min;
  const sat = delta === 0 ? 0 : delta / (255 - Math.abs(2 * lum - 255));

  if (lum < 42) return 'Dark Charcoal';
  if (lum > 220 && sat < 0.18) return 'Off White';
  if (sat < 0.14) return lum > 150 ? 'Light Gray' : 'Warm Gray';

  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = ((g - b) / delta) % 6;
    else if (max === g) hue = (b - r) / delta + 2;
    else hue = (r - g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  if (hue < 18 || hue >= 340) return lum < 110 ? 'Rust Brown' : 'Reddish';
  if (hue < 42) return lum < 120 ? 'Dark Brown' : 'Tawny Orange';
  if (hue < 65) return lum < 130 ? 'Olive Gold' : 'Golden Yellow';
  if (hue < 165) return lum < 100 ? 'Forest Green' : 'Green';
  if (hue < 210) return 'Teal Blue';
  if (hue < 255) return 'Blue';
  return 'Muted Plum';
}

export function extractDominantColors(
  source: HTMLImageElement | HTMLCanvasElement,
): { primaryColor: string; primaryColorHex: string; secondaryColors: ColorSwatch[] } {
  try {
    const sampleSize = 24;
    const canvas = document.createElement('canvas');
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no ctx');
    ctx.drawImage(source, 0, 0, sampleSize, sampleSize);
    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;

    const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const qr = Math.round(data[i] / 32) * 32;
      const qg = Math.round(data[i + 1] / 32) * 32;
      const qb = Math.round(data[i + 2] / 32) * 32;
      const key = `${qr},${qg},${qb}`;
      const prev = buckets.get(key);
      if (prev) {
        prev.r += data[i];
        prev.g += data[i + 1];
        prev.b += data[i + 2];
        prev.count += 1;
      } else {
        buckets.set(key, { r: data[i], g: data[i + 1], b: data[i + 2], count: 1 });
      }
    }

    const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
    const picked: { name: string; hex: string }[] = [];
    for (const bucket of sorted) {
      const r = bucket.r / bucket.count;
      const g = bucket.g / bucket.count;
      const b = bucket.b / bucket.count;
      const name = describeRgbColor(r, g, b);
      if (picked.some((p) => p.name === name)) continue;
      picked.push({ name, hex: rgbToHex(r, g, b) });
      if (picked.length >= 3) break;
    }

    if (picked.length > 0) {
      return {
        primaryColor: picked[0].name,
        primaryColorHex: picked[0].hex,
        secondaryColors: picked.slice(1),
      };
    }
  } catch {
    // Fall back to neutral swatch
  }
  return {
    primaryColor: 'Not clearly visible',
    primaryColorHex: '#5E6B62',
    secondaryColors: [],
  };
}
