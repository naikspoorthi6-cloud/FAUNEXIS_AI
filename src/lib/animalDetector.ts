import type { DetectedObject, ObjectDetection } from '@tensorflow-models/coco-ssd';

/**
 * Strict allowlist of genuine real-animal classes in COCO-SSD.
 * Non-animal classes (person, teddy bear, potted plant, car, chair, etc.) are always rejected.
 */
const ANIMAL_CLASS_LABELS: Record<string, string> = {
  bird: 'Bird',
  cat: 'Cat',
  dog: 'Dog',
  horse: 'Horse',
  sheep: 'Sheep',
  cow: 'Cow',
  elephant: 'Elephant',
  bear: 'Bear',
  zebra: 'Zebra',
  giraffe: 'Giraffe',
};

export interface RawAnimalDetection {
  rawClass: string;
  label: string;
  confidence: number;
  bbox: [number, number, number, number];
}

let cachedModel: ObjectDetection | null = null;
let cachedQuality: 'fast' | 'accurate' | null = null;
let loadingPromise: Promise<ObjectDetection> | null = null;
let activeBackend = 'webgl';

export function getDetectorBackend(): string {
  return activeBackend;
}

export function getLoadedAnimalDetector(): ObjectDetection | null {
  return cachedModel;
}

export async function loadAnimalDetector(
  quality: 'fast' | 'accurate' = 'fast',
): Promise<ObjectDetection> {
  if (cachedModel && cachedQuality === quality) {
    return cachedModel;
  }
  if (loadingPromise && cachedQuality === quality) {
    return loadingPromise;
  }

  cachedQuality = quality;
  loadingPromise = (async () => {
    const tf = await import('@tensorflow/tfjs');
    try {
      await tf.setBackend('webgl');
      await tf.ready();
      activeBackend = tf.getBackend() || 'webgl';
    } catch {
      await tf.setBackend('cpu');
      await tf.ready();
      activeBackend = tf.getBackend() || 'cpu';
    }

    const cocoSsd = await import('@tensorflow-models/coco-ssd');
    const base = quality === 'accurate' ? 'mobilenet_v2' : 'lite_mobilenet_v2';
    const model = await cocoSsd.load({ base });
    cachedModel = model;
    return model;
  })().catch((err) => {
    loadingPromise = null;
    cachedQuality = null;
    throw err;
  });

  return loadingPromise;
}

function filterAnimalPredictions(
  predictions: DetectedObject[],
  minScore: number,
): RawAnimalDetection[] {
  const animals: RawAnimalDetection[] = [];

  for (const pred of predictions) {
    const normalized = pred.class.toLowerCase().trim();
    const label = ANIMAL_CLASS_LABELS[normalized];
    if (!label) continue;
    if (pred.score < minScore) continue;
    const [x, y, width, height] = pred.bbox;
    if (width < 12 || height < 12) continue;
    animals.push({
      rawClass: normalized,
      label,
      confidence: pred.score,
      bbox: [x, y, width, height],
    });
  }

  return animals.sort((a, b) => b.confidence - a.confidence);
}

export async function detectAnimalsInVideo(
  video: HTMLVideoElement,
  model: ObjectDetection,
  minScore = 0.35,
): Promise<RawAnimalDetection[]> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return [];
  }
  const predictions: DetectedObject[] = await model.detect(video, 20, minScore);
  return filterAnimalPredictions(predictions, minScore);
}

export async function detectAnimalsInImage(
  source: HTMLImageElement | HTMLCanvasElement,
  model: ObjectDetection,
  minScore = 0.35,
): Promise<RawAnimalDetection[]> {
  const predictions: DetectedObject[] = await model.detect(source, 15, minScore);
  return filterAnimalPredictions(predictions, minScore);
}
