import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ImageOff,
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
  X,
  XCircle,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { LocationPickerMap, SightingsMap } from '../components/SightingsMap';
import { fetchConservationInfo, searchGeneralLocation } from '../lib/api';
import { formatFirestoreUserError } from '../lib/firebase';
import {
  formatIsoDate,
  getConservationTone,
  getModerationMeta,
} from '../lib/formatters';
import { prepareImageFile } from '../lib/imageUtils';
import {
  CONSERVATION_STATUS_META,
  getTodayIsoDate,
  isSafeImageDisplayUrl,
  isSensitiveConservationStatus,
  SCHEMA_LIMITS,
} from '../lib/schemaLimits';
import {
  createSightingReport,
  deleteSightingReport,
  listAllSightingsForAdmin,
  listApprovedSightings,
  moderateSighting,
  updatePendingSighting,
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
  onMySightingsChange: (next: SightingReport[]) => void;
}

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
}) => {
  const [tab, setTab] = useState<SightingsTab>(initialTab);
  const [approved, setApproved] = useState<SightingReport[]>([]);
  const [loadingApproved, setLoadingApproved] = useState(true);
  const [adminList, setAdminList] = useState<SightingReport[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(false);
  const [adminFilter, setAdminFilter] = useState<'all' | SightingModerationStatus>('pending');
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(
    null,
  );
  const [brokenPhotos, setBrokenPhotos] = useState<Record<string, boolean>>({});

  // Report form state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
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

  // Edit pending sighting state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAnimalName, setEditAnimalName] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSensitive, setEditSensitive] = useState(false);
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
    setLoadingApproved(true);
    try {
      const list = await listApprovedSightings();
      setApproved(list);
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setLoadingApproved(false);
    }
  };

  const loadAdminQueue = async () => {
    if (!isAdmin) return;
    setLoadingAdmin(true);
    try {
      const list = await listAllSightingsForAdmin();
      setAdminList(list);
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setLoadingAdmin(false);
    }
  };

  useEffect(() => {
    void loadApproved();
  }, []);

  useEffect(() => {
    if (isAdmin && tab === 'moderation') {
      void loadAdminQueue();
    }
  }, [isAdmin, tab]);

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
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !user.emailVerified) return;
    if (pickedLat === null || pickedLng === null) {
      setBanner({
        tone: 'error',
        text: 'Select an approximate location on the map (or use location lookup / device location) before submitting.',
      });
      return;
    }
    setSubmitting(true);
    setBanner(null);
    try {
      const { report, photoUploadedToCloud } = await createSightingReport({
        user,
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
      });
      onMySightingsChange([report, ...mySightings]);
      resetReportForm();
      setTab('mine');
      const photoNote =
        photoDataUrl && !photoUploadedToCloud
          ? ' Your photograph was saved on this device, but could not upload to Firebase Storage (enable Storage rules in Firebase Console to share photos with other users).'
          : '';
      const privacyNote = report.locationObfuscated
        ? ' Exact coordinates were hidden behind an approximate 15 km protected region.'
        : '';
      setBanner({
        tone: 'success',
        text: `Sighting submitted and marked Pending review.${privacyNote}${photoNote}`,
      });
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (item: SightingReport) => {
    setEditingId(item.id);
    setEditAnimalName(item.animalName);
    setEditLocation(item.generalLocation);
    setEditDate(item.sightingDate);
    setEditDescription(item.description);
    setEditSensitive(item.isSensitive);
  };

  const handleSaveEdit = async (item: SightingReport) => {
    setSavingEdit(true);
    setBanner(null);
    try {
      const updated = await updatePendingSighting(item, {
        animalName: editAnimalName,
        scientificName: item.scientificName,
        sightingDate: editDate,
        generalLocation: editLocation,
        description: editDescription,
        isSensitive: editSensitive,
      });
      onMySightingsChange(mySightings.map((s) => (s.id === updated.id ? updated : s)));
      setEditingId(null);
      setBanner({ tone: 'success', text: 'Pending sighting updated.' });
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleModerate = async (item: SightingReport, decision: SightingModerationStatus) => {
    if (!user || !isAdmin) return;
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
      onMySightingsChange(mySightings.map((s) => (s.id === updated.id ? updated : s)));
      await loadApproved();
      setBanner({
        tone: 'success',
        text: `Sighting marked as ${decision}.`,
      });
    } catch (err) {
      setBanner({ tone: 'error', text: formatFirestoreUserError(err) });
    } finally {
      setModBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setBanner(null);
    try {
      await deleteSightingReport(deleteTarget);
      onMySightingsChange(mySightings.filter((s) => s.id !== deleteTarget.id));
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

  const resolvePhoto = (item: SightingReport): string | null => {
    if (brokenPhotos[item.id]) return null;
    if (item.photoUrl && isSafeImageDisplayUrl(item.photoUrl)) return item.photoUrl;
    if (item.localPhotoDataUrl && isSafeImageDisplayUrl(item.localPhotoDataUrl)) {
      return item.localPhotoDataUrl;
    }
    return null;
  };

  const pendingAdminCount = adminList.filter((s) => s.moderationStatus === 'pending').length;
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
            <p>{banner.text}</p>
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
          sightings={approved}
          loading={loadingApproved}
          onReportClick={() => setTab('report')}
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
                  {submitting ? 'Submitting…' : 'Submit sighting'}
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
              {mySightings.map((item) => {
                const mod = getModerationMeta(item.moderationStatus);
                const photo = resolvePhoto(item);
                const isEditing = editingId === item.id;
                const lockedSensitive = isSensitiveConservationStatus(item.conservationStatus);
                return (
                  <article
                    key={item.id}
                    className="rounded-2xl border border-line bg-white p-5 sm:p-6"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row">
                      <div className="h-32 w-full sm:w-44 shrink-0 overflow-hidden rounded-xl bg-forest-100/70">
                        {photo ? (
                          <img
                            src={photo}
                            alt={item.animalName}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenPhotos((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-ink-400">
                            <ImageOff className="h-5 w-5" aria-hidden="true" />
                          </div>
                        )}
                      </div>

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
                                onClick={() => setEditingId(null)}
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
                const photo = resolvePhoto(item);
                const busy = modBusyId === item.id;
                const locked = item.isSensitive || isSensitiveConservationStatus(item.conservationStatus);
                return (
                  <article
                    key={item.id}
                    className="rounded-2xl border border-line bg-white p-5 sm:p-6 space-y-4"
                  >
                    <div className="flex flex-col gap-4 sm:flex-row">
                      <div className="h-36 w-full sm:w-48 shrink-0 overflow-hidden rounded-xl bg-forest-100/70">
                        {photo ? (
                          <img
                            src={photo}
                            alt={item.animalName}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenPhotos((prev) => ({ ...prev, [item.id]: true }))
                            }
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-ink-400">
                            <ImageOff className="h-5 w-5" aria-hidden="true" />
                          </div>
                        )}
                      </div>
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
