import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { AlertCircle, X } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { SplashScreen } from './components/SplashScreen';
import { analyzeAnimalImage } from './lib/api';
import {
  auth,
  formatFirestoreUserError,
  googleProvider,
  testFirestoreConnection,
} from './lib/firebase';
import type { PreparedImage } from './lib/imageUtils';
import { loadLocalPreferences } from './lib/localStore';
import {
  clearAllDetectionHistory,
  createDetectionRecord,
  ensureUserProfile,
  loadDetectionHistory,
  removeDetectionRecord,
  saveUserPreferences,
  syncGuestRecordsToCloud,
  updateDetectionMeta,
} from './lib/recordsService';
import { deriveRecordSummary, generateSafeId } from './lib/schemaLimits';
import { HistoryScreen } from './screens/HistoryScreen';
import { HomeScreen } from './screens/HomeScreen';
import { LiveCameraScreen } from './screens/LiveCameraScreen';
import { ResultsScreen } from './screens/ResultsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { UploadScreen } from './screens/UploadScreen';
import type {
  AnalysisResponse,
  AppScreen,
  BiologicalCategory,
  DetectionRecord,
  DetectionSource,
  LiveDetectionHint,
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
  const [preferences, setPreferences] = useState<UserPreferences>(() => loadLocalPreferences());

  const [records, setRecords] = useState<DetectionRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);

  const [pendingImage, setPendingImage] = useState<PreparedImage | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [activeResult, setActiveResult] = useState<{
    record: DetectionRecord;
    isPersisted: boolean;
    analysis?: AnalysisResponse;
    image?: PreparedImage | null;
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

  // Verify Firestore connectivity on boot & track Firebase Auth state
  useEffect(() => {
    void testFirestoreConnection();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Load user preferences & detection history whenever verified auth state changes
  const uid = user?.uid ?? null;
  const emailVerified = Boolean(user?.emailVerified);

  useEffect(() => {
    if (!authReady) return;
    let active = true;

    const hydrate = async () => {
      setLoadingHistory(true);
      try {
        const currentUser =
          uid && emailVerified && auth.currentUser?.uid === uid ? auth.currentUser : null;
        if (currentUser) {
          const syncedPrefs = await ensureUserProfile(currentUser);
          if (!active) return;
          setPreferences(syncedPrefs);
          await syncGuestRecordsToCloud(currentUser);
        }
        const loaded = await loadDetectionHistory(currentUser);
        if (!active) return;
        setRecords(loaded);
      } catch (err) {
        if (!active) return;
        setNotice(formatFirestoreUserError(err));
      } finally {
        if (active) setLoadingHistory(false);
      }
    };

    void hydrate();
    return () => {
      active = false;
    };
  }, [authReady, uid, emailVerified]);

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

  const handleSignIn = async () => {
    setAuthBusy(true);
    setNotice(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
        setNotice('Could not complete Google sign-in. Please allow popups and try again.');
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

  const runImageAnalysis = async (
    image: PreparedImage,
    source: DetectionSource,
    liveHints?: LiveDetectionHint[],
  ) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setAnalyzing(true);
    setAnalysisError(null);
    setNotice(null);

    try {
      const analysis = await analyzeAnimalImage(
        {
          imageBase64: image.base64,
          mimeType: image.mimeType,
          liveHints,
        },
        controller.signal,
      );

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
          setActiveResult({ record: saved, isPersisted: true, analysis, image });
        } catch (err) {
          setNotice(formatFirestoreUserError(err));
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
          setActiveResult({ record: draft, isPersisted: false, analysis, image });
        }
      } else {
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
        setActiveResult({ record: draft, isPersisted: false, analysis, image });
      }

      setPreviousScreen(source === 'camera' ? 'home' : 'upload');
      setScreen('results');
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Image analysis failed.';
      if (message !== 'Analysis was cancelled.') {
        setAnalysisError(message);
      }
    } finally {
      setAnalyzing(false);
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
      setRecords([]);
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

      <AppShell activeScreen={screen} onNavigate={navigate}>
        {notice && (
          <div
            role="alert"
            className="mb-5 flex items-start justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs leading-relaxed text-[#78350F]"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>{notice}</p>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss message"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#78350F]/70 hover:text-[#78350F]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {screen === 'home' && (
          <HomeScreen
            records={records}
            loadingHistory={loadingHistory}
            user={user}
            authBusy={authBusy}
            onSignIn={() => void handleSignIn()}
            onNavigate={navigate}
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
            analysisError={analysisError}
            pendingImage={pendingImage}
            onSelectImage={(img) => {
              setPendingImage(img);
              setAnalysisError(null);
            }}
            onAnalyze={(img) => void runImageAnalysis(img, 'upload')}
            onCancelAnalysis={handleCancelAnalysis}
            onOpenLiveCamera={() => navigate('live')}
          />
        )}

        {screen === 'results' && activeResult && (
          <ResultsScreen
            record={activeResult.record}
            isPersisted={activeResult.isPersisted}
            imageQualityNotes={activeResult.analysis?.imageQualityNotes}
            preferences={preferences}
            saving={savingResult}
            onBack={() => navigate(previousScreen === 'results' ? 'history' : previousScreen)}
            onGoHome={() => navigate('home')}
            onAnalyzeAnother={() => {
              setPendingImage(null);
              setAnalysisError(null);
              navigate('upload');
            }}
            onToggleSave={handleToggleSaveResult}
            onSaveNotes={handleSaveNotes}
            onDelete={handleDeleteRecord}
          />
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
            onSignIn={() => void handleSignIn()}
            onSignOut={() => void handleSignOut()}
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
