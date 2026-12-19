export type BiologicalCategory =
  | 'Mammals'
  | 'Birds'
  | 'Reptiles'
  | 'Amphibians'
  | 'Fish'
  | 'Invertebrates'
  | 'Unknown';

export type PrimaryCategory = BiologicalCategory | 'None';

export type AnalysisStatus =
  | 'no_animal'
  | 'identified'
  | 'multiple_identified'
  | 'uncertain'
  | 'poor_quality';

export type DetectionSource = 'upload' | 'camera';

export interface ColorSwatch {
  name: string;
  hex: string;
}

export interface PhysicalCharacteristics {
  primaryColor: string;
  primaryColorHex: string;
  secondaryColors: ColorSwatch[];
  patternsAndMarkings: string;
  approximateAppearance: string;
}

export interface AdditionalAnimalInfo {
  naturalHabitat: string;
  geographicDistribution: string;
  diet: string;
  behaviour?: string;
  generalCharacteristics: string;
  interestingFacts: string[];
  generalThreats?: string[];
  protectionNotes?: string;
}

export interface IdentifiedAnimal {
  id: string;
  commonName: string;
  scientificName: string | null;
  species: string | null;
  breedOrSubspecies: string | null;
  identificationStatus: 'identified' | 'uncertain';
  /** Integer 0..100 representing model confidence estimate (not a guarantee). */
  confidence: number;
  confidenceNote: string;
  biologicalCategory: BiologicalCategory;
  /** Normalized [ymin, xmin, ymax, xmax] in 0..1000 coordinate space. */
  boundingBox: [number, number, number, number];
  physicalCharacteristics: PhysicalCharacteristics;
  additionalInfo: AdditionalAnimalInfo;
}

export interface AnalysisResponse {
  status: AnalysisStatus;
  summaryMessage: string;
  imageQualityNotes: string | null;
  animals: IdentifiedAnimal[];
}

export type AnalysisEngine = 'cloud' | 'local-fallback';

/** Ranked candidate species from the on-device wildlife classifier (runtime-only, not persisted to Firestore). */
export interface SpeciesCandidate {
  commonName: string;
  scientificName: string;
  category: BiologicalCategory;
  /** Calibrated integer 1..100 confidence estimate (not a guarantee). */
  confidencePct: number;
}

export interface SpeciesDetailsEntry {
  naturalHabitat: string;
  geographicDistribution: string;
  diet: string;
  behaviour?: string;
  generalCharacteristics: string;
  interestingFacts: string[];
  generalThreats?: string[];
  protectionNotes?: string;
}

export interface AnalysisTimings {
  preprocessMs?: number;
  geminiMs?: number;
  parseMs?: number;
  serverTotalMs?: number;
  clientRoundTripMs?: number;
  detailsMs?: number;
  conservationMs?: number;
  uploadMs?: number;
  firestoreMs?: number;
}

/** Runtime-only provenance metadata (never persisted to Firestore). */
export interface AnalysisMeta {
  engine: AnalysisEngine;
  cached: boolean;
  model?: string;
  fallbackReason?: string;
  retryAfterSec?: number | null;
  retryAtMs?: number | null;
  speciesCatalogSize?: number;
  verificationLevel?: 'cloud-ai' | 'local-estimate';
  candidatesByAnimalId?: Record<string, SpeciesCandidate[]>;
  timings?: AnalysisTimings;
}

export type AnalysisErrorCategory =
  | 'quota'
  | 'rate_limit'
  | 'network'
  | 'invalid_image'
  | 'server'
  | 'throttled';

export interface AnalysisErrorState {
  category: AnalysisErrorCategory;
  message: string;
  retryAfterSec: number | null;
  retryAtMs: number | null;
  canRetry: boolean;
  canUseLocalFallback: boolean;
}

export interface DetectionRecord {
  id: string;
  ownerId: string;
  status: AnalysisStatus;
  summaryMessage: string;
  source: DetectionSource;
  animalCount: number;
  primaryName: string;
  primaryCategory: PrimaryCategory;
  primaryConfidence: number;
  hasLocalPhoto: boolean;
  animals: IdentifiedAnimal[];
  isSaved: boolean;
  userNotes: string;
  /** Epoch milliseconds for uniform rendering across Firestore & local records. */
  createdAtMs: number;
  updatedAtMs: number;
  /** Permanent cloud photo URL (ImageKit) bound to owner UID and detection ID. */
  photoUrl?: string | null;
  /** Permanent cloud storage file ID (ImageKit fileId) for cleanup and lookup. */
  photoFileId?: string | null;
  /** Local object URL / data URL populated from IndexedDB when available. */
  thumbnailDataUrl?: string | null;
  imageDataUrl?: string | null;
  /** Where the structured record is persisted. */
  storageScope: 'cloud' | 'local';
}

export interface UserPreferences {
  savePhotosLocally: boolean;
  autoSaveHistory: boolean;
  confidenceThreshold: number;
  modelQuality: 'fast' | 'accurate';
  showBoundingBoxes: boolean;
  showConfidence: boolean;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  savePhotosLocally: true,
  autoSaveHistory: true,
  confidenceThreshold: 0.6,
  modelQuality: 'fast',
  showBoundingBoxes: true,
  showConfidence: true,
};

export interface LiveDetectionHint {
  label: string;
  confidence: number;
  /** [ymin, xmin, ymax, xmax] normalized 0..1000 */
  boundingBox: [number, number, number, number];
}

export interface TrackedLiveAnimal {
  trackId: number;
  label: string;
  rawClass: string;
  confidence: number;
  /** Pixel coordinates [x, y, width, height] in source video space */
  bbox: [number, number, number, number];
  status: 'identified' | 'uncertain';
  lastSeenMs: number;
  firstSeenMs: number;
}

export type ConservationStatusCode =
  | 'EX'
  | 'EW'
  | 'CR'
  | 'EN'
  | 'VU'
  | 'NT'
  | 'LC'
  | 'DD'
  | 'NE'
  | 'UNAVAILABLE';

export interface ConservationInfo {
  queryName: string;
  matchedScientificName: string | null;
  matchedCommonName: string | null;
  statusCode: ConservationStatusCode;
  statusLabel: string;
  isThreatened: boolean;
  isSensitive: boolean;
  authority: string | null;
  assessmentSource: string | null;
  sourceUrl: string | null;
  wikipediaUrl: string | null;
  summary: string | null;
  threats: string[];
  protectionActions: string[];
  retrievedAtMs: number;
}

export type SightingModerationStatus = 'pending' | 'approved' | 'rejected';

export interface SightingReport {
  id: string;
  reporterId: string;
  reporterName: string;
  animalName: string;
  scientificName: string | null;
  sightingDate: string;
  generalLocation: string;
  description: string;
  photoUrl: string | null;
  /** Permanent cloud storage file ID (ImageKit fileId or Firebase Storage object path). */
  photoFileId?: string | null;
  hasLocalPhoto: boolean;
  conservationStatus: ConservationStatusCode;
  isSensitive: boolean;
  locationObfuscated: boolean;
  publicLat: number;
  publicLng: number;
  uncertaintyRadiusKm: number;
  moderationStatus: SightingModerationStatus;
  moderationNote: string;
  reviewedBy: string | null;
  reviewedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  /** Local data URL populated from IndexedDB on the uploader's device when available. */
  localPhotoDataUrl?: string | null;
  /** Client-side audit classification for sightings without a valid permanent cloud URL. */
  photoIssue?: 'local_only' | 'missing' | 'invalid_url' | null;
}

export interface SightingDraft {
  animalName: string;
  scientificName: string | null;
  conservationStatus: ConservationStatusCode;
  isSensitive: boolean;
  imageDataUrl?: string | null;
  thumbnailDataUrl?: string | null;
  description?: string;
}

export interface GeocodeSuggestion {
  displayName: string;
  lat: number;
  lng: number;
}

export type SightingsTab = 'map' | 'report' | 'mine' | 'moderation';

export type AppScreen =
  | 'home'
  | 'live'
  | 'upload'
  | 'results'
  | 'sightings'
  | 'conservation'
  | 'history'
  | 'settings';

export const BIOLOGICAL_CATEGORIES: BiologicalCategory[] = [
  'Mammals',
  'Birds',
  'Reptiles',
  'Amphibians',
  'Fish',
  'Invertebrates',
];
