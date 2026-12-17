import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { deleteObject, getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import type {
  ConservationStatusCode,
  SightingModerationStatus,
  SightingReport,
} from '../types/faunexis';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  storage,
} from './firebase';
import { deleteLocalPhoto, getAllLocalPhotosMap, saveLocalPhoto } from './localStore';
import { ensureUserProfile } from './recordsService';
import {
  clampNullableString,
  clampString,
  generateSafeId,
  getTodayIsoDate,
  isSafeHttpsUrl,
  isSensitiveConservationStatus,
  isValidIsoDate,
  normalizeConservationCode,
  obfuscateCoordinates,
  SCHEMA_LIMITS,
} from './schemaLimits';

const MAX_SIGHTING_UPLOAD_BYTES = 1_500_000;
const STORAGE_UPLOAD_TIMEOUT_MS = 10_000;

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (
    val &&
    typeof val === 'object' &&
    'toMillis' in val &&
    typeof (val as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

function localPhotoKey(sightingId: string): string {
  return `sighting_${sightingId}`;
}

function mapDocToSighting(
  id: string,
  data: Record<string, unknown>,
  localPhotoUrl: string | null,
): SightingReport {
  const statusRaw = data.moderationStatus;
  const moderationStatus: SightingModerationStatus =
    statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
  const conservationStatus = normalizeConservationCode(data.conservationStatus);
  const photoUrl = isSafeHttpsUrl(data.photoUrl) ? data.photoUrl : null;

  return {
    id,
    reporterId: String(data.reporterId ?? ''),
    reporterName: String(data.reporterName ?? 'Community Member'),
    animalName: String(data.animalName ?? 'Wildlife Sighting'),
    scientificName: typeof data.scientificName === 'string' ? data.scientificName : null,
    sightingDate: typeof data.sightingDate === 'string' ? data.sightingDate : getTodayIsoDate(),
    generalLocation: String(data.generalLocation ?? ''),
    description: typeof data.description === 'string' ? data.description : '',
    photoUrl,
    hasLocalPhoto: Boolean(localPhotoUrl || data.hasLocalPhoto),
    conservationStatus,
    isSensitive: Boolean(data.isSensitive),
    locationObfuscated: Boolean(data.locationObfuscated),
    publicLat: typeof data.publicLat === 'number' ? data.publicLat : 0,
    publicLng: typeof data.publicLng === 'number' ? data.publicLng : 0,
    uncertaintyRadiusKm:
      typeof data.uncertaintyRadiusKm === 'number'
        ? data.uncertaintyRadiusKm
        : SCHEMA_LIMITS.standardUncertaintyKm,
    moderationStatus,
    moderationNote: typeof data.moderationNote === 'string' ? data.moderationNote : '',
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : null,
    reviewedAtMs: data.reviewedAt ? timestampToMs(data.reviewedAt) : null,
    createdAtMs: timestampToMs(data.createdAt),
    updatedAtMs: timestampToMs(data.updatedAt),
    localPhotoDataUrl: localPhotoUrl,
  };
}

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  if (user.email && user.email.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL.toLowerCase()) {
    return true;
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

async function dataUrlToCompactJpegBlob(dataUrl: string): Promise<Blob> {
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl)) {
    throw new Error('Only JPEG, PNG, or WebP images are supported.');
  }
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  if (blob.size <= MAX_SIGHTING_UPLOAD_BYTES && blob.type === 'image/jpeg') {
    return blob;
  }
  // Re-encode via offscreen canvas at max 960px to keep storage compact
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode sighting photograph.'));
      el.src = objectUrl;
    });
    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const reencoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.8),
    );
    if (!reencoded) throw new Error('Could not compress sighting photograph.');
    return reencoded;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function tryUploadSightingPhoto(
  sightingId: string,
  dataUrl: string,
): Promise<{ photoUrl: string | null; uploaded: boolean }> {
  try {
    const blob = await dataUrlToCompactJpegBlob(dataUrl);
    if (blob.size > MAX_SIGHTING_UPLOAD_BYTES) {
      return { photoUrl: null, uploaded: false };
    }
    const fileRef = storageRef(storage, `sightings/${sightingId}.jpg`);
    const uploadTask = (async () => {
      await uploadBytes(fileRef, blob, { contentType: 'image/jpeg' });
      return await getDownloadURL(fileRef);
    })();
    const timeoutTask = new Promise<never>((_resolve, reject) => {
      window.setTimeout(() => reject(new Error('Storage upload timed out.')), STORAGE_UPLOAD_TIMEOUT_MS);
    });
    const url = await Promise.race([uploadTask, timeoutTask]);
    if (isSafeHttpsUrl(url) && url.length <= SCHEMA_LIMITS.sightingPhotoUrlMaxLength) {
      return { photoUrl: url, uploaded: true };
    }
    return { photoUrl: null, uploaded: false };
  } catch (err) {
    console.warn('Sighting photo upload to Firebase Storage skipped:', err instanceof Error ? err.message : err);
    return { photoUrl: null, uploaded: false };
  }
}

export interface CreateSightingInput {
  animalName: string;
  scientificName: string | null;
  sightingDate: string;
  generalLocation: string;
  description: string;
  conservationStatus: ConservationStatusCode;
  isSensitive: boolean;
  lat: number;
  lng: number;
}

export async function createSightingReport(params: {
  user: User;
  input: CreateSightingInput;
  imageDataUrl?: string | null;
  thumbnailDataUrl?: string | null;
}): Promise<{ report: SightingReport; photoUploadedToCloud: boolean }> {
  const { user, input, imageDataUrl, thumbnailDataUrl } = params;
  if (!user.emailVerified) {
    throw new Error('Please sign in with a verified Google account to submit a wildlife sighting.');
  }

  const animalName = clampString(input.animalName, SCHEMA_LIMITS.sightingAnimalNameMaxLength);
  if (!animalName) {
    throw new Error('Enter the name of the animal you observed.');
  }
  const generalLocation = clampString(
    input.generalLocation,
    SCHEMA_LIMITS.sightingLocationMaxLength,
  );
  if (!generalLocation) {
    throw new Error('Enter a general location (such as a park, district, or region).');
  }
  const sightingDate = isValidIsoDate(input.sightingDate) ? input.sightingDate : getTodayIsoDate();
  const conservationStatus = normalizeConservationCode(input.conservationStatus);
  const isSensitive = Boolean(input.isSensitive) || isSensitiveConservationStatus(conservationStatus);
  const scientificName = clampNullableString(
    input.scientificName,
    SCHEMA_LIMITS.scientificNameMaxLength,
  );
  const description = (input.description || '').trim().slice(0, SCHEMA_LIMITS.sightingDescriptionMaxLength);
  const reporterName = clampString(
    user.displayName || user.email?.split('@')[0] || 'Community Member',
    SCHEMA_LIMITS.displayNameMaxLength,
    'Community Member',
  );

  if (!Number.isFinite(input.lat) || !Number.isFinite(input.lng)) {
    throw new Error('Select an approximate location on the map before submitting.');
  }

  const coords = obfuscateCoordinates(input.lat, input.lng, isSensitive);
  const id = generateSafeId('sgt');

  let hasLocalPhoto = false;
  if (imageDataUrl && thumbnailDataUrl) {
    hasLocalPhoto = await saveLocalPhoto(localPhotoKey(id), imageDataUrl, thumbnailDataUrl);
  }

  let photoUrl: string | null = null;
  let photoUploadedToCloud = false;
  if (imageDataUrl) {
    const uploaded = await tryUploadSightingPhoto(id, imageDataUrl);
    photoUrl = uploaded.photoUrl;
    photoUploadedToCloud = uploaded.uploaded;
  }

  await ensureUserProfile(user);

  const nowMs = Date.now();
  const docPath = `sightings/${id}`;
  const docPayload = {
    reporterId: user.uid,
    reporterName,
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    photoUrl,
    hasLocalPhoto,
    conservationStatus,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    moderationStatus: 'pending' as SightingModerationStatus,
    moderationNote: '',
    reviewedBy: null,
    reviewedAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'sightings', id), docPayload);
  } catch (error) {
    if (hasLocalPhoto) await deleteLocalPhoto(localPhotoKey(id));
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }

  if (isSensitive) {
    try {
      await setDoc(doc(db, 'sightings', id, 'private', 'location'), {
        reporterId: user.uid,
        exactLat: Number(input.lat.toFixed(5)),
        exactLng: Number(input.lng.toFixed(5)),
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      console.warn('Could not save private exact coordinates:', err);
    }
  }

  const report: SightingReport = {
    id,
    reporterId: user.uid,
    reporterName,
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    photoUrl,
    hasLocalPhoto,
    conservationStatus,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    moderationStatus: 'pending',
    moderationNote: '',
    reviewedBy: null,
    reviewedAtMs: null,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    localPhotoDataUrl: thumbnailDataUrl || imageDataUrl || null,
  };

  return { report, photoUploadedToCloud };
}

function sortSightingsNewest(items: SightingReport[]): SightingReport[] {
  return items.sort((a, b) => {
    const dateDiff = b.sightingDate.localeCompare(a.sightingDate);
    if (dateDiff !== 0) return dateDiff;
    return b.createdAtMs - a.createdAtMs;
  });
}

export async function listApprovedSightings(): Promise<SightingReport[]> {
  const photosMap = await getAllLocalPhotosMap();
  try {
    const q = query(
      collection(db, 'sightings'),
      where('moderationStatus', '==', 'approved'),
      limit(100),
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => {
      const local = photosMap.get(localPhotoKey(d.id));
      return mapDocToSighting(
        d.id,
        d.data() as Record<string, unknown>,
        local?.thumbnailDataUrl || local?.imageDataUrl || null,
      );
    });
    return sortSightingsNewest(items);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function listMySightings(user: User): Promise<SightingReport[]> {
  if (!user.emailVerified) return [];
  const photosMap = await getAllLocalPhotosMap();
  try {
    const q = query(
      collection(db, 'sightings'),
      where('reporterId', '==', user.uid),
      limit(100),
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => {
      const local = photosMap.get(localPhotoKey(d.id));
      return mapDocToSighting(
        d.id,
        d.data() as Record<string, unknown>,
        local?.thumbnailDataUrl || local?.imageDataUrl || null,
      );
    });
    return items.sort((a, b) => b.createdAtMs - a.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function listAllSightingsForAdmin(): Promise<SightingReport[]> {
  const photosMap = await getAllLocalPhotosMap();
  try {
    const q = query(collection(db, 'sightings'), limit(100));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => {
      const local = photosMap.get(localPhotoKey(d.id));
      return mapDocToSighting(
        d.id,
        d.data() as Record<string, unknown>,
        local?.thumbnailDataUrl || local?.imageDataUrl || null,
      );
    });
    const order: Record<SightingModerationStatus, number> = {
      pending: 0,
      approved: 1,
      rejected: 2,
    };
    return items.sort((a, b) => {
      const diff = order[a.moderationStatus] - order[b.moderationStatus];
      if (diff !== 0) return diff;
      return b.createdAtMs - a.createdAtMs;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'sightings');
  }
}

export async function updatePendingSighting(
  existing: SightingReport,
  updates: {
    animalName: string;
    scientificName: string | null;
    sightingDate: string;
    generalLocation: string;
    description: string;
    isSensitive: boolean;
  },
): Promise<SightingReport> {
  if (existing.moderationStatus !== 'pending') {
    throw new Error('Only pending sighting reports can be edited.');
  }
  const animalName = clampString(
    updates.animalName,
    SCHEMA_LIMITS.sightingAnimalNameMaxLength,
    existing.animalName,
  );
  const scientificName = clampNullableString(
    updates.scientificName,
    SCHEMA_LIMITS.scientificNameMaxLength,
  );
  const sightingDate = isValidIsoDate(updates.sightingDate)
    ? updates.sightingDate
    : existing.sightingDate;
  const generalLocation = clampString(
    updates.generalLocation,
    SCHEMA_LIMITS.sightingLocationMaxLength,
    existing.generalLocation,
  );
  const description = updates.description
    .trim()
    .slice(0, SCHEMA_LIMITS.sightingDescriptionMaxLength);
  const isSensitive =
    updates.isSensitive || isSensitiveConservationStatus(existing.conservationStatus);

  const coords =
    isSensitive && !existing.locationObfuscated
      ? obfuscateCoordinates(existing.publicLat, existing.publicLng, true)
      : {
          publicLat: existing.publicLat,
          publicLng: existing.publicLng,
          uncertaintyRadiusKm: isSensitive
            ? Math.max(existing.uncertaintyRadiusKm, SCHEMA_LIMITS.sensitiveUncertaintyKm)
            : existing.uncertaintyRadiusKm,
          locationObfuscated: isSensitive ? true : existing.locationObfuscated,
        };

  const docPath = `sightings/${existing.id}`;
  try {
    await updateDoc(doc(db, 'sightings', existing.id), {
      animalName,
      scientificName,
      sightingDate,
      generalLocation,
      description,
      isSensitive,
      locationObfuscated: coords.locationObfuscated,
      publicLat: coords.publicLat,
      publicLng: coords.publicLng,
      uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  return {
    ...existing,
    animalName,
    scientificName,
    sightingDate,
    generalLocation,
    description,
    isSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    updatedAtMs: Date.now(),
  };
}

export async function moderateSighting(params: {
  adminUser: User;
  existing: SightingReport;
  decision: SightingModerationStatus;
  note: string;
  forceSensitive?: boolean;
}): Promise<SightingReport> {
  const { adminUser, existing, decision, note, forceSensitive } = params;
  const cleanNote = note.trim().slice(0, SCHEMA_LIMITS.sightingModerationNoteMaxLength);
  const nextSensitive =
    Boolean(forceSensitive) ||
    existing.isSensitive ||
    isSensitiveConservationStatus(existing.conservationStatus);

  const coords =
    nextSensitive && !existing.locationObfuscated
      ? obfuscateCoordinates(existing.publicLat, existing.publicLng, true)
      : {
          publicLat: existing.publicLat,
          publicLng: existing.publicLng,
          uncertaintyRadiusKm: nextSensitive
            ? Math.max(existing.uncertaintyRadiusKm, SCHEMA_LIMITS.sensitiveUncertaintyKm)
            : existing.uncertaintyRadiusKm,
          locationObfuscated: nextSensitive ? true : existing.locationObfuscated,
        };

  const nowMs = Date.now();
  const docPath = `sightings/${existing.id}`;
  try {
    await updateDoc(doc(db, 'sightings', existing.id), {
      moderationStatus: decision,
      moderationNote: cleanNote,
      reviewedBy: adminUser.uid,
      reviewedAt: serverTimestamp(),
      isSensitive: nextSensitive,
      locationObfuscated: coords.locationObfuscated,
      publicLat: coords.publicLat,
      publicLng: coords.publicLng,
      uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }

  return {
    ...existing,
    moderationStatus: decision,
    moderationNote: cleanNote,
    reviewedBy: adminUser.uid,
    reviewedAtMs: nowMs,
    isSensitive: nextSensitive,
    locationObfuscated: coords.locationObfuscated,
    publicLat: coords.publicLat,
    publicLng: coords.publicLng,
    uncertaintyRadiusKm: coords.uncertaintyRadiusKm,
    updatedAtMs: nowMs,
  };
}

export async function deleteSightingReport(sighting: SightingReport): Promise<void> {
  const docPath = `sightings/${sighting.id}`;
  try {
    await deleteDoc(doc(db, 'sightings', sighting.id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
  await deleteLocalPhoto(localPhotoKey(sighting.id));
  try {
    await deleteDoc(doc(db, 'sightings', sighting.id, 'private', 'location'));
  } catch {
    // May not exist
  }
  if (sighting.photoUrl) {
    try {
      await deleteObject(storageRef(storage, `sightings/${sighting.id}.jpg`));
    } catch {
      // Ignore storage cleanup errors
    }
  }
}
