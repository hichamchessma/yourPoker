// Product analytics — the sign-up / payment funnel. Three OPTIONAL providers, each on only when
// its env var is set (none set → every call is a silent no-op):
//   · Plausible (VITE_PLAUSIBLE_DOMAIN [+ VITE_PLAUSIBLE_SRC]) — cookieless, no personal data, not
//     cross-site → runs WITHOUT consent (standard EU reading; mention it in the privacy policy).
//   · PostHog (VITE_POSTHOG_KEY [+ VITE_POSTHOG_HOST]) — plain fetch to /capture (no SDK, no
//     cookie), random anonymous id in localStorage → ONLY after consent.
//   · Meta Pixel (VITE_META_PIXEL_ID) — Facebook cookies, cross-site → ONLY after consent.
// Events fired before the choice are queued in memory (cap 50), flushed to the consent-gated
// providers on "Accept", dropped on "Refuse". Never throws, never blocks the UI, no PII
// (sanitizeProps strips e-mails / ids). Disabled in Electron (desktop app = no marketing funnel).
// The pure rules live in analyticsCore.ts (pinned by the bench).
import { isElectron } from './platform'
import { getConsent, subscribeConsent } from './consent'
import { supabase } from './supabase'
import {
  providersFor, hasGatedProvider, enqueue, resolveQueue, pixelEventOf, sanitizeProps,
  type AnalyticsEnv, type AnalyticsEvent, type Consent, type Props, type Queued,
} from './analyticsCore'

export type { AnalyticsEvent }
export type FirstPartyEvent = AnalyticsEvent | 'page_view' | 'login' | 'pricing_view' | 'game_start'

// ── First-party PokerBrio telemetry (POST /api/track → /admin "Trafic & Activité") ──
// Ephemeral sessionStorage visitor_id & first-touch attribution (no third-party cookies).
const FP_VID_KEY = 'pb_vid'
const FP_ATTR_KEY = 'pb_attr'
const FP_LOGIN_KEY = 'pb_login_tracked'
let lastPvKey = ''
let lastPvAt = 0

interface Attribution { referrer?: string; utmSource?: string; utmMedium?: string; utmCampaign?: string; ref?: string }

function fpVisitorId(): string {
  try {
    let id = sessionStorage.getItem(FP_VID_KEY)
    if (!id) {
      id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      sessionStorage.setItem(FP_VID_KEY, id)
    }
    return id
  } catch { return 'anon' }
}

function fpAttribution(): Attribution {
  try {
    const raw = sessionStorage.getItem(FP_ATTR_KEY)
    if (raw) return JSON.parse(raw) as Attribution
    const params = new URLSearchParams(window.location.search)
    const attr: Attribution = {}
    if (document.referrer) attr.referrer = document.referrer
    const us = params.get('utm_source'); if (us) attr.utmSource = us
    const um = params.get('utm_medium'); if (um) attr.utmMedium = um
    const uc = params.get('utm_campaign'); if (uc) attr.utmCampaign = uc
    const ref = params.get('ref'); if (ref) attr.ref = ref
    sessionStorage.setItem(FP_ATTR_KEY, JSON.stringify(attr))
    return attr
  } catch { return {} }
}

function sendFirstParty(event: FirstPartyEvent, props?: Props, explicitPath?: string): void {
  if (isElectron || typeof window === 'undefined' || import.meta.env.DEV) return
  if (getConsent() === 'denied') return
  try {
    const path = (explicitPath ?? window.location.pathname).split('?')[0].split('#')[0] || '/'
    if (path.startsWith('/admin')) return
    const payload = {
      event,
      path,
      visitorId: fpVisitorId(),
      ...fpAttribution(),
      meta: props ?? {},
    }
    void supabase.auth.getSession().then(({ data }) => {
      const token = data.session?.access_token
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      return fetch('/api/track', {
        method: 'POST',
        keepalive: true,
        headers,
        body: JSON.stringify(payload),
      })
    }).catch(() => { /* silent: offline / blocked */ })
  } catch { /* silent */ }
}

/** Track a route change in the SPA (deduped against React StrictMode double-effects). */
export function trackPageView(pathname: string): void {
  try {
    const now = Date.now()
    const key = pathname.split('?')[0].split('#')[0] || '/'
    if (key === lastPvKey && now - lastPvAt < 800) return
    lastPvKey = key
    lastPvAt = now
    sendFirstParty('page_view', undefined, key)
  } catch { /* never throw */ }
}

/** Track a first-party product event (login, pricing_view, game_start, etc.). */
export function trackAppEvent(event: FirstPartyEvent, props?: Record<string, string | number | boolean>): void {
  try {
    const p = sanitizeProps(props)
    if (import.meta.env.DEV) console.debug('[analytics:fp]', event, p ?? '')
    if (event === 'login') {
      try {
        if (sessionStorage.getItem(FP_LOGIN_KEY) === '1') return
        sessionStorage.setItem(FP_LOGIN_KEY, '1')
      } catch { /* ignore */ }
    }
    sendFirstParty(event, p)
  } catch { /* never throw */ }
}

const clean = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, '').replace(/^["']|["']$/g, '')
  return s || undefined
}
export const analyticsEnv: AnalyticsEnv = isElectron ? {} : {
  plausibleDomain: clean(import.meta.env.VITE_PLAUSIBLE_DOMAIN),
  posthogKey: clean(import.meta.env.VITE_POSTHOG_KEY),
  metaPixelId: clean(import.meta.env.VITE_META_PIXEL_ID),
}
const PLAUSIBLE_SRC = clean(import.meta.env.VITE_PLAUSIBLE_SRC) ?? 'https://plausible.io/js/script.js'
const POSTHOG_HOST = (clean(import.meta.env.VITE_POSTHOG_HOST) ?? 'https://eu.i.posthog.com').replace(/\/+$/, '')
const PH_ID_KEY = 'yourpoker_ph_id'

type Fn = ((...args: unknown[]) => void) & { q?: unknown[]; queue?: unknown[]; callMethod?: (...a: unknown[]) => void; push?: unknown; loaded?: boolean; version?: string }
type W = Window & { plausible?: Fn; fbq?: Fn; _fbq?: Fn }
const w = (): W => window as W

function addScript(src: string, attrs: Record<string, string> = {}): void {
  const s = document.createElement('script')
  s.async = true; s.src = src
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v)
  document.head.appendChild(s)
}

// ── Plausible (cookieless) ──
let plausibleOn = false
function initPlausible(): void {
  if (plausibleOn || !analyticsEnv.plausibleDomain) return
  plausibleOn = true
  const win = w()
  // official queue stub: events fired before the script lands are replayed by it
  win.plausible = win.plausible || (function (...a: unknown[]) { ((win.plausible!.q = win.plausible!.q || [])).push(a) } as Fn)
  addScript(PLAUSIBLE_SRC, { 'data-domain': analyticsEnv.plausibleDomain, defer: '' })
}

// ── PostHog (fetch to /capture, after consent) ──
function phId(): string {
  try {
    let id = localStorage.getItem(PH_ID_KEY)
    if (!id) { id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`; localStorage.setItem(PH_ID_KEY, id) }
    return id
  } catch { return 'anon' }
}
function sendPosthog(q: Queued): void {
  if (!analyticsEnv.posthogKey) return
  try {
    void fetch(`${POSTHOG_HOST}/capture/`, {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: analyticsEnv.posthogKey, event: q.event, distinct_id: phId(), timestamp: new Date(q.at).toISOString(),
        // no query string (auth callbacks carry codes), no person profile (anonymous events)
        properties: { ...(q.props ?? {}), $current_url: location.origin + location.pathname, $process_person_profile: false },
      }),
    }).catch(() => { /* offline / blocked — analytics never matters more than the app */ })
  } catch { /* ignore */ }
}

// ── Meta Pixel (after consent) ──
let pixelOn = false
function initPixel(): void {
  if (pixelOn || !analyticsEnv.metaPixelId) return
  pixelOn = true
  const win = w()
  if (!win.fbq) {   // the official fbevents.js loader, typed
    const n = function (...a: unknown[]) { n.callMethod ? n.callMethod(...a) : n.queue!.push(a) } as Fn
    win.fbq = n; if (!win._fbq) win._fbq = n
    n.push = n; n.loaded = true; n.version = '2.0'; n.queue = []
    addScript('https://connect.facebook.net/en_US/fbevents.js')
  }
  win.fbq!('consent', 'grant')
  win.fbq!('init', analyticsEnv.metaPixelId)
}
function sendPixel(q: Queued): void {
  const fbq = w().fbq
  if (!pixelOn || !fbq) return
  const { kind, name } = pixelEventOf(q.event)
  fbq(kind, name, q.props ?? {})
}

// ── the queue + consent wiring ──
let queue: Queued[] = []
let started = false

function sendGated(q: Queued, consent: Consent): void {
  const ps = providersFor(analyticsEnv, consent)
  if (ps.includes('posthog')) sendPosthog(q)
  if (ps.includes('pixel')) { initPixel(); sendPixel(q) }
}

function onConsent(c: Consent): void {
  try {
    const { flush, keep } = resolveQueue(queue, c)
    queue = keep
    if (c === 'granted') { if (analyticsEnv.metaPixelId) initPixel(); flush.forEach(q => sendGated(q, c)) }
    if (c === 'denied') {
      try { localStorage.removeItem(PH_ID_KEY) } catch { /* ignore */ }
      if (pixelOn) w().fbq?.('consent', 'revoke')
    }
  } catch { /* never throw */ }
}

/** Load the always-on provider and wire consent. Idempotent; also called lazily by track(). */
export function initAnalytics(): void {
  if (started || typeof window === 'undefined') return
  started = true
  try {
    initPlausible()
    if (getConsent() === 'granted') onConsent('granted')
    subscribeConsent(onConsent)
  } catch { /* never throw */ }
}

/** Fire a funnel event. No PII in props (they are scrubbed anyway). */
export function track(event: AnalyticsEvent, props?: Record<string, string | number | boolean>): void {
  try {
    initAnalytics()
    const p: Props | undefined = sanitizeProps(props)
    if (import.meta.env.DEV) console.debug('[analytics]', event, p ?? '')
    sendFirstParty(event, p)
    const consent = getConsent()
    if (plausibleOn) w().plausible?.(event, p ? { props: p } : undefined)
    const q: Queued = { event, props: p, at: Date.now() }
    if (consent === 'granted') sendGated(q, consent)
    else if (consent === 'unknown' && hasGatedProvider(analyticsEnv)) queue = enqueue(queue, q)
  } catch { /* never throw */ }
}
