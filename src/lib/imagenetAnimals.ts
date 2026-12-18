import { IMAGENET_CLASSES } from '@tensorflow-models/mobilenet/dist/imagenet_classes';
import type { BiologicalCategory } from '../types/faunexis';

export interface ParsedImageNetAnimal {
  index: number;
  rawLabel: string;
  commonName: string;
  scientificName: string | null;
  category: BiologicalCategory;
}

const MAX_ANIMAL_CLASS_INDEX = 397;
const SCIENTIFIC_BINOMIAL_RE = /^[A-Z][a-z]+ [a-z]{2,}(?: [a-z]{2,})?$/;

const COCO_TO_CATEGORY: Record<string, BiologicalCategory> = {
  bird: 'Birds',
  cat: 'Mammals',
  dog: 'Mammals',
  horse: 'Mammals',
  sheep: 'Mammals',
  cow: 'Mammals',
  elephant: 'Mammals',
  bear: 'Mammals',
  zebra: 'Mammals',
  giraffe: 'Mammals',
};

export function categoryForCocoClass(rawClass: string): BiologicalCategory {
  return COCO_TO_CATEGORY[rawClass.toLowerCase().trim()] ?? 'Unknown';
}

export function categoryForImageNetIndex(index: number): BiologicalCategory | null {
  if (!Number.isInteger(index) || index < 0 || index > MAX_ANIMAL_CLASS_INDEX) {
    return null;
  }
  if (index <= 6 || (index >= 389 && index <= 397)) return 'Fish';
  if ((index >= 7 && index <= 24) || (index >= 80 && index <= 100) || (index >= 127 && index <= 146)) {
    return 'Birds';
  }
  if (index >= 25 && index <= 32) return 'Amphibians';
  if (index >= 33 && index <= 68) return 'Reptiles';
  if ((index >= 69 && index <= 79) || (index >= 107 && index <= 126) || (index >= 300 && index <= 329)) {
    return 'Invertebrates';
  }
  return 'Mammals';
}

function titleCase(text: string): string {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (word.includes('-')) {
        return word
          .split('-')
          .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
          .join('-');
      }
      return word[0].toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function parseImageNetAnimalLabel(
  index: number,
  rawLabel: string,
): ParsedImageNetAnimal | null {
  const category = categoryForImageNetIndex(index);
  if (!category) return null;

  const parts = rawLabel
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;

  // ImageNet places genuine Latin binomials in the trailing alias, except for domestic
  // dog/cat breed entries (151..268, 281..285) and Angora rabbit (332), which end with breed names.
  const isDomesticBreedEntry =
    (index >= 151 && index <= 268) || (index >= 281 && index <= 285) || index === 332;
  let scientificName: string | null = null;
  if (!isDomesticBreedEntry && parts.length >= 2) {
    const trailing = parts[parts.length - 1];
    if (SCIENTIFIC_BINOMIAL_RE.test(trailing)) {
      scientificName = trailing;
    }
  }

  const commonCandidate = parts.find((p) => p !== scientificName) ?? parts[0];
  return {
    index,
    rawLabel,
    commonName: titleCase(commonCandidate),
    scientificName,
    category,
  };
}

let labelToIndexCache: Map<string, number> | null = null;

function getLabelToIndexMap(): Map<string, number> {
  if (labelToIndexCache) return labelToIndexCache;
  const map = new Map<string, number>();
  for (const [key, label] of Object.entries(IMAGENET_CLASSES)) {
    const idx = Number(key);
    if (Number.isInteger(idx) && typeof label === 'string') {
      map.set(label.trim().toLowerCase(), idx);
    }
  }
  labelToIndexCache = map;
  return map;
}

export const IMAGENET_DOG_BREED_MIN = 151;
export const IMAGENET_DOG_BREED_MAX = 268;
export const IMAGENET_WILD_CANID_MIN = 269;
export const IMAGENET_WILD_CANID_MAX = 280;
export const IMAGENET_DOMESTIC_CAT_MIN = 281;
export const IMAGENET_DOMESTIC_CAT_MAX = 285;
export const IMAGENET_WILD_FELID_MIN = 286;
export const IMAGENET_WILD_FELID_MAX = 293;

export function getImageNetClassIndex(className: string): number | null {
  if (typeof className !== 'string' || !className.trim()) return null;
  const idx = getLabelToIndexMap().get(className.trim().toLowerCase());
  return idx === undefined ? null : idx;
}

export function formatImageNetShortName(className: string): string {
  const first = className.split(',')[0]?.trim() || className.trim();
  return titleCase(first);
}

/**
 * Resolves a MobileNet className strictly against ImageNet's 398 animal classes (0..397).
 * Returns null for all non-animal classes (e.g., teddy bear, statue, car, plant, person).
 */
export function resolveImageNetAnimal(className: string): ParsedImageNetAnimal | null {
  const idx = getImageNetClassIndex(className);
  if (idx === null) return null;
  return parseImageNetAnimalLabel(idx, className.trim());
}

export interface MobileNetPrediction {
  className: string;
  probability: number;
}

export interface EvaluatedClassification {
  status: 'identified' | 'uncertain' | 'no_animal';
  animal: ParsedImageNetAnimal | null;
  confidencePct: number;
  topNonAnimalLabel: string | null;
}

export const FALLBACK_IDENTIFIED_THRESHOLD = 0.48;
export const FALLBACK_UNCERTAIN_THRESHOLD = 0.30;

/**
 * Evaluates MobileNet predictions strictly so non-animal images never produce false positives.
 */
export function evaluateMobileNetPredictions(
  predictions: readonly MobileNetPrediction[],
): EvaluatedClassification {
  if (!Array.isArray(predictions) || predictions.length === 0) {
    return { status: 'no_animal', animal: null, confidencePct: 0, topNonAnimalLabel: null };
  }

  const sorted = [...predictions].sort((a, b) => b.probability - a.probability);
  const top = sorted[0];
  const topAnimal = resolveImageNetAnimal(top.className);

  // If the strongest overall match is clearly a non-animal object, refuse to guess an animal
  if (!topAnimal && top.probability >= 0.42) {
    const shortLabel = top.className.split(',')[0]?.trim() || null;
    return { status: 'no_animal', animal: null, confidencePct: 0, topNonAnimalLabel: shortLabel };
  }

  if (topAnimal) {
    const pct = Math.max(0, Math.min(100, Math.round(top.probability * 100)));
    if (top.probability >= FALLBACK_IDENTIFIED_THRESHOLD) {
      return { status: 'identified', animal: topAnimal, confidencePct: pct, topNonAnimalLabel: null };
    }
    if (top.probability >= FALLBACK_UNCERTAIN_THRESHOLD) {
      return { status: 'uncertain', animal: topAnimal, confidencePct: pct, topNonAnimalLabel: null };
    }
    return { status: 'no_animal', animal: null, confidencePct: pct, topNonAnimalLabel: null };
  }

  // Top match was a low-confidence non-animal; only surface a strong secondary animal as uncertain
  const bestAnimal = sorted
    .map((p) => ({ pred: p, parsed: resolveImageNetAnimal(p.className) }))
    .find((entry) => entry.parsed !== null);

  if (bestAnimal?.parsed && bestAnimal.pred.probability >= FALLBACK_IDENTIFIED_THRESHOLD) {
    return {
      status: 'uncertain',
      animal: bestAnimal.parsed,
      confidencePct: Math.round(bestAnimal.pred.probability * 100),
      topNonAnimalLabel: null,
    };
  }

  return { status: 'no_animal', animal: null, confidencePct: 0, topNonAnimalLabel: null };
}
