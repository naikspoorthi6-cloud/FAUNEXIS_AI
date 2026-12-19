import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  CheckCircle2,
  CloudCheck,
  Eye,
  EyeOff,
  Home,
  ImagePlus,
  MapPin,
  MinusCircle,
  RefreshCw,
  ScanSearch,
  Trash2,
  Upload,
} from 'lucide-react';
import { AnnotatedPhoto } from '../components/AnnotatedPhoto';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConservationCard } from '../components/ConservationCard';
import { fetchConservationInfo } from '../lib/api';
import { formatDetectionDateTime } from '../lib/formatters';
import { prepareImageFile } from '../lib/imageUtils';
import {
  attachDetectionPhoto,
  findAndLinkDetectionCloudPhoto,
  retryDetectionPhotoUpload,
} from '../lib/recordsService';
import { SCHEMA_LIMITS } from '../lib/schemaLimits';
import type {
  AnalysisMeta,
  ConservationInfo,
  DetectionRecord,
  IdentifiedAnimal,
  SightingDraft,
  UserPreferences,
} from '../types/faunexis';

interface ResultsScreenProps {
  record: DetectionRecord;
  isPersisted: boolean;
  user?: User | null;
  imageQualityNotes?: string | null;
  analysisMeta?: AnalysisMeta | null;
  preferences: UserPreferences;
  saving: boolean;
  onBack: () => void;
  onGoHome: () => void;
  onRetryCloud?: () => void;
  onAnalyzeAnother: () => void;
  onOpenConservation: () => void;
  onReportSighting: (draft: SightingDraft) => void;
  onToggleSave: (record: DetectionRecord, userNotes: string) => Promise<void>;
  onSaveNotes: (
    record: DetectionRecord,
    userNotes: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onDelete: (record: DetectionRecord) => Promise<void>;
  onRecordUpdated?: (updated: DetectionRecord) => void;
  detailsLoading?: boolean;
  detailsError?: string | null;
  onRetryDetails?: () => void;
}

const ColorDot: React.FC<{ hex: string; label: string }> = ({ hex, label }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 18 18"
    className="shrink-0"
    aria-label={`${label} color swatch`}
  >
    <circle cx="9" cy="9" r="7.5" fill={hex} stroke="#CBD5CE" strokeWidth="1" />
  </svg>
);

const ConfidenceMeter: React.FC<{ value: number; uncertain: boolean }> = ({
  value,
  uncertain,
}) => {
  const clamped = Math.max(0, Math.min(100, value));
  const barColor = uncertain ? '#B45309' : clamped >= 70 ? '#14452F' : '#247850';
  return (
    <svg
      viewBox="0 0 100 6"
      preserveAspectRatio="none"
      className="h-2 w-full rounded-full overflow-hidden"
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`Confidence ${clamped} percent`}
    >
      <rect x="0" y="0" width="100" height="6" rx="3" fill="#E7EFEA" />
      <rect x="0" y="0" width={clamped} height="6" rx="3" fill={barColor} />
    </svg>
  );
};

export const ResultsScreen: React.FC<ResultsScreenProps> = ({
  record,
  isPersisted,
  user,
  imageQualityNotes,
  analysisMeta,
  preferences,
  saving,
  onBack,
  onGoHome,
  onRetryCloud,
  onAnalyzeAnother,
  onOpenConservation,
  onReportSighting,
  onToggleSave,
  onSaveNotes,
  onDelete,
  onRecordUpdated,
  detailsLoading = false,
  detailsError = null,
  onRetryDetails,
}) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showBoxes, setShowBoxes] = useState(preferences.showBoundingBoxes);
  const [notesDraft, setNotesDraft] = useState(record.userNotes);
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSavedNotice, setNotesSavedNotice] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const savingNotesRef = useRef(false);
  const notesTimerRef = useRef<number | null>(null);
  const notesDirtyRef = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [conservationInfo, setConservationInfo] = useState<ConservationInfo | null>(null);
  const [conservationLoading, setConservationLoading] = useState(false);
  const [conservationError, setConservationError] = useState<string | null>(null);
  const [conservationRetryTick, setConservationRetryTick] = useState(0);
  const [retryCooldownSec, setRetryCooldownSec] = useState(0);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoProgress, setPhotoProgress] = useState<number | null>(null);
  const [photoActionError, setPhotoActionError] = useState<string | null>(null);
  const [photoActionNotice, setPhotoActionNotice] = useState<string | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const retryAt = analysisMeta?.retryAtMs;
    if (!retryAt || retryAt <= Date.now()) {
      setRetryCooldownSec(0);
      return;
    }
    const tick = () => setRetryCooldownSec(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [analysisMeta?.retryAtMs]);

  useEffect(() => {
    return () => {
      if (notesTimerRef.current !== null) {
        window.clearTimeout(notesTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setSelectedIndex(0);
    setNotesDraft(record.userNotes);
    notesDirtyRef.current = false;
    setNotesSavedNotice(false);
    setNotesError(null);
    setPhotoActionError(null);
    setPhotoActionNotice(null);
    setPhotoProgress(null);
  }, [record.id]);

  useEffect(() => {
    // Only pull updated server notes when the user doesn't have unsaved local edits
    if (!notesDirtyRef.current) {
      setNotesDraft(record.userNotes);
    }
  }, [record.userNotes]);

  const activeAnimal: IdentifiedAnimal | null =
    record.animals.length > 0 ? record.animals[selectedIndex] ?? record.animals[0] : null;

  const activeSci = activeAnimal?.scientificName ?? '';
  const activeCommon = activeAnimal?.commonName ?? '';
  const activeIdentStatus = activeAnimal?.identificationStatus ?? 'uncertain';

  useEffect(() => {
    if (!activeCommon || activeIdentStatus !== 'identified') {
      setConservationInfo(null);
      setConservationLoading(false);
      setConservationError(null);
      return;
    }
    const controller = new AbortController();
    setConservationLoading(true);
    setConservationError(null);
    void fetchConservationInfo(
      { scientificName: activeSci || null, commonName: activeCommon },
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted) {
          setConservationInfo(data);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setConservationError(
          err instanceof Error ? err.message : 'Could not verify conservation status right now.',
        );
        setConservationInfo(null);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setConservationLoading(false);
        }
      });

    return () => controller.abort();
  }, [activeSci, activeCommon, activeIdentStatus, conservationRetryTick]);

  const isPositive =
    record.status === 'identified' || record.status === 'multiple_identified';
  const isUncertain = record.status === 'uncertain';
  const isLocalFallback =
    analysisMeta?.engine === 'local-fallback' ||
    record.animals.some((a) => a.id.startsWith('local_animal_'));
  const activeCandidates = activeAnimal
    ? analysisMeta?.candidatesByAnimalId?.[activeAnimal.id] ?? []
    : [];

  const statusMeta = isPositive
    ? isLocalFallback
      ? {
          icon: AlertTriangle,
          tone: 'text-[#92400E] bg-[#FFFBEB] border-[#FDE68A]',
          headline:
            record.animalCount > 1
              ? `${record.animalCount} On-Device Predictions (Unconfirmed)`
              : 'On-Device Wildlife Prediction (Unconfirmed)',
        }
      : {
          icon: CheckCircle2,
          tone: 'text-[#166534] bg-[#ECFDF3] border-[#BBF7D0]',
          headline:
            record.animalCount > 1
              ? `${record.animalCount} Animals Detected`
              : 'Animal Detected',
        }
    : isUncertain
      ? {
          icon: AlertTriangle,
          tone: 'text-[#92400E] bg-[#FFFBEB] border-[#FDE68A]',
          headline: 'Animal Detected, but Identification Uncertain.',
        }
      : record.status === 'poor_quality'
        ? {
            icon: AlertTriangle,
            tone: 'text-ink-700 bg-white border-line',
            headline: 'Image Quality Insufficient',
          }
        : {
            icon: MinusCircle,
            tone: 'text-ink-700 bg-white border-line',
            headline: 'No Animal Found in This Image.',
          };

  const StatusIcon = statusMeta.icon;
  const notesDirty = notesDraft.trim() !== record.userNotes.trim();
  notesDirtyRef.current = notesDirty;

  const handleSaveNotesClick = async () => {
    if (savingNotesRef.current || (!notesDirty && isPersisted)) return;
    savingNotesRef.current = true;
    setSavingNotes(true);
    setNotesError(null);
    setNotesSavedNotice(false);
    if (notesTimerRef.current !== null) {
      window.clearTimeout(notesTimerRef.current);
      notesTimerRef.current = null;
    }
    try {
      const outcome = await onSaveNotes(record, notesDraft);
      if (outcome.ok) {
        notesDirtyRef.current = false;
        setNotesSavedNotice(true);
        notesTimerRef.current = window.setTimeout(() => {
          setNotesSavedNotice(false);
          notesTimerRef.current = null;
        }, 3000);
      } else {
        setNotesError(
          outcome.error || 'Could not save your note. Your text is still here — please try again.',
        );
      }
    } catch (err) {
      setNotesError(
        err instanceof Error
          ? err.message
          : 'Could not save your note. Your text is still here — please try again.',
      );
    } finally {
      savingNotesRef.current = false;
      setSavingNotes(false);
    }
  };

  const handleConfirmDelete = async () => {
    setDeleting(true);
    try {
      await onDelete(record);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const canManageCloudPhoto = Boolean(
    isPersisted &&
      record.storageScope === 'cloud' &&
      user &&
      user.emailVerified &&
      user.uid === record.ownerId,
  );
  const localPhotoSrc = record.imageDataUrl || record.thumbnailDataUrl || null;
  const hasAnyPhotoSrc = Boolean(record.photoUrl || localPhotoSrc);

  const handleRetryPhotoUpload = async () => {
    if (!user || !canManageCloudPhoto) return;
    setPhotoBusy(true);
    setPhotoActionError(null);
    setPhotoActionNotice(null);
    setPhotoProgress(5);
    try {
      const result = await retryDetectionPhotoUpload(user, record, {
        onProgress: (p) => setPhotoProgress(p),
      });
      if (result.error) {
        setPhotoActionError(result.error.message);
      } else {
        onRecordUpdated?.(result.record);
        setPhotoActionNotice('Photograph uploaded to cloud storage.');
      }
    } catch (err) {
      setPhotoActionError(err instanceof Error ? err.message : 'Photo upload failed.');
    } finally {
      setPhotoBusy(false);
      setPhotoProgress(null);
    }
  };

  const handleCheckCloudPhoto = async () => {
    if (!user || !canManageCloudPhoto) return;
    setPhotoBusy(true);
    setPhotoActionError(null);
    setPhotoActionNotice(null);
    try {
      const res = await findAndLinkDetectionCloudPhoto(user, record);
      if (res.found && res.url && res.fileId) {
        onRecordUpdated?.({
          ...record,
          photoUrl: res.url,
          photoFileId: res.fileId,
          updatedAtMs: Date.now(),
        });
        setPhotoActionNotice('Found and linked cloud photograph.');
      } else if (res.error) {
        setPhotoActionError(res.error);
      } else {
        setPhotoActionNotice('No cloud copy found yet. Use Attach photo to upload it from your device.');
      }
    } catch (err) {
      setPhotoActionError(err instanceof Error ? err.message : 'Could not check cloud storage.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const handleAttachPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user || !canManageCloudPhoto) return;
    setPhotoBusy(true);
    setPhotoActionError(null);
    setPhotoActionNotice(null);
    setPhotoProgress(5);
    try {
      const prepared = await prepareImageFile(file);
      const result = await attachDetectionPhoto({
        user,
        record,
        imageDataUrl: prepared.dataUrl,
        thumbnailDataUrl: prepared.thumbnailDataUrl,
        savePhotoLocally: preferences.savePhotosLocally,
        onProgress: (p) => setPhotoProgress(p),
      });
      if (result.error) {
        setPhotoActionError(result.error.message);
      } else {
        onRecordUpdated?.(result.record);
        setPhotoActionNotice('Photograph synced to cloud storage.');
      }
    } catch (err) {
      setPhotoActionError(err instanceof Error ? err.message : 'Could not attach photograph.');
    } finally {
      setPhotoBusy(false);
      setPhotoProgress(null);
    }
  };

  return (
    <div className="space-y-7">
      {/* Top Action Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm font-medium text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Back
        </button>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeAnimal && (
            <button
              type="button"
              onClick={() =>
                onReportSighting({
                  animalName: activeAnimal.commonName.replace(/^Possible\s+/i, ''),
                  scientificName: activeAnimal.scientificName,
                  conservationStatus: conservationInfo?.statusCode ?? 'UNAVAILABLE',
                  isSensitive: Boolean(conservationInfo?.isSensitive),
                  imageDataUrl: record.imageDataUrl,
                  thumbnailDataUrl: record.thumbnailDataUrl,
                  description: notesDraft.trim() || undefined,
                })
              }
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-sm font-semibold text-forest-800 hover:bg-forest-50 whitespace-nowrap transition-colors"
            >
              <MapPin className="h-4 w-4" aria-hidden="true" />
              Report sighting
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void onToggleSave(record, notesDraft)}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold whitespace-nowrap transition-colors disabled:opacity-50 ${
              record.isSaved
                ? 'bg-forest-800 text-white hover:bg-forest-900'
                : 'border border-line bg-white text-ink-900 hover:bg-forest-50'
            }`}
          >
            <Bookmark className={`h-4 w-4 ${record.isSaved ? 'fill-current' : ''}`} aria-hidden="true" />
            {record.isSaved ? 'Saved' : isPersisted ? 'Save entry' : 'Save result'}
          </button>

          {isPersisted && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete detection entry"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-line bg-white text-ink-700 hover:border-[#FECACA] hover:text-[#991B1B] transition-colors"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Outcome Banner */}
      <div className={`flex items-start gap-3.5 rounded-2xl border px-5 py-4 ${statusMeta.tone}`}>
        <StatusIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-sm font-semibold sm:text-base">{statusMeta.headline}</p>
          {record.summaryMessage && record.summaryMessage !== statusMeta.headline && (
            <p className="mt-1 text-sm opacity-90">{record.summaryMessage}</p>
          )}
          {imageQualityNotes && (
            <p className="mt-1 text-xs opacity-80">{imageQualityNotes}</p>
          )}
          <p className="mt-1.5 text-xs opacity-75 tabular-nums">
            {record.source === 'camera' ? 'Live camera capture' : 'Uploaded photograph'} ·{' '}
            {formatDetectionDateTime(record.createdAtMs)}
            {isLocalFallback
              ? ' · On-device wildlife estimate'
              : analysisMeta?.cached
                ? ' · Cached Cloud AI result'
                : ' · Cloud AI prediction'}
            {isPersisted ? ` · ${record.storageScope === 'cloud' ? 'Synced to cloud' : 'Saved on device'}` : ' · Not yet saved'}
          </p>
        </div>
      </div>

      {/* Transparent On-Device Fallback Notice */}
      {isLocalFallback && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs leading-relaxed text-[#78350F]"
        >
          <p className="min-w-0 flex-1">
            <strong className="font-semibold">
              {analysisMeta?.model ? `${analysisMeta.model} (on-device):` : 'On-device wildlife model used:'}
            </strong>{' '}
            {analysisMeta?.fallbackReason || 'Cloud AI was temporarily unavailable.'}{' '}
            On-device predictions are unconfirmed estimates — retry with Cloud AI for confirmation and full habitat, diet, and marking details.
          </p>
          {onRetryCloud && (
            <button
              type="button"
              disabled={retryCooldownSec > 0}
              onClick={onRetryCloud}
              className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-55 tabular-nums whitespace-nowrap transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {retryCooldownSec > 0 ? `Retry Cloud AI in ${retryCooldownSec}s` : 'Retry with Cloud AI'}
            </button>
          )}
        </div>
      )}

      {/* Main Split: Photo + Multi-Animal Selector | Selected Animal Information */}
      <div className="grid grid-cols-1 gap-7 lg:grid-cols-12 items-start">
        <div className="space-y-4 lg:col-span-5 lg:sticky lg:top-24">
          <AnnotatedPhoto
            photoUrl={record.photoUrl}
            localPhotoDataUrl={localPhotoSrc}
            alt={activeAnimal ? `${activeAnimal.commonName} photograph` : 'Analyzed photograph'}
            animals={record.animals}
            selectedIndex={selectedIndex}
            onSelectAnimal={setSelectedIndex}
            showBoxes={showBoxes}
            showConfidence={preferences.showConfidence}
          />

          {record.photoUrl && (
            <p className="flex items-center gap-1.5 text-xs text-forest-800">
              <CloudCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Synced to cloud storage
            </p>
          )}

          {canManageCloudPhoto && !record.photoUrl && (
            <div className="rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-xs text-[#78350F]">
              <p className="leading-relaxed font-medium">
                {localPhotoSrc
                  ? 'Saved on this device only — not yet uploaded to cloud storage.'
                  : 'No cloud photo is attached to this record yet. Upload the photo to view it across all your devices.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {localPhotoSrc ? (
                  <button
                    type="button"
                    disabled={photoBusy}
                    onClick={() => void handleRetryPhotoUpload()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-forest-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-forest-900 disabled:opacity-55 whitespace-nowrap transition-colors"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    {photoBusy && photoProgress !== null
                      ? `Uploading ${photoProgress}%`
                      : photoBusy
                        ? 'Uploading…'
                        : 'Retry upload'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={photoBusy}
                    onClick={() => void handleCheckCloudPhoto()}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-55 whitespace-nowrap transition-colors"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${photoBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Check cloud
                  </button>
                )}
                <button
                  type="button"
                  disabled={photoBusy}
                  onClick={() => attachInputRef.current?.click()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-55 whitespace-nowrap transition-colors"
                >
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  Attach photo
                </button>
                <input
                  ref={attachInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleAttachPhotoFile(e)}
                />
              </div>
              {photoActionError && (
                <p className="mt-2.5 text-xs font-medium text-[#991B1B]">{photoActionError}</p>
              )}
              {photoActionNotice && !photoActionError && (
                <p className="mt-2.5 text-xs font-medium text-[#166534]">{photoActionNotice}</p>
              )}
            </div>
          )}

          {record.animals.length > 0 && hasAnyPhotoSrc && (
            <div className="flex items-center justify-between gap-2 text-xs text-ink-500">
              <span>
                {record.animals.length > 1
                  ? 'Tap any bounding box or tab to inspect each animal.'
                  : 'Bounding box shows the localized animal.'}
              </span>
              <button
                type="button"
                onClick={() => setShowBoxes((prev) => !prev)}
                className="inline-flex min-h-[36px] items-center gap-1.5 font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap shrink-0"
              >
                {showBoxes ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showBoxes ? 'Hide boxes' : 'Show boxes'}
              </button>
            </div>
          )}

          {/* Multiple Animal Tabs */}
          {record.animals.length > 1 && (
            <div className="rounded-2xl border border-line bg-white p-3">
              <p className="px-2 pb-2 text-xs font-semibold text-ink-500">
                Detected animals ({record.animals.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {record.animals.map((animal, idx) => {
                  const selected = idx === selectedIndex;
                  return (
                    <button
                      key={animal.id}
                      type="button"
                      onClick={() => setSelectedIndex(idx)}
                      className={`min-h-[40px] rounded-xl px-3 py-1.5 text-left text-xs font-medium tabular-nums transition-colors ${
                        selected
                          ? 'bg-forest-800 text-white'
                          : 'bg-forest-50 text-ink-900 hover:bg-forest-100'
                      }`}
                    >
                      {idx + 1}. {animal.commonName}
                      {preferences.showConfidence ? ` · ${animal.confidence}%` : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Personal Field Notes */}
          <div className="rounded-2xl border border-line bg-white p-5">
            <label htmlFor="field-notes" className="block text-sm font-semibold text-ink-900">
              Field notes
            </label>
            <textarea
              id="field-notes"
              rows={3}
              maxLength={SCHEMA_LIMITS.userNotesMaxLength}
              value={notesDraft}
              onChange={(e) => {
                setNotesDraft(e.target.value);
                if (notesSavedNotice) setNotesSavedNotice(false);
                if (notesError) setNotesError(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !savingNotes) {
                  e.preventDefault();
                  void handleSaveNotesClick();
                }
              }}
              placeholder="Add location, behavior, or sighting notes…"
              className="mt-2.5 w-full resize-y rounded-xl border border-line bg-forest-50/60 px-3.5 py-2.5 text-sm text-ink-900 placeholder:text-ink-400 focus:border-forest-700 focus:bg-white focus:outline-none"
            />
            {notesError && (
              <p
                role="alert"
                className="mt-2 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs leading-relaxed text-[#991B1B]"
              >
                {notesError}
              </p>
            )}
            <div className="mt-2.5 flex items-center justify-between gap-3">
              <span
                role="status"
                aria-live="polite"
                className={`inline-flex items-center gap-1.5 text-xs tabular-nums ${
                  notesSavedNotice ? 'font-medium text-forest-800' : 'text-ink-500'
                }`}
              >
                {notesSavedNotice ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Saved
                  </>
                ) : savingNotes ? (
                  'Saving to your account…'
                ) : (
                  `${notesDraft.length} / ${SCHEMA_LIMITS.userNotesMaxLength}`
                )}
              </span>
              <button
                type="button"
                disabled={savingNotes || (!notesDirty && isPersisted)}
                onClick={() => void handleSaveNotesClick()}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-forest-800 px-4 py-1.5 text-xs font-semibold text-white hover:bg-forest-900 disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                {savingNotes && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                {savingNotes ? 'Saving…' : notesError ? 'Retry save' : 'Save note'}
              </button>
            </div>
          </div>
        </div>

        {/* Right Column: Detailed Animal Information Page */}
        <div className="space-y-6 lg:col-span-7">
          {!activeAnimal ? (
            <div className="rounded-2xl border border-line bg-white p-7">
              <h1 className="font-display text-2xl font-semibold text-ink-900 sm:text-3xl">
                {record.status === 'poor_quality'
                  ? 'Could not inspect this photograph'
                  : 'No Animal Found in This Image.'}
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-ink-700">
                {record.status === 'poor_quality'
                  ? 'The photograph appears too blurry, dark, or overexposed to verify whether an animal is present. Try capturing a sharper, better-lit photo.'
                  : 'Humans, vehicles, plants, furniture, toys, artwork, and empty landscapes are intentionally excluded so FAUNEXIS AI does not fabricate animal identifications.'}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={onAnalyzeAnother}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 whitespace-nowrap transition-colors"
                >
                  <ScanSearch className="h-4 w-4" aria-hidden="true" />
                  Try another photo
                </button>
                <button
                  type="button"
                  onClick={onGoHome}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
                >
                  <Home className="h-4 w-4" aria-hidden="true" />
                  Return home
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* A. Identification & Taxonomy */}
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
                <p className="text-xs font-medium text-ink-500">
                  {activeAnimal.biologicalCategory}
                  {record.animals.length > 1
                    ? ` · Animal ${selectedIndex + 1} of ${record.animals.length}`
                    : ''}
                  {activeAnimal.identificationStatus === 'uncertain'
                    ? ' · Uncertain AI estimate'
                    : isLocalFallback
                      ? ' · On-device AI estimate (not confirmed)'
                      : ' · Cloud AI prediction (unverified)'}
                </p>
                <h1 className="mt-1.5 font-display text-3xl font-semibold tracking-tight text-ink-900 text-balance sm:text-4xl">
                  {activeAnimal.commonName}
                </h1>
                {activeAnimal.scientificName && (
                  <p className="mt-1 font-display text-lg italic text-ink-500">
                    {activeAnimal.scientificName}
                  </p>
                )}

                <dl className="mt-6 grid grid-cols-1 gap-x-6 gap-y-4 border-t border-line pt-5 sm:grid-cols-3">
                  <div>
                    <dt className="text-xs text-ink-500">Biological category</dt>
                    <dd className="mt-1 text-sm font-semibold text-ink-900">
                      {activeAnimal.biologicalCategory}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Species</dt>
                    <dd className="mt-1 text-sm font-semibold text-ink-900">
                      {activeAnimal.species || 'Not reliably determinable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-ink-500">Breed or subspecies</dt>
                    <dd className="mt-1 text-sm font-semibold text-ink-900">
                      {activeAnimal.breedOrSubspecies || 'Not determinable'}
                    </dd>
                  </div>
                </dl>

                {/* Confidence Block */}
                <div className="mt-6 border-t border-line pt-5">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-ink-900">
                      {isLocalFallback ? 'On-device confidence estimate' : 'AI confidence estimate'}
                    </span>
                    <span className="font-mono text-lg font-medium text-ink-900 tabular-nums">
                      {activeAnimal.confidence}%
                    </span>
                  </div>
                  <div className="mt-2">
                    <ConfidenceMeter
                      value={activeAnimal.confidence}
                      uncertain={activeAnimal.identificationStatus === 'uncertain' || isLocalFallback}
                    />
                  </div>
                  <p className="mt-2.5 text-xs leading-relaxed text-ink-700">
                    {activeAnimal.confidenceNote}
                  </p>
                  <p className="mt-1 text-xs text-ink-500">
                    AI predictions are estimates based on visible cues — not confirmed or expert-verified identifications.
                  </p>
                </div>

                {/* Top 3 Possible Species Candidates (shown for on-device predictions) */}
                {activeCandidates.length > 0 && (
                  <div
                    className={`mt-5 rounded-xl border p-4 ${
                      activeAnimal.identificationStatus === 'uncertain'
                        ? 'border-[#FDE68A] bg-[#FFFBEB]/70'
                        : 'border-line bg-forest-50/50'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold text-ink-900">
                        {activeAnimal.identificationStatus === 'uncertain'
                          ? `Top ${activeCandidates.length} possible species`
                          : `Closest on-device matches (top ${activeCandidates.length})`}
                      </h2>
                      {activeAnimal.identificationStatus === 'uncertain' && onRetryCloud && (
                        <button
                          type="button"
                          disabled={retryCooldownSec > 0}
                          onClick={onRetryCloud}
                          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-white px-2.5 py-1 text-xs font-semibold text-[#78350F] hover:bg-[#FEF3C7] disabled:opacity-55 tabular-nums whitespace-nowrap transition-colors"
                        >
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                          {retryCooldownSec > 0 ? `Retry in ${retryCooldownSec}s` : 'Confirm with Cloud AI'}
                        </button>
                      )}
                    </div>
                    <ol className="mt-3 space-y-2.5">
                      {activeCandidates.slice(0, 3).map((cand, idx) => (
                        <li key={`${cand.scientificName}_${idx}`} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-3 text-xs">
                            <div className="min-w-0 truncate">
                              <span className="font-mono font-medium text-ink-500 mr-1.5">
                                {idx + 1}.
                              </span>
                              <span className="font-semibold text-ink-900">{cand.commonName}</span>
                              {cand.scientificName && (
                                <span className="ml-1.5 italic text-ink-500">
                                  {cand.scientificName}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 font-mono font-medium text-ink-900 tabular-nums">
                              {cand.confidencePct}%
                            </span>
                          </div>
                          <ConfidenceMeter
                            value={cand.confidencePct}
                            uncertain={idx > 0 || activeAnimal.identificationStatus === 'uncertain'}
                          />
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </section>

              {/* B. Visible Physical Characteristics */}
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
                <h2 className="font-display text-xl font-semibold text-ink-900">
                  Visible physical characteristics
                </h2>
                <p className="mt-1 text-xs text-ink-500">
                  Based strictly on features visible in this photograph.
                </p>

                <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
                  <div>
                    <h3 className="text-xs font-medium text-ink-500">Primary color</h3>
                    <div className="mt-2 flex items-center gap-2.5">
                      <ColorDot
                        hex={activeAnimal.physicalCharacteristics.primaryColorHex}
                        label={activeAnimal.physicalCharacteristics.primaryColor}
                      />
                      <span className="text-sm font-semibold text-ink-900">
                        {activeAnimal.physicalCharacteristics.primaryColor}
                      </span>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-xs font-medium text-ink-500">Secondary colors</h3>
                    {activeAnimal.physicalCharacteristics.secondaryColors.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                        {activeAnimal.physicalCharacteristics.secondaryColors.map((c, idx) => (
                          <div key={`${c.name}_${idx}`} className="flex items-center gap-2">
                            <ColorDot hex={c.hex} label={c.name} />
                            <span className="text-sm text-ink-900">{c.name}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-2 text-sm text-ink-500">None prominent</p>
                    )}
                  </div>
                </div>

                <dl className="mt-5 space-y-4 border-t border-line pt-5">
                  <div>
                    <dt className="text-xs font-medium text-ink-500">Patterns and markings</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                      {activeAnimal.physicalCharacteristics.patternsAndMarkings}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-ink-500">Approximate appearance</dt>
                    <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                      {activeAnimal.physicalCharacteristics.approximateAppearance}
                    </dd>
                  </div>
                </dl>
              </section>

              {/* C. Habitat & Ecology */}
              <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-xl font-semibold text-ink-900">
                    Habitat and biology
                  </h2>
                  {detailsLoading && (
                    <span className="text-xs font-medium text-ink-500">Loading details…</span>
                  )}
                </div>
                {detailsError && !detailsLoading && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#78350F]">
                    <span>{detailsError}</span>
                    {onRetryDetails && (
                      <button
                        type="button"
                        onClick={onRetryDetails}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-[#FDE68A] bg-white px-3 py-1 font-semibold text-[#78350F] hover:bg-[#FEF3C7] transition-colors"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Retry details
                      </button>
                    )}
                  </div>
                )}
                {detailsLoading && activeAnimal.identificationStatus === 'identified' ? (
                  <div className="mt-5 space-y-4 animate-pulse" aria-busy="true" aria-label="Loading habitat and biology details">
                    <div>
                      <div className="h-3 w-24 rounded bg-forest-100" />
                      <div className="mt-2 h-4 w-full rounded bg-forest-50" />
                      <div className="mt-1.5 h-4 w-3/4 rounded bg-forest-50" />
                    </div>
                    <div className="border-t border-line pt-4">
                      <div className="h-3 w-36 rounded bg-forest-100" />
                      <div className="mt-2 h-4 w-5/6 rounded bg-forest-50" />
                    </div>
                    <div className="border-t border-line pt-4">
                      <div className="h-3 w-16 rounded bg-forest-100" />
                      <div className="mt-2 h-4 w-2/3 rounded bg-forest-50" />
                    </div>
                  </div>
                ) : (
                  <dl className="mt-5 divide-y divide-line">
                    <div className="pb-4">
                      <dt className="text-xs font-medium text-ink-500">Natural habitat</dt>
                      <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                        {activeAnimal.additionalInfo.naturalHabitat}
                      </dd>
                    </div>
                    <div className="py-4">
                      <dt className="text-xs font-medium text-ink-500">Geographic distribution</dt>
                      <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                        {activeAnimal.additionalInfo.geographicDistribution}
                      </dd>
                    </div>
                    <div className="py-4">
                      <dt className="text-xs font-medium text-ink-500">Diet</dt>
                      <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                        {activeAnimal.additionalInfo.diet}
                      </dd>
                    </div>
                    {activeAnimal.additionalInfo.behaviour && (
                      <div className="py-4">
                        <dt className="text-xs font-medium text-ink-500">Behaviour</dt>
                        <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                          {activeAnimal.additionalInfo.behaviour}
                        </dd>
                      </div>
                    )}
                    <div className="pt-4">
                      <dt className="text-xs font-medium text-ink-500">General characteristics</dt>
                      <dd className="mt-1 text-sm leading-relaxed text-ink-900">
                        {activeAnimal.additionalInfo.generalCharacteristics}
                      </dd>
                    </div>
                  </dl>
                )}
              </section>

              {/* C2. Verified Conservation Status & Protection */}
              <ConservationCard
                info={conservationInfo}
                loading={conservationLoading}
                error={conservationError}
                generalThreats={activeAnimal.additionalInfo.generalThreats}
                protectionNotes={activeAnimal.additionalInfo.protectionNotes}
                uncertainIdentification={activeAnimal.identificationStatus === 'uncertain'}
                onRetry={() => setConservationRetryTick((t) => t + 1)}
                onOpenGuide={onOpenConservation}
              />

              {/* D. Interesting Facts */}
              {(activeAnimal.additionalInfo.interestingFacts.length > 0 ||
                (detailsLoading && activeAnimal.identificationStatus === 'identified')) && (
                <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
                  <h2 className="font-display text-xl font-semibold text-ink-900">
                    Interesting facts
                  </h2>
                  {detailsLoading && activeAnimal.additionalInfo.interestingFacts.length === 0 ? (
                    <div className="mt-4 space-y-3 animate-pulse" aria-busy="true" aria-label="Loading interesting facts">
                      <div className="h-4 w-full rounded bg-forest-50" />
                      <div className="h-4 w-11/12 rounded bg-forest-50" />
                      <div className="h-4 w-4/5 rounded bg-forest-50" />
                    </div>
                  ) : (
                    <ol className="mt-4 divide-y divide-line">
                      {activeAnimal.additionalInfo.interestingFacts.map((fact, idx) => (
                        <li key={idx} className="flex gap-4 py-3.5 first:pt-0 last:pb-0">
                          <span className="font-mono text-xs font-medium text-forest-800 tabular-nums pt-0.5 shrink-0">
                            {String(idx + 1).padStart(2, '0')}.
                          </span>
                          <p className="text-sm leading-relaxed text-ink-900">{fact}</p>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              )}

              {/* Footer Actions */}
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  type="button"
                  onClick={onAnalyzeAnother}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 whitespace-nowrap transition-colors"
                >
                  <ScanSearch className="h-4 w-4" aria-hidden="true" />
                  Analyze another photo
                </button>
                <button
                  type="button"
                  onClick={onGoHome}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 whitespace-nowrap transition-colors"
                >
                  <Home className="h-4 w-4" aria-hidden="true" />
                  Return home
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this entry?"
        description="This removes the identification record and any locally stored photograph for this scan."
        confirmLabel="Delete entry"
        destructive
        busy={deleting}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};
