import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Camera,
  ChevronDown,
  CloudAlert,
  CloudCheck,
  CloudOff,
  CloudUpload,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { FIREBASE_PROJECT_ID, FIRESTORE_DATABASE_ID } from '../lib/firebase';
import { clearDetectionLocalPhotos, getDetectionLocalPhotoCount } from '../lib/localStore';
import type { UserPreferences } from '../types/faunexis';

interface SettingsScreenProps {
  user: User | null;
  authBusy: boolean;
  isAdmin?: boolean;
  isOnline?: boolean;
  cloudOffline?: boolean;
  preferences: UserPreferences;
  recordCount: number;
  pendingLocalCount: number;
  syncing: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onSyncNow: () => void;
  onUpdatePreferences: (next: UserPreferences) => void;
  onClearHistory: () => Promise<void>;
  onPhotosCleared: () => void;
}

const ToggleRow: React.FC<{
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}> = ({ id, label, description, checked, onChange }) => (
  <div className="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-medium text-ink-900 cursor-pointer">
        {label}
      </label>
      <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{description}</p>
    </div>
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest-800 ${
        checked ? 'bg-forest-800' : 'bg-[#CBD5CE]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-5 w-5 rounded-full bg-white transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  </div>
);

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  user,
  authBusy,
  isAdmin = false,
  isOnline = true,
  cloudOffline = false,
  preferences,
  recordCount,
  pendingLocalCount,
  syncing,
  onSignIn,
  onSignOut,
  onSyncNow,
  onUpdatePreferences,
  onClearHistory,
  onPhotosCleared,
}) => {
  const [cameraPermission, setCameraPermission] = useState<string>('Checking…');
  const [photoCount, setPhotoCount] = useState<number>(0);
  const [thresholdDraft, setThresholdDraft] = useState<number>(preferences.confidenceThreshold);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [confirmClearPhotos, setConfirmClearPhotos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.photoURL]);

  const syncStatus = (() => {
    if (!user) {
      return {
        label: 'Not signed in',
        icon: CloudOff,
        iconClass: 'text-ink-500',
        containerClass: 'bg-forest-50 text-ink-700 border-line',
        spin: false,
      };
    }
    if (!user.emailVerified) {
      return {
        label: 'Local only',
        icon: CloudAlert,
        iconClass: 'text-[#B45309]',
        containerClass: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
        spin: false,
      };
    }
    if (syncing) {
      return {
        label: 'Syncing…',
        icon: RefreshCw,
        iconClass: 'text-forest-800',
        containerClass: 'bg-forest-100/70 text-forest-900 border-line',
        spin: true,
      };
    }
    if (!isOnline || cloudOffline) {
      return {
        label: 'Offline',
        icon: CloudOff,
        iconClass: 'text-[#B45309]',
        containerClass: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
        spin: false,
      };
    }
    if (pendingLocalCount > 0) {
      return {
        label: `${pendingLocalCount} pending`,
        icon: CloudUpload,
        iconClass: 'text-[#B45309]',
        containerClass: 'bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]',
        spin: false,
      };
    }
    return {
      label: 'Synced',
      icon: CloudCheck,
      iconClass: 'text-forest-800',
      containerClass: 'bg-forest-100/70 text-forest-900 border-line',
      spin: false,
    };
  })();
  const SyncIcon = syncStatus.icon;
  const userInitial = (user?.displayName || user?.email || 'G').trim().charAt(0).toUpperCase();
  const safePhotoUrl =
    user?.photoURL && /^https:\/\//i.test(user.photoURL) && !avatarFailed ? user.photoURL : null;

  useEffect(() => {
    setThresholdDraft(preferences.confidenceThreshold);
  }, [preferences.confidenceThreshold]);

  useEffect(() => {
    void getDetectionLocalPhotoCount().then(setPhotoCount);

    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      navigator.permissions
        .query({ name: 'camera' as PermissionName })
        .then((status) => {
          const label =
            status.state === 'granted'
              ? 'Allowed'
              : status.state === 'denied'
                ? 'Blocked'
                : 'Ask when opened';
          setCameraPermission(label);
          status.onchange = () => {
            setCameraPermission(
              status.state === 'granted'
                ? 'Allowed'
                : status.state === 'denied'
                  ? 'Blocked'
                  : 'Ask when opened',
            );
          };
        })
        .catch(() => setCameraPermission('Managed by browser'));
    } else {
      setCameraPermission('Managed by browser');
    }
  }, [recordCount]);

  const handleRequestCamera = async () => {
    setPermissionMessage(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionMessage('This browser does not expose camera access.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stream.getTracks().forEach((t) => t.stop());
      setCameraPermission('Allowed');
      setPermissionMessage('Camera permission granted.');
    } catch {
      setCameraPermission('Blocked');
      setPermissionMessage('Camera access was denied. Enable it in your browser site settings.');
    }
  };

  const commitThreshold = (value: number) => {
    if (Math.abs(value - preferences.confidenceThreshold) < 0.005) return;
    onUpdatePreferences({ ...preferences, confidenceThreshold: value });
  };

  const handleClearPhotosOnly = async () => {
    setBusy(true);
    try {
      await clearDetectionLocalPhotos();
      setPhotoCount(0);
      onPhotosCleared();
    } finally {
      setBusy(false);
      setConfirmClearPhotos(false);
    }
  };

  const handleClearAll = async () => {
    setBusy(true);
    try {
      await onClearHistory();
      setPhotoCount(0);
    } finally {
      setBusy(false);
      setConfirmClearHistory(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-ink-900 sm:text-4xl">
          Settings
        </h1>
        <p className="mt-1.5 text-sm text-ink-500">
          Manage permissions, live detection preferences, privacy, and cloud sync.
        </p>
      </header>

      {/* Account & Cloud Sync */}
      <section className="rounded-2xl border border-line bg-white p-6 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl font-semibold tracking-tight text-ink-900">
              Account and sync
            </h2>
          </div>
          <div
            className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${syncStatus.containerClass}`}
            role="status"
            aria-live="polite"
          >
            <SyncIcon
              className={`h-4 w-4 shrink-0 ${syncStatus.iconClass} ${syncStatus.spin ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span className="tabular-nums">{syncStatus.label}</span>
          </div>
        </div>

        {user ? (
          <div className="mt-5 space-y-4">
            <div className="flex items-center gap-3.5 rounded-xl border border-line bg-forest-50/50 px-4 py-3.5">
              {safePhotoUrl ? (
                <img
                  src={safePhotoUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="h-11 w-11 shrink-0 rounded-full border border-line object-cover"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-forest-800 font-display text-base font-semibold text-white"
                >
                  {userInitial}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-ink-900 sm:text-base">
                  {user.displayName || 'Google Account'}
                </p>
                {user.email && (
                  <p className="truncate text-xs text-ink-500 sm:text-sm">{user.email}</p>
                )}
              </div>
            </div>

            {user.emailVerified ? (
              <p className="max-w-2xl text-sm leading-relaxed text-ink-700">
                Your account is connected. Your identification history, photographs, and preferences are synced across your devices, so you can access your wildlife discoveries whenever you sign in.
              </p>
            ) : (
              <p className="max-w-2xl text-sm leading-relaxed text-[#92400E]">
                This account email is not verified. Cloud sync requires a verified Google email, so new identifications are saved only on this device.
              </p>
            )}

            {user.emailVerified && (!isOnline || cloudOffline) && (
              <p className="text-xs leading-relaxed text-[#92400E]">
                You appear to be offline or temporarily disconnected. Changes stay safely on this device and will sync automatically when your connection returns.
              </p>
            )}

            {pendingLocalCount > 0 && (
              <p className="text-xs font-medium text-[#92400E] tabular-nums">
                {pendingLocalCount} local {pendingLocalCount === 1 ? 'entry is' : 'entries are'} waiting to sync to your account.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-ink-700">
            Sign in with Google to sync your identification history, photographs, and preferences across your devices. Without signing in, entries remain saved only on this device.
          </p>
        )}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {user ? (
            <>
              {user.emailVerified && pendingLocalCount > 0 && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={onSyncNow}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors sm:w-auto"
                >
                  <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {syncing ? 'Syncing…' : `Sync local entries (${pendingLocalCount})`}
                </button>
              )}
              <button
                type="button"
                disabled={authBusy}
                onClick={onSignOut}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-line bg-white px-5 py-2.5 text-sm font-medium text-ink-900 hover:bg-forest-50 disabled:opacity-50 whitespace-nowrap transition-colors sm:w-auto"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Sign out
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={authBusy}
              onClick={onSignIn}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-forest-800 px-5 py-2.5 text-sm font-semibold text-white hover:bg-forest-900 disabled:opacity-50 whitespace-nowrap transition-colors sm:w-auto"
            >
              {authBusy ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Signing in…
                </>
              ) : (
                'Sign in with Google'
              )}
            </button>
          )}
          <PWAInstallButton variant="secondary" />
        </div>

        {isAdmin && (
          <details className="group mt-6 border-t border-line pt-4">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-ink-500 hover:text-ink-900 transition-colors">
              <span>Administrator diagnostics</span>
              <ChevronDown
                className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <dl className="mt-3 grid grid-cols-1 gap-3 rounded-xl border border-line bg-forest-50/50 p-4 text-xs sm:grid-cols-2">
              <div>
                <dt className="text-ink-500">Firebase project</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-ink-900">
                  {FIREBASE_PROJECT_ID}
                </dd>
              </div>
              <div>
                <dt className="text-ink-500">Firestore database</dt>
                <dd className="mt-0.5 break-all font-mono text-[11px] text-ink-900">
                  {FIRESTORE_DATABASE_ID}
                </dd>
              </div>
              <div>
                <dt className="text-ink-500">Cloud connection</dt>
                <dd className="mt-0.5 font-medium text-ink-900">
                  {!isOnline ? 'Browser offline' : cloudOffline ? 'Unreachable' : 'Connected'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-500">Account verification</dt>
                <dd className="mt-0.5 font-medium text-ink-900">
                  {user ? (user.emailVerified ? 'Verified' : 'Unverified') : 'Signed out'}
                </dd>
              </div>
            </dl>
          </details>
        )}
      </section>

      {/* Permissions */}
      <section className="rounded-2xl border border-line bg-white p-6">
        <h2 className="font-display text-xl font-semibold text-ink-900">Permissions</h2>
        <div className="mt-4 divide-y divide-line">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink-900">Camera access</p>
              <p className="mt-0.5 text-xs text-ink-500">
                Status: <span className="font-semibold text-ink-700">{cameraPermission}</span> · Used for live detection and capturing frames.
              </p>
              {permissionMessage && (
                <p className="mt-1 text-xs text-forest-800">{permissionMessage}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleRequestCamera()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-forest-50 px-3.5 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-100 whitespace-nowrap transition-colors"
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              Check access
            </button>
          </div>

          <div className="pt-4">
            <p className="text-sm font-medium text-ink-900">Gallery access</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-500">
              Status: <span className="font-semibold text-ink-700">On-demand picker</span> · FAUNEXIS AI never scans your photo library; it reads only the single image you choose.
            </p>
          </div>
        </div>
      </section>

      {/* Detection Preferences */}
      <section className="rounded-2xl border border-line bg-white p-6">
        <h2 className="font-display text-xl font-semibold text-ink-900">
          Detection preferences
        </h2>

        <div className="mt-4 divide-y divide-line">
          <div className="pb-5">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="conf-threshold" className="text-sm font-medium text-ink-900">
                Live detection confidence threshold
              </label>
              <span className="font-mono text-sm font-medium text-forest-800 tabular-nums">
                {Math.round(thresholdDraft * 100)}%
              </span>
            </div>
            <p className="mt-0.5 text-xs text-ink-500">
              Detections above this threshold show as Animal Detected. Scores between 35% and this threshold show as Species Unknown to avoid guessing.
            </p>
            <input
              id="conf-threshold"
              type="range"
              min={0.35}
              max={0.85}
              step={0.05}
              value={thresholdDraft}
              onChange={(e) => setThresholdDraft(Number(e.target.value))}
              onMouseUp={(e) => commitThreshold(Number(e.currentTarget.value))}
              onTouchEnd={(e) => commitThreshold(Number(e.currentTarget.value))}
              onKeyUp={(e) => commitThreshold(Number(e.currentTarget.value))}
              className="mt-3 w-full accent-forest-800"
            />
          </div>

          <div className="py-4">
            <p className="text-sm font-medium text-ink-900">On-device live model</p>
            <p className="mt-0.5 text-xs text-ink-500">
              Choose between faster frame rates or higher on-device accuracy for live camera scanning.
            </p>
            <div className="mt-3 inline-flex rounded-xl border border-line bg-forest-50 p-1">
              <button
                type="button"
                onClick={() => onUpdatePreferences({ ...preferences, modelQuality: 'fast' })}
                className={`min-h-[38px] rounded-lg px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  preferences.modelQuality === 'fast'
                    ? 'bg-white text-forest-900 shadow-xs'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                Fast (Lite)
              </button>
              <button
                type="button"
                onClick={() => onUpdatePreferences({ ...preferences, modelQuality: 'accurate' })}
                className={`min-h-[38px] rounded-lg px-4 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  preferences.modelQuality === 'accurate'
                    ? 'bg-white text-forest-900 shadow-xs'
                    : 'text-ink-700 hover:text-ink-900'
                }`}
              >
                Balanced (MobileNet v2)
              </button>
            </div>
          </div>

          <ToggleRow
            id="toggle-boxes"
            label="Show bounding boxes"
            description="Draw frames around detected animals in live camera and result views."
            checked={preferences.showBoundingBoxes}
            onChange={(value) => onUpdatePreferences({ ...preferences, showBoundingBoxes: value })}
          />

          <ToggleRow
            id="toggle-confidence"
            label="Show confidence percentages"
            description="Display model confidence scores alongside animal labels."
            checked={preferences.showConfidence}
            onChange={(value) => onUpdatePreferences({ ...preferences, showConfidence: value })}
          />
        </div>
      </section>

      {/* Privacy & Storage */}
      <section className="rounded-2xl border border-line bg-white p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-xl font-semibold text-ink-900">
            Privacy and storage
          </h2>
          <ShieldCheck className="h-5 w-5 text-forest-800" aria-hidden="true" />
        </div>

        <div className="mt-4 divide-y divide-line">
          <ToggleRow
            id="toggle-autosave"
            label="Auto-save analysis history"
            description="Automatically record each analyzed photograph in your detection history."
            checked={preferences.autoSaveHistory}
            onChange={(value) => onUpdatePreferences({ ...preferences, autoSaveHistory: value })}
          />

          <ToggleRow
            id="toggle-local-photos"
            label="Store photographs locally"
            description="Keep compressed offline copies of analyzed photos on this device. When signed in, identification photos are also backed up securely to your account."
            checked={preferences.savePhotosLocally}
            onChange={(value) => onUpdatePreferences({ ...preferences, savePhotosLocally: value })}
          />

          <div className="pt-4">
            <p className="text-xs leading-relaxed text-ink-500">
              Live camera frames are processed entirely on your device and are never uploaded automatically. Only frames or photographs you explicitly submit are sent for detailed vision analysis without server retention.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={photoCount === 0}
                onClick={() => setConfirmClearPhotos(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-line bg-white px-4 py-2 text-xs font-semibold text-ink-900 hover:bg-forest-50 disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete stored photos ({photoCount})
              </button>
              <button
                type="button"
                disabled={recordCount === 0 && photoCount === 0}
                onClick={() => setConfirmClearHistory(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2 text-xs font-semibold text-[#991B1B] hover:bg-[#FEE2E2] disabled:opacity-45 whitespace-nowrap transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear all history ({recordCount})
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* About FAUNEXIS AI */}
      <section className="rounded-2xl border border-line bg-white p-6">
        <h2 className="font-display text-xl font-semibold text-ink-900">
          About FAUNEXIS AI
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-700">
          FAUNEXIS AI pairs on-device computer vision for continuous live camera scanning (detecting birds, cats, dogs, horses, sheep, cows, elephants, bears, zebras, and giraffes while ignoring people and everyday objects) with on-demand cloud vision analysis for full species recognition, visible coloration, and biological classification across wildlife.
        </p>
        <p className="mt-3 text-xs leading-relaxed text-ink-500">
          Confidence scores are probabilistic estimates and should not be treated as a guarantee, especially for distant, partially visible, or venomous wildlife. This release runs as a responsive, installable Progressive Web App.
        </p>
      </section>

      <ConfirmDialog
        open={confirmClearPhotos}
        title="Delete locally stored photos?"
        description="Removes cached detection scan photographs from this browser while keeping your identification text records and submitted wildlife sighting photographs intact."
        confirmLabel="Delete photos"
        destructive
        busy={busy}
        onCancel={() => setConfirmClearPhotos(false)}
        onConfirm={() => void handleClearPhotosOnly()}
      />

      <ConfirmDialog
        open={confirmClearHistory}
        title="Clear all detection history?"
        description="Permanently deletes every detection record in your account or browser and removes stored scan photographs. Submitted wildlife sighting photographs are preserved."
        confirmLabel="Clear all"
        destructive
        busy={busy}
        onCancel={() => setConfirmClearHistory(false)}
        onConfirm={() => void handleClearAll()}
      />
    </div>
  );
};
