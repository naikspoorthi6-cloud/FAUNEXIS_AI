import type { BiologicalCategory, SpeciesCandidate } from '../types/faunexis';
import {
  formatImageNetShortName,
  getImageNetClassIndex,
  IMAGENET_DOG_BREED_MAX,
  IMAGENET_DOG_BREED_MIN,
  IMAGENET_DOMESTIC_CAT_MAX,
  IMAGENET_DOMESTIC_CAT_MIN,
  IMAGENET_WILD_CANID_MAX,
  IMAGENET_WILD_CANID_MIN,
  IMAGENET_WILD_FELID_MAX,
  IMAGENET_WILD_FELID_MIN,
  resolveImageNetAnimal,
  type MobileNetPrediction,
} from './imagenetAnimals';

export interface BioClipMatch {
  commonName: string;
  scientificName: string;
  category: BiologicalCategory;
  family: string;
  cosine: number;
}

export interface FusedWildlifeDecision {
  status: 'identified' | 'uncertain' | 'no_animal';
  commonName: string;
  scientificName: string | null;
  breedOrSubspecies: string | null;
  category: BiologicalCategory;
  /** Calibrated integer 0..89 confidence estimate (on-device predictions are never 100% certain). */
  confidencePct: number;
  /** Up to 3 ranked possible species. */
  candidates: SpeciesCandidate[];
  /** Human-readable explanation of why the decision was made (ambiguity, domestic breed, etc.). */
  reason: string;
  /** Non-animal object label if rejected. */
  rejectedAsNonAnimal: string | null;
}

/**
 * ImageNet-1K classes (>397) representing natural habitats/enclosures rather than standalone objects.
 * A wild animal photographed against a coral reef or lakeside should not be rejected solely because
 * MobileNet focused on the scenery; standalone toys/objects/vehicles/text ARE rejected.
 */
const HABITAT_BACKGROUND_INDICES = new Set<number>([
  425, // barn
  489, // chainlink fence
  562, // fountain
  580, // greenhouse
  649, // megalith
  703, // park bench
  716, // picket fence
  825, // stone wall
  912, // worm fence
  958, // hay
  970, // alp
  971, // bubble
  972, // cliff
  973, // coral reef
  974, // geyser
  975, // lakeside
  976, // promontory
  977, // sandbar
  978, // seashore
  979, // valley
  980, // volcano
  984, // rapeseed
  985, // daisy
]);

/** Maximum confidence ever displayed for an on-device fallback prediction (never claims 100%). */
export const MAX_LOCAL_CONFIDENCE_PCT = 89;
/** Minimum BioCLIP cosine similarity to accept a match without strong cross-model agreement. */
export const MIN_BIOCLIP_COSINE = 0.242;
/** Calibrated threshold above which an on-device prediction is shown as a likely (unconfirmed) match. */
export const LOCAL_LIKELY_THRESHOLD_PCT = 66;
/** Effective softmax scale (lower than BioCLIP's raw 100 to prevent overconfident 99-100% scores). */
const CALIBRATED_SOFTMAX_SCALE = 48;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Decodes an IEEE-754 binary16 (float16) bit pattern into a JS float64.
 */
export function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? Number.NaN : s ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function getGenus(scientificName: string): string {
  return (scientificName.trim().split(/\s+/)[0] || '').toLowerCase();
}

function normalizeSpecies(scientificName: string): string {
  return scientificName.trim().toLowerCase().split(/\s+/).slice(0, 2).join(' ');
}

interface ParsedMobileNetSummary {
  topNonAnimal: { idx: number; label: string; prob: number; isHabitat: boolean } | null;
  totalAnimalMass: number;
  dogMass: number;
  topDogBreed: { name: string; prob: number } | null;
  wildCanidMass: number;
  catMass: number;
  topCatBreed: { name: string; prob: number } | null;
  wildFelidMass: number;
  wildAnimals: Array<{
    idx: number;
    commonName: string;
    scientificName: string | null;
    prob: number;
  }>;
}

function summarizeMobileNet(preds: readonly MobileNetPrediction[] | null | undefined): ParsedMobileNetSummary {
  const summary: ParsedMobileNetSummary = {
    topNonAnimal: null,
    totalAnimalMass: 0,
    dogMass: 0,
    topDogBreed: null,
    wildCanidMass: 0,
    catMass: 0,
    topCatBreed: null,
    wildFelidMass: 0,
    wildAnimals: [],
  };

  if (!Array.isArray(preds) || preds.length === 0) return summary;

  for (const pred of preds) {
    const prob = Number.isFinite(pred.probability) ? pred.probability : 0;
    if (prob <= 0) continue;
    const idx = getImageNetClassIndex(pred.className);
    if (idx === null) continue;

    if (idx > 397) {
      if (!summary.topNonAnimal || prob > summary.topNonAnimal.prob) {
        summary.topNonAnimal = {
          idx,
          label: formatImageNetShortName(pred.className),
          prob,
          isHabitat: HABITAT_BACKGROUND_INDICES.has(idx),
        };
      }
      continue;
    }

    summary.totalAnimalMass += prob;
    if (idx >= IMAGENET_DOG_BREED_MIN && idx <= IMAGENET_DOG_BREED_MAX) {
      summary.dogMass += prob;
      if (!summary.topDogBreed || prob > summary.topDogBreed.prob) {
        summary.topDogBreed = { name: formatImageNetShortName(pred.className), prob };
      }
      continue;
    }
    if (idx >= IMAGENET_DOMESTIC_CAT_MIN && idx <= IMAGENET_DOMESTIC_CAT_MAX) {
      summary.catMass += prob;
      if (!summary.topCatBreed || prob > summary.topCatBreed.prob) {
        summary.topCatBreed = { name: formatImageNetShortName(pred.className), prob };
      }
      continue;
    }

    if (idx >= IMAGENET_WILD_CANID_MIN && idx <= IMAGENET_WILD_CANID_MAX) {
      summary.wildCanidMass += prob;
    }
    if (idx >= IMAGENET_WILD_FELID_MIN && idx <= IMAGENET_WILD_FELID_MAX) {
      summary.wildFelidMass += prob;
    }

    const parsed = resolveImageNetAnimal(pred.className);
    if (parsed) {
      summary.wildAnimals.push({
        idx,
        commonName: parsed.commonName,
        scientificName: parsed.scientificName,
        prob,
      });
    }
  }

  // Prefer "Siberian Husky" over ImageNet's synonymous "Eskimo Dog" when both are predicted
  if (summary.topDogBreed && summary.topDogBreed.name.toLowerCase() === 'eskimo dog') {
    const husky = preds.find((p) => p.className.toLowerCase().includes('siberian husky'));
    if (husky && husky.probability >= 0.12) {
      summary.topDogBreed = { name: 'Siberian Husky', prob: summary.topDogBreed.prob + husky.probability };
    }
  }

  return summary;
}

/**
 * Matches a MobileNet wild animal prediction against a BioCLIP species candidate.
 * Returns a gentle additive cosine boost strictly bounded so MobileNet can break ties
 * between close species (e.g., Snow Leopard vs Lynx, American Alligator vs Crocodile)
 * without ever inventing a species absent from ImageNet (e.g., never forcing Beaver over Capybara).
 */
function computeCrossModelBoost(
  candidate: BioClipMatch,
  wildAnimals: ParsedMobileNetSummary['wildAnimals'],
): { boost: number; exactSpeciesProb: number } {
  const candSciFull = candidate.scientificName.trim().toLowerCase();
  // Never boost domestic dog/cat subspecies using wild-animal MobileNet detections
  // (e.g., MobileNet "timber wolf, Canis lupus" must not boost "Canis lupus familiaris").
  if (candSciFull.includes('familiaris') || candSciFull === 'felis catus') {
    return { boost: 0, exactSpeciesProb: 0 };
  }
  const candSci = normalizeSpecies(candidate.scientificName);
  const candGenus = getGenus(candidate.scientificName);
  const candCommonLower = candidate.commonName.toLowerCase();

  let bestBoost = 0;
  let exactSpeciesProb = 0;

  for (const wa of wildAnimals) {
    if (wa.prob < 0.25) continue;
    if (wa.scientificName) {
      const mnSci = normalizeSpecies(wa.scientificName);
      // Handle classic spelling variance in ImageNet (e.g. "Alligator mississipiensis")
      const sameSpecies =
        mnSci === candSci ||
        (getGenus(mnSci) === candGenus &&
          candSci.split(' ')[1]?.slice(0, 7) === mnSci.split(' ')[1]?.slice(0, 7));
      if (sameSpecies) {
        bestBoost = Math.max(bestBoost, 0.028 * wa.prob);
        exactSpeciesProb = Math.max(exactSpeciesProb, wa.prob);
        continue;
      }
      if (candGenus && getGenus(mnSci) === candGenus) {
        bestBoost = Math.max(bestBoost, 0.01 * wa.prob);
        continue;
      }
    }
    const mnCommon = wa.commonName.toLowerCase();
    if (mnCommon.length >= 4 && candCommonLower === mnCommon) {
      bestBoost = Math.max(bestBoost, 0.022 * wa.prob);
      exactSpeciesProb = Math.max(exactSpeciesProb, wa.prob);
    }
  }

  return { boost: Math.min(0.028, bestBoost), exactSpeciesProb };
}

function buildRankedCandidates(
  scored: Array<BioClipMatch & { score: number }>,
  topConfidencePct: number,
  limit = 3,
): SpeciesCandidate[] {
  const topSlice = scored.slice(0, limit);
  if (topSlice.length === 0) return [];
  const s0 = topSlice[0].score;
  return topSlice.map((entry, idx) => {
    if (idx === 0) {
      return {
        commonName: entry.commonName,
        scientificName: entry.scientificName,
        category: entry.category,
        confidencePct: topConfidencePct,
      };
    }
    const ratio = Math.exp((entry.score - s0) * 42);
    const pct = clamp(Math.round(topConfidencePct * ratio), 1, Math.max(1, topConfidencePct - 1));
    return {
      commonName: entry.commonName,
      scientificName: entry.scientificName,
      category: entry.category,
      confidencePct: pct,
    };
  });
}

/**
 * Fuses BioCLIP (TreeOfLife-10M, 1,564+ species) top-K matches with auxiliary MobileNet v2
 * signals (non-animal/toy rejection, domestic dog/cat breed guard, and close-pair tie-breaking).
 *
 * Notice COCO-SSD class labels are intentionally NOT accepted here so a 10-class detector
 * can never label an unfamiliar species (like a capybara) as "Bear" or "Sheep".
 */
export function fuseWildlifePredictions(
  bioClipTopK: readonly BioClipMatch[],
  mobileNetPreds?: readonly MobileNetPrediction[] | null,
): FusedWildlifeDecision {
  if (!Array.isArray(bioClipTopK) || bioClipTopK.length === 0) {
    return {
      status: 'no_animal',
      commonName: 'No Animal',
      scientificName: null,
      breedOrSubspecies: null,
      category: 'Unknown',
      confidencePct: 0,
      candidates: [],
      reason: 'No wildlife candidates were produced for this image.',
      rejectedAsNonAnimal: null,
    };
  }

  const mn = summarizeMobileNet(mobileNetPreds);
  const sortedBio = [...bioClipTopK].sort((a, b) => b.cosine - a.cosine).slice(0, 12);
  const rawTop = sortedBio[0];

  // 1. Standalone non-animal object / toy / artwork rejection (e.g., teddy bear, plush toy, car)
  if (mn.topNonAnimal && !mn.topNonAnimal.isHabitat) {
    const isToyOrPlush =
      mn.topNonAnimal.idx === 850 || // teddy bear
      mn.topNonAnimal.idx === 865 || // toyshop
      mn.topNonAnimal.idx === 916 || // web site
      mn.topNonAnimal.idx === 917; // comic book
    const rejectThreshold = isToyOrPlush ? 0.42 : 0.55;
    if (mn.topNonAnimal.prob >= rejectThreshold && mn.totalAnimalMass < 0.15) {
      return {
        status: 'no_animal',
        commonName: 'No Animal',
        scientificName: null,
        breedOrSubspecies: null,
        category: 'Unknown',
        confidencePct: 0,
        candidates: [],
        reason: `Rejected non-animal object (${mn.topNonAnimal.label}, ${Math.round(mn.topNonAnimal.prob * 100)}%).`,
        rejectedAsNonAnimal: mn.topNonAnimal.label,
      };
    }
  }

  // 2. Domestic dog guard (BioCLIP trains on wild TreeOfLife-10M and excludes domestic dog breeds)
  const isBioCanid =
    rawTop.family.toLowerCase() === 'canidae' || getGenus(rawTop.scientificName) === 'canis';
  if (
    mn.dogMass >= 0.5 &&
    mn.dogMass > mn.wildCanidMass * 2.2 &&
    (isBioCanid || rawTop.cosine < 0.335)
  ) {
    const dogConf = clamp(Math.round(58 + mn.dogMass * 32), 55, MAX_LOCAL_CONFIDENCE_PCT);
    const breed = mn.topDogBreed?.name ?? null;
    const candidates: SpeciesCandidate[] = [
      {
        commonName: breed ? `Domestic Dog (${breed})` : 'Domestic Dog',
        scientificName: 'Canis lupus familiaris',
        category: 'Mammals',
        confidencePct: dogConf,
      },
    ];
    for (const match of sortedBio) {
      if (candidates.length >= 3) break;
      if (normalizeSpecies(match.scientificName) === 'canis lupus' && match.commonName.toLowerCase().includes('domestic dog')) {
        continue;
      }
      if (match.family.toLowerCase() === 'canidae') {
        candidates.push({
          commonName: match.commonName,
          scientificName: match.scientificName,
          category: match.category,
          confidencePct: clamp(Math.round(dogConf * 0.35 / candidates.length), 4, dogConf - 8),
        });
      }
    }
    return {
      status: dogConf >= LOCAL_LIKELY_THRESHOLD_PCT ? 'identified' : 'uncertain',
      commonName: 'Domestic Dog',
      scientificName: 'Canis lupus familiaris',
      breedOrSubspecies: breed,
      category: 'Mammals',
      confidencePct: dogConf,
      candidates,
      reason: breed
        ? `Matched as a domestic dog (closest breed: ${breed}) rather than a wild canid.`
        : 'Matched as a domestic dog rather than a wild canid.',
      rejectedAsNonAnimal: null,
    };
  }

  // 3. Domestic cat guard (only when BioCLIP isn't strongly pointing to a wild big cat)
  const isBioBigCat =
    (getGenus(rawTop.scientificName) === 'panthera' || getGenus(rawTop.scientificName) === 'acinonyx') &&
    rawTop.cosine >= 0.335;
  if (
    mn.catMass >= 0.58 &&
    mn.wildFelidMass < 0.15 &&
    !isBioBigCat &&
    (rawTop.family.toLowerCase() === 'felidae' || rawTop.cosine < 0.31)
  ) {
    const catConf = clamp(Math.round(58 + mn.catMass * 32), 55, MAX_LOCAL_CONFIDENCE_PCT);
    const breed = mn.topCatBreed?.name ?? null;
    const candidates: SpeciesCandidate[] = [
      {
        commonName: breed ? `Domestic Cat (${breed})` : 'Domestic Cat',
        scientificName: 'Felis catus',
        category: 'Mammals',
        confidencePct: catConf,
      },
    ];
    for (const match of sortedBio) {
      if (candidates.length >= 3) break;
      if (match.scientificName.toLowerCase() === 'felis catus') continue;
      if (match.family.toLowerCase() === 'felidae') {
        candidates.push({
          commonName: match.commonName,
          scientificName: match.scientificName,
          category: match.category,
          confidencePct: clamp(Math.round(catConf * 0.3 / candidates.length), 3, catConf - 8),
        });
      }
    }
    return {
      status: catConf >= LOCAL_LIKELY_THRESHOLD_PCT ? 'identified' : 'uncertain',
      commonName: 'Domestic Cat',
      scientificName: 'Felis catus',
      breedOrSubspecies: breed,
      category: 'Mammals',
      confidencePct: catConf,
      candidates,
      reason: breed ? `Matched as a domestic cat (${breed}).` : 'Matched as a domestic cat.',
      rejectedAsNonAnimal: null,
    };
  }

  // 4. Score BioCLIP top-12 with gentle MobileNet cross-model agreement strictly within the top-12
  const scored = sortedBio
    .map((m) => {
      const { boost, exactSpeciesProb } = computeCrossModelBoost(m, mn.wildAnimals);
      return { ...m, score: m.cosine + boost, exactSpeciesProb };
    })
    .sort((a, b) => b.score - a.score);

  const best = scored[0];
  const second = scored[1];
  const gap = second ? best.score - second.score : 0.08;

  // 5. Out-of-distribution / empty-scene floor
  if (best.cosine < MIN_BIOCLIP_COSINE && best.exactSpeciesProb < 0.65) {
    return {
      status: 'no_animal',
      commonName: 'No Animal',
      scientificName: null,
      breedOrSubspecies: null,
      category: 'Unknown',
      confidencePct: 0,
      candidates: [],
      reason: 'Image similarity fell below the wildlife detection threshold.',
      rejectedAsNonAnimal: null,
    };
  }

  // 6. Temperature-calibrated softmax over top-12 combined with absolute similarity & margin
  const maxS = best.score;
  let expSum = 0;
  for (const entry of scored) {
    expSum += Math.exp((entry.score - maxS) * CALIBRATED_SOFTMAX_SCALE);
  }
  const probTop1 = expSum > 0 ? 1 / expSum : 0;

  const rawAbsScore = clamp((best.score - 0.24) / (0.37 - 0.24), 0, 1);
  // Modest corroboration floor when both BioCLIP #1 and MobileNet exact-species agree
  const absScore =
    best.scientificName === rawTop.scientificName && best.exactSpeciesProb >= 0.7
      ? Math.max(rawAbsScore, 0.65 * best.exactSpeciesProb)
      : rawAbsScore;
  const marginScore = clamp(0.26 + (gap / 0.055) * 0.74, 0.26, 1);
  let confidencePct = clamp(
    Math.round((0.46 * absScore + 0.3 * marginScore + 0.24 * probTop1) * 100),
    18,
    MAX_LOCAL_CONFIDENCE_PCT,
  );

  // 7. Ambiguity & low-signal guards — never present a close guess as a confident match
  const isNearTie = gap < 0.009;
  const isLowSignal = best.cosine < 0.295 && best.exactSpeciesProb < 0.7;
  if (isNearTie || isLowSignal) {
    confidencePct = Math.min(confidencePct, 62);
  }

  const isLikely = !isNearTie && !isLowSignal && confidencePct >= LOCAL_LIKELY_THRESHOLD_PCT;
  const candidates = buildRankedCandidates(scored, confidencePct, 3);

  const reason = isNearTie && second
    ? `Close visual match between ${best.commonName} and ${second.commonName}.`
    : isLowSignal
      ? 'Visual match signal is moderate; retry with Cloud AI to confirm the exact species.'
      : isLikely
        ? `Strongest on-device wildlife match is ${best.commonName} (unconfirmed estimate).`
        : 'Confidence is below the likely-match threshold; review the top possible species below.';

  return {
    status: isLikely ? 'identified' : 'uncertain',
    commonName: isLikely
      ? best.commonName
      : confidencePct >= 42
        ? `Possible ${best.commonName}`
        : 'Unidentified Animal',
    scientificName: isLikely ? best.scientificName : null,
    breedOrSubspecies: null,
    category: best.category,
    confidencePct,
    candidates,
    reason,
    rejectedAsNonAnimal: null,
  };
}

/**
 * Formats a compact top-3 candidates line that fits cleanly inside persisted Firestore text limits.
 */
export function formatTopCandidatesNote(
  candidates: readonly SpeciesCandidate[],
  suffix = 'On-device estimate — retry with Cloud AI to confirm.',
): string {
  if (candidates.length === 0) return suffix;
  const list = candidates
    .slice(0, 3)
    .map((c) => `${c.commonName} (${c.confidencePct}%)`)
    .join(', ');
  const combined = `Top matches: ${list}. ${suffix}`;
  return combined.length <= 238 ? combined : `Top matches: ${list}.`.slice(0, 238);
}
