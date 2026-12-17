import React, { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowRight,
  Bookmark,
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronRight,
  Clock,
  ImageOff,
  ImagePlus,
  MapPin,
  Shield,
  XCircle,
} from 'lucide-react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import {
  formatDetectionDate,
  formatIsoDate,
  getModerationMeta,
  getStatusTextClass,
} from '../lib/formatters';
import { isSafeImageDisplayUrl } from '../lib/schemaLimits';
import {
  BIOLOGICAL_CATEGORIES,
  type AppScreen,
  type BiologicalCategory,
  type DetectionRecord,
  type SightingReport,
  type SightingsTab,
} from '../types/faunexis';

interface HomeScreenProps {
  records: DetectionRecord[];
  loadingHistory: boolean;
  mySightings: SightingReport[];
  loadingSightings: boolean;
  user: User | null;
  authBusy: boolean;
  isAdmin: boolean;
  onSignIn: () => void;
  onNavigate: (screen: AppScreen) => void;
  onOpenSightingsTab: (tab: SightingsTab) => void;
  onOpenRecord: (record: DetectionRecord) => void;
  onBrowseCategory: (category: BiologicalCategory) => void;
}

const HERO_IMAGE = '/src/assets/images/home_hero_wildlife_1797510588921.jpg';
const LIVE_CARD_IMAGE = '/src/assets/images/card_live_detection_1797510590873.jpg';
const UPLOAD_CARD_IMAGE = '/src/assets/images/card_image_recognition_1797510592108.jpg';

type DashboardTab = 'recent' | 'saved' | 'sightings';

export const HomeScreen: React.FC<HomeScreenProps> = ({
  records,
  loadingHistory,
  mySightings,
  loadingSightings,
  user,
  authBusy,
  isAdmin,
  onSignIn,
  onNavigate,
  onOpenSightingsTab,
  onOpenRecord,
  onBrowseCategory,
}) => {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const [dashTab, setDashTab] = useState<DashboardTab>('recent');

  const recent = records.slice(0, 4);
  const savedRecords = useMemo(() => records.filter((r) => r.isSaved), [records]);
  const totalAnimals = records.reduce((sum, r) => sum + r.animalCount, 0);

  const uniqueSpecies = useMemo(() => {
    const seen = new Map<string, { name: string; scientificName: string | null; record: DetectionRecord; count: number }>();
    for (const rec of records) {
      for (const animal of rec.animals) {
        if (animal.identificationStatus !== 'identified') continue;
        const key = (animal.scientificName || animal.commonName).toLowerCase();
        const existing = seen.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          seen.set(key, {
            name: animal.commonName,
            scientificName: animal.scientificName,
            record: rec,
            count: 1,
          });
        }
      }
    }
    return Array.from(seen.values()).slice(0, 8);
  }, [records]);

  const categoryCounts = BIOLOGICAL_CATEGORIES.reduce<Record<BiologicalCategory, number>>(
    (acc, cat) => {
      acc[cat] = records.reduce(
        (sum, r) => sum + r.animals.filter((a) => a.biologicalCategory === cat).length,
        0,
      );
      return acc;
    },
    {
      Mammals: 0,
      Birds: 0,
      Reptiles: 0,
      Amphibians: 0,
      Fish: 0,
      Invertebrates: 0,
      Unknown: 0,
    },
  );

  const markFailed = (key: string) => {
    setFailedImages((prev) => ({ ...prev, [key]: true }));
  };

  const renderRecordGrid = (items: DetectionRecord[]) => (
    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {items.map((rec) => {
        const thumb = rec.thumbnailDataUrl || rec.imageDataUrl;
        const thumbBroken = failedImages[`rec_${rec.id}`];
        return (
          <button
            key={rec.id}
            type="button"
            onClick={() => onOpenRecord(rec)}
            className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-white text-left hover:border-forest-700/50 transition-colors"
          >
            <div className="relative aspect-4/3 w-full overflow-hidden bg-forest-100/70">
              {thumb && !thumbBroken ? (
                <img
                  src={thumb}
                  alt={rec.primaryName}
                  referrerPolicy="no-referrer"
                  onError={() => markFailed(`rec_${rec.id}`)}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-ink-400">
                  <ImageOff className="h-6 w-6" aria-hidden="true" />
                </div>
              )}
              {rec.isSaved && (
                <span
                  aria-label="Saved"
                  className="absolute right-2.5 top-2.5 flex h-7 w-7 items-center justify-center rounded-lg bg-forest-950/75 text-white"
                >
                  <Bookmark className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                </span>
              )}
            </div>
            <div className="flex flex-1 flex-col justify-between p-4">
              <h3 className="text-sm font-semibold text-ink-900 truncate">{rec.primaryName}</h3>
              <p className="mt-1.5 text-xs text-ink-500 tabular-nums truncate">
                <span className={getStatusTextClass(rec.status)}>
                  {rec.primaryCategory !== 'None' ? rec.primaryCategory : 'No animal'}
                </span>
                {rec.animalCount > 0 && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{rec.primaryConfidence}%</span>
                  </>
                )}
                <span aria-hidden="true"> · </span>
                <span>{formatDetectionDate(rec.createdAtMs)}</span>
              </p>
            </div>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-8 md:space-y-10">
      {/* Hero Banner */}
      <section className="relative overflow-hidden rounded-3xl bg-forest-900 text-white">
        {!failedImages.hero && (
          <img
            src={HERO_IMAGE}
            alt="Wild red deer standing in a misty evergreen forest at dawn"
            referrerPolicy="no-referrer"
            onError={() => markFailed('hero')}
            className="absolute inset-0 h-full w-full object-cover object-center"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-forest-950/92 via-forest-950/60 to-forest-950/25 md:bg-gradient-to-r md:from-forest-950/92 md:via-forest-950/65 md:to-forest-950/15"
        />
        <div className="relative flex min-h-[260px] flex-col justify-end px-6 py-8 sm:px-9 sm:py-11 md:min-h-[320px] md:max-w-2xl md:justify-center">
          <p className="text-sm font-medium text-white/80">
            See Nature. Recognize Intelligence.
          </p>
          <h1 className="mt-2 font-display text-3xl font-semibold leading-tight tracking-tight text-white text-balance sm:text-4xl lg:text-5xl">
            Welcome to FAUNEXIS AI
          </h1>
          <p className="mt-3 max-w-lg text-sm leading-relaxed text-white/85 sm:text-base">
            Identify wildlife from your camera or photographs, inspect verified IUCN conservation status, explore approved community sightings, and learn how to protect fragile habitats.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('live')}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-white px-5 py-2.5 text-sm font-semibold text-forest-900 hover:bg-forest-100 whitespace-nowrap transition-colors"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              Open live camera
            </button>
            <button
              type="button"
              onClick={() => onNavigate('upload')}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/30 bg-forest-950/40 px-5 py-2.5 text-sm font-medium text-white hover:bg-forest-950/65 whitespace-nowrap backdrop-blur-xs transition-colors"
            >
              Identify a photo
            </button>
          </div>
        </div>
      </section>

      {/* Two Core Recognition Cards */}
      <section aria-label="Core recognition features" className="grid grid-cols-1 gap-5 md:grid-cols-2 items-stretch">
        <button
          type="button"
          onClick={() => onNavigate('live')}
          className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-white text-left hover:border-forest-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800 transition-colors"
        >
          <div className="relative aspect-16/9 w-full overflow-hidden bg-forest-900">
            {!failedImages.live ? (
              <img
                src={LIVE_CARD_IMAGE}
                alt="Kingfisher bird perched on a mossy branch"
                referrerPolicy="no-referrer"
                onError={() => markFailed('live')}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-forest-800 text-white/70">
                <Camera className="h-10 w-10" aria-hidden="true" />
              </div>
            )}
          </div>
          <div className="flex flex-1 flex-col justify-between p-6">
            <div>
              <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">
                Live Detection
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-700">
                Identify animals in your surroundings using your camera.
              </p>
              <p className="mt-2 text-xs text-ink-500">
                On-device tracking · Bounding boxes · No continuous cloud upload
              </p>
            </div>
            <div className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-forest-800 group-hover:text-forest-900">
              Start scanning
              <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('upload')}
          className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-white text-left hover:border-forest-700/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800 transition-colors"
        >
          <div className="relative aspect-16/9 w-full overflow-hidden bg-forest-900">
            {!failedImages.upload ? (
              <img
                src={UPLOAD_CARD_IMAGE}
                alt="Green tree frog resting on a fern leaf"
                referrerPolicy="no-referrer"
                onError={() => markFailed('upload')}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-forest-800 text-white/70">
                <ImagePlus className="h-10 w-10" aria-hidden="true" />
              </div>
            )}
          </div>
          <div className="flex flex-1 flex-col justify-between p-6">
            <div>
              <h2 className="font-display text-xl font-semibold text-ink-900 sm:text-2xl">
                Image Recognition
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-ink-700">
                Upload a photograph to identify an animal and check its conservation status.
              </p>
              <p className="mt-2 text-xs text-ink-500">
                Species &amp; behaviour · Visible colors · Verified IUCN status
              </p>
            </div>
            <div className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-forest-800 group-hover:text-forest-900">
              Upload photograph
              <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
            </div>
          </div>
        </button>
      </section>

      {/* Conservation & Sightings Platform Highlights */}
      <section aria-label="Conservation and community" className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="flex flex-col justify-between rounded-2xl border border-line bg-white p-6">
          <div>
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-forest-100 text-forest-800">
              <MapPin className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <h2 className="mt-3 font-display text-xl font-semibold text-ink-900">
              Wildlife Sighting Map &amp; Reports
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-700">
              Browse approved community sightings filtered by species and date, or submit your own encounter. Exact coordinates of sensitive species are automatically hidden.
            </p>
          </div>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => onOpenSightingsTab('map')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-forest-800 px-4 py-2 text-xs font-semibold text-white hover:bg-forest-900 transition-colors"
            >
              Open sighting map
            </button>
            <button
              type="button"
              onClick={() => onOpenSightingsTab('report')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-white px-4 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 transition-colors"
            >
              Report a sighting
            </button>
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-line bg-white p-6">
          <div>
            <div className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-forest-100 text-forest-800">
              <BookOpen className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <h2 className="mt-3 font-display text-xl font-semibold text-ink-900">
              Wildlife Conservation Guide
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-700">
              Look up live IUCN Red List records, understand extinction risk categories, and explore practical tips for habitat care and ethical wildlife photography.
            </p>
          </div>
          <div className="mt-5">
            <button
              type="button"
              onClick={() => onNavigate('conservation')}
              className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-semibold text-forest-800 hover:text-forest-900"
            >
              Explore conservation section
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* User Dashboard Metrics Row */}
      <section className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 divide-x divide-line rounded-2xl border border-line bg-white overflow-hidden">
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <p className="text-xs text-ink-500">Total scans</p>
          <p className="mt-1 font-mono text-2xl font-medium text-ink-900 tabular-nums">
            {records.length}
          </p>
        </div>
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <p className="text-xs text-ink-500">Animals spotted</p>
          <p className="mt-1 font-mono text-2xl font-medium text-ink-900 tabular-nums">
            {totalAnimals}
          </p>
        </div>
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <p className="text-xs text-ink-500">Saved entries</p>
          <p className="mt-1 font-mono text-2xl font-medium text-ink-900 tabular-nums">
            {savedRecords.length}
          </p>
        </div>
        <div className="px-4 py-4 sm:px-6 sm:py-5">
          <p className="text-xs text-ink-500">Sighting reports</p>
          <p className="mt-1 font-mono text-2xl font-medium text-ink-900 tabular-nums">
            {mySightings.length}
          </p>
        </div>
      </section>

      {/* User Dashboard Activity Tabs */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Dashboard activity">
            {(
              [
                { id: 'recent', label: 'Recent history' },
                { id: 'saved', label: `Saved (${savedRecords.length})` },
                { id: 'sightings', label: `My sightings (${mySightings.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={dashTab === t.id}
                onClick={() => setDashTab(t.id)}
                className={`min-h-[40px] rounded-xl px-4 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
                  dashTab === t.id
                    ? 'bg-forest-800 text-white font-semibold'
                    : 'border border-line bg-white text-ink-700 hover:bg-forest-50 hover:text-ink-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {dashTab === 'sightings' ? (
            <button
              type="button"
              onClick={() => onOpenSightingsTab('mine')}
              className="min-h-[40px] text-sm font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap"
            >
              Manage all reports
            </button>
          ) : (
            records.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="min-h-[40px] text-sm font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap"
              >
                View all history
              </button>
            )
          )}
        </div>

        {dashTab === 'recent' &&
          (loadingHistory ? (
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-56 rounded-2xl border border-line bg-white p-4">
                  <div className="h-32 rounded-xl bg-forest-100/70" />
                  <div className="mt-3 h-4 w-2/3 rounded bg-forest-100/70" />
                  <div className="mt-2 h-3 w-1/2 rounded bg-forest-100/50" />
                </div>
              ))}
            </div>
          ) : recent.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-line bg-white px-6 py-10 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                No identifications recorded yet
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                Analyze a photograph or capture a frame from the live camera to build your personal identification history.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => onNavigate('upload')}
                  className="min-h-[44px] rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 whitespace-nowrap transition-colors"
                >
                  Analyze first photo
                </button>
                <PWAInstallButton variant="secondary" />
              </div>
            </div>
          ) : (
            renderRecordGrid(recent)
          ))}

        {dashTab === 'saved' &&
          (savedRecords.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-line bg-white px-6 py-10 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                No saved animals yet
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                Tap <strong>Save entry</strong> on any animal identification page to bookmark it here for quick reference.
              </p>
            </div>
          ) : (
            renderRecordGrid(savedRecords.slice(0, 4))
          ))}

        {dashTab === 'sightings' &&
          (!user || !user.emailVerified ? (
            <div className="mt-4 rounded-2xl border border-line bg-white px-6 py-10 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                Sign in to track your sighting reports
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                Submitted wildlife sightings and their review status (Pending, Approved, or Rejected) appear here once signed in with a verified Google account.
              </p>
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignIn}
                className="mt-5 min-h-[44px] rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50"
              >
                {authBusy ? 'Signing in…' : 'Sign in with Google'}
              </button>
            </div>
          ) : loadingSightings ? (
            <div className="mt-4 rounded-2xl border border-line bg-white px-6 py-8 text-center text-sm text-ink-500">
              Loading your sighting reports…
            </div>
          ) : mySightings.length === 0 ? (
            <div className="mt-4 rounded-2xl border border-line bg-white px-6 py-10 text-center">
              <p className="font-display text-lg font-medium text-ink-900">
                No sighting reports submitted yet
              </p>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-500">
                Share a wildlife encounter with the community map. Administrators review each report before it appears publicly.
              </p>
              <button
                type="button"
                onClick={() => onOpenSightingsTab('report')}
                className="mt-5 min-h-[44px] rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900"
              >
                Report a sighting
              </button>
            </div>
          ) : (
            <div className="mt-4 divide-y divide-line rounded-2xl border border-line bg-white overflow-hidden">
              {mySightings.slice(0, 5).map((item) => {
                const mod = getModerationMeta(item.moderationStatus);
                const photo =
                  !failedImages[`sgt_${item.id}`] &&
                  ((item.photoUrl && isSafeImageDisplayUrl(item.photoUrl) && item.photoUrl) ||
                    (item.localPhotoDataUrl &&
                      isSafeImageDisplayUrl(item.localPhotoDataUrl) &&
                      item.localPhotoDataUrl) ||
                    null);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenSightingsTab('mine')}
                    className="flex w-full items-center gap-4 px-5 py-3.5 text-left hover:bg-forest-50/70 transition-colors"
                  >
                    <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-forest-100/70">
                      {photo ? (
                        <img
                          src={photo}
                          alt={item.animalName}
                          referrerPolicy="no-referrer"
                          onError={() => markFailed(`sgt_${item.id}`)}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-ink-400">
                          <MapPin className="h-4 w-4" aria-hidden="true" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-ink-900 truncate">
                        {item.animalName}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-500 truncate">
                        {item.generalLocation} · {formatIsoDate(item.sightingDate)}
                      </p>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 text-xs font-semibold ${mod.textClass}`}
                    >
                      {item.moderationStatus === 'approved' ? (
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : item.moderationStatus === 'rejected' ? (
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {mod.label}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
      </section>

      {/* Previously Identified Species */}
      {uniqueSpecies.length > 0 && (
        <section className="rounded-2xl border border-line bg-white p-6">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="font-display text-xl font-semibold text-ink-900">
              Previously identified species
            </h2>
            <span className="text-xs text-ink-500 tabular-nums">
              {uniqueSpecies.length} {uniqueSpecies.length === 1 ? 'species' : 'species'}
            </span>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {uniqueSpecies.map((sp) => (
              <button
                key={`${sp.name}_${sp.scientificName || ''}`}
                type="button"
                onClick={() => onOpenRecord(sp.record)}
                className="flex flex-col rounded-xl border border-line bg-forest-50/50 px-3.5 py-2.5 text-left hover:border-forest-700/50 hover:bg-forest-50 transition-colors"
              >
                <span className="text-sm font-semibold text-ink-900 truncate">{sp.name}</span>
                <span className="mt-0.5 text-xs text-ink-500 truncate">
                  {sp.scientificName ? <em className="italic">{sp.scientificName}</em> : 'View latest'}
                  {sp.count > 1 ? ` · ${sp.count}×` : ''}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Biological Classification Directory + Cloud Sync */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-3 items-stretch">
        <div className="lg:col-span-2 rounded-2xl border border-line bg-white p-6">
          <h2 className="font-display text-xl font-semibold text-ink-900">
            Biological categories
          </h2>
          <div className="mt-4 divide-y divide-line">
            {BIOLOGICAL_CATEGORIES.map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => onBrowseCategory(category)}
                className="flex min-h-[48px] w-full items-center justify-between py-2.5 text-left hover:text-forest-800 transition-colors"
              >
                <span className="text-sm font-medium text-ink-900">{category}</span>
                <span className="inline-flex items-center gap-2 text-xs text-ink-500 tabular-nums">
                  {categoryCounts[category]} recorded
                  <ChevronRight className="h-4 w-4 text-ink-400" aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col justify-between rounded-2xl border border-line bg-white p-6">
          <div>
            <h2 className="font-display text-xl font-semibold text-ink-900">
              {user && user.emailVerified
                ? 'Cloud history active'
                : user
                  ? 'Email verification needed'
                  : 'Sync your history'}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-700">
              {user && user.emailVerified
                ? `Signed in as ${user.displayName || user.email}. Analyzed identifications and sighting reports sync with Cloud Firestore while local history photos stay private on your device.`
                : user
                  ? `Signed in as ${user.email}, but your account email is not verified. Detections are saved locally on this device only.`
                  : 'Sign in with Google to back up your analyzed detection records, submit wildlife sightings, and track review status.'}
            </p>
          </div>
          <div className="mt-6 flex flex-col gap-2.5">
            {isAdmin && (
              <button
                type="button"
                onClick={() => onOpenSightingsTab('moderation')}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-forest-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 transition-colors"
              >
                <Shield className="h-4 w-4" aria-hidden="true" />
                Open moderation queue
              </button>
            )}
            {!user ? (
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignIn}
                className="min-h-[44px] w-full rounded-xl bg-forest-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 transition-colors"
              >
                {authBusy ? 'Signing in…' : 'Sign in with Google'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="min-h-[44px] w-full rounded-xl border border-line bg-forest-50 px-4 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-100 transition-colors"
              >
                Manage privacy &amp; settings
              </button>
            )}
            <PWAInstallButton variant="secondary" />
          </div>
        </div>
      </section>
    </div>
  );
};
