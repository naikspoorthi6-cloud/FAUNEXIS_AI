import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { AlertCircle, RefreshCw, X } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from './components/SplashScreen';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import {
  analyzeAnimalImage,
  AnalysisRequestError,
  clearClientAnalysisCaches,
  lookupCachedAnimalAnalysis,
} from './lib/api';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  auth,
  formatFirestoreUserError,
  googleProvider,
  isFirestoreOfflineError,
  testFirestoreConnection,
} from './lib/firebase';
import { ensureImageHash, type PreparedImage } from './lib/imageUtils';
import { loadLocalPreferences } from './lib/localStore';
import {
  clearAllDetectionHistory,
  createDetectionRecord,
  ensureUserProfile,
  getPendingGuestRecordCount,
  loadDetectionHistory,
  removeDetectionRecord,
  saveUserPreferences,
  syncGuestRecordsToCloud,
  updateDetectionMeta,
} from './lib/recordsService';
import { deriveRecordSummary, generateSafeId } from './lib/schemaLimits';
import { checkIsAdmin, listMySightings } from './lib/sightingsService';
import { ConservationScreen } from './screens/ConservationScreen';
import { HistoryScreen } from './screens/HistoryScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LiveCameraScreen } from './screens/LiveCameraScreen';
import { ResultsScreen } from './screens/ResultsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SightingsScreen } from './screens/SightingsScreen';
import { UploadScreen } from './screens/UploadScreen';
import type {
  AnalysisErrorState,
  AnalysisMeta,
  AnalysisResponse,
  AppScreen,
  BiologicalCategory,
  DetectionRecord,
  DetectionSource,
  LiveDetectionHint,
  SightingDraft,
  SightingReport,
  SightingsTab,
  UserPreferences,
} from './types/faunexis';

const SPLASH_SESSION_KEY = 'faunexis_splash_seen';

function FaunexisApp() {
  const [showSplash, setShowSplash] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(SPLASH_SESSION_KEY) !== '1';
    } catch {
      return true;
    }
  });

  const [screen, setScreen] = useState<AppScreen>('home');
  const [previousScreen, setPreviousScreen] = useState<AppScreen>('home');
  const [historyCategory, setHistoryCategory] = useState<BiologicalCategory | 'All'>('All');

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [preferences, setPreferences] = useState<UserPreferences>(() => loadLocalPreferences());

  const [records, setRecords] = useState<DetectionRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [mySightings, setMySightings] = useState<SightingReport[]>([]);
  const [loadingSightings, setLoadingSightings] = useState(false);
  const [sightingsTab, setSightingsTab] = useState<SightingsTab>('map');
  const [sightingDraft, setSightingDraft] = useState<SightingDraft | null>(null);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [pendingLocalCount, setPendingLocalCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [cloudOffline, setCloudOffline] = useState(false);
  const [retryingCloud, setRetryingCloud] = useState(false);
  const [hydrateTick, setHydrateTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const isOnline = useOnlineStatus();
  const wasOnlineRef = useRef(isOnline);

  const [pendingImage, setPendingImage] = useState<PreparedImage | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisStage, setAnalysisStage] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<AnalysisErrorState | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [activeResult, setActiveResult] = useState<{
    record: DetectionRecord;
    isPersisted: boolean;
    analysis?: AnalysisResponse;
    image?: PreparedImage | null;
    meta?: AnalysisMeta | null;
  } | null>(null);
  const [savingResult, setSavingResult] = useState(false);

  const dismissSplash = useCallback(() => {
    setShowSplash(false);
    try {
      sessionStorage.setItem(SPLASH_SESSION_KEY, '1');
    } catch {
      // Ignore
    }
  }, []);

  // Verify Firestore connectivity on boot, track Firebase Auth state, and listen for Maps quota events
  useEffect(() => {
    void testFirestoreConnection().then((ok) => {
      if (!ok) setCloudOffline(true);
    });
    const handleQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuota);
      unsubscribe();
    };
  }, []);

  const handleRetryCloud = useCallback(async () => {
    setRetryingCloud(true);
    try {
      const reachable = await testFirestoreConnection(true);
      if (reachable) {
        setCloudOffline(false);
        setNotice(null);
        setHydrateTick((t) => t + 1);
      } else {
        setCloudOffline(true);
        setNotice(
          'Still unable to reach Cloud Firestore. Check your internet connection or disable any firewall, VPN, or extension blocking firestore.googleapis.com.',
        );
      }
    } finally {
      setRetryingCloud(false);
    }
  }, []);

  // Automatically re-attempt cloud sync when the browser transitions back online
  useEffect(() => {
    const wasOnline = wasOnlineRef.current;
    wasOnlineRef.current = isOnline;
    if (!wasOnline && isOnline && cloudOffline) {
      void handleRetryCloud();
    }
  }, [isOnline, cloudOffline, handleRetryCloud]);

  // Load user preferences & detection history whenever verified auth state changes
  const uid = user?.uid ?? null;
  const emailVerified = Boolean(user?.emailVerified);

  useEffect(() => {
    if (!authReady) return;
    let active = true;

    const hydrate = async () => {
      setLoadingHistory(true);
      const currentUser =
        uid && emailVerified && auth.currentUser?.uid === uid ? auth.currentUser : null;
      try {
        if (currentUser) {
          const syncedPrefs = await ensureUserProfile(currentUser, true);
          if (!active) return;
          setPreferences(syncedPrefs);
          setCloudOffline(false);
          const syncRes = await syncGuestRecordsToCloud(currentUser);
          if (!active) return;
          if (syncRes.failed > 0 && syncRes.lastError) {
            setNotice(
              `Signed in, but ${syncRes.failed} local ${syncRes.failed === 1 ? 'entry' : 'entries'} failed to sync to Firebase: ${syncRes.lastError.slice(0, 360)}`,
            );
          }
          setLoadingSightings(true);
          const [adminFlag, sightings] = await Promise.all([
            checkIsAdmin(currentUser),
            listMySightings(currentUser).catch((err) => {
              console.warn('Could not load submitted sightings:', err);
              return [] as SightingReport[];
            }),
          ]);
          if (!active) return;
          setIsAdmin(adminFlag);
          setMySightings(sightings);
          setLoadingSightings(false);
        } else {
          setIsAdmin(false);
          setMySightings([]);
          setLoadingSightings(false);
        }
        const loaded = await loadDetectionHistory(currentUser);
        const remaining = await getPendingGuestRecordCount();
        if (!active) return;
        setRecords(loaded);
        setPendingLocalCount(remaining);
      } catch (err) {
        if (!active) return;
        if (isFirestoreOfflineError(err)) {
          setCloudOffline(true);
          setPreferences(loadLocalPreferences());
          if (currentUser) {
            const isBootstrapAdmin =
              currentUser.email?.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL.toLowerCase();
            setIsAdmin(Boolean(isBootstrapAdmin));
          }
          // Fall back to local IndexedDB scans so the user keeps access to device history offline
          try {
            const localOnly = await loadDetectionHistory(null);
            const remaining = await getPendingGuestRecordCount();
            if (active) {
              setRecords(localOnly);
              setPendingLocalCount(remaining);
            }
          } catch {
            // Keep existing in-memory records
          }
        }
        setNotice(formatFirestoreUserError(err));
      } finally {
        if (active) {
          setLoadingHistory(false);
          setLoadingSightings(false);
        }
      }
    };

    void hydrate();
    return () => {
      active = false;
    };
  }, [authReady, uid, emailVerified, hydrateTick]);

  const handleSyncNow = async () => {
    const currentUser = auth.currentUser;
    if (!currentUser || !currentUser.emailVerified) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await syncGuestRecordsToCloud(currentUser);
      const loaded = await loadDetectionHistory(currentUser);
      const remaining = await getPendingGuestRecordCount();
      setCloudOffline(false);
      setRecords(loaded);
      setPendingLocalCount(remaining);
      if (res.failed > 0 && res.lastError) {
        setNotice(
          `Synced ${res.migrated} ${res.migrated === 1 ? 'entry' : 'entries'}; ${res.failed} failed: ${res.lastError.slice(0, 360)}`,
        );
      }
    } catch (err) {
      if (isFirestoreOfflineError(err)) setCloudOffline(true);
      setNotice(formatFirestoreUserError(err));
    } finally {
      setSyncing(false);
    }
  };

  const navigate = useCallback(
    (next: AppScreen) => {
      setPreviousScreen(screen);
      setScreen(next);
      if (next !== 'history') {
        setHistoryCategory('All');
      }
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [screen],
  );

  const openSightingsTab = useCallback(
    (nextTab: SightingsTab, nextDraft?: SightingDraft) => {
      setSightingsTab(nextTab);
      if (nextDraft) setSightingDraft(nextDraft);
      navigate('sightings');
    },
    [navigate],
  );

  const handleSignIn = async () => {
    setAuthBusy(true);
    setNotice(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        setNotice(
          `Google sign-in is blocked on this domain (${window.location.hostname}). Add it under Firebase Console > Authentication > Settings > Authorized domains.`,
        );
      } else if (code === 'auth/popup-blocked') {
        setNotice('Your browser blocked the Google sign-in popup. Allow popups for this site and try again.');
      } else {
        setNotice(`Could not complete Google sign-in${code ? ` (${code})` : ''}. Please try again.`);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAuthBusy(true);
    setNotice(null);
    try {
      await signOut(auth);
      setActiveResult(null);
      if (screen === 'results') setScreen('home');
    } catch {
      setNotice('Could not sign out right now. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleUpdatePreferences = async (next: UserPreferences) => {
    setPreferences(next);
    try {
      await saveUserPreferences(user && user.emailVerified ? user : null, next);
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    }
  };

  const openDraftResult = (
    analysis: AnalysisResponse,
    source: DetectionSource,
    image: PreparedImage,
    meta: AnalysisMeta,
  ) => {
    const nowMs = Date.now();
    const draft: DetectionRecord = {
      id: generateSafeId('draft'),
      ...deriveRecordSummary(analysis, source, 'local', false, false),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      imageDataUrl: image.dataUrl,
      thumbnailDataUrl: image.thumbnailDataUrl,
      storageScope: 'local',
    };
    setActiveResult({ record: draft, isPersisted: false, analysis, image, meta });
    setPreviousScreen(source === 'camera' ? 'home' : 'upload');
    setScreen('results');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const runImageAnalysis = async (
    image: PreparedImage,
    source: DetectionSource,
    liveHints?: LiveDetectionHint[],
    options?: { forceCloud?: boolean; skipLocalFallback?: boolean; localOnly?: boolean },
  ) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setAnalyzing(true);
    setAnalysisStage(null);
    setAnalysisError(null);
    setNotice(null);

    const attemptLocalFallback = async (
      fallbackReason: string,
      retryAfterSec: number | null,
      retryAtMs: number | null,
    ): Promise<string | null> => {
      try {
        setAnalysisStage(
          options?.localOnly
            ? 'Loading on-device wildlife classifier…'
            : 'Cloud AI unavailable — switching to on-device wildlife recognition…',
        );
        const { runLocalFallbackDetection } = await import('./lib/localFallbackDetector');
        const localResult = await runLocalFallbackDetection(image, {
          liveHints,
          onProgress: (message) => {
            if (!controller.signal.aborted) {
              setAnalysisStage(message);
            }
          },
        });
        if (controller.signal.aborted) return null;
        openDraftResult(localResult.analysis, source, image, {
          engine: 'local-fallback',
          cached: false,
          model: localResult.modelLabel,
          speciesCatalogSize: localResult.catalogSize,
          verificationLevel: 'local-estimate',
          candidatesByAnimalId: localResult.candidatesByAnimalId,
          fallbackReason,
          retryAfterSec,
          retryAtMs,
        });
        return null;
      } catch (fallbackErr) {
        return fallbackErr instanceof Error
          ? fallbackErr.message
          : 'On-device wildlife recognition model could not be loaded right now.';
      }
    };

    try {
      const imageHash = await ensureImageHash(image);
      if (controller.signal.aborted) return;

      if (options?.localOnly) {
        const fallbackErr = await attemptLocalFallback(
          'Analyzed locally at your request using the on-device wildlife classifier.',
          null,
          null,
        );
        if (fallbackErr !== null && !controller.signal.aborted) {
          setAnalysisError({
            category: 'server',
            message: fallbackErr,
            retryAfterSec: null,
            retryAtMs: null,
            canRetry: true,
            canUseLocalFallback: false,
          });
        }
        return;
      }

      // Fast path: reuse cached cloud identification even if the device is currently offline
      if (!options?.forceCloud) {
        const cached = await lookupCachedAnimalAnalysis(imageHash);
        if (controller.signal.aborted) return;
        if (cached) {
          const { analysis, meta } = cached;
          if (preferences.autoSaveHistory) {
            try {
              const saved = await createDetectionRecord({
                user: user && user.emailVerified ? user : null,
                analysis,
                source,
                imageDataUrl: image.dataUrl,
                thumbnailDataUrl: image.thumbnailDataUrl,
                savePhotoLocally: preferences.savePhotosLocally,
                isSaved: false,
              });
              setRecords((prev) => [saved, ...prev]);
              setActiveResult({ record: saved, isPersisted: true, analysis, image, meta });
              if (saved.storageScope === 'local') {
                setPendingLocalCount((c) => c + 1);
              }
            } catch {
              openDraftResult(analysis, source, image, meta);
              return;
            }
            setPreviousScreen(source === 'camera' ? 'home' : 'upload');
            setScreen('results');
            window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
          } else {
            openDraftResult(analysis, source, image, meta);
          }
          return;
        }
      }

      const { analysis, meta } = await analyzeAnimalImage(
        {
          imageBase64: image.base64,
          mimeType: image.mimeType,
          imageHash,
          liveHints,
          forceCloud: options?.forceCloud,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (preferences.autoSaveHistory) {
        try {
          const saved = await createDetectionRecord({
            user: user && user.emailVerified ? user : null,
            analysis,
            source,
            imageDataUrl: image.dataUrl,
            thumbnailDataUrl: image.thumbnailDataUrl,
            savePhotoLocally: preferences.savePhotosLocally,
            isSaved: false,
          });
          setRecords((prev) => [saved, ...prev]);
          setActiveResult({ record: saved, isPersisted: true, analysis, image, meta });
          if (saved.storageScope === 'local') {
            setPendingLocalCount((c) => c + 1);
          }
        } catch (err) {
          setNotice(`${formatFirestoreUserError(err)} Saved locally on this device so it is not lost.`);
          const localFallback = await createDetectionRecord({
            user: null,
            analysis,
            source,
            imageDataUrl: image.dataUrl,
            thumbnailDataUrl: image.thumbnailDataUrl,
            savePhotoLocally: preferences.savePhotosLocally,
            isSaved: false,
          });
          setRecords((prev) => [localFallback, ...prev]);
          setPendingLocalCount((c) => c + 1);
          setActiveResult({ record: localFallback, isPersisted: true, analysis, image, meta });
        }
        setPreviousScreen(source === 'camera' ? 'home' : 'upload');
        setScreen('results');
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
      } else {
        openDraftResult(analysis, source, image, meta);
      }
    } catch (err) {
      if (controller.signal.aborted) return;

      if (err instanceof AnalysisRequestError) {
        if (err.code === 'CANCELLED') return;

        // Automatically switch to the free on-device wildlife classifier when cloud vision is unavailable
        let fallbackFailureMsg: string | null = null;
        if (err.fallbackRecommended && !options?.skipLocalFallback) {
          fallbackFailureMsg = await attemptLocalFallback(err.message, err.retryAfterSec, err.retryAtMs);
          if (fallbackFailureMsg === null) return;
        }

        if (!controller.signal.aborted) {
          setAnalysisError({
            category: err.category,
            message: fallbackFailureMsg ? `${err.message} ${fallbackFailureMsg}` : err.message,
            retryAfterSec: err.retryAfterSec,
            retryAtMs: err.retryAtMs,
            canRetry: err.canRetry,
            canUseLocalFallback: err.fallbackRecommended && Boolean(options?.skipLocalFallback),
          });
        }
        return;
      }

      const message = err instanceof Error ? err.message : 'Image analysis failed.';
      if (message !== 'Analysis was cancelled.') {
        setAnalysisError({
          category: 'server',
          message,
          retryAfterSec: null,
          retryAtMs: null,
          canRetry: true,
          canUseLocalFallback: true,
        });
      }
    } finally {
      if (abortRef.current === controller) {
        setAnalyzing(false);
        setAnalysisStage(null);
      }
    }
  };

  const handleAnalyzeCapturedFrame = (image: PreparedImage, hints: LiveDetectionHint[]) => {
    setPendingImage(image);
    setScreen('upload');
    void runImageAnalysis(image, 'camera', hints);
  };

  const handleCancelAnalysis = () => {
    abortRef.current?.abort();
    setAnalyzing(false);
    setAnalysisStage(null);
  };

  const persistDraftIfNeeded = async (
    record: DetectionRecord,
    isSaved: boolean,
    userNotes: string,
  ): Promise<DetectionRecord | null> => {
    if (!activeResult || activeResult.isPersisted || !activeResult.analysis) return null;
    const saved = await createDetectionRecord({
      user: user && user.emailVerified ? user : null,
      analysis: activeResult.analysis,
      source: record.source,
      imageDataUrl: activeResult.image?.dataUrl ?? record.imageDataUrl,
      thumbnailDataUrl: activeResult.image?.thumbnailDataUrl ?? record.thumbnailDataUrl,
      savePhotoLocally: preferences.savePhotosLocally,
      isSaved,
      userNotes,
    });
    setRecords((prev) => [saved, ...prev]);
    setActiveResult({
      record: saved,
      isPersisted: true,
      analysis: activeResult.analysis,
      image: activeResult.image,
      meta: activeResult.meta,
    });
    return saved;
  };

  const handleToggleSaveResult = async (record: DetectionRecord, userNotes: string) => {
    setSavingResult(true);
    setNotice(null);
    try {
      if (activeResult && !activeResult.isPersisted) {
        await persistDraftIfNeeded(record, true, userNotes);
        return;
      }
      const updated = await updateDetectionMeta(user && user.emailVerified ? user : null, record, {
        isSaved: !record.isSaved,
        userNotes,
      });
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (activeResult?.record.id === updated.id) {
        setActiveResult({ ...activeResult, record: updated });
      }
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    } finally {
      setSavingResult(false);
    }
  };

  const handleSaveNotes = async (record: DetectionRecord, userNotes: string) => {
    setSavingResult(true);
    setNotice(null);
    try {
      if (activeResult && !activeResult.isPersisted) {
        await persistDraftIfNeeded(record, record.isSaved, userNotes);
        return;
      }
      const updated = await updateDetectionMeta(user && user.emailVerified ? user : null, record, {
        isSaved: record.isSaved,
        userNotes,
      });
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (activeResult?.record.id === updated.id) {
        setActiveResult({ ...activeResult, record: updated });
      }
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    } finally {
      setSavingResult(false);
    }
  };

  const handleToggleBookmarkFromList = async (record: DetectionRecord) => {
    setNotice(null);
    try {
      const updated = await updateDetectionMeta(user && user.emailVerified ? user : null, record, {
        isSaved: !record.isSaved,
      });
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    }
  };

  const handleDeleteRecord = async (record: DetectionRecord) => {
    setNotice(null);
    try {
      await removeDetectionRecord(user && user.emailVerified ? user : null, record);
      setRecords((prev) => prev.filter((r) => r.id !== record.id));
      if (record.storageScope === 'local') {
        setPendingLocalCount((c) => Math.max(0, c - 1));
      }
      if (activeResult?.record.id === record.id) {
        setActiveResult(null);
        setScreen('history');
      }
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    }
  };

  const handleClearHistory = async () => {
    setNotice(null);
    try {
      await clearAllDetectionHistory(user && user.emailVerified ? user : null, records);
      clearClientAnalysisCaches();
      setRecords([]);
      setPendingLocalCount(0);
      setActiveResult(null);
      if (screen === 'results') setScreen('home');
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    }
  };

  const handlePhotosCleared = () => {
    setRecords((prev) =>
      prev.map((r) => ({ ...r, hasLocalPhoto: false, thumbnailDataUrl: null, imageDataUrl: null })),
    );
    if (activeResult) {
      setActiveResult({
        ...activeResult,
        record: {
          ...activeResult.record,
          hasLocalPhoto: false,
          thumbnailDataUrl: null,
          imageDataUrl: null,
        },
      });
    }
  };

  const handleOpenRecord = (record: DetectionRecord) => {
    setActiveResult({ record, isPersisted: true });
    navigate('results');
  };

  const handleBrowseCategory = (category: BiologicalCategory) => {
    setHistoryCategory(category);
    setPreviousScreen('home');
    setScreen('history');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  return (
    <>
      {showSplash && <SplashScreen onFinish={dismissSplash} />}

      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <AppShell
        activeScreen={screen}
        isAdmin={isAdmin}
        onNavigate={navigate}
        onOpenSightingsTab={(t) => openSightingsTab(t)}
      >
        {notice && (
          <div
            role="alert"
            className="mb-5 flex items-start justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs leading-relaxed text-[#78350F]"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>{notice}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {cloudOffline && (
                <button
                  type="button"
                  onClick={() => void handleRetryCloud()}
                  disabled={retryingCloud}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-[#F59E0B]/40 bg-white px-2.5 text-[11px] font-semibold text-[#78350F] transition hover:bg-[#FEF3C7] disabled:opacity-60"
                >
                  <RefreshCw className={`h-3 w-3 ${retryingCloud ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {retryingCloud ? 'Retrying' : 'Retry'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setNotice(null)}
                aria-label="Dismiss message"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#78350F]/70 hover:text-[#78350F]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {screen === 'home' && (
          <HomeScreen
            records={records}
            loadingHistory={loadingHistory}
            mySightings={mySightings}
            loadingSightings={loadingSightings}
            user={user}
            authBusy={authBusy}
            isAdmin={isAdmin}
            onSignIn={() => void handleSignIn()}
            onNavigate={navigate}
            onOpenSightingsTab={(t) => openSightingsTab(t)}
            onOpenRecord={handleOpenRecord}
            onBrowseCategory={handleBrowseCategory}
          />
        )}

        {screen === 'live' && (
          <LiveCameraScreen
            preferences={preferences}
            onBack={() => navigate('home')}
            onGoToUpload={() => navigate('upload')}
            onAnalyzeCapturedFrame={handleAnalyzeCapturedFrame}
          />
        )}

        {screen === 'upload' && (
          <UploadScreen
            analyzing={analyzing}
            analysisStage={analysisStage}
            analysisError={analysisError}
            pendingImage={pendingImage}
            onSelectImage={(img) => {
              setPendingImage(img);
              setAnalysisError(null);
            }}
            onAnalyze={(img) => void runImageAnalysis(img, 'upload')}
            onRetryAnalyze={(img) =>
              void runImageAnalysis(img, 'upload', undefined, { forceCloud: true })
            }
            onRunLocalFallback={(img) =>
              void runImageAnalysis(img, 'upload', undefined, { localOnly: true })
            }
            onCancelAnalysis={handleCancelAnalysis}
            onOpenLiveCamera={() => navigate('live')}
          />
        )}

        {screen === 'results' && activeResult && (
          <ResultsScreen
            record={activeResult.record}
            isPersisted={activeResult.isPersisted}
            imageQualityNotes={activeResult.analysis?.imageQualityNotes}
            analysisMeta={activeResult.meta}
            preferences={preferences}
            saving={savingResult}
            onBack={() => navigate(previousScreen === 'results' ? 'history' : previousScreen)}
            onGoHome={() => navigate('home')}
            onRetryCloud={
              (activeResult.meta?.engine === 'local-fallback' ||
                activeResult.record.animals.some((a) => a.id.startsWith('local_animal_'))) &&
              (activeResult.image || activeResult.record.imageDataUrl)
                ? () => {
                    const existing = activeResult.image;
                    const dataUrl = existing?.dataUrl || activeResult.record.imageDataUrl!;
                    const mimeMatch = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,/);
                    const img: PreparedImage = existing ?? {
                      dataUrl,
                      base64: dataUrl.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, ''),
                      mimeType: (mimeMatch?.[1] as PreparedImage['mimeType']) || 'image/jpeg',
                      thumbnailDataUrl: activeResult.record.thumbnailDataUrl || dataUrl,
                      width: 1024,
                      height: 768,
                    };
                    setPendingImage(img);
                    setScreen('upload');
                    void runImageAnalysis(img, activeResult.record.source, undefined, {
                      forceCloud: true,
                      skipLocalFallback: true,
                    });
                  }
                : undefined
            }
            onAnalyzeAnother={() => {
              setPendingImage(null);
              setAnalysisError(null);
              navigate('upload');
            }}
            onOpenConservation={() => navigate('conservation')}
            onReportSighting={(draft) => openSightingsTab('report', draft)}
            onToggleSave={handleToggleSaveResult}
            onSaveNotes={handleSaveNotes}
            onDelete={handleDeleteRecord}
          />
        )}

        {screen === 'sightings' && (
          <SightingsScreen
            user={user}
            authBusy={authBusy}
            isAdmin={isAdmin}
            initialTab={sightingsTab}
            draft={sightingDraft}
            mySightings={mySightings}
            loadingMine={loadingSightings}
            onClearDraft={() => setSightingDraft(null)}
            onSignIn={() => void handleSignIn()}
            onMySightingsChange={setMySightings}
          />
        )}

        {screen === 'conservation' && (
          <ConservationScreen onOpenSightings={() => openSightingsTab('map')} />
        )}

        {screen === 'history' && (
          <HistoryScreen
            key={historyCategory}
            records={records}
            loading={loadingHistory}
            initialCategory={historyCategory}
            onOpenRecord={handleOpenRecord}
            onToggleBookmark={handleToggleBookmarkFromList}
            onDeleteRecord={handleDeleteRecord}
            onClearHistory={handleClearHistory}
            onGoToUpload={() => navigate('upload')}
          />
        )}

        {screen === 'settings' && (
          <SettingsScreen
            user={user}
            authBusy={authBusy}
            preferences={preferences}
            recordCount={records.length}
            pendingLocalCount={pendingLocalCount}
            syncing={syncing}
            onSignIn={() => void handleSignIn()}
            onSignOut={() => void handleSignOut()}
            onSyncNow={() => void handleSyncNow()}
            onUpdatePreferences={(next) => void handleUpdatePreferences(next)}
            onClearHistory={handleClearHistory}
            onPhotosCleared={handlePhotosCleared}
          />
        )}
      </AppShell>
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FaunexisApp />
    </ErrorBoundary>
  );
}
