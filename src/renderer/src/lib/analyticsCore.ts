// Analytics — the PURE rules (no window, no import.meta.env): which providers run for a given
// configuration + consent, when the cookie banner is needed, the pre-consent queue, the Meta Pixel
// event mapping and the PII scrubber. Pinned by the bench; the browser side lives in analytics.ts.

export type AnalyticsEvent =
  | 'landing_view' | 'demo_started' | 'demo_completed'
  | 'signup_completed' | 'daily_limit_reached' | 'checkout_started'

export type Consent = 'unknown' | 'granted' | 'denied'
export type Provider = 'plausible' | 'posthog' | 'pixel'
export type Props = Record<string, string | number | boolean>

export interface AnalyticsEnv {
  plausibleDomain?: string
  posthogKey?: string
  metaPixelId?: string
}

/** Providers that set cookies / identifiers or track across sites → need an explicit opt-in.
 *  Plausible is cookieless, keeps no personal data and is not cross-site: it runs without consent. */
export const CONSENT_GATED: readonly Provider[] = ['posthog', 'pixel']

const has = (v?: string) => !!v && v.trim().length > 0

export function configuredProviders(env: AnalyticsEnv): Provider[] {
  const out: Provider[] = []
  if (has(env.plausibleDomain)) out.push('plausible')
  if (has(env.posthogKey)) out.push('posthog')
  if (has(env.metaPixelId)) out.push('pixel')
  return out
}

/** The providers allowed to receive events right now. */
export function providersFor(env: AnalyticsEnv, consent: Consent): Provider[] {
  return configuredProviders(env).filter(p => !CONSENT_GATED.includes(p) || consent === 'granted')
}

/** Nothing consent-gated configured → nothing to consent to → no banner. */
export const hasGatedProvider = (env: AnalyticsEnv): boolean =>
  configuredProviders(env).some(p => CONSENT_GATED.includes(p))

/** The banner shows only while the choice is still open AND there is something to consent to. */
export const needsConsentBanner = (env: AnalyticsEnv, consent: Consent): boolean =>
  consent === 'unknown' && hasGatedProvider(env)

// ── the pre-consent queue (consent-gated providers only) ──
export interface Queued { event: AnalyticsEvent; props?: Props; at: number }
export const QUEUE_CAP = 50

/** Add an event; beyond the cap the newest are dropped (the first ones — landing, demo — matter most). */
export const enqueue = (q: readonly Queued[], item: Queued, cap = QUEUE_CAP): Queued[] =>
  q.length >= cap ? [...q] : [...q, item]

/** What to do with the queue once consent is known: granted → flush everything, denied → drop
 *  everything, unknown → keep waiting. */
export function resolveQueue(q: readonly Queued[], consent: Consent): { flush: Queued[]; keep: Queued[] } {
  if (consent === 'granted') return { flush: [...q], keep: [] }
  if (consent === 'denied') return { flush: [], keep: [] }
  return { flush: [], keep: [...q] }
}

// ── Meta Pixel ──
export function pixelEventOf(ev: AnalyticsEvent): { kind: 'track' | 'trackCustom'; name: string } {
  switch (ev) {
    case 'signup_completed': return { kind: 'track', name: 'CompleteRegistration' }
    case 'checkout_started': return { kind: 'track', name: 'InitiateCheckout' }
    case 'landing_view': return { kind: 'track', name: 'PageView' }
    default: return { kind: 'trackCustom', name: ev }
  }
}

// ── no PII, ever ──
const PII_KEY = /mail|user_?id|^uid$|name|phone|token|password|^ip$|address/i
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/
/** Keep only primitive values, drop PII-looking keys and e-mail-looking strings, cap string length. */
export function sanitizeProps(props?: Record<string, unknown>): Props | undefined {
  if (!props) return undefined
  const out: Props = {}
  for (const [k, v] of Object.entries(props)) {
    if (PII_KEY.test(k)) continue
    if (typeof v === 'number') { if (Number.isFinite(v)) out[k] = v }
    else if (typeof v === 'boolean') out[k] = v
    else if (typeof v === 'string') { if (!EMAIL_LIKE.test(v)) out[k] = v.slice(0, 100) }
  }
  return Object.keys(out).length ? out : undefined
}
