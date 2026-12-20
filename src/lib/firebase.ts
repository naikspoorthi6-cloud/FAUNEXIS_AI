import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  doc,
  enableNetwork,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
  type FirestoreSettings,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
  if (isBrowser) {
    // Force HTTP long-polling with a 20s timeout so buffering proxies, firewalls,
    // VPNs, and preview iframes do not drop the initial streaming WebChannel.
    const transportSettings: FirestoreSettings = {
      experimentalForceLongPolling: true,
      experimentalLongPollingOptions: { timeoutSeconds: 20 },
    };
    try {
      return initializeFirestore(
        app,
        {
          ...transportSettings,
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
        },
        firebaseConfig.firestoreDatabaseId,
      );
    } catch {
      // Fall back to memory cache if persistent cache or prior init throws
    }
    try {
      return initializeFirestore(
        app,
        { ...transportSettings, localCache: memoryLocalCache() },
        firebaseConfig.firestoreDatabaseId,
      );
    } catch {
      // Fall back to already-initialized instance
    }
  }
  return getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;
export const FIREBASE_STORAGE_BUCKET = (firebaseConfig.storageBucket || '').trim();
export const FIREBASE_STORAGE_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/storage`;
export const FIREBASE_STORAGE_RULES_CONSOLE_URL = `https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/storage/rules`;
export const ADMIN_BOOTSTRAP_EMAIL = 'tech.operations123@gmail.com';
export const ADMIN_BOOTSTRAP_EMAILS = [ADMIN_BOOTSTRAP_EMAIL] as const;
export function isBootstrapAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return ADMIN_BOOTSTRAP_EMAILS.some((entry) => entry.toLowerCase() === normalized);
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const storage = FIREBASE_STORAGE_BUCKET
  ? getStorage(app, `gs://${FIREBASE_STORAGE_BUCKET}`)
  : getStorage(app);
// Prevent Firebase Storage SDK from silently retrying missing-bucket/offline errors for 10 minutes
storage.maxUploadRetryTime = 15_000;
storage.maxOperationRetryTime = 10_000;
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    signedIn: boolean;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providers?: string[];
  };
}

export function isFirestoreOfflineError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  if (code === 'unavailable' || code === 'auth/network-request-failed') {
    return true;
  }
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('client is offline') ||
    lower.includes('could not reach cloud firestore') ||
    lower.includes('network-request-failed') ||
    lower.includes('code=unavailable') ||
    lower.includes("backend didn't respond")
  );
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      signedIn: Boolean(auth.currentUser),
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providers: auth.currentUser?.providerData?.map((p) => p.providerId) ?? [],
    },
  };
  if (isFirestoreOfflineError(error)) {
    console.warn('Firestore offline:', JSON.stringify(errInfo));
  } else {
    console.error('Firestore Error:', JSON.stringify(errInfo));
  }
  throw new Error(JSON.stringify(errInfo));
}

export function formatFirestoreUserError(error: unknown): string {
  if (isFirestoreOfflineError(error)) {
    return 'Could not reach Cloud Firestore right now. You may be offline, or a firewall, VPN, or browser extension may be blocking firestore.googleapis.com. Your local scans stay saved on this device until reconnected.';
  }
  const raw = error instanceof Error ? error.message : String(error);
  let text = raw;
  let detail = '';
  try {
    const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string | null };
    if (parsed?.error) text = parsed.error;
    if (parsed?.operationType) {
      detail = parsed.path ? ` (${parsed.operationType} on ${parsed.path})` : ` (${parsed.operationType})`;
    }
  } catch {
    // Plain error message
  }
  if (text.includes('Quota exceeded')) {
    return 'Cloud database daily quota was reached. Quota resets at midnight Pacific time; your local history remains available on this device.';
  }
  if (text.toLowerCase().includes('permission') || text.includes('insufficient')) {
    return `Permission denied while accessing Firestore${detail}. Please sign out and sign back in with your verified Google account.`;
  }
  return `Could not update Firestore${detail}. ${text.slice(0, 140)}`;
}

let connectionChecked = false;
let connectionOnline = false;
let inFlightConnectionCheck: Promise<boolean> | null = null;

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function runConnectionProbe(forceRetry: boolean, attempt: number): Promise<boolean> {
  try {
    if (forceRetry || attempt > 0) {
      await enableNetwork(db);
    }
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionChecked = true;
    connectionOnline = true;
    return true;
  } catch (error) {
    if (isFirestoreOfflineError(error)) {
      if (attempt === 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        await waitMs(1500);
        return runConnectionProbe(true, 1);
      }
      connectionChecked = false;
      connectionOnline = false;
      console.warn(
        'Firestore connectivity check could not reach the backend. Using local storage until reconnected.',
      );
      return false;
    }
    // Permission denial on probe doc confirms reachable server with active default-deny rules
    connectionChecked = true;
    connectionOnline = true;
    return true;
  }
}

export async function testFirestoreConnection(forceRetry = false): Promise<boolean> {
  if (connectionChecked && connectionOnline && !forceRetry) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    connectionChecked = false;
    connectionOnline = false;
    return false;
  }
  if (inFlightConnectionCheck && !forceRetry) {
    return inFlightConnectionCheck;
  }
  const probe = runConnectionProbe(forceRetry, 0).finally(() => {
    if (inFlightConnectionCheck === probe) {
      inFlightConnectionCheck = null;
    }
  });
  inFlightConnectionCheck = probe;
  return probe;
}
