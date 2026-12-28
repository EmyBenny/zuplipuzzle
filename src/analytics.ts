/*
 * Zupli Colour Puzzle — Lightweight Session, Level & Retention Analytics
 *
 * - Persists compact anonymized engagement metrics in localStorage (zero UI clutter).
 * - Automatically detects new vs returning players and tracks D1 / D7 / D30 retention.
 * - Forwards events to Google Analytics 4 (`gtag.js`) automatically if
 *   VITE_GA_MEASUREMENT_ID is provided in environment variables.
 */

export type AnalyticsEventName =
  | 'session_start'
  | 'session_end'
  | 'retention_milestone'
  | 'level_start'
  | 'level_complete'
  | 'level_fail'
  | 'level_restart'
  | 'tube_sealed'
  | 'booster_used'
  | 'ad_requested'
  | 'ad_completed'
  | 'ad_dismissed'
  | 'ad_interstitial'
  | 'shop_purchase'
  | 'js_error';

interface AnalyticsEventRecord {
  name: AnalyticsEventName;
  ts: number;
  props?: Record<string, string | number | boolean>;
}

interface AnalyticsState {
  firstSeenDate: string;
  lastSeenDate: string;
  sessionCount: number;
  totalPlayMs: number;
  levelsStarted: number;
  levelsCompleted: number;
  levelsFailed: number;
  adsCompleted: number;
  retentionMilestones: string[];
  recentEvents: AnalyticsEventRecord[];
}

export interface ZupliAnalyticsAPI {
  track: (name: AnalyticsEventName, props?: Record<string, string | number | boolean>) => void;
  getSummary: () => Omit<AnalyticsState, 'recentEvents'> & { recentCount: number };
}

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    ZupliAnalytics?: ZupliAnalyticsAPI;
  }
}

const STORAGE_KEY = 'zupli_analytics_v1';
const MAX_RECENT_EVENTS = 60;
const env = (import.meta.env ?? {}) as Record<string, string | undefined>;
const GA_MEASUREMENT_ID = (env.VITE_GA_MEASUREMENT_ID || '').trim();

let sessionStartedAt = Date.now();
let sessionEnded = false;
let state: AnalyticsState = loadState();

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysBetween(isoA: string, isoB: string): number {
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

function detectDeviceType(): 'mobile' | 'tablet' | 'desktop' {
  const w = Math.min(window.innerWidth || 0, window.screen?.width || 0) || window.innerWidth || 1024;
  if (w < 600) return 'mobile';
  if (w < 1024) return 'tablet';
  return 'desktop';
}

function loadState(): AnalyticsState {
  const today = todayIso();
  const fallback: AnalyticsState = {
    firstSeenDate: today,
    lastSeenDate: today,
    sessionCount: 0,
    totalPlayMs: 0,
    levelsStarted: 0,
    levelsCompleted: 0,
    levelsFailed: 0,
    adsCompleted: 0,
    retentionMilestones: [],
    recentEvents: [],
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<AnalyticsState>;
    return {
      firstSeenDate: typeof parsed.firstSeenDate === 'string' ? parsed.firstSeenDate : today,
      lastSeenDate: typeof parsed.lastSeenDate === 'string' ? parsed.lastSeenDate : today,
      sessionCount: typeof parsed.sessionCount === 'number' ? parsed.sessionCount : 0,
      totalPlayMs: typeof parsed.totalPlayMs === 'number' ? parsed.totalPlayMs : 0,
      levelsStarted: typeof parsed.levelsStarted === 'number' ? parsed.levelsStarted : 0,
      levelsCompleted: typeof parsed.levelsCompleted === 'number' ? parsed.levelsCompleted : 0,
      levelsFailed: typeof parsed.levelsFailed === 'number' ? parsed.levelsFailed : 0,
      adsCompleted: typeof parsed.adsCompleted === 'number' ? parsed.adsCompleted : 0,
      retentionMilestones: Array.isArray(parsed.retentionMilestones) ? parsed.retentionMilestones.slice(0, 12) : [],
      recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents.slice(-MAX_RECENT_EVENTS) : [],
    };
  } catch {
    return fallback;
  }
}

function saveState(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-browsing errors cleanly
  }
}

function initGA4(): void {
  if (!GA_MEASUREMENT_ID || !/^G-[A-Z0-9]{6,14}$/i.test(GA_MEASUREMENT_ID)) return;
  if (document.querySelector('script[data-zupli-ga="1"]')) return;

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtagStub(...args: unknown[]) {
    window.dataLayer!.push(args);
  };
  window.gtag('js', new Date());
  window.gtag('config', GA_MEASUREMENT_ID, {
    send_page_view: true,
    anonymize_ip: true,
  });

  const script = document.createElement('script');
  script.async = true;
  script.dataset.zupliGa = '1';
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`;
  document.head.appendChild(script);
}

function track(name: AnalyticsEventName, props?: Record<string, string | number | boolean>): void {
  const safeProps: Record<string, string | number | boolean> = {};
  if (props) {
    Object.entries(props).forEach(([k, v]) => {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        safeProps[k] = typeof v === 'string' ? v.slice(0, 64) : v;
      }
    });
  }

  if (name === 'level_start') state.levelsStarted += 1;
  else if (name === 'level_complete') state.levelsCompleted += 1;
  else if (name === 'level_fail') state.levelsFailed += 1;
  else if (name === 'ad_completed') state.adsCompleted += 1;

  state.recentEvents.push({
    name,
    ts: Date.now(),
    props: Object.keys(safeProps).length > 0 ? safeProps : undefined,
  });
  if (state.recentEvents.length > MAX_RECENT_EVENTS) {
    state.recentEvents = state.recentEvents.slice(-MAX_RECENT_EVENTS);
  }
  saveState();

  if (Array.isArray(window.dataLayer)) {
    try {
      window.dataLayer.push({ event: name, ...safeProps });
    } catch {
      // Never allow analytics to interrupt gameplay
    }
  }

  if (GA_MEASUREMENT_ID && typeof window.gtag === 'function') {
    try {
      window.gtag('event', name, safeProps);
    } catch {
      // Never allow analytics to interrupt gameplay
    }
  }
}

function startSession(): void {
  const today = todayIso();
  const daysSinceInstall = daysBetween(state.firstSeenDate, today);
  const isReturning = state.sessionCount > 0;
  state.sessionCount += 1;
  state.lastSeenDate = today;
  sessionStartedAt = Date.now();
  sessionEnded = false;

  const orientation = window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';
  track('session_start', {
    session_num: state.sessionCount,
    returning: isReturning,
    days_since_install: daysSinceInstall,
    device: detectDeviceType(),
    orientation,
  });

  // Record standard retention milestones once per milestone
  const milestones: Array<[string, number]> = [
    ['d1', 1],
    ['d3', 3],
    ['d7', 7],
    ['d14', 14],
    ['d30', 30],
  ];
  for (const [label, minDays] of milestones) {
    if (daysSinceInstall >= minDays && !state.retentionMilestones.includes(label)) {
      state.retentionMilestones.push(label);
      track('retention_milestone', { milestone: label, days_since_install: daysSinceInstall });
    }
  }
  saveState();
}

function endSession(): void {
  if (sessionEnded) return;
  sessionEnded = true;
  const durationMs = Math.max(0, Date.now() - sessionStartedAt);
  state.totalPlayMs += durationMs;
  track('session_end', {
    duration_sec: Math.round(durationMs / 1000),
    session_num: state.sessionCount,
  });
}

function getSummary() {
  const { recentEvents, ...rest } = state;
  return { ...rest, recentCount: recentEvents.length };
}

window.ZupliAnalytics = {
  track,
  getSummary,
};

// Lightweight non-blocking JS error tracking
window.addEventListener('error', (ev) => {
  track('js_error', {
    message: (ev.message || 'unknown').slice(0, 64),
    source: (ev.filename || '').split('/').pop() || 'inline',
  });
});

window.addEventListener('unhandledrejection', (ev) => {
  const msg = ev.reason instanceof Error ? ev.reason.message : String(ev.reason || 'rejection');
  track('js_error', {
    message: msg.slice(0, 64),
    source: 'promise',
  });
});

// Track session endings reliably across mobile tab switches and desktop closes
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    endSession();
  } else if (sessionEnded) {
    sessionStartedAt = Date.now();
    sessionEnded = false;
  }
});
window.addEventListener('pagehide', endSession);

initGA4();
startSession();
