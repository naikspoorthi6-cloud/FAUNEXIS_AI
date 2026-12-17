import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import { ArrowRight, Bookmark, Camera, ChevronRight, ImageOff, ImagePlus } from 'lucide-react';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { formatDetectionDate, getStatusTextClass } from '../lib/formatters';
import {
  BIOLOGICAL_CATEGORIES,
  type AppScreen,
  type BiologicalCategory,
  type DetectionRecord,
} from '../types/faunexis';

interface HomeScreenProps {
  records: DetectionRecord[];
  loadingHistory: boolean;
  user: User | null;
  authBusy: boolean;
  onSignIn: () => void;
  onNavigate: (screen: AppScreen) => void;
  onOpenRecord: (record: DetectionRecord) => void;
  onBrowseCategory: (category: BiologicalCategory) => void;
}

const HERO_IMAGE = '/src/assets/images/home_hero_wildlife_1797510588921.jpg';
const LIVE_CARD_IMAGE = '/src/assets/images/card_live_detection_1797510590873.jpg';
const UPLOAD_CARD_IMAGE = '/src/assets/images/card_image_recognition_1797510592108.jpg';

export const HomeScreen: React.FC<HomeScreenProps> = ({
  records,
  loadingHistory,
  user,
  authBusy,
  onSignIn,
  onNavigate,
  onOpenRecord,
  onBrowseCategory,
}) => {
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});
  const recent = records.slice(0, 4);
  const savedCount = records.filter((r) => r.isSaved).length;
  const totalAnimals = records.reduce((sum, r) => sum + r.animalCount, 0);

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
            Scan your surroundings with on-device animal detection or upload any photograph for species identification, visible markings, and biological classification.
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

      {/* Two Prominent Feature Cards */}
      <section aria-label="Core features" className="grid grid-cols-1 gap-5 md:grid-cols-2 items-stretch">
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
                Upload a photograph to discover and identify an animal.
              </p>
              <p className="mt-2 text-xs text-ink-500">
                Species &amp; breed · Visible colors · Multi-animal detection
              </p>
            </div>
            <div className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-forest-800 group-hover:text-forest-900">
              Upload photograph
              <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden="true" />
            </div>
          </div>
        </button>
      </section>

      {/* Summary Metrics Row (100% real user counts, zero fabricated numbers) */}
      <section className="grid grid-cols-3 divide-x divide-line rounded-2xl border border-line bg-white">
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
            {savedCount}
          </p>
        </div>
      </section>

      {/* Recently Identified Animals */}
      <section>
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="font-display text-2xl font-semibold text-ink-900">
            Recently identified
          </h2>
          {records.length > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="min-h-[40px] text-sm font-semibold text-forest-800 hover:text-forest-900 whitespace-nowrap"
            >
              View all history
            </button>
          )}
        </div>

        {loadingHistory ? (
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
              Analyze a photograph or capture a frame from the live camera to build your personal sighting history.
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
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {recent.map((rec) => {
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
                    <h3 className="text-sm font-semibold text-ink-900 truncate">
                      {rec.primaryName}
                    </h3>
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
        )}
      </section>

      {/* Biological Classification Directory + Optional Cloud Sync */}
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
              {user ? 'Cloud history active' : 'Sync your history'}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-700">
              {user
                ? `Signed in as ${user.displayName || user.email}. Structured identifications sync to your private Firestore database while photographs remain stored locally on your device.`
                : 'Sign in with Google to back up your detection records and preferences in Cloud Firestore. Photographs stay stored privately on your device.'}
            </p>
          </div>
          <div className="mt-6 flex flex-col gap-2.5">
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
