import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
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
  clearDetectionLocalPhotos,
  clearAnalysisCache,
  deleteGuestRecord,
  deleteLocalPhoto,
  getAllLocalPhotosMap,
  getLocalPhoto,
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
  isValidDocumentId,
  sanitizeAnalysisResponse,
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

const ensuredProfileUids = new Set<string>();

export async function ensureUserProfile(user: User, forceCheck = false): Promise<UserPreferences> {
  const userPath = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const localPrefs = loadLocalPreferences();

  if (!forceCheck && ensuredProfileUids.has(user.uid)) {
    return localPrefs;
  }

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data() as Partial<UserPreferences>;
      const merged = sanitizePreferences(data);
      saveLocalPreferences(merged);
      ensuredProfileUids.add(user.uid);
      return merged;
    }
    ensuredProfileUids.delete(user.uid);
  } catch (error) {
    ensuredProfileUids.delete(user.uid);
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
    ensuredProfileUids.add(user.uid);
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
  await clearDetectionLocalPhotos();
  await clearAnalysisCache();
}

export interface SyncGuestResult {
  migrated: number;
  failed: number;
  lastError: string | null;
}

export async function getPendingGuestRecordCount(): Promise<number> {
  const guests = await listGuestRecords();
  return guests.length;
}

let syncInFlight: { uid: string; promise: Promise<SyncGuestResult> } | null = null;

function isPermissionDeniedError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  if (code === 'permission-denied') return true;
  const msg = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return msg.includes('missing or insufficient permissions') || msg.includes('permission-denied');
}

function diagnoseDetectionForRules(
  payload: ReturnType<typeof deriveRecordSummary>,
  uid: string,
  docId: string,
): string {
  const idRe = /^[a-zA-Z0-9_\-]+$/;
  const validStatuses = new Set(['no_animal', 'identified', 'multiple_identified', 'uncertain', 'poor_quality']);
  const validCategories = new Set(['Mammals', 'Birds', 'Reptiles', 'Amphibians', 'Fish', 'Invertebrates', 'Unknown']);
  const cpLen = (s: string) => [...s].length;
  const nonEmpty = (v: unknown, max: number) => typeof v === 'string' && cpLen(v) >= 1 && cpLen(v) <= max;
  const nullableStr = (v: unknown, max: number) => v === null || (typeof v === 'string' && cpLen(v) <= max);
  if (!idRe.test(uid) || uid.length > 128) return 'badUid';
  if (!idRe.test(docId) || docId.length > 128) return 'badDocId';
  if (Object.keys(payload).length !== 12) return `keys:${Object.keys(payload).length}`;
  if (payload.ownerId !== uid) return 'ownerMismatch';
  if (!validStatuses.has(payload.status)) return 'status';
  if (!nonEmpty(payload.summaryMessage, 240)) return 'summaryMsg';
  if (payload.source !== 'upload' && payload.source !== 'camera') return 'source';
  if (!Number.isInteger(payload.animalCount) || payload.animalCount < 0 || payload.animalCount > 15) return 'animalCount';
  if (!nonEmpty(payload.primaryName, 120)) return 'primaryName';
  if (!validCategories.has(payload.primaryCategory) && payload.primaryCategory !== 'None') return 'primaryCategory';
  if (!Number.isInteger(payload.primaryConfidence) || payload.primaryConfidence < 0 || payload.primaryConfidence > 100) return 'primaryConf';
  if (typeof payload.hasLocalPhoto !== 'boolean') return 'hasLocalPhoto';
  if (typeof payload.isSaved !== 'boolean') return 'isSaved';
  if (!Array.isArray(payload.animals) || payload.animals.length !== payload.animalCount) return 'animalsLen';
  if (typeof payload.userNotes !== 'string' || cpLen(payload.userNotes) > 500) return 'userNotes';
  if (payload.animals.length > 0) {
    const a = payload.animals[0];
    if (Object.keys(a).length !== 12) return `a.keys:${Object.keys(a).length}`;
    if (!nonEmpty(a.id, 128)) return 'a.id';
    if (!nonEmpty(a.commonName, 100)) return 'a.commonName';
    if (!nullableStr(a.scientificName, 120)) return 'a.sciName';
    if (!nullableStr(a.species, 120)) return 'a.species';
    if (!nullableStr(a.breedOrSubspecies, 120)) return 'a.breed';
    if (a.identificationStatus !== 'identified' && a.identificationStatus !== 'uncertain') return 'a.idStatus';
    if (!Number.isInteger(a.confidence) || a.confidence < 0 || a.confidence > 100) return 'a.conf';
    if (!nonEmpty(a.confidenceNote, 240)) return 'a.confNote';
    if (!validCategories.has(a.biologicalCategory)) return 'a.category';
    if (!Array.isArray(a.boundingBox) || a.boundingBox.length !== 4) return 'a.bbox';
    if (!a.physicalCharacteristics || Object.keys(a.physicalCharacteristics).length !== 5) return 'a.physKeys';
    const infoLen = a.additionalInfo ? Object.keys(a.additionalInfo).length : 0;
    if (infoLen < 5 || infoLen > 8) return `a.infoKeys:${infoLen}`;
  }
  return 'ok';
}

function buildSanitizedDetectionPayload(rec: DetectionRecord, uid: string) {
  const source: DetectionSource = rec.source === 'camera' ? 'camera' : 'upload';
  const cleanAnalysis = sanitizeAnalysisResponse({
    status: rec.status,
    summaryMessage: rec.summaryMessage,
    imageQualityNotes: null,
    animals: Array.isArray(rec.animals) ? rec.animals : [],
  });
  return deriveRecordSummary(
    cleanAnalysis,
    source,
    uid,
    Boolean(rec.hasLocalPhoto),
    Boolean(rec.isSaved),
    typeof rec.userNotes === 'string' ? rec.userNotes : '',
  );
}

async function moveLocalPhotoKey(fromId: string, toId: string): Promise<void> {
  if (fromId === toId) return;
  const existing = await getLocalPhoto(fromId);
  if (!existing) return;
  const saved = await saveLocalPhoto(toId, existing.imageDataUrl, existing.thumbnailDataUrl);
  if (saved) {
    await deleteLocalPhoto(fromId);
  }
}

async function runGuestSync(user: User): Promise<SyncGuestResult> {
  const guests = await listGuestRecords();
  if (guests.length === 0) {
    return { migrated: 0, failed: 0, lastError: null };
  }

  // Ensure the ID token includes the latest email_verified claim before writing
  try {
    const tokenResult = await user.getIdTokenResult();
    if (tokenResult.claims.email_verified !== true) {
      await user.getIdToken(true);
    }
  } catch {
    // Proceed; Firestore will reject if the token is invalid
  }

  // Force-verify against the server so a deleted/uncached profile doc is recreated
  await ensureUserProfile(user, true);

  // Fetch already-synced IDs once so we never invoke setDoc as an overwrite/update
  const existingIds = new Set<string>();
  try {
    const existingSnap = await getDocs(
      query(
        collection(db, 'users', user.uid, 'detections'),
        where('ownerId', '==', user.uid),
        limit(200),
      ),
    );
    for (const d of existingSnap.docs) {
      existingIds.add(d.id);
    }
  } catch {
    // If listing fails, proceed and let individual writes report exact errors
  }

  let migrated = 0;
  let failed = 0;
  let lastError: string | null = null;

  for (const rec of guests) {
    const candidateId = isValidDocumentId(rec.id) ? rec.id : generateSafeId('det');

    // Already present in Firestore — remove the stale local duplicate
    if (existingIds.has(candidateId)) {
      await deleteGuestRecord(rec.id);
      migrated += 1;
      continue;
    }

    const basePayload = buildSanitizedDetectionPayload(rec, user.uid);
    const payload = {
      ...basePayload,
      ownerId: user.uid,
      primaryName: clampString(
        rec.primaryName || basePayload.primaryName,
        SCHEMA_LIMITS.primaryNameMaxLength,
        basePayload.primaryName,
      ),
    };
    let targetId = candidateId;
    const writePayload = async (docId: string) => {
      await setDoc(doc(db, 'users', user.uid, 'detections', docId), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    };

    let profileServer: string | null = null;
    try {
      try {
        await writePayload(targetId);
      } catch (firstErr) {
        if (!isPermissionDeniedError(firstErr)) {
          throw firstErr;
        }
        // Only recreate the parent profile if the server confirms it is missing,
        // then retry once with a fresh ID in case the original ID already existed remotely.
        ensuredProfileUids.delete(user.uid);
        try {
          const userRef = doc(db, 'users', user.uid);
          const serverSnap = await getDocFromServer(userRef);
          if (serverSnap.exists()) {
            profileServer = 'exists';
            ensuredProfileUids.add(user.uid);
          } else {
            const displayName = clampString(
              user.displayName || user.email?.split('@')[0] || 'Explorer',
              SCHEMA_LIMITS.displayNameMaxLength,
              'Explorer',
            );
            await setDoc(userRef, {
              ownerId: user.uid,
              displayName,
              ...sanitizePreferences(loadLocalPreferences()),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
            profileServer = 'created';
            ensuredProfileUids.add(user.uid);
          }
        } catch (pErr) {
          profileServer = `err:${(pErr as { code?: string })?.code || 'fail'}`;
        }
        targetId = generateSafeId('det');
        await writePayload(targetId);
      }

      if (targetId !== rec.id) {
        await moveLocalPhotoKey(rec.id, targetId);
      }
      existingIds.add(targetId);
      await deleteGuestRecord(rec.id);
      migrated += 1;
    } catch (error) {
      failed += 1;
      const rawMsg = error instanceof Error ? error.message : String(error);
      let reason = rawMsg;
      if (isPermissionDeniedError(error)) {
        if (!profileServer) {
          try {
            const serverSnap = await getDocFromServer(doc(db, 'users', user.uid));
            profileServer = serverSnap.exists() ? 'exists' : 'missing';
          } catch (psErr) {
            profileServer = `err:${(psErr as { code?: string })?.code || 'fail'}`;
          }
        }
        let tokVerified = 'unknown';
        try {
          const tr = await user.getIdTokenResult();
          tokVerified = String(Boolean(tr.claims.email_verified));
        } catch {
          tokVerified = 'err';
        }
        const jsCheck = diagnoseDetectionForRules(payload, user.uid, targetId);
        reason = `Missing or insufficient permissions (profile=${profileServer}, verified=${tokVerified}, check=${jsCheck}, status=${payload.status}, count=${payload.animalCount}).`;
      }
      lastError = reason;
      console.error(`Could not sync local record users/${user.uid}/detections/${targetId}:`, {
        error: rawMsg,
        reason,
        uid: user.uid,
        email: user.email,
        emailVerified: user.emailVerified,
        payload,
      });
    }
  }
  return { migrated, failed, lastError };
}

export async function syncGuestRecordsToCloud(user: User): Promise<SyncGuestResult> {
  if (!user.emailVerified) {
    return { migrated: 0, failed: 0, lastError: null };
  }
  if (syncInFlight && syncInFlight.uid === user.uid) {
    return syncInFlight.promise;
  }
  const promise = runGuestSync(user).finally(() => {
    if (syncInFlight?.promise === promise) {
      syncInFlight = null;
    }
  });
  syncInFlight = { uid: user.uid, promise };
  return promise;
}

export function getDefaultPreferences(): UserPreferences {
  return { ...DEFAULT_PREFERENCES };
}
