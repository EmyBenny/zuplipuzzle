import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  setPersistence,
  signInWithEmailLink,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface CloudSaveSnapshot {
  displayName: string;
  avatarId: string;
  highestLevel: number;
  completedCount: number;
  totalStars: number;
  coins: number;
  gems: number;
  hints: number;
  undos: number;
  shuffles: number;
  extraTubes: number;
  equippedTheme: string;
  equippedTube: string;
  equippedBackground: string;
  ownedThemes: string[];
  ownedTubes: string[];
  ownedBackgrounds: string[];
  unlockedAchievements: string[];
  loginStreak: number;
  lastLoginClaimDate: string;
  dailyAdDateKey: string;
  dailyAdCount: number;
  bestTimeMs: number;
  dailyDateKey: string;
  dailyScore: number;
  dailyCompletedCount: number;
  totalWins: number;
  totalPours: number;
  levelStarsJson: string;
}

export interface LeaderboardEntryDTO {
  uid: string;
  displayName: string;
  avatarId: string;
  highestLevel: number;
  completedCount: number;
  totalStars: number;
  bestTimeMs: number;
  dailyDateKey: string;
  dailyScore: number;
  updatedAt?: unknown;
}

export interface CloudAuthState {
  authReady: boolean;
  signedIn: boolean;
  uid: string | null;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
  emailVerified: boolean;
}

const app = initializeApp(firebaseConfig);
// Use auto-detect long polling so Firestore works reliably in sandboxed iframes/proxies
export const db = initializeFirestore(
  app,
  {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
  },
  firebaseConfig.firestoreDatabaseId,
);
export const auth = getAuth(app);
const persistenceReady: Promise<void> = setPersistence(auth, browserLocalPersistence).catch(
  (err) => {
    console.warn('Could not enable local auth persistence:', err);
  },
);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
const EMAIL_SIGNIN_STORAGE_KEY = 'zupli_email_for_signin_v1';

function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase().slice(0, 160) : '';
}

function isValidEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

function getSavedSignInEmail(): string {
  try {
    return normalizeEmail(window.localStorage.getItem(EMAIL_SIGNIN_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

function saveSignInEmail(email: string): void {
  try {
    if (email) {
      window.localStorage.setItem(EMAIL_SIGNIN_STORAGE_KEY, email);
    } else {
      window.localStorage.removeItem(EMAIL_SIGNIN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy mode errors
  }
}

function clearEmailLinkParamsFromUrl(): void {
  try {
    const cleanUrl = `${window.location.origin}${window.location.pathname}`;
    window.history.replaceState({}, document.title, cleanUrl);
  } catch {
    // Ignore history API restrictions
  }
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const hasValidFirebaseConfig = Boolean(
  firebaseConfig.projectId &&
    firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.firestoreDatabaseId,
);
if (!hasValidFirebaseConfig) {
  console.warn('Cloud sync unavailable: incomplete Firebase configuration.');
}

// -----------------------------------------------------------------
// Strict Sanitization Helpers (Matches firebase-blueprint.json)
// -----------------------------------------------------------------
function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? Math.floor(val) : fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSlug(val: unknown, fallback: string, maxLen = 24): string {
  const raw = typeof val === 'string' ? val.toLowerCase().trim() : '';
  const cleaned = raw.replace(/[^a-z0-9_-]/g, '').slice(0, maxLen);
  return cleaned.length >= 1 ? cleaned : fallback;
}

function sanitizeAvatarId(val: unknown, fallback = 'alchemist'): string {
  const raw = typeof val === 'string' ? val.trim() : '';
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  return cleaned.length >= 1 ? cleaned : fallback;
}

function sanitizeDisplayName(val: unknown, fallback = 'Player'): string {
  const raw = typeof val === 'string' ? val.trim().replace(/\s+/g, ' ') : '';
  const sliced = raw.slice(0, 32);
  return sliced.length >= 1 ? sliced : fallback.slice(0, 32);
}

function sanitizeDateKey(val: unknown): string {
  const raw = typeof val === 'string' ? val.trim() : '';
  return raw.replace(/[^0-9-]/g, '').slice(0, 16);
}

function sanitizeStringList(
  arr: unknown,
  minLen: number,
  maxLen: number,
  fallbackItem?: string,
): string[] {
  const out: string[] = [];
  if (Array.isArray(arr)) {
    const seen = new Set<string>();
    for (const item of arr) {
      if (typeof item === 'string') {
        const clean = item.trim().slice(0, 36);
        if (clean.length > 0 && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
          if (out.length >= maxLen) break;
        }
      }
    }
  }
  if (out.length < minLen && fallbackItem) {
    out.push(fallbackItem);
  }
  return out;
}

function buildSanitizedSnapshot(raw: CloudSaveSnapshot, user: User) {
  const defaultName = user.displayName ? user.displayName.split(' ')[0] : 'Player';
  const levelStarsJson =
    typeof raw.levelStarsJson === 'string' && raw.levelStarsJson.length <= 32000
      ? raw.levelStarsJson
      : '{}';

  return {
    uid: user.uid,
    displayName: sanitizeDisplayName(raw.displayName, defaultName),
    avatarId: sanitizeAvatarId(raw.avatarId, 'alchemist'),
    highestLevel: clampInt(raw.highestLevel, 1, 5000, 1),
    completedCount: clampInt(raw.completedCount, 0, 5000, 0),
    totalStars: clampInt(raw.totalStars, 0, 25000, 0),
    coins: clampInt(raw.coins, 0, 9999999, 0),
    gems: clampInt(raw.gems, 0, 999999, 0),
    hints: clampInt(raw.hints, 0, 9999, 0),
    undos: clampInt(raw.undos, 0, 9999, 0),
    shuffles: clampInt(raw.shuffles, 0, 9999, 0),
    extraTubes: clampInt(raw.extraTubes, 0, 999, 0),
    equippedTheme: sanitizeSlug(raw.equippedTheme, 'classic', 24),
    equippedTube: sanitizeSlug(raw.equippedTube, 'classic', 24),
    equippedBackground: sanitizeSlug(raw.equippedBackground, 'aurora', 24),
    ownedThemes: sanitizeStringList(raw.ownedThemes, 1, 30, 'classic'),
    ownedTubes: sanitizeStringList(raw.ownedTubes, 1, 20, 'classic'),
    ownedBackgrounds: sanitizeStringList(raw.ownedBackgrounds, 1, 20, 'aurora'),
    unlockedAchievements: sanitizeStringList(raw.unlockedAchievements, 0, 60),
    loginStreak: clampInt(raw.loginStreak, 0, 3650, 0),
    lastLoginClaimDate: sanitizeDateKey(raw.lastLoginClaimDate),
    dailyAdDateKey: sanitizeDateKey(raw.dailyAdDateKey),
    dailyAdCount: clampInt(raw.dailyAdCount, 0, 20, 0),
    bestTimeMs: clampInt(raw.bestTimeMs, 0, 36000000, 0),
    dailyDateKey: sanitizeDateKey(raw.dailyDateKey),
    dailyScore: clampInt(raw.dailyScore, 0, 1000000, 0),
    dailyCompletedCount: clampInt(raw.dailyCompletedCount, 0, 5000, 0),
    totalWins: clampInt(raw.totalWins, 0, 100000, 0),
    totalPours: clampInt(raw.totalPours, 0, 1000000, 0),
    levelStarsJson,
  };
}

let authReady = false;
let currentUser: User | null = null;
let syncTimer: number | null = null;
let pendingSnapshot: CloudSaveSnapshot | null = null;
let lastSyncedHash = '';
let lastSyncAt = 0;

function getAuthState(): CloudAuthState {
  return {
    authReady,
    signedIn: !!currentUser,
    uid: currentUser?.uid ?? null,
    displayName: currentUser?.displayName ?? null,
    email: currentUser?.email ?? null,
    photoURL: currentUser?.photoURL ?? null,
    emailVerified: !!currentUser?.emailVerified,
  };
}

function emitAuthState(): void {
  const detail = getAuthState();
  window.dispatchEvent(new CustomEvent<CloudAuthState>('cloud-auth-changed', { detail }));
}

let pendingEmailLink = false;
try {
  pendingEmailLink =
    typeof window !== 'undefined' && isSignInWithEmailLink(auth, window.location.href);
} catch {
  pendingEmailLink = false;
}

function emitCustomEvent<T>(name: string, detail: T): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<T>(name, { detail }));
  }
}

onAuthStateChanged(auth, (user) => {
  currentUser = user;
  authReady = true;
  if (!user) {
    lastSyncedHash = '';
    if (syncTimer !== null) {
      window.clearTimeout(syncTimer);
      syncTimer = null;
    }
  }
  emitAuthState();
});

if (pendingEmailLink) {
  const savedEmail = getSavedSignInEmail();
  if (savedEmail && isValidEmailFormat(savedEmail)) {
    persistenceReady
      .then(() => signInWithEmailLink(auth, savedEmail, window.location.href))
      .then((result) => {
        pendingEmailLink = false;
        saveSignInEmail('');
        clearEmailLinkParamsFromUrl();
        currentUser = result.user;
        authReady = true;
        emitAuthState();
        emitCustomEvent('cloud-email-link-complete', {
          ok: true,
          email: result.user.email ?? savedEmail,
        });
      })
      .catch((err: unknown) => {
        const code =
          err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        emitCustomEvent('cloud-email-link-complete', {
          ok: false,
          code,
        });
      });
  } else {
    window.setTimeout(() => {
      emitCustomEvent('cloud-email-link-needs-email', { pending: true });
    }, 50);
  }
}

async function flushSync(force = false): Promise<{ ok: boolean; syncedAt?: number; reason?: string }> {
  const user = auth.currentUser;
  if (!user) return { ok: false, reason: 'signed_out' };
  if (!user.emailVerified) return { ok: false, reason: 'unverified_email' };
  const snapshot = pendingSnapshot;
  if (!snapshot) return { ok: false, reason: 'no_snapshot' };

  const clean = buildSanitizedSnapshot(snapshot, user);
  const hash = JSON.stringify(clean);
  if (!force && hash === lastSyncedHash) {
    return { ok: true, syncedAt: lastSyncAt, reason: 'unchanged' };
  }

  const userPath = `users/${user.uid}`;
  const lbPath = `leaderboard/${user.uid}`;
  try {
    await setDoc(doc(db, 'users', user.uid), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  try {
    await setDoc(doc(db, 'leaderboard', user.uid), {
      uid: clean.uid,
      displayName: clean.displayName,
      avatarId: clean.avatarId,
      highestLevel: clean.highestLevel,
      completedCount: clean.completedCount,
      totalStars: clean.totalStars,
      bestTimeMs: clean.bestTimeMs,
      dailyDateKey: clean.dailyDateKey,
      dailyScore: clean.dailyScore,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, lbPath);
  }

  lastSyncedHash = hash;
  lastSyncAt = Date.now();
  return { ok: true, syncedAt: lastSyncAt };
}

export interface CloudGameAPIType {
  getAuthState: () => CloudAuthState;
  getLastSyncAt: () => number;
  isPendingEmailLinkSignIn: () => boolean;
  getSavedSignInEmail: () => string;
  sendEmailSignInLink: (email: string) => Promise<{ ok: boolean; email: string }>;
  completeEmailSignInLink: (emailOverride?: string) => Promise<CloudAuthState>;
  signInWithGoogle: () => Promise<CloudAuthState>;
  signOutUser: () => Promise<void>;
  loadCloudProfile: () => Promise<Partial<CloudSaveSnapshot> | null>;
  syncUp: (snapshot: CloudSaveSnapshot, force?: boolean) => Promise<{ ok: boolean; syncedAt?: number; reason?: string }>;
  fetchLeaderboard: (
    tab: 'levels' | 'time' | 'daily',
    todayKey?: string,
  ) => Promise<LeaderboardEntryDTO[]>;
}

const CloudGameAPI: CloudGameAPIType = {
  getAuthState,
  getLastSyncAt: () => lastSyncAt,
  isPendingEmailLinkSignIn: () => pendingEmailLink,
  getSavedSignInEmail,

  async sendEmailSignInLink(rawEmail: string): Promise<{ ok: boolean; email: string }> {
    const email = normalizeEmail(rawEmail);
    if (!isValidEmailFormat(email)) {
      const err = new Error('Please enter a valid email address.') as Error & { code?: string };
      err.code = 'auth/invalid-email';
      throw err;
    }
    await persistenceReady;
    const continueUrl = `${window.location.origin}${window.location.pathname}`;
    await sendSignInLinkToEmail(auth, email, {
      url: continueUrl,
      handleCodeInApp: true,
    });
    saveSignInEmail(email);
    return { ok: true, email };
  },

  async completeEmailSignInLink(emailOverride?: string): Promise<CloudAuthState> {
    const email = normalizeEmail(emailOverride || getSavedSignInEmail());
    if (!isValidEmailFormat(email)) {
      const err = new Error('Please enter the email address you requested the link with.') as Error & {
        code?: string;
      };
      err.code = 'auth/invalid-email';
      throw err;
    }
    if (!isSignInWithEmailLink(auth, window.location.href)) {
      const err = new Error('This sign-in link has expired or is no longer active.') as Error & {
        code?: string;
      };
      err.code = 'auth/invalid-action-code';
      throw err;
    }
    await persistenceReady;
    const result = await signInWithEmailLink(auth, email, window.location.href);
    pendingEmailLink = false;
    saveSignInEmail('');
    clearEmailLinkParamsFromUrl();
    currentUser = result.user;
    authReady = true;
    emitAuthState();
    return getAuthState();
  },

  async signInWithGoogle(): Promise<CloudAuthState> {
    await persistenceReady;
    const result = await signInWithPopup(auth, googleProvider);
    currentUser = result.user;
    authReady = true;
    emitAuthState();
    return getAuthState();
  },

  async signOutUser(): Promise<void> {
    if (syncTimer !== null) {
      window.clearTimeout(syncTimer);
      syncTimer = null;
    }
    pendingSnapshot = null;
    lastSyncedHash = '';
    await signOut(auth);
  },

  async loadCloudProfile(): Promise<Partial<CloudSaveSnapshot> | null> {
    const user = auth.currentUser;
    if (!user) return null;
    const docPath = `users/${user.uid}`;
    try {
      const snap = await getDoc(doc(db, 'users', user.uid));
      if (!snap.exists()) return null;
      return snap.data() as Partial<CloudSaveSnapshot>;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, docPath);
    }
  },

  syncUp(snapshot: CloudSaveSnapshot, force = false) {
    pendingSnapshot = snapshot;
    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
      return Promise.resolve({ ok: false, reason: !user ? 'signed_out' : 'unverified_email' });
    }
    if (force) {
      if (syncTimer !== null) {
        window.clearTimeout(syncTimer);
        syncTimer = null;
      }
      return flushSync(true);
    }
    return new Promise((resolve) => {
      if (syncTimer !== null) {
        window.clearTimeout(syncTimer);
      }
      syncTimer = window.setTimeout(() => {
        syncTimer = null;
        flushSync(false).then(resolve).catch((err) => {
          console.warn('Cloud sync deferred:', err);
          resolve({ ok: false, reason: 'error' });
        });
      }, 1500);
    });
  },

  async fetchLeaderboard(
    tab: 'levels' | 'time' | 'daily',
    todayKey?: string,
  ): Promise<LeaderboardEntryDTO[]> {
    const lbCol = collection(db, 'leaderboard');
    const colPath = 'leaderboard';
    try {
      let q;
      if (tab === 'time') {
        q = query(lbCol, where('bestTimeMs', '>', 0), orderBy('bestTimeMs', 'asc'), limit(25));
      } else if (tab === 'daily') {
        const key = sanitizeDateKey(todayKey || new Date().toISOString().slice(0, 10));
        q = query(lbCol, where('dailyDateKey', '==', key), orderBy('dailyScore', 'desc'), limit(25));
      } else {
        q = query(lbCol, orderBy('highestLevel', 'desc'), limit(25));
      }
      const snap = await getDocs(q);
      const rows: LeaderboardEntryDTO[] = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Partial<LeaderboardEntryDTO>;
        if (!d || typeof d.uid !== 'string') return;
        rows.push({
          uid: d.uid,
          displayName: typeof d.displayName === 'string' ? d.displayName : 'Player',
          avatarId: typeof d.avatarId === 'string' ? d.avatarId : 'alchemist',
          highestLevel: clampInt(d.highestLevel, 1, 5000, 1),
          completedCount: clampInt(d.completedCount, 0, 5000, 0),
          totalStars: clampInt(d.totalStars, 0, 25000, 0),
          bestTimeMs: clampInt(d.bestTimeMs, 0, 36000000, 0),
          dailyDateKey: typeof d.dailyDateKey === 'string' ? d.dailyDateKey : '',
          dailyScore: clampInt(d.dailyScore, 0, 1000000, 0),
        });
      });
      if (tab === 'levels') {
        rows.sort((a, b) => (b.highestLevel - a.highestLevel) || (b.totalStars - a.totalStars));
      }
      return rows;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, colPath);
    }
  },
};

declare global {
  interface Window {
    CloudGameAPI?: CloudGameAPIType;
  }
}

window.CloudGameAPI = CloudGameAPI;
emitAuthState();

export default CloudGameAPI;
