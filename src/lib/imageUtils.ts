export interface PreparedImage {
  dataUrl: string;
  base64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  thumbnailDataUrl: string;
  width: number;
  height: number;
}

const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_DIMENSION = 1280;
const THUMB_DIMENSION = 360;
const MAX_RAW_FILE_BYTES = 20 * 1024 * 1024;

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode this image file.'));
    img.src = src;
  });
}

function renderResizedDataUrl(
  source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
  quality: number,
): { dataUrl: string; width: number; height: number } {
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
  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width,
    height,
  };
}

export async function prepareImageFile(file: File): Promise<PreparedImage> {
  if (!file.type || !ACCEPTED_TYPES.has(file.type.toLowerCase())) {
    if (!file.type.startsWith('image/')) {
      throw new Error('Please choose a valid JPEG, PNG, or WebP photograph.');
    }
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Image file is larger than 20 MB. Please choose a smaller photograph.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const full = renderResizedDataUrl(
      img,
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      MAX_UPLOAD_DIMENSION,
      0.86,
    );
    const thumb = renderResizedDataUrl(
      img,
      img.naturalWidth || img.width,
      img.naturalHeight || img.height,
      THUMB_DIMENSION,
      0.72,
    );
    const base64 = full.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
    return {
      dataUrl: full.dataUrl,
      base64,
      mimeType: 'image/jpeg',
      thumbnailDataUrl: thumb.dataUrl,
      width: full.width,
      height: full.height,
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
  const full = renderResizedDataUrl(video, vw, vh, MAX_UPLOAD_DIMENSION, 0.88);
  const thumb = renderResizedDataUrl(video, vw, vh, THUMB_DIMENSION, 0.72);
  const base64 = full.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  return {
    dataUrl: full.dataUrl,
    base64,
    mimeType: 'image/jpeg',
    thumbnailDataUrl: thumb.dataUrl,
    width: full.width,
    height: full.height,
  };
}
