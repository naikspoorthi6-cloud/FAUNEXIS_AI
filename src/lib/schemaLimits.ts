import type {
  AdditionalAnimalInfo,
  AnalysisResponse,
  AnalysisStatus,
  BiologicalCategory,
  ColorSwatch,
  ConservationStatusCode,
  DetectionSource,
  IdentifiedAnimal,
  PrimaryCategory,
  UserPreferences,
} from '../types/faunexis';

/**
 * Verbatim schema limits synchronized with firebase-blueprint.json and firestore.rules.
 */
export const SCHEMA_LIMITS = {
  idPattern: /^[a-zA-Z0-9_\-]+$/,
  hexPattern: /^#[0-9a-fA-F]{6}$/,
  datePattern: /^\d{4}-\d{2}-\d{2}$/,
  idMaxLength: 128,
  displayNameMaxLength: 80,
  summaryMessageMaxLength: 240,
  primaryNameMaxLength: 120,
  userNotesMaxLength: 500,
  maxAnimals: 15,
  commonNameMaxLength: 100,
  scientificNameMaxLength: 120,
  speciesMaxLength: 120,
  breedMaxLength: 120,
  confidenceNoteMaxLength: 240,
  primaryColorMaxLength: 50,
  colorSwatchNameMaxLength: 40,
  maxSecondaryColors: 6,
  patternsMaxLength: 300,
  appearanceMaxLength: 400,
  habitatMaxLength: 300,
  distributionMaxLength: 300,
  dietMaxLength: 300,
  behaviourMaxLength: 400,
  generalCharMaxLength: 500,
  maxFacts: 8,
  factMaxLength: 240,
  maxThreats: 6,
  threatMaxLength: 180,
  protectionNotesMaxLength: 400,
  minConfidenceThreshold: 0.3,
  maxConfidenceThreshold: 0.9,
  sightingAnimalNameMaxLength: 100,
  sightingLocationMaxLength: 140,
  sightingDescriptionMaxLength: 800,
  sightingPhotoUrlMaxLength: 1000,
  sightingPhotoFileIdMaxLength: 200,
  sightingPhotoFileIdPattern: /^[a-zA-Z0-9_\-./]+$/,
  sightingModerationNoteMaxLength: 400,
  standardUncertaintyKm: 2,
  sensitiveUncertaintyKm: 15,
} as const;

export const CONSERVATION_STATUS_META: Record<
  ConservationStatusCode,
  { label: string; isThreatened: boolean; isSensitive: boolean; description: string }
> = {
  EX: {
    label: 'Extinct',
    isThreatened: false,
    isSensitive: false,
    description: 'No reasonable doubt that the last individual has died.',
  },
  EW: {
    label: 'Extinct in the Wild',
    isThreatened: true,
    isSensitive: true,
    description: 'Known only to survive in cultivation, captivity, or naturalized populations outside historic range.',
  },
  CR: {
    label: 'Critically Endangered',
    isThreatened: true,
    isSensitive: true,
    description: 'Facing an extremely high risk of extinction in the wild.',
  },
  EN: {
    label: 'Endangered',
    isThreatened: true,
    isSensitive: true,
    description: 'Facing a very high risk of extinction in the wild.',
  },
  VU: {
    label: 'Vulnerable',
    isThreatened: true,
    isSensitive: true,
    description: 'Facing a high risk of extinction in the wild.',
  },
  NT: {
    label: 'Near Threatened',
    isThreatened: false,
    isSensitive: true,
    description: 'Close to qualifying for, or likely to qualify for, a threatened category in the near future.',
  },
  LC: {
    label: 'Least Concern',
    isThreatened: false,
    isSensitive: false,
    description: 'Evaluated and found to be relatively widespread and abundant.',
  },
  DD: {
    label: 'Data Deficient',
    isThreatened: false,
    isSensitive: false,
    description: 'Inadequate information to make a direct or indirect assessment of extinction risk.',
  },
  NE: {
    label: 'Not Evaluated',
    isThreatened: false,
    isSensitive: false,
    description: 'Not yet evaluated against IUCN Red List criteria.',
  },
  UNAVAILABLE: {
    label: 'Data Unavailable',
    isThreatened: false,
    isSensitive: false,
    description: 'No verified IUCN Red List record could be matched automatically for this name.',
  },
};

const VALID_CONSERVATION_CODES = new Set<ConservationStatusCode>(
  Object.keys(CONSERVATION_STATUS_META) as ConservationStatusCode[],
);

export function normalizeConservationCode(raw: unknown): ConservationStatusCode {
  if (typeof raw !== 'string') return 'UNAVAILABLE';
  const upper = raw.trim().toUpperCase();
  if (VALID_CONSERVATION_CODES.has(upper as ConservationStatusCode)) {
    return upper as ConservationStatusCode;
  }
  const map: Record<string, ConservationStatusCode> = {
    EXTINCT: 'EX',
    EXTINCT_IN_THE_WILD: 'EW',
    CRITICALLY_ENDANGERED: 'CR',
    ENDANGERED: 'EN',
    VULNERABLE: 'VU',
    NEAR_THREATENED: 'NT',
    LEAST_CONCERN: 'LC',
    DATA_DEFICIENT: 'DD',
    NOT_EVALUATED: 'NE',
  };
  return map[upper] ?? 'UNAVAILABLE';
}

export function isSensitiveConservationStatus(code: ConservationStatusCode): boolean {
  return CONSERVATION_STATUS_META[code]?.isSensitive ?? false;
}

export function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1000) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeImageDisplayUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)) {
    return true;
  }
  return isSafeHttpsUrl(value);
}

const FIREBASE_SIGHTING_URL_RE =
  /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/confident-monolith-9f6vf\.(firebasestorage\.app|appspot\.com)\/o\/sightings%2F[a-zA-Z0-9_%.\-/?=&]+$/;

const IMAGEKIT_SIGHTING_URL_RE =
  /^https:\/\/ik\.imagekit\.io\/[a-zA-Z0-9_\-]+\/faunexis\/sightings\/[a-zA-Z0-9_%.\-/?=&]+$/;

export function isValidSightingPhotoFileId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > SCHEMA_LIMITS.sightingPhotoFileIdMaxLength) {
    return false;
  }
  return SCHEMA_LIMITS.sightingPhotoFileIdPattern.test(value) && !value.includes('..');
}

export function isImageKitSightingUrl(value: unknown): value is string {
  return typeof value === 'string' && IMAGEKIT_SIGHTING_URL_RE.test(value);
}

export function isSafeSightingPhotoUrl(
  value: unknown,
  expectedOwnerUid?: string,
  expectedSightingId?: string,
): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > SCHEMA_LIMITS.sightingPhotoUrlMaxLength) {
    return false;
  }
  const isFirebase = FIREBASE_SIGHTING_URL_RE.test(value);
  const isImageKit = IMAGEKIT_SIGHTING_URL_RE.test(value);
  if (!isFirebase && !isImageKit) return false;

  if (expectedOwnerUid && expectedSightingId) {
    if (isFirebase) {
      const encodedPrefix = `/o/sightings%2F${encodeURIComponent(expectedOwnerUid)}%2F${encodeURIComponent(expectedSightingId)}.`;
      const idx = value.indexOf(encodedPrefix);
      if (idx === -1) return false;
      const suffix = value.slice(idx + encodedPrefix.length);
      return /^(jpg|jpeg|png|webp)\?[a-zA-Z0-9_%.\-&=]+$/.test(suffix);
    }
    const ikPrefix = `/faunexis/sightings/${encodeURIComponent(expectedOwnerUid)}/${encodeURIComponent(expectedSightingId)}`;
    const idx = value.indexOf(ikPrefix);
    if (idx === -1) return false;
    const suffix = value.slice(idx + ikPrefix.length);
    return /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(suffix);
  }
  return true;
}

const IMAGEKIT_DETECTION_URL_RE =
  /^https:\/\/ik\.imagekit\.io\/[a-zA-Z0-9_\-]+\/faunexis\/detections\/[a-zA-Z0-9_%.\-/?=&]+$/;

export function isImageKitDetectionUrl(value: unknown): value is string {
  return typeof value === 'string' && IMAGEKIT_DETECTION_URL_RE.test(value);
}

export function isSafeDetectionPhotoUrl(
  value: unknown,
  expectedOwnerUid?: string,
  expectedDetectionId?: string,
): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > SCHEMA_LIMITS.sightingPhotoUrlMaxLength) {
    return false;
  }
  if (!IMAGEKIT_DETECTION_URL_RE.test(value)) return false;

  if (expectedOwnerUid && expectedDetectionId) {
    const ikPrefix = `/faunexis/detections/${encodeURIComponent(expectedOwnerUid)}/${encodeURIComponent(expectedDetectionId)}`;
    const idx = value.indexOf(ikPrefix);
    if (idx === -1) return false;
    const suffix = value.slice(idx + ikPrefix.length);
    return /^(_[a-zA-Z0-9_\-]+)?\.(jpg|jpeg|png|webp)(\?[a-zA-Z0-9_%.\-&=]+)?$/.test(suffix);
  }
  return true;
}

/**
 * Protects wildlife locations before storing a public sighting document.
 * Sensitive species/habitats are snapped to a ~0.1 deg grid with bounded random offset
 * so the true location stays within an approximate 15 km radius without exposing coordinates.
 * Standard sightings are rounded to ~0.01 deg (~1.1 km) with a 2 km uncertainty radius.
 */
export function obfuscateCoordinates(
  lat: number,
  lng: number,
  isSensitive: boolean,
): {
  publicLat: number;
  publicLng: number;
  uncertaintyRadiusKm: number;
  locationObfuscated: boolean;
} {
  const safeLat = clampNumber(lat, -85, 85, 0);
  const safeLng = clampNumber(lng, -180, 180, 0);

  if (isSensitive) {
    const grid = 0.1;
    const snappedLat = Math.round(safeLat / grid) * grid;
    const snappedLng = Math.round(safeLng / grid) * grid;
    const jitterLat = (Math.random() - 0.5) * 0.12;
    const jitterLng = (Math.random() - 0.5) * 0.12;
    const publicLat = Number(clampNumber(snappedLat + jitterLat, -84.9, 84.9, 0).toFixed(2));
    const publicLng = Number(clampNumber(snappedLng + jitterLng, -179.9, 179.9, 0).toFixed(2));
    return {
      publicLat,
      publicLng,
      uncertaintyRadiusKm: SCHEMA_LIMITS.sensitiveUncertaintyKm,
      locationObfuscated: true,
    };
  }

  return {
    publicLat: Number(safeLat.toFixed(2)),
    publicLng: Number(safeLng.toFixed(2)),
    uncertaintyRadiusKm: SCHEMA_LIMITS.standardUncertaintyKm,
    locationObfuscated: false,
  };
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !SCHEMA_LIMITS.datePattern.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d &&
    y >= 1900 &&
    y <= 2100
  );
}

const VALID_CATEGORIES = new Set<BiologicalCategory>([
  'Mammals',
  'Birds',
  'Reptiles',
  'Amphibians',
  'Fish',
  'Invertebrates',
  'Unknown',
]);

const VALID_STATUSES = new Set<AnalysisStatus>([
  'no_animal',
  'identified',
  'multiple_identified',
  'uncertain',
  'poor_quality',
]);

export function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback.slice(0, maxLen);
  const trimmed = value.trim();
  if (!trimmed) return fallback.slice(0, maxLen);
  return trimmed.slice(0, maxLen);
}

export function clampNullableString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'unknown') {
    return null;
  }
  return trimmed.slice(0, maxLen);
}

export function sanitizeHex(value: unknown, fallback = '#4A5D52'): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (SCHEMA_LIMITS.hexPattern.test(trimmed)) return trimmed;
  }
  return fallback;
}

export function clampInt(value: unknown, min: number, max: number, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

export function isValidDocumentId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= SCHEMA_LIMITS.idMaxLength &&
    SCHEMA_LIMITS.idPattern.test(id)
  );
}

export function generateSafeId(prefix = 'det'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  const raw = `${prefix}_${Date.now().toString(36)}_${randomPart}`;
  return raw.replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, SCHEMA_LIMITS.idMaxLength);
}

export function sanitizeBoundingBox(raw: unknown): [number, number, number, number] {
  if (!Array.isArray(raw) || raw.length !== 4) return [0, 0, 1000, 1000];
  let ymin = clampNumber(raw[0], 0, 1000, 0);
  let xmin = clampNumber(raw[1], 0, 1000, 0);
  let ymax = clampNumber(raw[2], 0, 1000, 1000);
  let xmax = clampNumber(raw[3], 0, 1000, 1000);
  if (ymax < ymin) [ymin, ymax] = [ymax, ymin];
  if (xmax < xmin) [xmin, xmax] = [xmax, xmin];
  if (ymax - ymin < 10) ymax = Math.min(1000, ymin + 10);
  if (xmax - xmin < 10) xmax = Math.min(1000, xmin + 10);
  return [Math.round(ymin), Math.round(xmin), Math.round(ymax), Math.round(xmax)];
}

export function sanitizeAnimal(raw: unknown, index: number): IdentifiedAnimal {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const phys = (
    obj.physicalCharacteristics && typeof obj.physicalCharacteristics === 'object'
      ? obj.physicalCharacteristics
      : {}
  ) as Record<string, unknown>;
  const info = (
    obj.additionalInfo && typeof obj.additionalInfo === 'object' ? obj.additionalInfo : {}
  ) as Record<string, unknown>;

  const rawId = typeof obj.id === 'string' ? obj.id.replace(/[^a-zA-Z0-9_\-]/g, '') : '';
  const id = isValidDocumentId(rawId) ? rawId : `animal_${index + 1}`;

  const rawCat = typeof obj.biologicalCategory === 'string' ? obj.biologicalCategory.trim() : '';
  const biologicalCategory: BiologicalCategory = VALID_CATEGORIES.has(rawCat as BiologicalCategory)
    ? (rawCat as BiologicalCategory)
    : 'Unknown';

  const confidence = clampInt(obj.confidence, 0, 100, 0);
  const rawIdentStatus = obj.identificationStatus;
  const identificationStatus: 'identified' | 'uncertain' =
    rawIdentStatus === 'identified' && confidence >= 40 ? 'identified' : 'uncertain';

  const secondaryColors: ColorSwatch[] = Array.isArray(phys.secondaryColors)
    ? phys.secondaryColors
        .slice(0, SCHEMA_LIMITS.maxSecondaryColors)
        .map((item) => {
          const swatch = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          return {
            name: clampString(swatch.name, SCHEMA_LIMITS.colorSwatchNameMaxLength, 'Neutral'),
            hex: sanitizeHex(swatch.hex, '#7B877F'),
          };
        })
        .filter((s) => s.name.length > 0)
    : [];

  const interestingFacts: string[] = Array.isArray(info.interestingFacts)
    ? info.interestingFacts
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .slice(0, SCHEMA_LIMITS.maxFacts)
        .map((f) => f.trim().slice(0, SCHEMA_LIMITS.factMaxLength))
    : [];

  const additionalInfo: AdditionalAnimalInfo = {
    naturalHabitat: clampString(
      info.naturalHabitat,
      SCHEMA_LIMITS.habitatMaxLength,
      'Not reliably determinable without confirmed species identification.',
    ),
    geographicDistribution: clampString(
      info.geographicDistribution,
      SCHEMA_LIMITS.distributionMaxLength,
      'Not reliably determinable from this image alone.',
    ),
    diet: clampString(
      info.diet,
      SCHEMA_LIMITS.dietMaxLength,
      'Not reliably determinable without confirmed species identification.',
    ),
    generalCharacteristics: clampString(
      info.generalCharacteristics,
      SCHEMA_LIMITS.generalCharMaxLength,
      'Provide a clearer, closer photograph for fuller species details.',
    ),
    interestingFacts,
  };

  const behaviour = clampNullableString(info.behaviour, SCHEMA_LIMITS.behaviourMaxLength);
  if (behaviour) {
    additionalInfo.behaviour = behaviour;
  }

  if (Array.isArray(info.generalThreats)) {
    const threats = info.generalThreats
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .slice(0, SCHEMA_LIMITS.maxThreats)
      .map((t) => t.trim().slice(0, SCHEMA_LIMITS.threatMaxLength));
    if (threats.length > 0) {
      additionalInfo.generalThreats = threats;
    }
  }

  const protectionNotes = clampNullableString(
    info.protectionNotes,
    SCHEMA_LIMITS.protectionNotesMaxLength,
  );
  if (protectionNotes) {
    additionalInfo.protectionNotes = protectionNotes;
  }

  return {
    id,
    commonName: clampString(
      obj.commonName,
      SCHEMA_LIMITS.commonNameMaxLength,
      identificationStatus === 'uncertain' ? 'Unidentified Animal' : 'Unknown Animal',
    ),
    scientificName:
      identificationStatus === 'uncertain'
        ? null
        : clampNullableString(obj.scientificName, SCHEMA_LIMITS.scientificNameMaxLength),
    species:
      identificationStatus === 'uncertain'
        ? null
        : clampNullableString(obj.species, SCHEMA_LIMITS.speciesMaxLength),
    breedOrSubspecies:
      identificationStatus === 'uncertain'
        ? null
        : clampNullableString(obj.breedOrSubspecies, SCHEMA_LIMITS.breedMaxLength),
    identificationStatus,
    confidence,
    confidenceNote: clampString(
      obj.confidenceNote,
      SCHEMA_LIMITS.confidenceNoteMaxLength,
      'Confidence reflects visible cues in this photograph and is not a guarantee.',
    ),
    biologicalCategory,
    boundingBox: sanitizeBoundingBox(obj.boundingBox),
    physicalCharacteristics: {
      primaryColor: clampString(
        phys.primaryColor,
        SCHEMA_LIMITS.primaryColorMaxLength,
        'Not clearly visible',
      ),
      primaryColorHex: sanitizeHex(phys.primaryColorHex, '#5E6B62'),
      secondaryColors,
      patternsAndMarkings: clampString(
        phys.patternsAndMarkings,
        SCHEMA_LIMITS.patternsMaxLength,
        'No distinct markings clearly visible in this photograph.',
      ),
      approximateAppearance: clampString(
        phys.approximateAppearance,
        SCHEMA_LIMITS.appearanceMaxLength,
        'Only partial physical appearance is visible in the provided photograph.',
      ),
    },
    additionalInfo,
  };
}

export function sanitizeAnalysisResponse(raw: unknown): AnalysisResponse {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawStatus = typeof obj.status === 'string' ? obj.status.trim() : '';
  let status: AnalysisStatus = VALID_STATUSES.has(rawStatus as AnalysisStatus)
    ? (rawStatus as AnalysisStatus)
    : 'no_animal';

  const animals = Array.isArray(obj.animals)
    ? obj.animals.slice(0, SCHEMA_LIMITS.maxAnimals).map((a, i) => sanitizeAnimal(a, i))
    : [];

  if (status !== 'poor_quality') {
    if (animals.length === 0) {
      status = 'no_animal';
    } else if (animals.every((a) => a.identificationStatus === 'uncertain')) {
      status = 'uncertain';
    } else if (animals.length > 1) {
      status = 'multiple_identified';
    } else {
      status = 'identified';
    }
  } else if (animals.length > 0) {
    status = 'uncertain';
  }

  let defaultMessage = 'No Animal Found in This Image.';
  if (status === 'uncertain') {
    defaultMessage = 'Animal Detected, but Identification Uncertain.';
  } else if (status === 'poor_quality') {
    defaultMessage = 'Image quality is too low or unclear to reliably check for animals.';
  } else if (status === 'identified') {
    defaultMessage = `${animals[0].commonName} detected and analyzed.`;
  } else if (status === 'multiple_identified') {
    defaultMessage = `${animals.length} animals detected and analyzed.`;
  }

  const summaryMessage =
    status === 'no_animal'
      ? 'No Animal Found in This Image.'
      : status === 'uncertain'
        ? 'Animal Detected, but Identification Uncertain.'
        : clampString(obj.summaryMessage, SCHEMA_LIMITS.summaryMessageMaxLength, defaultMessage);

  return {
    status,
    summaryMessage,
    imageQualityNotes: clampNullableString(obj.imageQualityNotes, 240),
    animals: status === 'no_animal' || status === 'poor_quality' ? [] : animals,
  };
}

export function sanitizePreferences(raw: Partial<UserPreferences>): UserPreferences {
  return {
    savePhotosLocally: typeof raw.savePhotosLocally === 'boolean' ? raw.savePhotosLocally : true,
    autoSaveHistory: typeof raw.autoSaveHistory === 'boolean' ? raw.autoSaveHistory : true,
    confidenceThreshold: Number(
      clampNumber(
        raw.confidenceThreshold,
        SCHEMA_LIMITS.minConfidenceThreshold,
        SCHEMA_LIMITS.maxConfidenceThreshold,
        0.6,
      ).toFixed(2),
    ),
    modelQuality: raw.modelQuality === 'accurate' ? 'accurate' : 'fast',
    showBoundingBoxes: typeof raw.showBoundingBoxes === 'boolean' ? raw.showBoundingBoxes : true,
    showConfidence: typeof raw.showConfidence === 'boolean' ? raw.showConfidence : true,
  };
}

export function deriveRecordSummary(
  analysis: AnalysisResponse,
  source: DetectionSource,
  ownerId: string,
  hasLocalPhoto: boolean,
  isSaved: boolean,
  userNotes = '',
) {
  const count = analysis.animals.length;
  let primaryName = 'No Animal Found';
  let primaryCategory: PrimaryCategory = 'None';
  let primaryConfidence = 0;

  if (analysis.status === 'poor_quality') {
    primaryName = 'Unclear Image';
    primaryCategory = 'None';
  } else if (count === 1) {
    primaryName = analysis.animals[0].commonName;
    primaryCategory = analysis.animals[0].biologicalCategory;
    primaryConfidence = analysis.animals[0].confidence;
  } else if (count > 1) {
    const first = analysis.animals[0].commonName;
    const allSame = analysis.animals.every(
      (a) => a.commonName.toLowerCase() === first.toLowerCase(),
    );
    primaryName = allSame ? `${first} (${count})` : `${first} + ${count - 1} more`;
    primaryCategory = analysis.animals[0].biologicalCategory;
    primaryConfidence = Math.max(...analysis.animals.map((a) => a.confidence));
  }

  return {
    ownerId: clampString(ownerId, SCHEMA_LIMITS.idMaxLength, 'local'),
    status: analysis.status,
    summaryMessage: clampString(
      analysis.summaryMessage,
      SCHEMA_LIMITS.summaryMessageMaxLength,
      'Analysis complete.',
    ),
    source,
    animalCount: count,
    primaryName: clampString(primaryName, SCHEMA_LIMITS.primaryNameMaxLength, 'Detection'),
    primaryCategory,
    primaryConfidence: clampInt(primaryConfidence, 0, 100, 0),
    hasLocalPhoto,
    animals: analysis.animals.slice(0, SCHEMA_LIMITS.maxAnimals),
    isSaved,
    userNotes:
      typeof userNotes === 'string'
        ? userNotes.trim().slice(0, SCHEMA_LIMITS.userNotesMaxLength)
        : '',
  };
}
