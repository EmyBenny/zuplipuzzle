import type {
  CloudAuthState,
  CloudGameAPIType,
  CloudSaveSnapshot,
  LeaderboardEntryDTO,
} from './firebase-sdk';

export type { CloudAuthState, CloudGameAPIType, CloudSaveSnapshot, LeaderboardEntryDTO };

declare global {
  interface Window {
    CloudGameAPI?: CloudGameAPIType;
  }
}

const CLOUD_HINT_KEY = 'zupli_cloud_hint_v1';
const EMAIL_SIGNIN_STORAGE_KEY = 'zupli_email_for_signin_v1';

const SIGNED_OUT_STATE: CloudAuthState = {
  authReady: false,
  signedIn: false,
  uid: null,
  displayName: null,
  email: null,
  photoURL: null,
  emailVerified: false,
};

let realApi: CloudGameAPIType | null = null;
let loadPromise: Promise<CloudGameAPIType> | null = null;

function hasSavedSignInEmail(): string {
  try {
    return (window.localStorage.getItem(EMAIL_SIGNIN_STORAGE_KEY) || '').trim().toLowerCase();
  } catch {
    return '';
  }
}

function detectPendingEmailLinkUrl(): boolean {
  try {
    const search = window.location.search || '';
    return search.includes('mode=signIn') && search.includes('oobCode=');
  } catch {
    return false;
  }
}

function hasPreviousFirebaseSession(): boolean {
  try {
    if (window.localStorage.getItem(CLOUD_HINT_KEY) === '1') return true;
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('firebase:authUser:')) return true;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return false;
}

function updateCloudHint(signedIn: boolean): void {
  try {
    if (signedIn) {
      window.localStorage.setItem(CLOUD_HINT_KEY, '1');
    } else {
      window.localStorage.removeItem(CLOUD_HINT_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadFirebaseSdk(): Promise<CloudGameAPIType> {
  if (realApi) return Promise.resolve(realApi);
  if (!loadPromise) {
    loadPromise = import('./firebase-sdk')
      .then((mod) => {
        const api = mod.default || window.CloudGameAPI;
        if (!api) {
          throw new Error('Cloud sync module failed to initialize.');
        }
        realApi = api;
        window.CloudGameAPI = api;
        return api;
      })
      .catch((err) => {
        loadPromise = null;
        throw err;
      });
  }
  return loadPromise;
}

const lazyCloudApi: CloudGameAPIType = {
  getAuthState: () => (realApi ? realApi.getAuthState() : SIGNED_OUT_STATE),
  getLastSyncAt: () => (realApi ? realApi.getLastSyncAt() : 0),
  isPendingEmailLinkSignIn: () =>
    realApi ? realApi.isPendingEmailLinkSignIn() : detectPendingEmailLinkUrl(),
  getSavedSignInEmail: () =>
    realApi ? realApi.getSavedSignInEmail() : hasSavedSignInEmail(),

  async sendEmailSignInLink(email: string) {
    const api = await loadFirebaseSdk();
    return api.sendEmailSignInLink(email);
  },

  async completeEmailSignInLink(emailOverride?: string) {
    const api = await loadFirebaseSdk();
    return api.completeEmailSignInLink(emailOverride);
  },

  async signInWithGoogle() {
    const api = await loadFirebaseSdk();
    return api.signInWithGoogle();
  },

  async signOutUser() {
    updateCloudHint(false);
    if (!realApi) return;
    await realApi.signOutUser();
  },

  async loadCloudProfile() {
    const api = await loadFirebaseSdk();
    return api.loadCloudProfile();
  },

  async syncUp(snapshot: CloudSaveSnapshot, force = false) {
    if (!realApi && !hasPreviousFirebaseSession()) {
      return { ok: false, reason: 'signed_out' };
    }
    const api = await loadFirebaseSdk();
    return api.syncUp(snapshot, force);
  },

  async fetchLeaderboard(tab, todayKey) {
    const api = await loadFirebaseSdk();
    return api.fetchLeaderboard(tab, todayKey);
  },
};

if (typeof window !== 'undefined') {
  window.CloudGameAPI = lazyCloudApi;
  window.addEventListener('cloud-auth-changed', (ev: Event) => {
    const detail = (ev as CustomEvent<CloudAuthState>).detail;
    if (detail && detail.authReady) {
      updateCloudHint(Boolean(detail.signedIn));
    }
  });

  if (detectPendingEmailLinkUrl()) {
    // Returning from an email sign-in link: load immediately
    void loadFirebaseSdk();
  } else if (hasPreviousFirebaseSession()) {
    // Returning signed-in player: restore cloud session after first paint
    const schedule = () => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(() => {
          void loadFirebaseSdk();
        }, { timeout: 2500 });
      } else {
        window.setTimeout(() => {
          void loadFirebaseSdk();
        }, 1200);
      }
    };
    if (document.readyState === 'complete') {
      schedule();
    } else {
      window.addEventListener('load', schedule, { once: true });
    }
  }
}
