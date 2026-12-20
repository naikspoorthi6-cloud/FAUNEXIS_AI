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
  fetchSpeciesDetails,
  isAnimalDetailsPopulated,
  lookupCachedAnimalAnalysis,
  makeSpeciesDetailsKey,
  updateCachedAnimalAnalysis,
} from './lib/api';
import {
  isBootstrapAdminEmail,
  auth,
  formatFirestoreUserError,
  googleProvider,
  isFirestoreOfflineError,
  testFirestoreConnection,
} from './lib/firebase';
import { ensureImageHash, type PreparedImage } from './lib/imageUtils';
import { loadLocalPreferences } from './lib/localStore';
import {
  attachPreuploadedPhotoToRecord,
  clearAllDetectionHistory,
  createDetectionRecord,
  ensureUserProfile,
  getPendingGuestRecordCount,
  loadDetectionHistory,
  removeDetectionRecord,
  saveUserPreferences,
  syncGuestRecordsToCloud,
  updateDetectionMeta,
  uploadDetectionPhoto,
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
  const mySightingsReqIdRef = useRef(0);
  const lastSightingsRefreshRef = useRef(0);
  const historyReqIdRef = useRef(0);
  const lastHistoryRefreshRef = useRef(0);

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
    imageHash?: string;
  } | null>(null);
  const [savingResult, setSavingResult] = useState(false);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const detailsAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef(0);
  const pendingNotesByRecordRef = useRef<Map<string, string>>(new Map());
  const backgroundCreateByIdRef = useRef<Map<string, Promise<DetectionRecord | null>>>(new Map());
  const persistedDraftIdsRef = useRef<Set<string>>(new Set());
  const noteSaveLockRef = useRef<Set<string>>(new Set());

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

  // If Firestore timed out transiently while the browser reports online, perform one quiet retry
  const autoCloudRetryDoneRef = useRef(false);
  useEffect(() => {
    if (!cloudOffline) {
      autoCloudRetryDoneRef.current = false;
      return;
    }
    if (!isOnline || autoCloudRetryDoneRef.current) return;
    autoCloudRetryDoneRef.current = true;
    const timer = window.setTimeout(() => {
      void testFirestoreConnection(true).then((reachable) => {
        if (reachable) {
          setCloudOffline(false);
          setNotice(null);
          setHydrateTick((t) => t + 1);
        }
      });
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [cloudOffline, isOnline]);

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
          const myReqId = ++mySightingsReqIdRef.current;
          const [adminFlag, sightings] = await Promise.all([
            checkIsAdmin(currentUser),
            listMySightings(currentUser).catch((err) => {
              console.warn('Could not load submitted sightings:', err);
              return null;
            }),
          ]);
          if (!active) return;
          setIsAdmin(adminFlag);
          if (myReqId === mySightingsReqIdRef.current && sightings !== null) {
            lastSightingsRefreshRef.current = Date.now();
            setMySightings(sightings);
          }
          if (myReqId === mySightingsReqIdRef.current) {
            setLoadingSightings(false);
          }
        } else {
          mySightingsReqIdRef.current += 1;
          lastSightingsRefreshRef.current = 0;
          setIsAdmin(false);
          setMySightings([]);
          setLoadingSightings(false);
        }
        const histReqId = ++historyReqIdRef.current;
        const loaded = await loadDetectionHistory(currentUser);
        const remaining = await getPendingGuestRecordCount();
        if (!active || histReqId !== historyReqIdRef.current) return;
        lastHistoryRefreshRef.current = Date.now();
        setRecords(loaded);
        setPendingLocalCount(remaining);
      } catch (err) {
        if (!active) return;
        if (isFirestoreOfflineError(err)) {
          setCloudOffline(true);
          setPreferences(loadLocalPreferences());
          if (currentUser) {
            const isBootstrapAdmin = isBootstrapAdminEmail(currentUser.email);
            let hasAdminClaim = false;
            if (!isBootstrapAdmin) {
              try {
                const tokenResult = await currentUser.getIdTokenResult();
                hasAdminClaim = tokenResult.claims.admin === true;
              } catch {
                hasAdminClaim = false;
              }
            }
            setIsAdmin(Boolean(isBootstrapAdmin || hasAdminClaim));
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

  const refreshMySightings = useCallback(
    async (force = false) => {
      const currentUser =
        uid && emailVerified && auth.currentUser?.uid === uid ? auth.currentUser : null;
      if (!currentUser) return;
      const now = Date.now();
      if (!force && now - lastSightingsRefreshRef.current < 10_000) return;
      lastSightingsRefreshRef.current = now;
      const reqId = ++mySightingsReqIdRef.current;
      setLoadingSightings(true);
      try {
        const list = await listMySightings(currentUser);
        if (reqId !== mySightingsReqIdRef.current) return;
        setMySightings(list);
      } catch (err) {
        if (reqId !== mySightingsReqIdRef.current) return;
        if (isFirestoreOfflineError(err)) setCloudOffline(true);
        console.warn('Could not refresh submitted sightings:', err);
      } finally {
        if (reqId === mySightingsReqIdRef.current) {
          setLoadingSightings(false);
        }
      }
    },
    [uid, emailVerified],
  );

  const refreshDetectionHistory = useCallback(
    async (force = false) => {
      const currentUser =
        uid && emailVerified && auth.currentUser?.uid === uid ? auth.currentUser : null;
      if (!currentUser) return;
      const now = Date.now();
      if (!force && now - lastHistoryRefreshRef.current < 10_000) return;
      lastHistoryRefreshRef.current = now;
      const reqId = ++historyReqIdRef.current;
      setLoadingHistory(true);
      try {
        const loaded = await loadDetectionHistory(currentUser);
        if (reqId !== historyReqIdRef.current) return;
        setRecords(loaded);
        setActiveResult((prev) => {
          if (!prev || !prev.isPersisted) return prev;
          const fresh = loaded.find((r) => r.id === prev.record.id);
          return fresh ? { ...prev, record: fresh } : prev;
        });
      } catch (err) {
        if (reqId !== historyReqIdRef.current) return;
        if (isFirestoreOfflineError(err)) setCloudOffline(true);
        console.warn('Could not refresh detection history:', err);
      } finally {
        if (reqId === historyReqIdRef.current) {
          setLoadingHistory(false);
        }
      }
    },
    [uid, emailVerified],
  );

  // Keep detection history fresh when returning to the app on another device or tab
  useEffect(() => {
    if (!uid || !emailVerified) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible' && (screen === 'home' || screen === 'history')) {
        void refreshDetectionHistory(false);
      }
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [uid, emailVerified, screen, refreshDetectionHistory]);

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
      if ((next === 'history' || next === 'home') && uid && emailVerified) {
        void refreshDetectionHistory(false);
      }
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [screen, uid, emailVerified, refreshDetectionHistory],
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
    if (authBusy) return;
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
          `Google sign-in is not authorized for this domain (${window.location.hostname}). Please add it in your authentication settings and try again.`,
        );
      } else if (code === 'auth/popup-blocked') {
        setNotice('Your browser blocked the Google sign-in popup. Allow popups for this site and try again.');
      } else if (code === 'auth/network-request-failed') {
        setNotice('Could not reach Google sign-in due to a network issue. Check your connection and try again.');
      } else if (code === 'auth/operation-not-allowed') {
        setNotice('Google sign-in is not currently enabled for this project.');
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
      activeRunIdRef.current += 1;
      detailsAbortRef.current?.abort();
      setDetailsLoading(false);
      setDetailsError(null);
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
    options?: { draftId?: string; imageHash?: string },
  ): DetectionRecord => {
    const nowMs = Date.now();
    const draft: DetectionRecord = {
      id: options?.draftId || generateSafeId('draft'),
      ...deriveRecordSummary(analysis, source, 'local', false, false),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      imageDataUrl: image.dataUrl,
      thumbnailDataUrl: image.thumbnailDataUrl,
      storageScope: 'local',
    };
    setActiveResult({
      record: draft,
      isPersisted: false,
      analysis,
      image,
      meta,
      imageHash: options?.imageHash,
    });
    setPreviousScreen(source === 'camera' ? 'home' : 'upload');
    setScreen('results');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    return draft;
  };

  const mergeSpeciesDetailsIntoAnalysis = (
    analysis: AnalysisResponse,
    detailsByKey: Record<
      string,
      {
        naturalHabitat: string;
        geographicDistribution: string;
        diet: string;
        behaviour?: string;
        generalCharacteristics: string;
        interestingFacts: string[];
        generalThreats?: string[];
        protectionNotes?: string;
      }
    >,
  ): AnalysisResponse => ({
    ...analysis,
    animals: analysis.animals.map((animal) => {
      const key = makeSpeciesDetailsKey(
        animal.scientificName,
        animal.commonName,
        animal.biologicalCategory,
      );
      const entry = detailsByKey[key];
      if (!entry) return animal;
      return {
        ...animal,
        additionalInfo: {
          ...animal.additionalInfo,
          naturalHabitat: entry.naturalHabitat,
          geographicDistribution: entry.geographicDistribution,
          diet: entry.diet,
          ...(entry.behaviour ? { behaviour: entry.behaviour } : {}),
          generalCharacteristics: entry.generalCharacteristics,
          interestingFacts: entry.interestingFacts,
          ...(entry.generalThreats && entry.generalThreats.length > 0
            ? { generalThreats: entry.generalThreats }
            : {}),
          ...(entry.protectionNotes ? { protectionNotes: entry.protectionNotes } : {}),
        },
      };
    }),
  });

  const handleRetryDetails = async () => {
    if (!activeResult?.analysis) return;
    detailsAbortRef.current?.abort();
    const controller = new AbortController();
    detailsAbortRef.current = controller;
    const runId = activeRunIdRef.current;
    const targetRecordId = activeResult.record.id;
    const baseAnalysis = activeResult.analysis;
    const metaModel = activeResult.meta?.model || 'gemini-helium';
    const hash = activeResult.imageHash;

    setDetailsLoading(true);
    setDetailsError(null);
    try {
      const res = await fetchSpeciesDetails(baseAnalysis.animals, controller.signal);
      if (controller.signal.aborted || activeRunIdRef.current !== runId) return;
      const merged = mergeSpeciesDetailsIntoAnalysis(baseAnalysis, res.detailsByKey);
      if (hash) {
        updateCachedAnimalAnalysis(hash, merged, metaModel);
      }
      setActiveResult((prev) => {
        if (!prev || prev.record.id !== targetRecordId) return prev;
        return {
          ...prev,
          analysis: merged,
          record: {
            ...prev.record,
            animals: merged.animals,
          },
        };
      });
    } catch (err) {
      if (controller.signal.aborted || activeRunIdRef.current !== runId) return;
      setDetailsError(
        err instanceof Error ? err.message : 'Could not load species habitat and biology details.',
      );
    } finally {
      if (activeRunIdRef.current === runId) {
        setDetailsLoading(false);
      }
    }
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
          const runId = activeRunIdRef.current + 1;
          activeRunIdRef.current = runId;
          detailsAbortRef.current?.abort();
          setDetailsLoading(false);
          setDetailsError(null);
          setAnalyzing(false);
          setAnalysisStage(null);
          const { analysis, meta } = cached;
          const plannedRecordId = generateSafeId('det');
          const cachedMeta: AnalysisMeta = {
            ...meta,
            timings: {
              ...meta.timings,
              preprocessMs: image.preprocessMs,
            },
          };
          openDraftResult(analysis, source, image, cachedMeta, {
            draftId: plannedRecordId,
            imageHash,
          });
          if (preferences.autoSaveHistory) {
            const verifiedUser = user && user.emailVerified ? user : null;
            const persistPromise = (async (): Promise<DetectionRecord | null> => {
              try {
                if (persistedDraftIdsRef.current.has(plannedRecordId)) {
                  persistedDraftIdsRef.current.delete(plannedRecordId);
                  return null;
                }
                const saved = await createDetectionRecord({
                  user: verifiedUser,
                  analysis,
                  source,
                  recordId: plannedRecordId,
                  imageDataUrl: image.dataUrl,
                  thumbnailDataUrl: image.thumbnailDataUrl,
                  savePhotoLocally: preferences.savePhotosLocally,
                  isSaved: false,
                  userNotes: pendingNotesByRecordRef.current.get(plannedRecordId) ?? '',
                  onPhotoUploadError: (msg) =>
                    setNotice(`Record saved, but the photo could not be uploaded to cloud storage: ${msg}`),
                });
                setRecords((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
                if (saved.storageScope === 'local') {
                  setPendingLocalCount((c) => c + 1);
                }
                if (activeRunIdRef.current === runId) {
                  setActiveResult((prev) => {
                    if (!prev || prev.record.id !== plannedRecordId) return prev;
                    const latestNote = pendingNotesByRecordRef.current.get(plannedRecordId);
                    return {
                      ...prev,
                      record: {
                        ...saved,
                        userNotes:
                          latestNote !== undefined && latestNote.length > 0
                            ? latestNote
                            : saved.userNotes || prev.record.userNotes,
                      },
                      isPersisted: true,
                    };
                  });
                }
                return saved;
              } catch {
                return null;
              } finally {
                backgroundCreateByIdRef.current.delete(plannedRecordId);
              }
            })();
            backgroundCreateByIdRef.current.set(plannedRecordId, persistPromise);
          }
          return;
        }
      }

      const runStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const { analysis: primaryAnalysis, meta } = await analyzeAnimalImage(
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

      const totalToPrimaryMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - runStartMs,
      );
      const needsDetails = primaryAnalysis.animals.some((a) => !isAnimalDetailsPopulated(a));
      const plannedRecordId = generateSafeId('det');
      const runId = activeRunIdRef.current + 1;
      activeRunIdRef.current = runId;

      // Immediately display the primary identification result so the user never waits on background work
      detailsAbortRef.current?.abort();
      const detailsController = new AbortController();
      detailsAbortRef.current = detailsController;
      setDetailsLoading(needsDetails);
      setDetailsError(null);
      setAnalyzing(false);
      setAnalysisStage(null);

      const enrichedMeta: AnalysisMeta = {
        ...meta,
        timings: {
          ...meta.timings,
          preprocessMs: image.preprocessMs,
        },
      };
      openDraftResult(primaryAnalysis, source, image, enrichedMeta, {
        draftId: plannedRecordId,
        imageHash,
      });

      // Run supplementary species details + ImageKit upload in parallel without blocking primary display
      const verifiedUser = user && user.emailVerified ? user : null;
      const shouldAutoSave = preferences.autoSaveHistory;

      const detailsPromise = needsDetails
        ? fetchSpeciesDetails(primaryAnalysis.animals, detailsController.signal)
        : Promise.resolve({ detailsByKey: {}, durationMs: 0, cached: true });

      let uploadMs = 0;
      const uploadPromise =
        shouldAutoSave && verifiedUser
          ? (async () => {
              const uStart = performance.now();
              const outcome = await uploadDetectionPhoto(
                verifiedUser,
                plannedRecordId,
                image.dataUrl,
              );
              uploadMs = Math.round(performance.now() - uStart);
              return outcome;
            })()
          : Promise.resolve(null);

      const [detailsSettled, uploadSettled] = await Promise.allSettled([
        detailsPromise,
        uploadPromise,
      ]);

      let finalAnalysis = primaryAnalysis;
      let detailsDurationMs = 0;
      if (detailsSettled.status === 'fulfilled') {
        detailsDurationMs = detailsSettled.value.durationMs;
        if (needsDetails && Object.keys(detailsSettled.value.detailsByKey).length > 0) {
          finalAnalysis = mergeSpeciesDetailsIntoAnalysis(
            primaryAnalysis,
            detailsSettled.value.detailsByKey,
          );
          updateCachedAnimalAnalysis(imageHash, finalAnalysis, meta.model || 'gemini-helium');
        }
        if (activeRunIdRef.current === runId) {
          setDetailsLoading(false);
          setDetailsError(null);
          setActiveResult((prev) =>
            prev && prev.record.id === plannedRecordId
              ? {
                  ...prev,
                  analysis: finalAnalysis,
                  record: {
                    ...prev.record,
                    animals: finalAnalysis.animals,
                  },
                  meta: {
                    ...enrichedMeta,
                    timings: {
                      ...enrichedMeta.timings,
                      detailsMs: detailsDurationMs,
                      uploadMs,
                    },
                  },
                }
              : prev,
          );
        }
      } else {
        if (!detailsController.signal.aborted && activeRunIdRef.current === runId) {
          setDetailsLoading(false);
          setDetailsError(
            detailsSettled.reason instanceof Error
              ? detailsSettled.reason.message
              : 'Could not load habitat and biology details right now.',
          );
        }
      }

      if (shouldAutoSave) {
        let preuploadedPhoto: { photoUrl: string; photoFileId: string } | null = null;
        if (uploadSettled.status === 'fulfilled' && uploadSettled.value) {
          const outcome = uploadSettled.value;
          if (outcome.uploaded && outcome.photoUrl && outcome.photoFileId) {
            preuploadedPhoto = {
              photoUrl: outcome.photoUrl,
              photoFileId: outcome.photoFileId,
            };
          } else if (outcome.error) {
            setNotice(
              `Record saved, but the photo could not be uploaded to cloud storage: ${outcome.error.message}`,
            );
          }
        } else if (uploadSettled.status === 'rejected') {
          const msg =
            uploadSettled.reason instanceof Error
              ? uploadSettled.reason.message
              : 'Photo upload failed.';
          setNotice(`Record saved, but the photo could not be uploaded to cloud storage: ${msg}`);
        }

        let firestoreMs = 0;
        let profileMs = 0;
        const persistTimings = (t: { profileMs: number; uploadMs: number; firestoreMs: number }) => {
          profileMs = t.profileMs;
          firestoreMs = t.firestoreMs;
        };

        const existingCreate = backgroundCreateByIdRef.current.get(plannedRecordId);
        if (existingCreate) {
          await existingCreate;
        }

        if (persistedDraftIdsRef.current.has(plannedRecordId)) {
          persistedDraftIdsRef.current.delete(plannedRecordId);
          if (verifiedUser && preuploadedPhoto) {
            try {
              await attachPreuploadedPhotoToRecord(verifiedUser, plannedRecordId, preuploadedPhoto);
              const updatedAtMs = Date.now();
              setRecords((prev) =>
                prev.map((r) =>
                  r.id === plannedRecordId
                    ? {
                        ...r,
                        photoUrl: preuploadedPhoto.photoUrl,
                        photoFileId: preuploadedPhoto.photoFileId,
                        updatedAtMs,
                      }
                    : r,
                ),
              );
              if (activeRunIdRef.current === runId) {
                setActiveResult((prev) =>
                  prev && prev.record.id === plannedRecordId
                    ? {
                        ...prev,
                        record: {
                          ...prev.record,
                          photoUrl: preuploadedPhoto.photoUrl,
                          photoFileId: preuploadedPhoto.photoFileId,
                          updatedAtMs,
                        },
                      }
                    : prev,
                );
              }
            } catch (attachErr) {
              setNotice(
                `Record saved, but the photo could not be uploaded to cloud storage: ${formatFirestoreUserError(attachErr)}`,
              );
            }
          }
        } else {
          const pendingNoteAtSave = pendingNotesByRecordRef.current.get(plannedRecordId) ?? '';
          const persistPromise = (async (): Promise<DetectionRecord | null> => {
            try {
              const saved = await createDetectionRecord({
                user: verifiedUser,
                analysis: finalAnalysis,
                source,
                recordId: plannedRecordId,
                imageDataUrl: image.dataUrl,
                thumbnailDataUrl: image.thumbnailDataUrl,
                savePhotoLocally: preferences.savePhotosLocally,
                isSaved: false,
                userNotes: pendingNoteAtSave,
                preuploadedPhoto,
                skipAutoUpload: Boolean(verifiedUser),
                onTimings: persistTimings,
              });
              setRecords((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
              if (saved.storageScope === 'local') {
                setPendingLocalCount((c) => c + 1);
              }
              if (activeRunIdRef.current === runId) {
                setActiveResult((prev) => {
                  if (!prev || prev.record.id !== plannedRecordId) return prev;
                  const latestNote = pendingNotesByRecordRef.current.get(plannedRecordId);
                  return {
                    ...prev,
                    record: {
                      ...saved,
                      userNotes:
                        latestNote !== undefined && latestNote.length > 0
                          ? latestNote
                          : saved.userNotes || prev.record.userNotes,
                    },
                    isPersisted: true,
                    analysis: finalAnalysis,
                    meta: {
                      ...enrichedMeta,
                      timings: {
                        ...enrichedMeta.timings,
                        detailsMs: detailsDurationMs,
                        uploadMs,
                        firestoreMs,
                      },
                    },
                  };
                });
              }
              return saved;
            } catch (err) {
              setNotice(`${formatFirestoreUserError(err)} Saved locally on this device so it is not lost.`);
              const localFallback = await createDetectionRecord({
                user: null,
                analysis: finalAnalysis,
                source,
                recordId: plannedRecordId,
                imageDataUrl: image.dataUrl,
                thumbnailDataUrl: image.thumbnailDataUrl,
                savePhotoLocally: preferences.savePhotosLocally,
                isSaved: false,
                userNotes: pendingNotesByRecordRef.current.get(plannedRecordId) ?? pendingNoteAtSave,
              });
              setRecords((prev) => [localFallback, ...prev.filter((r) => r.id !== localFallback.id)]);
              setPendingLocalCount((c) => c + 1);
              if (activeRunIdRef.current === runId) {
                setActiveResult((prev) =>
                  prev && prev.record.id === plannedRecordId
                    ? { ...prev, record: localFallback, isPersisted: true, analysis: finalAnalysis }
                    : prev,
                );
              }
              return localFallback;
            } finally {
              backgroundCreateByIdRef.current.delete(plannedRecordId);
            }
          })();
          backgroundCreateByIdRef.current.set(plannedRecordId, persistPromise);
          await persistPromise;
        }

        const totalCompleteMs = Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - runStartMs,
        );
        console.info(
          `[FAUNEXIS Perf] complete preprocessMs=${image.preprocessMs ?? 'n/a'} primaryGeminiMs=${meta.timings?.geminiMs ?? 'n/a'} totalToPrimaryMs=${totalToPrimaryMs} detailsMs=${detailsDurationMs} uploadMs=${uploadMs} profileMs=${profileMs} firestoreMs=${firestoreMs} totalCompleteMs=${totalCompleteMs}`,
        );
      } else {
        const totalCompleteMs = Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - runStartMs,
        );
        console.info(
          `[FAUNEXIS Perf] complete (unsaved draft) preprocessMs=${image.preprocessMs ?? 'n/a'} primaryGeminiMs=${meta.timings?.geminiMs ?? 'n/a'} totalToPrimaryMs=${totalToPrimaryMs} detailsMs=${detailsDurationMs} totalCompleteMs=${totalCompleteMs}`,
        );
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

    // Never block a text-note or bookmark save on a slow ImageKit photo upload
    const verifiedUser = user && user.emailVerified ? user : null;
    const reuseId = record.id.startsWith('det_') ? record.id : undefined;
    const createPromise = createDetectionRecord({
      user: verifiedUser,
      analysis: activeResult.analysis,
      source: record.source,
      recordId: reuseId,
      imageDataUrl: activeResult.image?.dataUrl ?? record.imageDataUrl,
      thumbnailDataUrl: activeResult.image?.thumbnailDataUrl ?? record.thumbnailDataUrl,
      savePhotoLocally: preferences.savePhotosLocally,
      isSaved,
      userNotes,
      skipAutoUpload: Boolean(verifiedUser),
    });
    if (reuseId) {
      backgroundCreateByIdRef.current.set(reuseId, createPromise);
    }
    try {
      const saved = await createPromise;
      persistedDraftIdsRef.current.add(saved.id);
      setRecords((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      if (saved.storageScope === 'local') {
        setPendingLocalCount((c) => c + 1);
      }
      setActiveResult((prev) => {
        if (!prev || prev.record.id !== record.id) return prev;
        return {
          ...prev,
          record: saved,
          isPersisted: true,
          analysis: prev.analysis,
          image: prev.image,
          meta: prev.meta,
        };
      });
      return saved;
    } finally {
      if (reuseId) {
        backgroundCreateByIdRef.current.delete(reuseId);
      }
    }
  };

  const handleToggleSaveResult = async (record: DetectionRecord, userNotes: string) => {
    setSavingResult(true);
    setNotice(null);
    try {
      const pendingCreate = backgroundCreateByIdRef.current.get(record.id);
      const targetRecord = pendingCreate ? (await pendingCreate) ?? record : record;
      if (!pendingCreate && activeResult && !activeResult.isPersisted) {
        await persistDraftIfNeeded(targetRecord, true, userNotes);
        return;
      }
      const updated = await updateDetectionMeta(
        user && user.emailVerified ? user : null,
        targetRecord,
        {
          isSaved: !targetRecord.isSaved,
          userNotes,
        },
      );
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setActiveResult((prev) =>
        prev && prev.record.id === updated.id ? { ...prev, record: updated, isPersisted: true } : prev,
      );
    } catch (err) {
      setNotice(formatFirestoreUserError(err));
    } finally {
      setSavingResult(false);
    }
  };

  const handleSaveNotes = async (
    record: DetectionRecord,
    userNotes: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const cleanNotes = userNotes.trim();
    if (noteSaveLockRef.current.has(record.id)) {
      return { ok: false, error: 'Already saving your note. Please wait a moment.' };
    }
    noteSaveLockRef.current.add(record.id);
    setNotice(null);

    try {
      const verifiedUser = user && user.emailVerified ? user : null;
      const inFlightCreate = backgroundCreateByIdRef.current.get(record.id);

      // If this record is currently being saved in the background right after identification,
      // wait briefly for that exact document (avoiding duplicate records/uploads) and update only the note.
      if (inFlightCreate) {
        pendingNotesByRecordRef.current.set(record.id, cleanNotes);
        const created = await inFlightCreate;
        if (created) {
          if (created.userNotes === cleanNotes) {
            pendingNotesByRecordRef.current.delete(record.id);
            return { ok: true };
          }
          const updated = await updateDetectionMeta(verifiedUser, created, {
            isSaved: created.isSaved,
            userNotes: cleanNotes,
          });
          pendingNotesByRecordRef.current.delete(record.id);
          setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          setActiveResult((prev) =>
            prev && prev.record.id === updated.id
              ? { ...prev, record: updated, isPersisted: true }
              : prev,
          );
          return { ok: true };
        }
      }

      // If the record is an unsaved draft (e.g., auto-save disabled or local fallback), save it without blocking on photo upload.
      if (activeResult && activeResult.record.id === record.id && !activeResult.isPersisted) {
        const saved = await persistDraftIfNeeded(record, record.isSaved, cleanNotes);
        if (!saved) {
          return { ok: false, error: 'Could not save this note right now. Please try again.' };
        }
        pendingNotesByRecordRef.current.delete(record.id);
        return { ok: true };
      }

      // Normal fast path: single direct updateDoc on the existing Firestore record (~100–600 ms)
      const updated = await updateDetectionMeta(verifiedUser, record, {
        isSaved: record.isSaved,
        userNotes: cleanNotes,
      });
      pendingNotesByRecordRef.current.delete(record.id);
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setActiveResult((prev) =>
        prev && prev.record.id === updated.id ? { ...prev, record: updated } : prev,
      );
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof Error &&
        (err.name === 'FirestoreWriteTimeoutError' ||
          err.message.startsWith('You appear to be offline.'))
          ? err.message
          : formatFirestoreUserError(err);
      return { ok: false, error: msg };
    } finally {
      noteSaveLockRef.current.delete(record.id);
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
    activeRunIdRef.current += 1;
    detailsAbortRef.current?.abort();
    setDetailsLoading(false);
    setDetailsError(null);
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
            user={user}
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
            onRecordUpdated={(updated) => {
              setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
              setActiveResult((prev) =>
                prev && prev.record.id === updated.id ? { ...prev, record: updated } : prev,
              );
            }}
            detailsLoading={detailsLoading}
            detailsError={detailsError}
            onRetryDetails={() => void handleRetryDetails()}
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
            onRefreshMySightings={(force) => refreshMySightings(force)}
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
            onRefreshHistory={
              user && user.emailVerified ? () => void refreshDetectionHistory(true) : undefined
            }
          />
        )}

        {screen === 'settings' && (
          <SettingsScreen
            user={user}
            authBusy={authBusy}
            isAdmin={isAdmin}
            isOnline={isOnline}
            cloudOffline={cloudOffline}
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
