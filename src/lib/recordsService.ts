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
  writeBatch,
} from 'firebase/firestore';
import {
  DEFAULT_PREFERENCES,
  type AnalysisResponse,
  type DetectionRecord,
  type DetectionSource,
  type IdentifiedAnimal,
  type UserPreferences,
} from '../types/faunexis';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  clearAllGuestRecords,
  clearAllLocalPhotos,
  deleteGuestRecord,
  deleteLocalPhoto,
  getAllLocalPhotosMap,
  listGuestRecords,
  loadLocalPreferences,
  saveGuestRecord,
  saveLocalPhoto,
  saveLocalPreferences,
} from './localStore';
import {
  clampString,
  deriveRecordSummary,
  generateSafeId,
  sanitizePreferences,
  SCHEMA_LIMITS,
} from './schemaLimits';

function timestampToMs(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (val && typeof val === 'object' && 'toMillis' in val && typeof (val as { toMillis: unknown }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

export async function ensureUserProfile(user: User): Promise<UserPreferences> {
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const localPrefs = loadLocalPreferences();

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Partial<UserPreferences>;
      const merged = sanitizePreferences(data);
      saveLocalPreferences(merged);
      return merged;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  const displayName = clampString(
    user.displayName || user.email?.split('@')[0] || 'Explorer',
    SCHEMA_LIMITS.displayNameMaxLength,
    'Explorer',
  );

  try {
    await setDoc(ref, {
      ownerId: user.uid,
      displayName,
      ...sanitizePreferences(localPrefs),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return localPrefs;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, userPath);
  }
}

export async function saveUserPreferences(
  user: User | null,
  nextPrefs: UserPreferences,
): Promise<UserPreferences> {
  const clean = sanitizePreferences(nextPrefs);
  saveLocalPreferences(clean);

  if (!user || !user.emailVerified) {
    return clean;
  }

  const userPath = `users/${user.uid}`;
  try {
    await ensureUserProfile(user);
    await updateDoc(doc(db, 'users', user.uid), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
    return clean;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, userPath);
  }
}

export async function loadDetectionHistory(user: User | null): Promise<DetectionRecord[]> {
  const photosMap = await getAllLocalPhotosMap();

  if (user && user.emailVerified) {
    const colPath = `users/${user.uid}/detections`;
    try {
      const q = query(
        collection(db, 'users', user.uid, 'detections'),
        where('ownerId', '==', user.uid),
        limit(100),
      );
      const snap = await getDocs(q);
      const records: DetectionRecord[] = snap.docs.map((d) => {
        const data = d.data() as Record<string, unknown>;
        const photo = photosMap.get(d.id);
        return {
          id: d.id,
          ownerId: String(data.ownerId ?? user.uid),
          status: data.status as DetectionRecord['status'],
          summaryMessage: String(data.summaryMessage ?? ''),
          source: (data.source === 'camera' ? 'camera' : 'upload') as DetectionSource,
          animalCount: Number(data.animalCount ?? 0),
          primaryName: String(data.primaryName ?? 'Detection'),
          primaryCategory: (data.primaryCategory ?? 'None') as DetectionRecord['primaryCategory'],
          primaryConfidence: Number(data.primaryConfidence ?? 0),
          hasLocalPhoto: Boolean(photo || data.hasLocalPhoto),
          animals: Array.isArray(data.animals) ? (data.animals as IdentifiedAnimal[]) : [],
          isSaved: Boolean(data.isSaved),
          userNotes: typeof data.userNotes === 'string' ? data.userNotes : '',
          createdAtMs: timestampToMs(data.createdAt),
          updatedAtMs: timestampToMs(data.updatedAt),
          thumbnailDataUrl: photo?.thumbnailDataUrl ?? null,
          imageDataUrl: photo?.imageDataUrl ?? null,
          storageScope: 'cloud',
        };
      });
      return records.sort((a, b) => b.createdAtMs - a.createdAtMs);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  }

  const localRecords = await listGuestRecords();
  return localRecords.map((rec) => {
    const photo = photosMap.get(rec.id);
    return {
      ...rec,
      hasLocalPhoto: Boolean(photo),
      thumbnailDataUrl: photo?.thumbnailDataUrl ?? null,
      imageDataUrl: photo?.imageDataUrl ?? null,
      storageScope: 'local',
    };
  });
}

export async function createDetectionRecord(params: {
  user: User | null;
  analysis: AnalysisResponse;
  source: DetectionSource;
  imageDataUrl?: string | null;
  thumbnailDataUrl?: string | null;
  savePhotoLocally: boolean;
  isSaved: boolean;
  userNotes?: string;
}): Promise<DetectionRecord> {
  const {
    user,
    analysis,
    source,
    imageDataUrl,
    thumbnailDataUrl,
    savePhotoLocally,
    isSaved,
    userNotes = '',
  } = params;

  const id = generateSafeId('det');
  const nowMs = Date.now();

  let photoStored = false;
  if (savePhotoLocally && imageDataUrl && thumbnailDataUrl) {
    photoStored = await saveLocalPhoto(id, imageDataUrl, thumbnailDataUrl);
  }

  const isCloud = Boolean(user && user.emailVerified);
  const ownerId = isCloud && user ? user.uid : 'local';
  const payload = deriveRecordSummary(analysis, source, ownerId, photoStored, isSaved, userNotes);

  if (isCloud && user) {
    await ensureUserProfile(user);
    const docPath = `users/${user.uid}/detections/${id}`;
    try {
      await setDoc(doc(db, 'users', user.uid, 'detections', id), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      if (photoStored) await deleteLocalPhoto(id);
      handleFirestoreError(error, OperationType.CREATE, docPath);
    }
    return {
      id,
      ...payload,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      imageDataUrl: imageDataUrl ?? null,
      thumbnailDataUrl: thumbnailDataUrl ?? null,
      storageScope: 'cloud',
    };
  }

  const localRecord: DetectionRecord = {
    id,
    ...payload,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    storageScope: 'local',
  };
  await saveGuestRecord(localRecord);
  return {
    ...localRecord,
    imageDataUrl: imageDataUrl ?? null,
    thumbnailDataUrl: thumbnailDataUrl ?? null,
  };
}

export async function updateDetectionMeta(
  user: User | null,
  record: DetectionRecord,
  updates: { isSaved: boolean; userNotes?: string },
): Promise<DetectionRecord> {
  const nextNotes =
    typeof updates.userNotes === 'string'
      ? updates.userNotes.trim().slice(0, SCHEMA_LIMITS.userNotesMaxLength)
      : record.userNotes;
  const nowMs = Date.now();

  if (record.storageScope === 'cloud' && user && user.emailVerified) {
    const docPath = `users/${user.uid}/detections/${record.id}`;
    try {
      await updateDoc(doc(db, 'users', user.uid, 'detections', record.id), {
        isSaved: updates.isSaved,
        userNotes: nextNotes,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, docPath);
    }
    return {
      ...record,
      isSaved: updates.isSaved,
      userNotes: nextNotes,
      updatedAtMs: nowMs,
    };
  }

  const updated: DetectionRecord = {
    ...record,
    isSaved: updates.isSaved,
    userNotes: nextNotes,
    updatedAtMs: nowMs,
  };
  await saveGuestRecord(updated);
  return updated;
}

export async function removeDetectionRecord(
  user: User | null,
  record: DetectionRecord,
): Promise<void> {
  if (record.storageScope === 'cloud' && user && user.emailVerified) {
    const docPath = `users/${user.uid}/detections/${record.id}`;
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'detections', record.id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, docPath);
    }
  } else {
    await deleteGuestRecord(record.id);
  }
  await deleteLocalPhoto(record.id);
}

export async function clearAllDetectionHistory(
  user: User | null,
  records: DetectionRecord[],
): Promise<void> {
  if (user && user.emailVerified) {
    const colPath = `users/${user.uid}/detections`;
    try {
      const cloudIds = records.filter((r) => r.storageScope === 'cloud').map((r) => r.id);
      const chunkSize = 400;
      for (let i = 0; i < cloudIds.length; i += chunkSize) {
        const batch = writeBatch(db);
        const slice = cloudIds.slice(i, i + chunkSize);
        for (const id of slice) {
          batch.delete(doc(db, 'users', user.uid, 'detections', id));
        }
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, colPath);
    }
  }
  await clearAllGuestRecords();
  await clearAllLocalPhotos();
}

export async function syncGuestRecordsToCloud(user: User): Promise<number> {
  if (!user.emailVerified) return 0;
  const guests = await listGuestRecords();
  if (guests.length === 0) return 0;

  await ensureUserProfile(user);
  let migrated = 0;
  for (const rec of guests) {
    const docPath = `users/${user.uid}/detections/${rec.id}`;
    try {
      await setDoc(doc(db, 'users', user.uid, 'detections', rec.id), {
        ownerId: user.uid,
        status: rec.status,
        summaryMessage: clampString(rec.summaryMessage, SCHEMA_LIMITS.summaryMessageMaxLength, 'Analysis complete.'),
        source: rec.source,
        animalCount: rec.animalCount,
        primaryName: clampString(rec.primaryName, SCHEMA_LIMITS.primaryNameMaxLength, 'Detection'),
        primaryCategory: rec.primaryCategory,
        primaryConfidence: rec.primaryConfidence,
        hasLocalPhoto: rec.hasLocalPhoto,
        animals: rec.animals.slice(0, SCHEMA_LIMITS.maxAnimals),
        isSaved: rec.isSaved,
        userNotes: rec.userNotes.slice(0, SCHEMA_LIMITS.userNotesMaxLength),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await deleteGuestRecord(rec.id);
      migrated += 1;
    } catch (error) {
      console.warn(`Could not sync local record ${docPath}:`, error);
    }
  }
  return migrated;
}

export function getDefaultPreferences(): UserPreferences {
  return { ...DEFAULT_PREFERENCES };
}
