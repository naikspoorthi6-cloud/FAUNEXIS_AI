import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  ImagePlus,
  Loader2,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Pencil,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SightingPhoto } from '../components/SightingPhoto';
import { LocationPickerMap, SightingsMap } from '../components/SightingsMap';
import { fetchConservationInfo, searchGeneralLocation } from '../lib/api';
import {
  FIREBASE_STORAGE_CONSOLE_URL,
  FIREBASE_STORAGE_RULES_CONSOLE_URL,
  formatFirestoreUserError,
} from '../lib/firebase';
import {
  formatIsoDate,
  getConservationTone,
  getModerationMeta,
} from '../lib/formatters';
import { prepareImageFile } from '../lib/imageUtils';
import {
  CONSERVATION_STATUS_META,
  generateSafeId,
  getTodayIsoDate,
  isSensitiveConservationStatus,
  obfuscateCoordinates,
  SCHEMA_LIMITS,
} from '../lib/schemaLimits';
import {
  attachSightingPhoto,
  createSightingReport,
  deleteSightingReport,
  findAndLinkExistingCloudPhoto,
  getSightingDuplicateKey,
  IMAGEKIT_KEYS_CONSOLE_URL,
  listAllSightingsForAdmin,
  listApprovedSightings,
  moderateSighting,
  recoverLocalSightingPhotos,
  retrySightingPhotoUpload,
  updatePendingSighting,
  type StorageUploadError,
} from '../lib/sightingsService';
import type {
  ConservationInfo,
  ConservationStatusCode,
  GeocodeSuggestion,
  SightingDraft,
  SightingModerationStatus,
  SightingReport,
  SightingsTab,
} from '../types/faunexis';

interface SightingsScreenProps {
  user: User | null;
  authBusy: boolean;
  isAdmin: boolean;
  initialTab: SightingsTab;
  draft: SightingDraft | null;
  mySightings: SightingReport[];
  loadingMine: boolean;
  onClearDraft: () => void;
  onSignIn: () => void;
  onMySightingsChange: React.Dispatch<React.SetStateAction<SightingReport[]>>;
  onRefreshMySightings?: (force?: boolean) => Promise<void> | void;
}

interface InlinePhotoError {
  message: string;
  detail?: string;
  actionUrl?: string;
  actionLabel?: string;
}

function toInlinePhotoError(err: StorageUploadError | null | undefined, fallback: string): InlinePhotoError {
  if (!err) return { message: fallback };
  let actionUrl: string | undefined;
  let actionLabel: string | undefined;
  if (err.setupRequired) {
    if (err.setupTarget === 'imagekit') {
      actionUrl = IMAGEKIT_KEYS_CONSOLE_URL;
      actionLabel = 'Open ImageKit API keys';
    } else if (err.setupTarget === 'rules') {
      actionUrl = FIREBASE_STORAGE_RULES_CONSOLE_URL;
      actionLabel = 'Open Storage Rules';
    } else {
      actionUrl = FIREBASE_STORAGE_CONSOLE_URL;
      actionLabel = 'Open Firebase Storage';
    }
  }
  return {
    message: err.message || fallback,
    detail: err.detail,
    actionUrl,
    actionLabel,
  };
}

const StorageActionLinks: React.FC<{
  actionUrl: string;
  actionLabel: string;
  className?: string;
}> = ({ actionUrl, actionLabel, className = 'flex flex-wrap items-center gap-3' }) => {
  const linkClass = 'inline-flex items-center gap-1 font-semibold underline underline-offset-2 hover:opacity-80';
  return (
    <div className={className}>
      <a href={actionUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {actionLabel}
        <ExternalLink className="h-3 w-3" aria-hidden="true" />
      </a>
      {actionUrl === IMAGEKIT_KEYS_CONSOLE_URL && (
        <a href={FIREBASE_STORAGE_CONSOLE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
          Open Firebase Storage
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      )}
      {actionUrl === FIREBASE_STORAGE_CONSOLE_URL && (
        <>
          <a href={FIREBASE_STORAGE_RULES_CONSOLE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
            Open Storage Rules
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a href={IMAGEKIT_KEYS_CONSOLE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
            Open ImageKit API keys
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </>
      )}
      {actionUrl === FIREBASE_STORAGE_RULES_CONSOLE_URL && (
        <a href={IMAGEKIT_KEYS_CONSOLE_URL} target="_blank" rel="noopener noreferrer" className={linkClass}>
          Open ImageKit API keys
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
      )}
    </div>
  );
};

export const SightingsScreen: React.FC<SightingsScreenProps> = ({
  user,
  authBusy,
  isAdmin,
  initialTab,
  draft,
  mySightings,
  loadingMine,
  onClearDraft,
  onSignIn,
  onMySightingsChange,
  onRefreshMySightings,
}) => {
  const [tab, setTab] = useState<SightingsTab>(initialTab);
  const [approved, setApproved] = useState<SightingReport[]>([]);
  const [loadingApproved, setLoadingApproved] = useState(true);
  const [adminList, setAdminList] = useState<SightingReport[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(false);
  const [adminFilter, setAdminFilter] = useState<'all' | SightingModerationStatus>('pending');
  const [banner, setBanner] = useState<{
    tone: 'success' | 'error' | 'info';
    text: string;
    detail?: string;
    actionUrl?: string;
    actionLabel?: string;
  } | null>(null);

  // Report form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);
  const repairFileInputRef = useRef<HTMLInputElement | null>(null);
  const repairTargetRef = useRef<SightingReport | null>(null);
  const recoveryAttemptedKeyRef = useRef<string | null>(null);
  const approvedReqIdRef = useRef(0);
  const adminReqIdRef = useRef(0);
  const submittingRef = useRef(false);
  const modBusyRef = useRef<string | null>(null);
  const draftSubmissionIdRef = useRef<string | null>(null);
  const lastAutoRefreshRef = useRef(0);
  const onRefreshMySightingsRef = useRef(onRefreshMySightings);
  onRefreshMySightingsRef.current = onRefreshMySightings;
  const [animalName, setAnimalName] = useState('');
  const [scientificName, setScientificName] = useState('');
  const [sightingDate, setSightingDate] = useState(getTodayIsoDate());
  const [generalLocation, setGeneralLocation] = useState('');
  const [description, setDescription] = useState('');
  const [conservationStatus, setConservationStatus] =
    useState<ConservationStatusCode>('UNAVAILABLE');
  const [conservationResult, setConservationResult] = useState<ConservationInfo | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [isSensitive, setIsSensitive] = useState(false);
  const [pickedLat, setPickedLat] = useState<number | null>(null);
  const [pickedLng, setPickedLng] = useState<number | null>(null);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [thumbDataUrl, setThumbDataUrl] = useState<string | null>(null);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [locationSuggestions, setLocationSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locatingGps, setLocatingGps] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<number | null>(null);

  // Per-sighting photo retry / repair upload state & exact inline errors
  const [photoBusyId, setPhotoBusyId] = useState<string | null>(null);
  const [photoBusyStage, setPhotoBusyStage] = useState<'uploading' | 'saving' | null>(null);
  const [checkingCloudId, setCheckingCloudId] = useState<string | null>(null);
  const [refreshingMine, setRefreshingMine] = useState(false);
  const [photoErrors, setPhotoErrors] = useState<Record<string, InlinePhotoError>>({});
  const [recoveringAll, setRecoveringAll] = useState(false);

  // Edit pending sighting state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAnimalName, setEditAnimalName] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSensitive, setEditSensitive] = useState(false);
  const [editPhotoDataUrl, setEditPhotoDataUrl] = useState<string | null>(null);
  const [editThumbDataUrl, setEditThumbDataUrl] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Moderation notes per sighting
  const [modNotes, setModNotes] = useState<Record<string, string>>({});
  const [modProtect, setModProtect] = useState<Record<string, boolean>>({});
  const [modBusyId, setModBusyId] = useState<string | null>(null);

  // Delete dialog
  const [deleteTarget, setDeleteTarget] = useState<SightingReport | null>(null);
  const [deleting, setDeleting] = useState(false);

  const isVerified = Boolean(user && user.emailVerified);
  const statusForcesSensitive = isSensitiveConservationStatus(conservationStatus);
  const effectiveSensitive = isSensitive || statusForcesSensitive;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!draft) return;
    setAnimalName(draft.animalName);
    setScientificName(draft.scientificName || '');
    setConservationStatus(draft.conservationStatus);
    setIsSensitive(draft.isSensitive || isSensitiveConservationStatus(draft.conservationStatus));
    setPhotoDataUrl(draft.imageDataUrl || null);
    setThumbDataUrl(draft.thumbnailDataUrl || draft.imageDataUrl || null);
    if (draft.description) setDescription(draft.description);
    setSightingDate(getTodayIsoDate());
    setTab('report');
    onClearDraft();
  }, [draft, onClearDraft]);

  const loadApproved = async () => {
    const reqId = ++approvedReqIdRef.current;
    const targetUid = user?.uid ?? null;
    setLoadingApproved(true);
    try {
      const list = await listApprovedSightings(targetUid);
      if (reqId !== approvedReqIdRef.current) return;
      setApproved(list);
    } catch (err) {
      if (reqId !== approvedReqIdRef.current) return;
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      if (reqId === approvedReqIdRef.current) {
        setLoadingApproved(false);
      }
    }
  };

  const loadAdminQueue = async () => {
    if (!isAdmin) return;
    const reqId = ++adminReqIdRef.current;
    const targetUid = user?.uid ?? null;
    setLoadingAdmin(true);
    try {
      const list = await listAllSightingsForAdmin(targetUid);
      if (reqId !== adminReqIdRef.current) return;
      setAdminList(list);
    } catch (err) {
      if (reqId !== adminReqIdRef.current) return;
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      if (reqId === adminReqIdRef.current) {
        setLoadingAdmin(false);
      }
    }
  };

  useEffect(() => {
    if (tab === 'map') {
      void loadApproved();
    } else if (tab === 'mine' && isVerified) {
      void onRefreshMySightingsRef.current?.(false);
    }
  }, [user?.uid, isVerified, tab]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const handleForeground = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastAutoRefreshRef.current < 10_000) return;
      lastAutoRefreshRef.current = now;
      if (tab === 'map') {
        void loadApproved();
      } else if (tab === 'mine' && isVerified) {
        void onRefreshMySightingsRef.current?.(false);
      } else if (tab === 'moderation' && isAdmin) {
        void loadAdminQueue();
      }
    };
    window.addEventListener('focus', handleForeground);
    document.addEventListener('visibilitychange', handleForeground);
    return () => {
      window.removeEventListener('focus', handleForeground);
      document.removeEventListener('visibilitychange', handleForeground);
    };
  }, [tab, isVerified, isAdmin, user?.uid]);

  useEffect(() => {
    if (!isAdmin) {
      adminReqIdRef.current += 1;
      setAdminList([]);
      return;
    }
    if (tab === 'moderation') {
      void loadAdminQueue();
    }
  }, [isAdmin, tab, user?.uid]);

  useEffect(() => {
    recoveryAttemptedKeyRef.current = null;
    setPhotoErrors({});
  }, [user?.uid]);

  // Keep the Community Map synced with the signed-in reporter's freshly uploaded or cached photo
  const displayApproved = useMemo(() => {
    const uid = user?.uid;
    if (!uid || mySightings.length === 0) return approved;
    const mineById = new Map(
      mySightings.filter((s) => s.reporterId === uid).map((s) => [s.id, s]),
    );
    if (mineById.size === 0) return approved;
    return approved.map((item) => {
      if (item.reporterId !== uid) return item;
      const mine = mineById.get(item.id);
      if (!mine) return item;
      const mergedPhotoUrl = item.photoUrl || mine.photoUrl || null;
      const mergedFileId = item.photoFileId || mine.photoFileId || null;
      const mergedLocal = item.localPhotoDataUrl || mine.localPhotoDataUrl || null;
      if (
        mergedPhotoUrl === item.photoUrl &&
        mergedFileId === item.photoFileId &&
        mergedLocal === item.localPhotoDataUrl
      ) {
        return item;
      }
      return {
        ...item,
        photoUrl: mergedPhotoUrl,
        photoFileId: mergedFileId,
        localPhotoDataUrl: mergedLocal,
        photoIssue: mergedPhotoUrl ? null : item.photoIssue,
      };
    });
  }, [approved, mySightings, user?.uid]);

  // Silently retry uploading sighting photographs still stored locally once per session.
  // For admins, include approved sightings too because admin updates keep them approved.
  const recoverableLocalPhotoIds = mySightings
    .filter(
      (s) =>
        !s.photoUrl &&
        Boolean(s.localPhotoDataUrl) &&
        (s.moderationStatus === 'pending' || (isAdmin && s.moderationStatus === 'approved')),
    )
    .map((s) => s.id)
    .sort()
    .join(',');

  useEffect(() => {
    if (!isVerified || !user || !recoverableLocalPhotoIds) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const key = `${user.uid}:${isAdmin ? 'admin' : 'user'}:${recoverableLocalPhotoIds}`;
    if (recoveryAttemptedKeyRef.current === key) return;
    recoveryAttemptedKeyRef.current = key;

    let cancelled = false;
    const candidateIds = recoverableLocalPhotoIds.split(',').filter(Boolean);
    void recoverLocalSightingPhotos({
      user,
      sightings: mySightings,
      allowApproved: isAdmin,
      isAdmin,
    }).then(({ recovered, lastError }) => {
      if (cancelled) return;
      const recoveredIds = new Set(recovered.map((r) => r.id));
      if (recovered.length > 0) {
        const byId = new Map(recovered.map((r) => [r.id, r]));
        onMySightingsChange((prev) => prev.map((s) => byId.get(s.id) ?? s));
        setAdminList((prev) => prev.map((s) => byId.get(s.id) ?? s));
        setApproved((prev) => prev.map((s) => byId.get(s.id) ?? s));
        if (recovered.some((r) => r.moderationStatus === 'approved')) {
          void loadApproved();
        }
        setPhotoErrors((prev) => {
          const next = { ...prev };
          for (const id of recoveredIds) delete next[id];
          return next;
        });
        setBanner({
          tone: 'success',
          text: `Recovered and uploaded ${recovered.length} saved sighting ${recovered.length === 1 ? 'photograph' : 'photographs'} to cloud storage.`,
        });
      }
      if (lastError) {
        const inline = toInlinePhotoError(
          lastError,
          'Could not upload the photograph to cloud storage.',
        );
        const remainingIds = candidateIds.filter((id) => !recoveredIds.has(id));
        if (remainingIds.length > 0) {
          setPhotoErrors((prev) => {
            const next = { ...prev };
            for (const id of remainingIds) next[id] = inline;
            return next;
          });
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isVerified, isAdmin, user, recoverableLocalPhotoIds]);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBanner(null);
    try {
      const prepared = await prepareImageFile(file);
      setPhotoDataUrl(prepared.dataUrl);
      setThumbDataUrl(prepared.thumbnailDataUrl);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not load that image.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCheckConservation = async () => {
    if (!animalName.trim() && !scientificName.trim()) {
      setBanner({ tone: 'info', text: 'Enter an animal or scientific name first.' });
      return;
    }
    setCheckingStatus(true);
    setBanner(null);
    try {
      const info = await fetchConservationInfo({
        scientificName: scientificName.trim() || null,
        commonName: animalName.trim() || null,
      });
      setConservationResult(info);
      setConservationStatus(info.statusCode);
      if (info.matchedScientificName && !scientificName.trim()) {
        setScientificName(info.matchedScientificName);
      }
      if (info.isSensitive) {
        setIsSensitive(true);
      }
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not verify conservation status.',
      });
    } finally {
      setCheckingStatus(false);
    }
  };

  const handleLookupLocation = async () => {
    if (generalLocation.trim().length < 2) {
      setLocationError('Enter at least 2 characters (e.g. a park, town, or district).');
      return;
    }
    setSearchingLocation(true);
    setLocationError(null);
    setLocationSuggestions([]);
    try {
      const results = await searchGeneralLocation(generalLocation.trim());
      if (results.length === 0) {
        setLocationError('No matching region found. Try a broader name or click directly on the map.');
      } else {
        setLocationSuggestions(results);
      }
    } catch (err) {
      setLocationError(
        err instanceof Error ? err.message : 'Could not search that location. Click on the map instead.',
      );
    } finally {
      setSearchingLocation(false);
    }
  };

  const handleUseDeviceLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError('Geolocation is not available in this browser.');
      return;
    }
    setLocatingGps(true);
    setLocationError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPickedLat(Number(pos.coords.latitude.toFixed(4)));
        setPickedLng(Number(pos.coords.longitude.toFixed(4)));
        setLocatingGps(false);
      },
      () => {
        setLocationError('Could not read device location. Check browser permission or click on the map.');
        setLocatingGps(false);
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const resetReportForm = () => {
    setAnimalName('');
    setScientificName('');
    setSightingDate(getTodayIsoDate());
    setGeneralLocation('');
    setDescription('');
    setConservationStatus('UNAVAILABLE');
    setConservationResult(null);
    setIsSensitive(false);
    setPickedLat(null);
    setPickedLng(null);
    setPhotoDataUrl(null);
    setThumbDataUrl(null);
    setLocationSuggestions([]);
    setLocationError(null);
    draftSubmissionIdRef.current = null;
  };

  const applyUpdatedSighting = (updated: SightingReport, prevStatus?: SightingModerationStatus) => {
    onMySightingsChange((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    setAdminList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    setApproved((prev) => {
      if (updated.moderationStatus === 'approved') {
        const exists = prev.some((s) => s.id === updated.id);
        return exists ? prev.map((s) => (s.id === updated.id ? updated : s)) : prev;
      }
      return prevStatus === 'approved' ? prev.filter((s) => s.id !== updated.id) : prev;
    });
    if (updated.moderationStatus === 'approved' || prevStatus === 'approved') {
      void loadApproved();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || submitting || !user || !user.emailVerified) return;
    if (pickedLat === null || pickedLng === null) {
      setBanner({
        tone: 'error',
        text: 'Select an approximate location on the map (or use location lookup / device location) before submitting.',
      });
      return;
    }

    const previewCoords = obfuscateCoordinates(pickedLat, pickedLng, effectiveSensitive);
    const candidateKey = getSightingDuplicateKey({
      reporterId: user.uid,
      animalName,
      scientificName: scientificName.trim() || null,
      sightingDate,
      generalLocation,
      description,
      publicLat: previewCoords.publicLat,
      publicLng: previewCoords.publicLng,
      locationObfuscated: previewCoords.locationObfuscated,
    });
    const existingDuplicate = mySightings.find(
      (s) => s.moderationStatus !== 'rejected' && getSightingDuplicateKey(s) === candidateKey,
    );
    if (existingDuplicate) {
      setBanner({
        tone: 'info',
        text: `You already submitted this sighting (${existingDuplicate.animalName}, ${formatIsoDate(existingDuplicate.sightingDate)} — ${existingDuplicate.moderationStatus}). Check My reports to view or update it.`,
      });
      return;
    }

    if (!draftSubmissionIdRef.current) {
      draftSubmissionIdRef.current = generateSafeId('sgt');
    }
    const submissionId = draftSubmissionIdRef.current;

    const hadPhoto = Boolean(photoDataUrl);
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitProgress(hadPhoto ? 0 : null);
    setBanner(null);
    try {
      const { report, photoUploadedToCloud, photoUploadError } = await createSightingReport({
        user,
        submissionId,
        input: {
          animalName,
          scientificName: scientificName.trim() || null,
          sightingDate,
          generalLocation,
          description,
          conservationStatus,
          isSensitive: effectiveSensitive,
          lat: pickedLat,
          lng: pickedLng,
        },
        imageDataUrl: photoDataUrl,
        thumbnailDataUrl: thumbDataUrl,
        onUploadProgress: (pct) => setSubmitProgress(pct),
      });
      onMySightingsChange((prev) => [report, ...prev.filter((s) => s.id !== report.id)]);
      resetReportForm();
      setTab('mine');
      const privacyNote = report.locationObfuscated
        ? ' Exact coordinates were hidden behind an approximate 15 km protected region.'
        : '';
      if (hadPhoto && !photoUploadedToCloud) {
        const inline = toInlinePhotoError(
          photoUploadError,
          'Your photograph could not be uploaded to cloud storage.',
        );
        setPhotoErrors((prev) => ({ ...prev, [report.id]: inline }));
        const cacheNote = report.hasLocalPhoto
          ? 'and your photograph was kept safely on this device.'
          : 'but your browser also blocked local caching (e.g., private browsing or restricted iframe), so this preview will disappear when you sign out or refresh until cloud storage is enabled.';
        setBanner({
          tone: 'error',
          text: `Sighting saved and marked Pending review, ${cacheNote}${privacyNote} ${inline.message}`,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      } else {
        setBanner({
          tone: 'success',
          text: `Sighting submitted${hadPhoto ? ' with photograph' : ''} and marked Pending review.${privacyNote}`,
        });
      }
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      setSubmitProgress(null);
    }
  };

  const handleRetryPhoto = async (item: SightingReport) => {
    if (photoBusyId) return;
    if (!user || !user.emailVerified) {
      const msg = 'Sign in with a verified Google account before retrying this upload.';
      setPhotoErrors((prev) => ({ ...prev, [item.id]: { message: msg } }));
      setBanner({ tone: 'error', text: msg });
      return;
    }
    setPhotoBusyId(item.id);
    setPhotoBusyStage('uploading');
    setPhotoErrors((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setBanner(null);
    try {
      const res = await retrySightingPhotoUpload({
        user,
        sighting: item,
        isAdmin,
        onProgress: (pct) => setPhotoBusyStage(pct >= 100 ? 'saving' : 'uploading'),
      });
      if (res.uploaded && res.updated) {
        applyUpdatedSighting(res.updated, item.moderationStatus);
        setPhotoErrors((prev) => {
          const next = { ...prev };
          delete next[item.id];
          return next;
        });
        setBanner({
          tone: 'success',
          text: res.requeuedForReview
            ? 'Photograph uploaded to cloud storage. Your sighting was returned to Pending review so a moderator can verify the photo.'
            : 'Photograph uploaded to cloud storage and linked to this sighting.',
        });
      } else {
        const inline = toInlinePhotoError(
          res.error,
          item.hasLocalPhoto
            ? 'Could not upload the photograph. It remains saved on this device.'
            : 'Could not upload the photograph. Your browser blocked local caching, so keep this page open until it uploads.',
        );
        setPhotoErrors((prev) => ({ ...prev, [item.id]: inline }));
        setBanner({
          tone: 'error',
          text: inline.message,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      }
    } catch (err) {
      const msg = formatFirestoreUserError(err);
      setPhotoErrors((prev) => ({ ...prev, [item.id]: { message: msg } }));
      setBanner({ tone: 'error', text: msg });
    } finally {
      setPhotoBusyId(null);
      setPhotoBusyStage(null);
    }
  };

  const handleRefreshMine = async () => {
    if (!onRefreshMySightings || refreshingMine) return;
    setRefreshingMine(true);
    try {
      await onRefreshMySightings(true);
    } finally {
      setRefreshingMine(false);
    }
  };

  const handleCheckCloudPhoto = async (item: SightingReport) => {
    if (checkingCloudId || photoBusyId) return;
    if (!user || !user.emailVerified) {
      const msg = 'Sign in with a verified Google account to check cloud storage.';
      setPhotoErrors((prev) => ({ ...prev, [item.id]: { message: msg } }));
      setBanner({ tone: 'error', text: msg });
      return;
    }
    setCheckingCloudId(item.id);
    setPhotoErrors((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    setBanner(null);
    try {
      const res = await findAndLinkExistingCloudPhoto({ user, sighting: item, isAdmin });
      if (res.linked && res.updated) {
        applyUpdatedSighting(res.updated, item.moderationStatus);
        setBanner({
          tone: 'success',
          text: res.requeuedForReview
            ? 'Found your photograph in ImageKit cloud storage and linked it. Your sighting was returned to Pending review so a moderator can verify it.'
            : 'Found your photograph in ImageKit cloud storage and linked it to this sighting.',
        });
      } else if (res.error) {
        const inline = toInlinePhotoError(res.error, 'Could not check ImageKit cloud storage.');
        setPhotoErrors((prev) => ({ ...prev, [item.id]: inline }));
        setBanner({
          tone: 'error',
          text: inline.message,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      } else {
        setBanner({
          tone: 'info',
          text: 'No uploaded photograph was found in ImageKit for this sighting yet. Use Re-upload photo to upload it from this device.',
        });
      }
    } catch (err) {
      const msg = formatFirestoreUserError(err);
      setPhotoErrors((prev) => ({ ...prev, [item.id]: { message: msg } }));
      setBanner({ tone: 'error', text: msg });
    } finally {
      setCheckingCloudId(null);
    }
  };

  const handleRecoverAllLocalPhotos = async () => {
    if (recoveringAll || photoBusyId) return;
    if (!user || !user.emailVerified) {
      setBanner({ tone: 'error', text: 'Sign in with a verified Google account before recovering photos.' });
      return;
    }
    const candidates = mySightings.filter(
      (s) =>
        !s.photoUrl &&
        Boolean(s.localPhotoDataUrl) &&
        (s.moderationStatus === 'pending' || s.moderationStatus === 'approved'),
    );
    if (candidates.length === 0) return;

    setRecoveringAll(true);
    setBanner(null);
    try {
      const { recovered, lastError } = await recoverLocalSightingPhotos({
        user,
        sightings: mySightings,
        allowApproved: true,
        isAdmin,
        force: true,
      });
      const recoveredIds = new Set(recovered.map((r) => r.id));
      if (recovered.length > 0) {
        const byId = new Map(recovered.map((r) => [r.id, r]));
        onMySightingsChange((prev) => prev.map((s) => byId.get(s.id) ?? s));
        setAdminList((prev) => prev.map((s) => byId.get(s.id) ?? s));
        setPhotoErrors((prev) => {
          const next = { ...prev };
          for (const id of recoveredIds) delete next[id];
          return next;
        });
        await loadApproved();
      }
      const remainingIds = candidates.map((c) => c.id).filter((id) => !recoveredIds.has(id));
      if (lastError) {
        const inline = toInlinePhotoError(
          lastError,
          'Could not upload remaining saved photographs to cloud storage.',
        );
        if (remainingIds.length > 0) {
          setPhotoErrors((prev) => {
            const next = { ...prev };
            for (const id of remainingIds) next[id] = inline;
            return next;
          });
        }
        const prefix =
          recovered.length > 0
            ? `Uploaded ${recovered.length} of ${candidates.length} saved photographs. `
            : '';
        setBanner({
          tone: 'error',
          text: `${prefix}${inline.message}`,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      } else if (recovered.length > 0) {
        setBanner({
          tone: 'success',
          text: `Recovered and uploaded ${recovered.length} saved ${recovered.length === 1 ? 'photograph' : 'photographs'} to permanent cloud storage.`,
        });
      } else {
        setBanner({
          tone: 'info',
          text: 'No saved photographs could be uploaded right now. Please retry or use Re-upload photo.',
        });
      }
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setRecoveringAll(false);
    }
  };

  const triggerRepairPhotoPicker = (item: SightingReport) => {
    if (!user || !user.emailVerified || photoBusyId) return;
    repairTargetRef.current = item;
    repairFileInputRef.current?.click();
  };

  const handleRepairFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = repairTargetRef.current;
    repairTargetRef.current = null;
    if (repairFileInputRef.current) repairFileInputRef.current.value = '';
    if (!file || !target || !user || !user.emailVerified) return;

    setPhotoBusyId(target.id);
    setPhotoBusyStage('uploading');
    setPhotoErrors((prev) => {
      const next = { ...prev };
      delete next[target.id];
      return next;
    });
    setBanner(null);
    try {
      const prepared = await prepareImageFile(file);
      const res = await attachSightingPhoto({
        user,
        sighting: target,
        imageDataUrl: prepared.dataUrl,
        thumbnailDataUrl: prepared.thumbnailDataUrl,
        isAdmin,
        onProgress: (pct) => setPhotoBusyStage(pct >= 100 ? 'saving' : 'uploading'),
        force: true,
      });
      if (res.updated) {
        applyUpdatedSighting(res.updated, target.moderationStatus);
      }
      if (res.uploaded) {
        setPhotoErrors((prev) => {
          const next = { ...prev };
          delete next[target.id];
          return next;
        });
        setBanner({
          tone: 'success',
          text: res.requeuedForReview
            ? 'Photograph uploaded to cloud storage. Your sighting was returned to Pending review so a moderator can verify the photo.'
            : 'Photograph uploaded to cloud storage and saved to this sighting.',
        });
      } else {
        const inline = toInlinePhotoError(
          res.error,
          'Could not upload to cloud storage yet.',
        );
        setPhotoErrors((prev) => ({ ...prev, [target.id]: inline }));
        const savedLocally = res.updated ? res.updated.hasLocalPhoto : true;
        setBanner({
          tone: 'error',
          text: savedLocally
            ? `Photograph kept on this device. ${inline.message}`
            : `Photograph is in memory only because your browser blocked local caching; it will clear on sign-out or refresh until uploaded. ${inline.message}`,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? formatFirestoreUserError(err) : 'Could not load that photograph.';
      setPhotoErrors((prev) => ({ ...prev, [target.id]: { message: msg } }));
      setBanner({
        tone: 'error',
        text: msg,
      });
    } finally {
      setPhotoBusyId(null);
      setPhotoBusyStage(null);
    }
  };

  const handleEditPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (editFileInputRef.current) editFileInputRef.current.value = '';
    if (!file) return;
    setBanner(null);
    try {
      const prepared = await prepareImageFile(file);
      setEditPhotoDataUrl(prepared.dataUrl);
      setEditThumbDataUrl(prepared.thumbnailDataUrl);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not load that image.',
      });
    }
  };

  const startEdit = (item: SightingReport) => {
    setEditingId(item.id);
    setEditAnimalName(item.animalName);
    setEditLocation(item.generalLocation);
    setEditDate(item.sightingDate);
    setEditDescription(item.description);
    setEditSensitive(item.isSensitive);
    setEditPhotoDataUrl(null);
    setEditThumbDataUrl(null);
  };

  const handleSaveEdit = async (item: SightingReport) => {
    if (!user || !user.emailVerified) return;
    setSavingEdit(true);
    setBanner(null);
    try {
      const { report: updated, photoUploadError } = await updatePendingSighting(
        item,
        {
          animalName: editAnimalName,
          scientificName: item.scientificName,
          sightingDate: editDate,
          generalLocation: editLocation,
          description: editDescription,
          isSensitive: editSensitive,
        },
        editPhotoDataUrl
          ? {
              user,
              imageDataUrl: editPhotoDataUrl,
              thumbnailDataUrl: editThumbDataUrl,
            }
          : undefined,
      );
      applyUpdatedSighting(updated, item.moderationStatus);
      setEditingId(null);
      setEditPhotoDataUrl(null);
      setEditThumbDataUrl(null);
      if (photoUploadError) {
        const inline = toInlinePhotoError(
          photoUploadError,
          'Could not upload to cloud storage yet.',
        );
        setPhotoErrors((prev) => ({ ...prev, [updated.id]: inline }));
        setBanner({
          tone: 'error',
          text: updated.hasLocalPhoto
            ? `Pending sighting details saved, and the new photograph was kept on this device. ${inline.message}`
            : `Pending sighting details saved, but the new photograph is in memory only because your browser blocked local caching. ${inline.message}`,
          detail: inline.detail,
          actionUrl: inline.actionUrl,
          actionLabel: inline.actionLabel,
        });
      } else {
        setPhotoErrors((prev) => {
          const next = { ...prev };
          delete next[updated.id];
          return next;
        });
        setBanner({ tone: 'success', text: 'Pending sighting updated.' });
      }
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleModerate = async (item: SightingReport, decision: SightingModerationStatus) => {
    if (!user || !isAdmin || modBusyRef.current) return;
    modBusyRef.current = item.id;
    setModBusyId(item.id);
    setBanner(null);
    try {
      const updated = await moderateSighting({
        adminUser: user,
        existing: item,
        decision,
        note: modNotes[item.id] ?? item.moderationNote ?? '',
        forceSensitive: Boolean(modProtect[item.id]) || item.isSensitive,
      });
      setAdminList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      onMySightingsChange((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      await loadApproved();
      setBanner({
        tone: 'success',
        text: `Sighting marked as ${decision}.`,
      });
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      modBusyRef.current = null;
      setModBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setBanner(null);
    try {
      await deleteSightingReport(deleteTarget, user);
      onMySightingsChange((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      setAdminList((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      setApproved((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      setBanner({ tone: 'success', text: 'Sighting report deleted.' });
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const pendingAdminCount = adminList.filter((s) => s.moderationStatus === 'pending').length;
  const duplicateAdminIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of adminList) {
      if (s.moderationStatus === 'rejected') continue;
      const key = getSightingDuplicateKey(s);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const ids = new Set<string>();
    for (const s of adminList) {
      if (s.moderationStatus === 'rejected') continue;
      if ((counts.get(getSightingDuplicateKey(s)) ?? 0) > 1) {
        ids.add(s.id);
      }
    }
    return ids;
  }, [adminList]);
  const visibleAdminList =
    adminFilter === 'all'
      ? adminList
      : adminList.filter((s) => s.moderationStatus === adminFilter);

  const tabs: { id: SightingsTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'map', label: 'Community map', icon: MapIcon },
    { id: 'report', label: 'Report sighting', icon: MapPin },
    { id: 'mine', label: `My reports${mySightings.length > 0 ? ` (${mySightings.length})` : ''}`, icon: Clock },
    ...(isAdmin
      ? [
          {
            id: 'moderation' as SightingsTab,
            label: `Moderation${pendingAdminCount > 0 ? ` (${pendingAdminCount})` : ''}`,
            icon: Shield,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-4xl">
            Wildlife Sightings
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-ink-500">
            Explore approved community observations, submit your own wildlife encounters, and keep vulnerable habitats protected.
          </p>
        </div>
        {tab === 'map' && (
          <button
            type="button"
            onClick={() => void loadApproved()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingApproved ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh map
          </button>
        )}
        {tab === 'mine' && isVerified && onRefreshMySightings && (
          <button
            type="button"
            disabled={refreshingMine || loadingMine}
            onClick={() => void handleRefreshMine()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshingMine || loadingMine ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh reports
          </button>
        )}
      </header>

      {/* Segmented Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Sightings sections"
        className="flex flex-wrap gap-2 border-b border-line pb-3"
      >
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(item.id);
                setBanner(null);
              }}
              className={`inline-flex min-h-[42px] items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'bg-forest-800 text-white font-semibold'
                  : 'border border-line bg-white text-ink-700 hover:bg-forest-50 hover:text-ink-900'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </div>

      <input
        ref={repairFileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={(e) => void handleRepairFileChange(e)}
        className="sr-only"
      />

      {banner && (
        <div
          role={banner.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-xs leading-relaxed ${
            banner.tone === 'error'
              ? 'border-[#FECACA] bg-[#FEF2F2] text-[#7F1D1D]'
              : banner.tone === 'success'
                ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#14532D]'
                : 'border-[#FDE68A] bg-[#FFFBEB] text-[#78350F]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {banner.tone === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <div className="space-y-1.5 min-w-0">
              <p>{banner.text}</p>
              {banner.detail && (
                <p className="font-mono text-[11px] opacity-85 break-all">{banner.detail}</p>
              )}
              {banner.actionUrl && banner.actionLabel && (
                <StorageActionLinks
                  actionUrl={banner.actionUrl}
                  actionLabel={banner.actionLabel}
                />
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss message"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* TAB 1: COMMUNITY MAP */}
      {tab === 'map' && (
        <SightingsMap
          sightings={displayApproved}
          loading={loadingApproved}
          onReportClick={() => setTab('report')}
          currentUserUid={user?.uid ?? null}
          isVerifiedUser={isVerified}
          isAdmin={isAdmin}
          photoBusyId={photoBusyId}
          photoBusyStage={photoBusyStage}
          checkingCloudId={checkingCloudId}
          recoveringAll={recoveringAll}
          photoErrors={photoErrors}
          onRetryPhoto={(item) => void handleRetryPhoto(item)}
          onCheckCloudPhoto={(item) => void handleCheckCloudPhoto(item)}
          onReuploadPhoto={triggerRepairPhotoPicker}
          onSignIn={onSignIn}
        />
      )}

      {/* TAB 2: REPORT SIGHTING */}
      {tab === 'report' && (
        <div className="mx-auto max-w-3xl">
          {!isVerified ? (
            <div className="rounded-2xl border border-line bg-white px-6 py-12 text-center">
              <ShieldCheck className="mx-auto h-8 w-8 text-forest-800" aria-hidden="true" />
              <h2 className="mt-3 font-display text-2xl font-semibold text-ink-900">
                Sign in to report a wildlife sighting
              </h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                Only signed-in users with a verified Google account can submit sightings. Every submission stays pending until reviewed by an administrator.
              </p>
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignIn}
                className="mt-6 min-h-[44px] rounded-xl bg-forest-800 px-6 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 transition-colors"
              >
                {authBusy ? 'Signing in…' : 'Sign in with Google'}
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="space-y-6 rounded-2xl border border-line bg-white p-6 sm:p-8"
            >
              <div>
                <h2 className="font-display text-2xl font-semibold text-ink-900">
                  Submit a sighting report
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-ink-500">
                  Provide a general region (such as a reserve, district, or city)—never share exact street addresses or nest locations publicly.
                </p>
              </div>

              {/* Photo Upload */}
              <div>
                <span className="block text-xs font-medium text-ink-700">
                  Photograph (optional, recommended)
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handlePhotoChange(e)}
                  className="sr-only"
                />
                {photoDataUrl ? (
                  <div className="mt-2 relative overflow-hidden rounded-2xl border border-line bg-forest-100/50">
                    <img
                      src={photoDataUrl}
                      alt="Selected wildlife sighting preview"
                      referrerPolicy="no-referrer"
                      className="max-h-64 w-full object-contain bg-forest-950/90"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoDataUrl(null);
                        setThumbDataUrl(null);
                      }}
                      className="absolute right-3 top-3 inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-forest-950/80 px-3 py-1.5 text-xs font-semibold text-white hover:bg-forest-950"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Remove photo
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-2 flex min-h-[120px] w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line bg-forest-50/70 px-4 py-6 text-center hover:border-forest-700/60 hover:bg-forest-100/50 transition-colors"
                  >
                    <ImagePlus className="h-6 w-6 text-forest-800" aria-hidden="true" />
                    <span className="text-sm font-medium text-ink-900">
                      Upload a JPEG, PNG, or WebP photograph
                    </span>
                    <span className="text-xs text-ink-500">
                      Validated and resized automatically before upload (EXIF metadata stripped).
                    </span>
                  </button>
                )}
              </div>

              {/* Animal Name & Scientific Name */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="sighting-animal" className="block text-xs font-medium text-ink-700">
                    Animal name *
                  </label>
                  <input
                    id="sighting-animal"
                    type="text"
                    required
                    maxLength={SCHEMA_LIMITS.sightingAnimalNameMaxLength}
                    value={animalName}
                    onChange={(e) => setAnimalName(e.target.value)}
                    placeholder="e.g. Indian Peafowl, Bengal Tiger"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-line bg-forest-50/60 px-3.5 py-2 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="sighting-scientific" className="block text-xs font-medium text-ink-700">
                    Scientific name (optional)
                  </label>
                  <input
                    id="sighting-scientific"
                    type="text"
                    maxLength={SCHEMA_LIMITS.scientificNameMaxLength}
                    value={scientificName}
                    onChange={(e) => setScientificName(e.target.value)}
                    placeholder="e.g. Pavo cristatus"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-line bg-forest-50/60 px-3.5 py-2 text-sm italic text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                  />
                </div>
              </div>

              {/* Conservation Status Check */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-forest-50/60 px-4 py-3">
                <div className="text-xs">
                  <span className="text-ink-500">IUCN conservation status: </span>
                  <span className={`font-semibold ${getConservationTone(conservationStatus).text}`}>
                    {CONSERVATION_STATUS_META[conservationStatus].label}
                    {conservationStatus !== 'UNAVAILABLE' ? ` (${conservationStatus})` : ''}
                  </span>
                  {conservationResult?.assessmentSource && (
                    <span className="text-ink-500"> · {conservationResult.assessmentSource}</span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={checkingStatus}
                  onClick={() => void handleCheckConservation()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-forest-800 hover:bg-forest-100 disabled:opacity-50 whitespace-nowrap"
                >
                  {checkingStatus ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Search className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Check IUCN status
                </button>
              </div>

              {/* Date & General Location */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="sighting-date" className="block text-xs font-medium text-ink-700">
                    Date of sighting *
                  </label>
                  <input
                    id="sighting-date"
                    type="date"
                    required
                    max={getTodayIsoDate()}
                    value={sightingDate}
                    onChange={(e) => setSightingDate(e.target.value)}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-line bg-forest-50/60 px-3.5 py-2 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="sighting-location" className="block text-xs font-medium text-ink-700">
                    General location *
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="sighting-location"
                      type="text"
                      required
                      maxLength={SCHEMA_LIMITS.sightingLocationMaxLength}
                      value={generalLocation}
                      onChange={(e) => setGeneralLocation(e.target.value)}
                      placeholder="e.g. Bandipur region, Karnataka"
                      className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-line bg-forest-50/60 px-3.5 py-2 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={searchingLocation}
                      onClick={() => void handleLookupLocation()}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {searchingLocation ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Search className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Find area
                    </button>
                  </div>
                </div>
              </div>

              {locationSuggestions.length > 0 && (
                <div className="rounded-xl border border-line bg-white divide-y divide-line">
                  {locationSuggestions.map((s, idx) => (
                    <button
                      key={`${s.displayName}_${idx}`}
                      type="button"
                      onClick={() => {
                        setGeneralLocation(s.displayName);
                        setPickedLat(s.lat);
                        setPickedLng(s.lng);
                        setLocationSuggestions([]);
                        setLocationError(null);
                      }}
                      className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs text-ink-900 hover:bg-forest-50"
                    >
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-forest-800" aria-hidden="true" />
                      <span className="truncate">{s.displayName}</span>
                    </button>
                  ))}
                </div>
              )}

              {locationError && (
                <p className="text-xs text-[#92400E]">{locationError}</p>
              )}

              {/* Map Picker */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-700">
                    Approximate map area * (click map to place)
                  </span>
                  <button
                    type="button"
                    disabled={locatingGps}
                    onClick={handleUseDeviceLocation}
                    className="inline-flex min-h-[36px] items-center gap-1.5 text-xs font-semibold text-forest-800 hover:text-forest-900 disabled:opacity-50"
                  >
                    {locatingGps ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    Use approximate device location
                  </button>
                </div>
                <LocationPickerMap
                  lat={pickedLat}
                  lng={pickedLng}
                  isSensitive={effectiveSensitive}
                  onPick={(lat, lng) => {
                    setPickedLat(lat);
                    setPickedLng(lng);
                    setLocationError(null);
                  }}
                />
                <p className="text-xs text-ink-500">
                  {pickedLat !== null && pickedLng !== null
                    ? effectiveSensitive
                      ? 'Area selected. On submit, coordinates are shifted and published only as an approximate 15 km protected region.'
                      : `Approximate coordinates selected (${pickedLat.toFixed(2)}, ${pickedLng.toFixed(2)}). Rounded to ~2 km publicly.`
                    : 'No area selected yet. Search above, use device location, or click directly on the map.'}
                </p>
              </div>

              {/* Sensitive Species / Habitat Toggle */}
              <label className="flex items-start gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB]/70 px-4 py-3 text-xs leading-relaxed text-[#78350F] cursor-pointer">
                <input
                  type="checkbox"
                  checked={effectiveSensitive}
                  disabled={statusForcesSensitive}
                  onChange={(e) => setIsSensitive(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-amber-400 accent-amber-700"
                />
                <span>
                  <strong>Protect exact location (sensitive species or habitat)</strong> —{' '}
                  {statusForcesSensitive
                    ? `Automatically enabled because this species has IUCN status ${conservationStatus}.`
                    : 'Check this for rare animals, nests, dens, roosts, or fragile habitats. Public viewers will only see a 15 km approximate zone.'}
                </span>
              </label>

              {/* Description */}
              <div>
                <label htmlFor="sighting-desc" className="block text-xs font-medium text-ink-700">
                  Description (optional)
                </label>
                <textarea
                  id="sighting-desc"
                  rows={3}
                  maxLength={SCHEMA_LIMITS.sightingDescriptionMaxLength}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe behaviour, habitat type, or count of individuals observed…"
                  className="mt-1.5 w-full resize-y rounded-xl border border-line bg-forest-50/60 px-3.5 py-2.5 text-sm text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                />
                <p className="mt-1 text-right text-xs text-ink-400 tabular-nums">
                  {description.length} / {SCHEMA_LIMITS.sightingDescriptionMaxLength}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
                <p className="text-xs text-ink-500 max-w-md">
                  Submissions enter <strong>Pending review</strong> and are never displayed publicly until approved by an administrator.
                </p>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-forest-800 px-6 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors"
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {submitting
                    ? submitProgress !== null && submitProgress < 100
                      ? 'Uploading photo…'
                      : 'Submitting…'
                    : 'Submit sighting'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 3: MY REPORTS */}
      {tab === 'mine' && (
        <div className="space-y-4">
          {!isVerified ? (
            <div className="rounded-2xl border border-line bg-white px-6 py-12 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                Sign in to view your submitted reports
              </p>
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignIn}
                className="mt-5 min-h-[44px] rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50"
              >
                Sign in with Google
              </button>
            </div>
          ) : loadingMine ? (
            <div className="rounded-2xl border border-line bg-white p-8 text-center text-sm text-ink-500">
              Loading your submitted reports…
            </div>
          ) : mySightings.length === 0 ? (
            <div className="rounded-2xl border border-line bg-white px-6 py-12 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                No sighting reports submitted yet
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                When you encounter wildlife, submit a report here or directly from any identification result page.
              </p>
              <button
                type="button"
                onClick={() => setTab('report')}
                className="mt-5 min-h-[44px] rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900"
              >
                Report a sighting
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {(() => {
                const localOnlyCount = mySightings.filter(
                  (s) =>
                    !s.photoUrl &&
                    Boolean(s.localPhotoDataUrl) &&
                    (s.moderationStatus === 'pending' || s.moderationStatus === 'approved'),
                ).length;
                const missingPhotoCount = mySightings.filter((s) => s.photoIssue === 'missing').length;
                const invalidUrlCount = mySightings.filter((s) => s.photoIssue === 'invalid_url').length;
                const totalAffected = localOnlyCount + missingPhotoCount + invalidUrlCount;
                if (totalAffected === 0) return null;
                const parts: string[] = [];
                if (localOnlyCount > 0) {
                  parts.push(`${localOnlyCount} waiting to upload from this device`);
                }
                if (missingPhotoCount > 0) {
                  parts.push(`${missingPhotoCount} missing an uploaded copy`);
                }
                if (invalidUrlCount > 0) {
                  parts.push(`${invalidUrlCount} with a temporary or invalid image link`);
                }
                return (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3.5 text-xs text-[#78350F]">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div className="space-y-0.5">
                        <p className="font-semibold">
                          Photo storage audit: {totalAffected}{' '}
                          {totalAffected === 1 ? 'sighting needs' : 'sightings need'} a permanent cloud photograph
                        </p>
                        <p className="leading-relaxed opacity-90">
                          All existing sighting records are preserved ({parts.join(' · ')}). Use{' '}
                          {localOnlyCount > 0 ? 'Recover saved photos or ' : ''}Re-upload photo on each card once cloud storage is active.
                        </p>
                      </div>
                    </div>
                    {localOnlyCount > 0 && (
                      <button
                        type="button"
                        disabled={recoveringAll || Boolean(photoBusyId)}
                        onClick={() => void handleRecoverAllLocalPhotos()}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#78350F] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#5C280B] disabled:opacity-50 whitespace-nowrap"
                      >
                        {recoveringAll ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {recoveringAll ? 'Recovering…' : `Recover saved photos (${localOnlyCount})`}
                      </button>
                    )}
                  </div>
                );
              })()}
              {mySightings.map((item) => {
                const mod = getModerationMeta(item.moderationStatus);
                const isEditing = editingId === item.id;
                const isPhotoBusy = photoBusyId === item.id;
                const lockedSensitive = isSensitiveConservationStatus(item.conservationStatus);
                const canAttachMissingPhoto =
                  !item.photoUrl &&
                  (item.moderationStatus === 'pending' || item.moderationStatus === 'approved');
                return (
                  <article
                    key={item.id}
                    className="rounded-2xl border border-line bg-white p-5 sm:p-6"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row">
                      <SightingPhoto
                        photoUrl={item.photoUrl}
                        localPhotoDataUrl={item.localPhotoDataUrl}
                        alt={item.animalName}
                        className="h-32 w-full sm:w-44 shrink-0 rounded-xl"
                        emptyLabel={item.hasLocalPhoto ? 'Photo not uploaded yet' : 'No photo attached'}
                        showRetryOnError
                      />

                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <h3 className="font-display text-lg font-semibold text-ink-900">
                              {item.animalName}
                            </h3>
                            {item.scientificName && (
                              <p className="text-xs italic text-ink-500">{item.scientificName}</p>
                            )}
                          </div>
                          <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${mod.textClass}`}>
                            {item.moderationStatus === 'approved' ? (
                              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            ) : item.moderationStatus === 'rejected' ? (
                              <XCircle className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Clock className="h-4 w-4" aria-hidden="true" />
                            )}
                            {mod.label}
                          </span>
                        </div>

                        <p className="text-xs text-ink-500">
                          {item.generalLocation} · {formatIsoDate(item.sightingDate)}
                          {item.conservationStatus !== 'UNAVAILABLE'
                            ? ` · IUCN ${item.conservationStatus}`
                            : ''}
                          {item.locationObfuscated ? ' · Protected 15 km zone' : ''}
                        </p>

                        {item.moderationStatus !== 'approved' && (
                          <p className="text-xs text-ink-500">
                            Not displayed publicly as a confirmed record.
                          </p>
                        )}

                        {item.description && !isEditing && (
                          <p className="text-sm leading-relaxed text-ink-700">{item.description}</p>
                        )}

                        {item.moderationNote && (
                          <div className={`rounded-xl border px-3.5 py-2.5 text-xs ${mod.surfaceClass} ${mod.textClass}`}>
                            <strong>Reviewer note:</strong> {item.moderationNote}
                          </div>
                        )}

                        {item.photoUrl && !isEditing && (
                          <p className="inline-flex items-center gap-1.5 text-xs text-forest-800">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Synced to cloud storage</span>
                          </p>
                        )}

                        {canAttachMissingPhoto && !isEditing && (
                          <div className="space-y-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB]/80 px-3.5 py-2.5 text-xs text-[#78350F]">
                            <div className="flex flex-wrap items-center justify-between gap-2.5">
                              <span>
                                {item.localPhotoDataUrl && !item.hasLocalPhoto
                                  ? 'In memory only — browser blocked local cache; preview will clear on sign-out until uploaded.'
                                  : item.localPhotoDataUrl
                                    ? 'Saved on this device only — not yet uploaded to cloud storage.'
                                    : item.photoIssue === 'invalid_url'
                                      ? 'This sighting had a temporary or invalid image URL. Use Re-upload photo to attach a permanent image.'
                                      : item.hasLocalPhoto
                                        ? 'Original photograph is not on this device and was not uploaded to cloud storage.'
                                        : 'No photograph is attached to this sighting.'}
                                {item.moderationStatus === 'approved' && !isAdmin
                                  ? ' Uploading a photo will return this sighting to Pending review.'
                                  : ''}
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                {item.localPhotoDataUrl && (
                                  <button
                                    type="button"
                                    disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                    onClick={() => void handleRetryPhoto(item)}
                                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-[#78350F] px-3 py-1 text-xs font-semibold text-white hover:bg-[#5C280B] disabled:opacity-50 whitespace-nowrap"
                                  >
                                    {isPhotoBusy ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    {isPhotoBusy
                                      ? photoBusyStage === 'saving'
                                        ? 'Saving…'
                                        : 'Uploading…'
                                      : 'Retry upload'}
                                  </button>
                                )}
                                {!item.localPhotoDataUrl && (
                                  <button
                                    type="button"
                                    disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                    onClick={() => void handleCheckCloudPhoto(item)}
                                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/50 bg-white px-3 py-1 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-50 whitespace-nowrap"
                                  >
                                    {checkingCloudId === item.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                    ) : (
                                      <Search className="h-3.5 w-3.5" aria-hidden="true" />
                                    )}
                                    {checkingCloudId === item.id ? 'Checking…' : 'Check cloud'}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={recoveringAll || Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                  onClick={() => triggerRepairPhotoPicker(item)}
                                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/50 bg-white px-3 py-1 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-50 whitespace-nowrap"
                                >
                                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                  {item.localPhotoDataUrl
                                    ? 'Replace photo'
                                    : item.hasLocalPhoto || item.photoIssue === 'invalid_url'
                                      ? 'Re-upload photo'
                                      : 'Upload photo'}
                                </button>
                              </div>
                            </div>
                            {photoErrors[item.id] && (
                              <div
                                role="alert"
                                className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[11px] leading-relaxed text-[#7F1D1D] space-y-1"
                              >
                                <p className="flex items-start gap-1.5">
                                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>{photoErrors[item.id].message}</span>
                                </p>
                                {photoErrors[item.id].detail && (
                                  <p className="pl-5 font-mono text-[10px] opacity-85 break-all">
                                    {photoErrors[item.id].detail}
                                  </p>
                                )}
                                {photoErrors[item.id].actionUrl && photoErrors[item.id].actionLabel && (
                                  <StorageActionLinks
                                    actionUrl={photoErrors[item.id].actionUrl!}
                                    actionLabel={photoErrors[item.id].actionLabel!}
                                    className="pl-5 pt-0.5 flex flex-wrap items-center gap-3"
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {item.moderationStatus === 'pending' && !isEditing && (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => startEdit(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-forest-50"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(item)}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-[#991B1B] hover:border-[#FECACA] hover:bg-[#FEF2F2]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Withdraw
                            </button>
                          </div>
                        )}

                        {isEditing && (
                          <div className="mt-3 space-y-3 rounded-xl border border-line bg-forest-50/60 p-4">
                            <input
                              ref={editFileInputRef}
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              onChange={(e) => void handleEditPhotoChange(e)}
                              className="sr-only"
                            />
                            <div className="flex flex-wrap items-center gap-3">
                              {editPhotoDataUrl && (
                                <img
                                  src={editPhotoDataUrl}
                                  alt="New sighting photo preview"
                                  className="h-14 w-20 rounded-lg border border-line object-cover"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => editFileInputRef.current?.click()}
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-forest-50"
                              >
                                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                {editPhotoDataUrl || item.photoUrl || item.localPhotoDataUrl
                                  ? 'Change photograph'
                                  : 'Add photograph'}
                              </button>
                              {editPhotoDataUrl && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditPhotoDataUrl(null);
                                    setEditThumbDataUrl(null);
                                  }}
                                  className="text-xs font-medium text-ink-500 hover:text-ink-900"
                                >
                                  Keep existing
                                </button>
                              )}
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                              <input
                                type="text"
                                value={editAnimalName}
                                maxLength={SCHEMA_LIMITS.sightingAnimalNameMaxLength}
                                onChange={(e) => setEditAnimalName(e.target.value)}
                                aria-label="Edit animal name"
                                className="min-h-[40px] rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink-900"
                              />
                              <input
                                type="text"
                                value={editLocation}
                                maxLength={SCHEMA_LIMITS.sightingLocationMaxLength}
                                onChange={(e) => setEditLocation(e.target.value)}
                                aria-label="Edit general location"
                                className="min-h-[40px] rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink-900"
                              />
                              <input
                                type="date"
                                value={editDate}
                                max={getTodayIsoDate()}
                                onChange={(e) => setEditDate(e.target.value)}
                                aria-label="Edit sighting date"
                                className="min-h-[40px] rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-ink-900"
                              />
                            </div>
                            <textarea
                              rows={2}
                              value={editDescription}
                              maxLength={SCHEMA_LIMITS.sightingDescriptionMaxLength}
                              onChange={(e) => setEditDescription(e.target.value)}
                              aria-label="Edit description"
                              className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink-900"
                            />
                            <label className="inline-flex items-center gap-2 text-xs text-ink-700">
                              <input
                                type="checkbox"
                                checked={editSensitive || lockedSensitive}
                                disabled={lockedSensitive}
                                onChange={(e) => setEditSensitive(e.target.checked)}
                                className="h-4 w-4 accent-amber-700"
                              />
                              Protect exact location (15 km approximate zone)
                            </label>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => void handleSaveEdit(item)}
                                className="min-h-[36px] rounded-lg bg-forest-800 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-forest-900 disabled:opacity-50"
                              >
                                {savingEdit ? 'Saving…' : 'Save changes'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingId(null);
                                  setEditPhotoDataUrl(null);
                                  setEditThumbDataUrl(null);
                                }}
                                className="min-h-[36px] rounded-lg border border-line bg-white px-3.5 py-1.5 text-xs font-medium text-ink-700 hover:bg-forest-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: ADMIN MODERATION */}
      {tab === 'moderation' && isAdmin && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(['pending', 'approved', 'rejected', 'all'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setAdminFilter(status)}
                  className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold capitalize transition-colors ${
                    adminFilter === status
                      ? 'bg-forest-800 text-white'
                      : 'border border-line bg-white text-ink-700 hover:bg-forest-50'
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void loadAdminQueue()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-1.5 text-xs font-semibold text-ink-900 hover:bg-forest-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingAdmin ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh queue
            </button>
          </div>

          {loadingAdmin ? (
            <div className="rounded-2xl border border-line bg-white p-8 text-center text-sm text-ink-500">
              Loading moderation queue…
            </div>
          ) : visibleAdminList.length === 0 ? (
            <div className="rounded-2xl border border-line bg-white px-6 py-12 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                No {adminFilter === 'all' ? '' : adminFilter} sighting reports
              </p>
              <p className="mt-1.5 text-sm text-ink-500">
                New submissions from registered users will appear here for review.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {visibleAdminList.map((item) => {
                const mod = getModerationMeta(item.moderationStatus);
                const busy = modBusyId === item.id;
                const isPhotoBusy = photoBusyId === item.id;
                const locked = item.isSensitive || isSensitiveConservationStatus(item.conservationStatus);
                return (
                  <article
                    key={item.id}
                    className="rounded-2xl border border-line bg-white p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row">
                      <SightingPhoto
                        photoUrl={item.photoUrl}
                        localPhotoDataUrl={item.localPhotoDataUrl}
                        alt={item.animalName}
                        className="h-36 w-full sm:w-48 shrink-0 rounded-xl"
                        emptyLabel={item.hasLocalPhoto ? 'Photo not uploaded' : 'No photo attached'}
                        showRetryOnError
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <h3 className="font-display text-lg font-semibold text-ink-900">
                              {item.animalName}
                            </h3>
                            {item.scientificName && (
                              <p className="text-xs italic text-ink-500">{item.scientificName}</p>
                            )}
                          </div>
                          <span className={`text-xs font-semibold ${mod.textClass}`}>
                            {mod.label}
                          </span>
                        </div>
                        {duplicateAdminIds.has(item.id) && (
                          <div className="flex items-start gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#78350F]">
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>
                              Possible duplicate submission matching another active report from this user. Review and delete the extra copy if unneeded.
                            </span>
                          </div>
                        )}
                        <p className="text-xs text-ink-500">
                          Reporter: {item.reporterName} · Observed {formatIsoDate(item.sightingDate)} ·{' '}
                          {item.generalLocation}
                        </p>
                        <p className="text-xs text-ink-500 tabular-nums">
                          Public center: {item.publicLat.toFixed(2)}, {item.publicLng.toFixed(2)} (±
                          {item.uncertaintyRadiusKm} km) · IUCN{' '}
                          {item.conservationStatus !== 'UNAVAILABLE'
                            ? item.conservationStatus
                            : 'Unavailable'}
                          {item.locationObfuscated ? ' · Obfuscated' : ''}
                        </p>
                        {item.description && (
                          <p className="text-sm leading-relaxed text-ink-700">{item.description}</p>
                        )}
                        {!item.photoUrl && (
                          <div className="space-y-2 pt-1 text-xs text-[#78350F]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span>
                                {item.photoIssue === 'invalid_url'
                                  ? 'This sighting had a temporary or invalid image URL. Use Attach photo to upload a permanent image.'
                                  : item.hasLocalPhoto
                                    ? "Reporter's photograph was saved locally only and has not uploaded to cloud storage."
                                    : 'No shared photograph is linked to this sighting.'}
                              </span>
                              {item.localPhotoDataUrl && (
                                <button
                                  type="button"
                                  disabled={Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                  onClick={() => void handleRetryPhoto(item)}
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-lg bg-[#78350F] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#5C280B] disabled:opacity-50"
                                >
                                  {isPhotoBusy ? (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Upload className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  {isPhotoBusy
                                    ? photoBusyStage === 'saving'
                                      ? 'Saving…'
                                      : 'Uploading…'
                                    : 'Retry upload'}
                                </button>
                              )}
                              {!item.localPhotoDataUrl && (
                                <button
                                  type="button"
                                  disabled={Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                  onClick={() => void handleCheckCloudPhoto(item)}
                                  className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-50"
                                >
                                  {checkingCloudId === item.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                  ) : (
                                    <Search className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  {checkingCloudId === item.id ? 'Checking…' : 'Check cloud'}
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={Boolean(photoBusyId) || Boolean(checkingCloudId)}
                                onClick={() => triggerRepairPhotoPicker(item)}
                                className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-50"
                              >
                                <ImagePlus className="h-3 w-3" aria-hidden="true" />
                                {isPhotoBusy ? 'Uploading…' : 'Attach photo'}
                              </button>
                            </div>
                            {photoErrors[item.id] && (
                              <div
                                role="alert"
                                className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[11px] leading-relaxed text-[#7F1D1D] space-y-1"
                              >
                                <p className="flex items-start gap-1.5">
                                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span>{photoErrors[item.id].message}</span>
                                </p>
                                {photoErrors[item.id].detail && (
                                  <p className="pl-5 font-mono text-[10px] opacity-85 break-all">
                                    {photoErrors[item.id].detail}
                                  </p>
                                )}
                                {photoErrors[item.id].actionUrl && photoErrors[item.id].actionLabel && (
                                  <StorageActionLinks
                                    actionUrl={photoErrors[item.id].actionUrl!}
                                    actionLabel={photoErrors[item.id].actionLabel!}
                                    className="pl-5 pt-0.5 flex flex-wrap items-center gap-3"
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-line pt-4 space-y-3">
                      <label className="inline-flex items-center gap-2 text-xs text-ink-700">
                        <input
                          type="checkbox"
                          checked={locked || Boolean(modProtect[item.id])}
                          disabled={locked}
                          onChange={(e) =>
                            setModProtect((prev) => ({ ...prev, [item.id]: e.target.checked }))
                          }
                          className="h-4 w-4 accent-amber-700"
                        />
                        {locked
                          ? 'Location already protected as a 15 km approximate zone'
                          : 'Upgrade to protected 15 km zone on approval'}
                      </label>

                      <input
                        type="text"
                        maxLength={SCHEMA_LIMITS.sightingModerationNoteMaxLength}
                        value={modNotes[item.id] ?? item.moderationNote ?? ''}
                        onChange={(e) =>
                          setModNotes((prev) => ({ ...prev, [item.id]: e.target.value }))
                        }
                        placeholder="Optional reviewer note (shown to reporter)…"
                        className="min-h-[40px] w-full rounded-xl border border-line bg-forest-50/60 px-3.5 py-2 text-xs text-ink-900 focus:border-forest-700 focus:bg-white focus:outline-none"
                      />

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || item.moderationStatus === 'approved'}
                          onClick={() => void handleModerate(item, 'approved')}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-forest-800 px-4 py-1.5 text-xs font-semibold text-white hover:bg-forest-900 disabled:opacity-45"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busy || item.moderationStatus === 'rejected'}
                          onClick={() => void handleModerate(item, 'rejected')}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#FECACA] bg-white px-4 py-1.5 text-xs font-semibold text-[#991B1B] hover:bg-[#FEF2F2] disabled:opacity-45"
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setDeleteTarget(item)}
                          className="ml-auto inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-line bg-white px-3.5 py-1.5 text-xs font-medium text-ink-700 hover:border-[#FECACA] hover:text-[#991B1B] disabled:opacity-45"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Delete
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete sighting report?"
        description="This permanently removes the sighting report from Firestore and clears any locally stored copy of its photograph."
        confirmLabel="Delete sighting"
        destructive
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};
