import type { MobileNet } from '@tensorflow-models/mobilenet';
import type {
  AnalysisResponse,
  IdentifiedAnimal,
  LiveDetectionHint,
  SpeciesCandidate,
} from '../types/faunexis';
import {
  detectAnimalsInImage,
  getLoadedAnimalDetector,
  loadAnimalDetector,
  type RawAnimalDetection,
} from './animalDetector';
import {
  BIOCLIP_MODEL_NAME,
  classifyImageWithBioClip,
  type BioClipProgressCallback,
} from './bioclipClassifier';
import { extractDominantColors, loadImageElement, type PreparedImage } from './imageUtils';
import { sanitizeAnalysisResponse } from './schemaLimits';
import {
  formatTopCandidatesNote,
  fuseWildlifePredictions,
  type FusedWildlifeDecision,
} from './wildlifeFusion';

let cachedMobileNet: MobileNet | null = null;
let mobileNetPromise: Promise<MobileNet> | null = null;

/**
 * Loads MobileNet v2 strictly as a lightweight auxiliary guard for:
 * 1) Non-animal/toy/artwork rejection (e.g., teddy bear, plush toy, car, statue)
 * 2) Domestic dog/cat breed recognition (BioCLIP is trained on wild TreeOfLife-10M)
 * 3) Gentle close-species tie-breaking strictly inside BioCLIP's top matches
 * MobileNet never overrides BioCLIP with an ImageNet-only guess for a missing wildlife species.
 */
async function loadMobileNetGuard(): Promise<MobileNet> {
  if (cachedMobileNet) return cachedMobileNet;
  if (mobileNetPromise) return mobileNetPromise;

  mobileNetPromise = (async () => {
    const tf = await import('@tensorflow/tfjs');
    try {
      await tf.setBackend('webgl');
      await tf.ready();
    } catch {
      await tf.setBackend('cpu');
      await tf.ready();
    }
    const mobilenet = await import('@tensorflow-models/mobilenet');
    const model = await mobilenet.load({ version: 2, alpha: 1.0 });
    cachedMobileNet = model;
    return model;
  })().catch((err) => {
    mobileNetPromise = null;
    throw err;
  });

  return mobileNetPromise;
}

/**
 * Crops a normalized [ymin, xmin, ymax, xmax] region while strictly preserving aspect ratio
 * so wide or tall animals are never squashed before classification.
 */
function cropRegionToCanvas(
  img: HTMLImageElement,
  box: [number, number, number, number],
  paddingRatio = 0.12,
  maxDim = 640,
): HTMLCanvasElement {
  const [ymin, xmin, ymax, xmax] = box;
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const padY = (ymax - ymin) * paddingRatio;
  const padX = (xmax - xmin) * paddingRatio;
  const sx = Math.max(0, Math.floor(((xmin - padX) / 1000) * iw));
  const sy = Math.max(0, Math.floor(((ymin - padY) / 1000) * ih));
  const ex = Math.min(iw, Math.ceil(((xmax + padX) / 1000) * iw));
  const ey = Math.min(ih, Math.ceil(((ymax + padY) / 1000) * ih));
  const sw = Math.max(16, ex - sx);
  const sh = Math.max(16, ey - sy);

  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(16, Math.round(sw * scale));
  canvas.height = Math.max(16, Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

function pixelBoxToNormalized(
  bbox: [number, number, number, number],
  width: number,
  height: number,
): [number, number, number, number] {
  const [x, y, w, h] = bbox;
  const ymin = Math.max(0, Math.min(1000, Math.round((y / Math.max(1, height)) * 1000)));
  const xmin = Math.max(0, Math.min(1000, Math.round((x / Math.max(1, width)) * 1000)));
  const ymax = Math.max(ymin + 10, Math.min(1000, Math.round(((y + h) / Math.max(1, height)) * 1000)));
  const xmax = Math.max(xmin + 10, Math.min(1000, Math.round(((x + w) / Math.max(1, width)) * 1000)));
  return [ymin, xmin, ymax, xmax];
}

function boxAreaFraction(box: [number, number, number, number]): number {
  const [ymin, xmin, ymax, xmax] = box;
  return ((ymax - ymin) * (xmax - xmin)) / 1_000_000;
}

function boxIoU(a: [number, number, number, number], b: [number, number, number, number]): number {
  const interY = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const interX = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const inter = interY * interX;
  if (inter <= 0) return 0;
  const areaA = (a[2] - a[0]) * (a[3] - a[1]);
  const areaB = (b[2] - b[0]) * (b[3] - b[1]);
  return inter / Math.max(1, areaA + areaB - inter);
}

/**
 * Selects distinct, non-overlapping bounding boxes from COCO-SSD purely for localization.
 * COCO-SSD's 10-class labels are intentionally discarded and never shown as species names.
 */
function selectDistinctBoxes(
  detections: readonly RawAnimalDetection[],
  iw: number,
  ih: number,
): Array<[number, number, number, number]> {
  const kept: Array<[number, number, number, number]> = [];
  for (const det of detections) {
    if (det.confidence < 0.42) continue;
    const norm = pixelBoxToNormalized(det.bbox, iw, ih);
    if (boxAreaFraction(norm) < 0.025) continue;
    if (kept.some((existing) => boxIoU(existing, norm) >= 0.4)) continue;
    kept.push(norm);
    if (kept.length >= 6) break;
  }
  return kept;
}

function buildWildlifeAnimalRecord(params: {
  index: number;
  decision: FusedWildlifeDecision;
  boundingBox: [number, number, number, number];
  colors: ReturnType<typeof extractDominantColors>;
  catalogSize: number;
  localized: boolean;
}): IdentifiedAnimal {
  const { index, decision, boundingBox, colors, catalogSize, localized } = params;
  const isLikely = decision.status === 'identified';
  const candidatesLine = formatTopCandidatesNote(decision.candidates);
  const top3Text = decision.candidates
    .map((c, i) => `${i + 1}. ${c.commonName} (${c.scientificName}, ${c.confidencePct}%)`)
    .join('; ');

  return {
    id: `local_animal_${index + 1}`,
    commonName: decision.commonName,
    scientificName: isLikely ? decision.scientificName : null,
    species: isLikely ? decision.scientificName : null,
    breedOrSubspecies: isLikely ? decision.breedOrSubspecies : null,
    identificationStatus: decision.status === 'identified' ? 'identified' : 'uncertain',
    confidence: decision.confidencePct,
    confidenceNote: candidatesLine,
    biologicalCategory: decision.category,
    boundingBox,
    physicalCharacteristics: {
      primaryColor: colors.primaryColor,
      primaryColorHex: colors.primaryColorHex,
      secondaryColors: colors.secondaryColors,
      patternsAndMarkings:
        'Detailed coat, pattern, and marking descriptions require Cloud AI analysis.',
      approximateAppearance: localized
        ? `Localized on-device and classified with ${BIOCLIP_MODEL_NAME} across ${catalogSize.toLocaleString()} wildlife species. Retry with Cloud AI to confirm.`
        : `Classified on-device with ${BIOCLIP_MODEL_NAME} across ${catalogSize.toLocaleString()} wildlife species. Exact bounding box and visual description require Cloud AI.`,
    },
    additionalInfo: {
      naturalHabitat:
        'Detailed habitat notes require Cloud AI analysis. When online, check the verified conservation card below for likely matches.',
      geographicDistribution: 'Unavailable in on-device fallback mode. Retry with Cloud AI when available.',
      diet: 'Unavailable in on-device fallback mode. Retry with Cloud AI when available.',
      generalCharacteristics: top3Text
        ? `${decision.reason} Top on-device matches: ${top3Text}. This is an unconfirmed AI estimate.`
        : `${decision.reason} This is an unconfirmed on-device AI estimate.`,
      interestingFacts: [],
    },
  };
}

export interface LocalFallbackResult {
  analysis: AnalysisResponse;
  candidatesByAnimalId: Record<string, SpeciesCandidate[]>;
  modelLabel: string;
  catalogSize: number;
}

export async function runLocalFallbackDetection(
  image: PreparedImage,
  options: {
    liveHints?: LiveDetectionHint[];
    onProgress?: BioClipProgressCallback;
  } = {},
): Promise<LocalFallbackResult> {
  const img = await loadImageElement(image.dataUrl);
  const iw = img.naturalWidth || img.width || image.width;
  const ih = img.naturalHeight || img.height || image.height;

  // Reuse an already-initialized COCO-SSD model when available (e.g. from Live Camera)
  const existingCoco = getLoadedAnimalDetector();
  const cocoPromise = existingCoco
    ? Promise.resolve(existingCoco)
    : loadAnimalDetector('accurate')
        .catch(() => loadAnimalDetector('fast'))
        .catch(() => null);
  const mobileNetPromiseLocal = loadMobileNetGuard().catch(() => null);

  // Primary classifier: BioCLIP (TreeOfLife-10M, 1,564 global wildlife species)
  // If BioCLIP cannot load (e.g. offline before first download), throw honestly rather than
  // emitting a misleading 10-class COCO-SSD label.
  const fullBio = await classifyImageWithBioClip(img, {
    topK: 12,
    onProgress: options.onProgress,
  });

  const [cocoModel, mobileNetModel] = await Promise.all([cocoPromise, mobileNetPromiseLocal]);

  let distinctBoxes: Array<[number, number, number, number]> = [];
  if (cocoModel) {
    try {
      const raw = await detectAnimalsInImage(img, cocoModel, 0.35);
      distinctBoxes = selectDistinctBoxes(raw, iw, ih);
    } catch {
      distinctBoxes = [];
    }
  }

  const candidatesByAnimalId: Record<string, SpeciesCandidate[]> = {};

  // Case 1: Multiple distinct animals localized — classify each aspect-ratio-preserved crop
  if (distinctBoxes.length >= 2) {
    const animals: IdentifiedAnimal[] = [];
    for (let i = 0; i < distinctBoxes.length; i += 1) {
      const normBox = distinctBoxes[i];
      const crop = cropRegionToCanvas(img, normBox, 0.12, 640);
      const [cropBio, cropMn] = await Promise.all([
        classifyImageWithBioClip(crop, { topK: 12 }),
        mobileNetModel ? mobileNetModel.classify(crop, 5).catch(() => null) : Promise.resolve(null),
      ]);
      const decision = fuseWildlifePredictions(cropBio.matches, cropMn);
      if (decision.status === 'no_animal') continue;

      const colors = extractDominantColors(crop);
      const record = buildWildlifeAnimalRecord({
        index: animals.length,
        decision,
        boundingBox: normBox,
        colors,
        catalogSize: fullBio.catalogSize,
        localized: true,
      });
      candidatesByAnimalId[record.id] = decision.candidates;
      animals.push(record);
    }

    if (animals.length > 0) {
      const allUncertain = animals.every((a) => a.identificationStatus === 'uncertain');
      const modelLabel = `${BIOCLIP_MODEL_NAME} · ${fullBio.catalogSize.toLocaleString()} species`;
      return {
        analysis: sanitizeAnalysisResponse({
          status: allUncertain ? 'uncertain' : animals.length > 1 ? 'multiple_identified' : 'identified',
          summaryMessage: allUncertain
            ? 'Animal Detected, but Identification Uncertain.'
            : animals.length === 1
              ? `Likely ${animals[0].commonName} (unconfirmed on-device prediction).`
              : `${animals.length} animals predicted on-device (unconfirmed).`,
          imageQualityNotes:
            'Analyzed on-device with BioCLIP because Cloud AI was unavailable. Predictions are unconfirmed estimates — retry with Cloud AI for full confirmation and traits.',
          animals,
        }),
        candidatesByAnimalId,
        modelLabel,
        catalogSize: fullBio.catalogSize,
      };
    }
  }

  // Case 2: Single subject or unlocalized wildlife (e.g. capybara, deer, crocodile, fish, insect)
  const singleBox = distinctBoxes.length === 1 ? distinctBoxes[0] : null;
  const shouldBlendCrop = Boolean(singleBox && boxAreaFraction(singleBox) < 0.42);
  let bioMatches = fullBio.matches;
  let colorSource: HTMLImageElement | HTMLCanvasElement = img;

  if (shouldBlendCrop && singleBox) {
    const crop = cropRegionToCanvas(img, singleBox, 0.14, 640);
    colorSource = crop;
    try {
      const blended = await classifyImageWithBioClip(img, { topK: 12, blendCrop: crop });
      bioMatches = blended.matches;
    } catch {
      // Keep full-image matches
    }
  } else if (singleBox) {
    colorSource = cropRegionToCanvas(img, singleBox, 0.06, 256);
  }

  const mnPreds = mobileNetModel
    ? await mobileNetModel.classify(img, 5).catch(() => null)
    : null;

  const decision = fuseWildlifePredictions(bioMatches, mnPreds);
  const modelLabel = `${BIOCLIP_MODEL_NAME} · ${fullBio.catalogSize.toLocaleString()} species`;

  if (decision.status === 'no_animal') {
    return {
      analysis: sanitizeAnalysisResponse({
        status: 'no_animal',
        summaryMessage: 'No Animal Found in This Image.',
        imageQualityNotes: decision.rejectedAsNonAnimal
          ? `On-device check detected a non-animal subject (${decision.rejectedAsNonAnimal}). Retry with Cloud AI if a real animal is visible.`
          : `No wildlife species could be confirmed on-device across ${fullBio.catalogSize.toLocaleString()} species. Retry with Cloud AI when available for distant, rare, or partial sightings.`,
        animals: [],
      }),
      candidatesByAnimalId,
      modelLabel,
      catalogSize: fullBio.catalogSize,
    };
  }

  const normBox = singleBox ?? options.liveHints?.[0]?.boundingBox ?? [60, 60, 940, 940];
  const colors = extractDominantColors(colorSource);
  const animal = buildWildlifeAnimalRecord({
    index: 0,
    decision,
    boundingBox: normBox,
    colors,
    catalogSize: fullBio.catalogSize,
    localized: Boolean(singleBox),
  });
  candidatesByAnimalId[animal.id] = decision.candidates;

  return {
    analysis: sanitizeAnalysisResponse({
      status: decision.status === 'identified' ? 'identified' : 'uncertain',
      summaryMessage:
        decision.status === 'identified'
          ? `Likely ${decision.commonName} (unconfirmed on-device prediction).`
          : 'Animal Detected, but Identification Uncertain.',
      imageQualityNotes:
        'Analyzed on-device with BioCLIP because Cloud AI was unavailable. Predictions are unconfirmed estimates — retry with Cloud AI for full confirmation and traits.',
      animals: [animal],
    }),
    candidatesByAnimalId,
    modelLabel,
    catalogSize: fullBio.catalogSize,
  };
}
