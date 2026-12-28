/*
 * Zupli Colour Puzzle — Multi-Provider Ad Adapter
 *
 * Supports:
 * 1. Native Android / iOS via Google AdMob (Capacitor @capacitor-community/admob
 *    or Cordova AdMob Plus). Add bidding partners inside AdMob Mediation for the
 *    highest eCPM (AppLovin MAX, Unity LevelPlay, Meta Audience Network,
 *    Mintegral, Pangle).
 * 2. Web / PWA via Google AdSense H5 Games Ads (`adBreak` / `adConfig`).
 * 3. Safe preview fallback when running locally or before publisher IDs are set.
 */

export type AdPlacement = 'double' | 'shop' | 'fail' | 'hint' | 'booster' | 'level_next';
export type AdProviderName = 'admob-capacitor' | 'admob-cordova' | 'adsense-h5' | 'adsterra-smartlink' | 'preview';

export interface AdResult {
  shown: boolean;
  rewarded: boolean;
  dismissed: boolean;
  provider: AdProviderName;
  fallback: boolean;
  reason?: string;
}

interface PluginListenerHandle {
  remove: () => Promise<void> | void;
}

interface CapacitorAdMobPlugin {
  initialize?: (options?: Record<string, unknown>) => Promise<void>;
  prepareRewardVideoAd?: (options: { adId: string; isTesting?: boolean }) => Promise<unknown>;
  showRewardVideoAd?: () => Promise<{ type?: string; amount?: number } | void>;
  prepareInterstitial?: (options: { adId: string; isTesting?: boolean }) => Promise<unknown>;
  showInterstitial?: () => Promise<void>;
  addListener?: (
    eventName: string,
    listenerFunc: (info?: Record<string, unknown>) => void,
  ) => Promise<PluginListenerHandle> | PluginListenerHandle;
}

interface CordovaAdMob {
  RewardedAd?: new (opts: { adUnitId: string }) => {
    load: () => Promise<void>;
    show: () => Promise<void>;
    on?: (event: string, cb: () => void) => void;
  };
  InterstitialAd?: new (opts: { adUnitId: string }) => {
    load: () => Promise<void>;
    show: () => Promise<void>;
  };
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        AdMob?: CapacitorAdMobPlugin;
      };
    };
    admob?: CordovaAdMob;
    adsbygoogle?: unknown[];
    adBreak?: (opts: Record<string, unknown>) => void;
    adConfig?: (opts: Record<string, unknown>) => void;
    ZupliAds?: ZupliAdsAPI;
  }
}

export interface ZupliAdsAPI {
  getProvider: () => AdProviderName;
  getAdsterraDirectLink: () => string | null;
  isLiveConfigured: () => boolean;
  init: (soundMuted?: boolean) => Promise<void>;
  preloadRewarded: () => Promise<void>;
  showRewarded: (
    placement: AdPlacement,
    opts?: { amount?: number; onBeforeAd?: () => void; onAfterAd?: () => void },
  ) => Promise<AdResult>;
  maybeShowInterstitial: (opts: {
    levelNumber: number;
    soundMuted?: boolean;
    onBeforeAd?: () => void;
    onAfterAd?: () => void;
  }) => Promise<AdResult>;
}

const env = (import.meta.env ?? {}) as Record<string, string | undefined>;

const ADS_CONFIG = {
  adsenseClientId: (env.VITE_ADSENSE_CLIENT_ID || '').trim(),
  adsterraDirectLink: (env.VITE_ADSTERRA_DIRECT_LINK || '').trim(),
  admobAppId: (env.VITE_ADMOB_APP_ID || '').trim(),
  admobRewardedUnitId: (env.VITE_ADMOB_REWARDED_UNIT_ID || '').trim(),
  admobInterstitialUnitId: (env.VITE_ADMOB_INTERSTITIAL_UNIT_ID || '').trim(),
  testMode: (env.VITE_AD_TEST_MODE || 'true').toLowerCase() !== 'false',
  // Retention-safe interstitial frequency rules:
  minLevelForInterstitial: 6,
  levelsBetweenInterstitials: 3,
  minInterstitialGapMs: 90_000,
};

let initialized = false;
let adsenseLoaded = false;
let rewardedPreloaded = false;
let interstitialPreloaded = false;
let isShowingAd = false;
let lastInterstitialAt = 0;
let levelsSinceLastInterstitial = 0;

function isValidAdSenseClientId(id: string): boolean {
  return /^ca-pub-\d{10,20}$/.test(id);
}

function getCapacitorAdMob(): CapacitorAdMobPlugin | null {
  const plugin = window.Capacitor?.Plugins?.AdMob;
  if (plugin && typeof plugin.prepareRewardVideoAd === 'function' && typeof plugin.showRewardVideoAd === 'function') {
    return plugin;
  }
  return null;
}

function getCordovaAdMob(): CordovaAdMob | null {
  if (window.admob && typeof window.admob.RewardedAd === 'function') {
    return window.admob;
  }
  return null;
}

function getAdsterraDirectLink(): string | null {
  const raw = ADS_CONFIG.adsterraDirectLink;
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function getProvider(): AdProviderName {
  if (getCapacitorAdMob() && ADS_CONFIG.admobRewardedUnitId) {
    return 'admob-capacitor';
  }
  if (getCordovaAdMob() && ADS_CONFIG.admobRewardedUnitId) {
    return 'admob-cordova';
  }
  if (isValidAdSenseClientId(ADS_CONFIG.adsenseClientId)) {
    return 'adsense-h5';
  }
  if (getAdsterraDirectLink()) {
    return 'adsterra-smartlink';
  }
  return 'preview';
}

function isLiveConfigured(): boolean {
  return getProvider() !== 'preview';
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallbackValue: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = window.setTimeout(() => resolve(fallbackValue), ms);
    promise
      .then((v) => {
        window.clearTimeout(timer);
        resolve(v);
      })
      .catch(() => {
        window.clearTimeout(timer);
        resolve(fallbackValue);
      });
  });
}

function ensureAdSenseScript(soundMuted: boolean): Promise<boolean> {
  if (!isValidAdSenseClientId(ADS_CONFIG.adsenseClientId)) {
    return Promise.resolve(false);
  }
  if (adsenseLoaded && typeof window.adBreak === 'function') {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    window.adsbygoogle = window.adsbygoogle || [];
    window.adBreak = window.adBreak || function adBreakStub(o: Record<string, unknown>) {
      window.adsbygoogle!.push(o);
    };
    window.adConfig = window.adConfig || function adConfigStub(o: Record<string, unknown>) {
      window.adsbygoogle!.push(o);
    };

    const existing = document.querySelector<HTMLScriptElement>('script[data-zupli-adsense="1"]');
    if (existing) {
      adsenseLoaded = true;
      window.adConfig({ preloadAdBreaks: 'on', sound: soundMuted ? 'off' : 'on' });
      resolve(true);
      return;
    }

    const script = document.createElement('script');
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.dataset.zupliAdsense = '1';
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ADS_CONFIG.adsenseClientId)}`;
    if (ADS_CONFIG.testMode) {
      script.dataset.adbreakTest = 'on';
    }

    const timeout = window.setTimeout(() => resolve(false), 6000);
    script.onload = () => {
      window.clearTimeout(timeout);
      adsenseLoaded = true;
      window.adConfig?.({ preloadAdBreaks: 'on', sound: soundMuted ? 'off' : 'on' });
      resolve(true);
    };
    script.onerror = () => {
      window.clearTimeout(timeout);
      resolve(false);
    };
    document.head.appendChild(script);
  });
}

async function preloadRewarded(): Promise<void> {
  const capAdMob = getCapacitorAdMob();
  if (capAdMob && ADS_CONFIG.admobRewardedUnitId && !rewardedPreloaded) {
    try {
      await capAdMob.prepareRewardVideoAd?.({
        adId: ADS_CONFIG.admobRewardedUnitId,
        isTesting: ADS_CONFIG.testMode,
      });
      rewardedPreloaded = true;
    } catch {
      rewardedPreloaded = false;
    }
  }
}

async function preloadInterstitial(): Promise<void> {
  const capAdMob = getCapacitorAdMob();
  if (capAdMob && ADS_CONFIG.admobInterstitialUnitId && !interstitialPreloaded) {
    try {
      await capAdMob.prepareInterstitial?.({
        adId: ADS_CONFIG.admobInterstitialUnitId,
        isTesting: ADS_CONFIG.testMode,
      });
      interstitialPreloaded = true;
    } catch {
      interstitialPreloaded = false;
    }
  }
}

async function init(soundMuted = false): Promise<void> {
  if (initialized) return;
  initialized = true;

  const capAdMob = getCapacitorAdMob();
  if (capAdMob && typeof capAdMob.initialize === 'function') {
    try {
      await capAdMob.initialize({
        initializeForTesting: ADS_CONFIG.testMode,
      });
      void preloadRewarded();
      void preloadInterstitial();
    } catch {
      // Ignore gracefully if native plugin is unavailable in browser preview
    }
    return;
  }

  if (getProvider() === 'adsense-h5') {
    await ensureAdSenseScript(soundMuted);
  }
}

async function showRewarded(
  placement: AdPlacement,
  opts?: { amount?: number; onBeforeAd?: () => void; onAfterAd?: () => void },
): Promise<AdResult> {
  if (isShowingAd) {
    return { shown: false, rewarded: false, dismissed: false, provider: getProvider(), fallback: false, reason: 'already_showing' };
  }

  const provider = getProvider();
  if (provider === 'preview' || provider === 'adsterra-smartlink') {
    return {
      shown: false,
      rewarded: false,
      dismissed: false,
      provider,
      fallback: true,
      reason: provider === 'adsterra-smartlink' ? 'smartlink_modal_flow' : 'preview_mode',
    };
  }

  isShowingAd = true;
  const finishAd = (res: AdResult): AdResult => {
    isShowingAd = false;
    opts?.onAfterAd?.();
    return res;
  };

  if (provider === 'admob-capacitor') {
    const plugin = getCapacitorAdMob();
    if (!plugin || !ADS_CONFIG.admobRewardedUnitId) {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider: 'preview', fallback: true, reason: 'missing_unit_id' });
    }
    const listeners: PluginListenerHandle[] = [];
    let rewardEarned = false;
    try {
      if (typeof plugin.addListener === 'function') {
        const rewardEventNames = ['onRewardedVideoAdReward', 'rewardedVideoAdRewarded'];
        for (const evName of rewardEventNames) {
          const handle = await plugin.addListener(evName, () => {
            rewardEarned = true;
          });
          if (handle) listeners.push(handle);
        }
      }
      if (!rewardedPreloaded) {
        await plugin.prepareRewardVideoAd?.({
          adId: ADS_CONFIG.admobRewardedUnitId,
          isTesting: ADS_CONFIG.testMode,
        });
      }
      opts?.onBeforeAd?.();
      rewardedPreloaded = false;
      const showRes = await plugin.showRewardVideoAd?.();
      // Some plugin versions resolve with `{ type, amount }`, others fire the listener event
      const earned = rewardEarned || Boolean(showRes && typeof showRes === 'object' && ('amount' in showRes || 'type' in showRes));
      void preloadRewarded();
      return finishAd({
        shown: true,
        rewarded: earned,
        dismissed: !earned,
        provider: 'admob-capacitor',
        fallback: false,
      });
    } catch (err) {
      rewardedPreloaded = false;
      void preloadRewarded();
      return finishAd({
        shown: false,
        rewarded: false,
        dismissed: false,
        provider: 'admob-capacitor',
        fallback: true,
        reason: err instanceof Error ? err.message : 'admob_error',
      });
    } finally {
      for (const h of listeners) {
        try {
          await h.remove();
        } catch {
          // Ignore listener cleanup errors
        }
      }
    }
  }

  if (provider === 'admob-cordova') {
    const admob = getCordovaAdMob();
    if (!admob?.RewardedAd || !ADS_CONFIG.admobRewardedUnitId) {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider: 'preview', fallback: true, reason: 'missing_unit_id' });
    }
    try {
      let rewarded = false;
      const ad = new admob.RewardedAd({ adUnitId: ADS_CONFIG.admobRewardedUnitId });
      ad.on?.('reward', () => {
        rewarded = true;
      });
      await ad.load();
      opts?.onBeforeAd?.();
      await ad.show();
      return finishAd({
        shown: true,
        rewarded,
        dismissed: !rewarded,
        provider: 'admob-cordova',
        fallback: false,
      });
    } catch (err) {
      return finishAd({
        shown: false,
        rewarded: false,
        dismissed: false,
        provider: 'admob-cordova',
        fallback: true,
        reason: err instanceof Error ? err.message : 'admob_cordova_error',
      });
    }
  }

  // Google AdSense H5 Games Ads (`adBreak`)
  const ready = await ensureAdSenseScript(false);
  if (!ready || typeof window.adBreak !== 'function') {
    return finishAd({ shown: false, rewarded: false, dismissed: false, provider: 'adsense-h5', fallback: true, reason: 'adsense_blocked_or_unavailable' });
  }

  const res = await new Promise<AdResult>((resolve) => {
    let settled = false;
    let viewed = false;
    let dismissed = false;
    const done = (result: AdResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const safetyTimer = window.setTimeout(() => {
      done({ shown: false, rewarded: false, dismissed: false, provider: 'adsense-h5', fallback: true, reason: 'timeout' });
    }, 18_000);

    try {
      window.adBreak?.({
        type: 'reward',
        name: `zupli_reward_${placement}`,
        beforeAd: () => {
          opts?.onBeforeAd?.();
        },
        afterAd: () => {
          opts?.onAfterAd?.();
        },
        beforeReward: (showAdFn: () => void) => {
          showAdFn();
        },
        adDismissed: () => {
          dismissed = true;
        },
        adViewed: () => {
          viewed = true;
        },
        adBreakDone: (placementInfo: { breakStatus?: string }) => {
          window.clearTimeout(safetyTimer);
          const status = placementInfo?.breakStatus || '';
          if (viewed || dismissed) {
            done({
              shown: true,
              rewarded: viewed,
              dismissed: dismissed && !viewed,
              provider: 'adsense-h5',
              fallback: false,
              reason: status,
            });
          } else {
            done({
              shown: false,
              rewarded: false,
              dismissed: false,
              provider: 'adsense-h5',
              fallback: true,
              reason: status || 'no_fill',
            });
          }
        },
      });
    } catch {
      window.clearTimeout(safetyTimer);
      done({ shown: false, rewarded: false, dismissed: false, provider: 'adsense-h5', fallback: true, reason: 'adbreak_throw' });
    }
  });

  return finishAd(res);
}

async function maybeShowInterstitial(opts: {
  levelNumber: number;
  soundMuted?: boolean;
  onBeforeAd?: () => void;
  onAfterAd?: () => void;
}): Promise<AdResult> {
  const provider = getProvider();
  levelsSinceLastInterstitial += 1;

  if (provider === 'preview' || provider === 'adsterra-smartlink' || isShowingAd) {
    return {
      shown: false,
      rewarded: false,
      dismissed: false,
      provider,
      fallback: true,
      reason: provider === 'preview' ? 'preview_mode' : provider === 'adsterra-smartlink' ? 'no_forced_smartlink' : 'busy',
    };
  }

  const now = Date.now();
  const levelEligible = opts.levelNumber >= ADS_CONFIG.minLevelForInterstitial;
  const countEligible = levelsSinceLastInterstitial >= ADS_CONFIG.levelsBetweenInterstitials;
  const timeEligible = now - lastInterstitialAt >= ADS_CONFIG.minInterstitialGapMs;
  if (!levelEligible || !countEligible || !timeEligible) {
    return { shown: false, rewarded: false, dismissed: false, provider, fallback: false, reason: 'frequency_capped' };
  }

  isShowingAd = true;
  const finishAd = (res: AdResult): AdResult => {
    isShowingAd = false;
    opts.onAfterAd?.();
    return res;
  };

  if (provider === 'admob-capacitor' && ADS_CONFIG.admobInterstitialUnitId) {
    const plugin = getCapacitorAdMob();
    if (!plugin?.prepareInterstitial || !plugin?.showInterstitial) {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'plugin_missing' });
    }
    try {
      if (!interstitialPreloaded) {
        const prepared = await withTimeout(
          plugin.prepareInterstitial({
            adId: ADS_CONFIG.admobInterstitialUnitId,
            isTesting: ADS_CONFIG.testMode,
          }).then(() => true),
          6000,
          false,
        );
        if (!prepared) {
          return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'prepare_timeout' });
        }
      }
      opts.onBeforeAd?.();
      interstitialPreloaded = false;
      await withTimeout(plugin.showInterstitial().then(() => true), 30_000, false);
      lastInterstitialAt = Date.now();
      levelsSinceLastInterstitial = 0;
      void preloadInterstitial();
      return finishAd({ shown: true, rewarded: false, dismissed: false, provider, fallback: false });
    } catch {
      interstitialPreloaded = false;
      void preloadInterstitial();
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'interstitial_error' });
    }
  }

  if (provider === 'admob-cordova' && ADS_CONFIG.admobInterstitialUnitId) {
    const admob = getCordovaAdMob();
    if (!admob?.InterstitialAd) {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'plugin_missing' });
    }
    try {
      const ad = new admob.InterstitialAd({ adUnitId: ADS_CONFIG.admobInterstitialUnitId });
      await ad.load();
      opts.onBeforeAd?.();
      await ad.show();
      lastInterstitialAt = Date.now();
      levelsSinceLastInterstitial = 0;
      return finishAd({ shown: true, rewarded: false, dismissed: false, provider, fallback: false });
    } catch {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'interstitial_error' });
    }
  }

  if (provider === 'adsense-h5') {
    const ready = await ensureAdSenseScript(Boolean(opts.soundMuted));
    if (!ready || typeof window.adBreak !== 'function') {
      return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'adsense_unavailable' });
    }
    const res = await new Promise<AdResult>((resolve) => {
      const timer = window.setTimeout(() => {
        resolve({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'timeout' });
      }, 15_000);
      try {
        window.adBreak?.({
          type: 'next',
          name: `zupli_level_${opts.levelNumber}`,
          beforeAd: () => {
            opts.onBeforeAd?.();
          },
          afterAd: () => {
            opts.onAfterAd?.();
          },
          adBreakDone: (info: { breakStatus?: string }) => {
            window.clearTimeout(timer);
            const shown = info?.breakStatus === 'viewed';
            if (shown) {
              lastInterstitialAt = Date.now();
              levelsSinceLastInterstitial = 0;
            }
            resolve({ shown, rewarded: false, dismissed: false, provider, fallback: !shown, reason: info?.breakStatus });
          },
        });
      } catch {
        window.clearTimeout(timer);
        resolve({ shown: false, rewarded: false, dismissed: false, provider, fallback: true, reason: 'adbreak_throw' });
      }
    });
    return finishAd(res);
  }

  return finishAd({ shown: false, rewarded: false, dismissed: false, provider, fallback: false, reason: 'no_interstitial_unit' });
}

const api: ZupliAdsAPI = {
  getProvider,
  getAdsterraDirectLink,
  isLiveConfigured,
  init,
  preloadRewarded,
  showRewarded,
  maybeShowInterstitial,
};

window.ZupliAds = api;

if (document.readyState === 'complete') {
  void init(false);
} else {
  window.addEventListener('load', () => {
    void init(false);
  }, { once: true });
}
