// Pure helpers for first-party analytics (no I/O → testable). The leading "_" keeps Vercel
// from exposing this file as an endpoint.

export const CLIENT_TRACKED_EVENTS = [
  'page_view',
  'landing_view',
  'demo_started',
  'demo_completed',
  'signup_completed',
  'login',
  'daily_limit_reached',
  'pricing_view',
  'checkout_started',
  'game_start',
] as const

export const TRACKED_EVENTS = [...CLIENT_TRACKED_EVENTS, 'pro_subscribed'] as const
export type TrackedEvent = (typeof TRACKED_EVENTS)[number]
export type ClientTrackedEvent = (typeof CLIENT_TRACKED_EVENTS)[number]

const EVENT_SET = new Set<string>(TRACKED_EVENTS)
const CLIENT_EVENT_SET = new Set<string>(CLIENT_TRACKED_EVENTS)
export const isTrackedEvent = (e: unknown): e is TrackedEvent => typeof e === 'string' && EVENT_SET.has(e)
/** Public ingestion (/api/track) never accepts server-only conversion events like 'pro_subscribed'. */
export const isClientTrackedEvent = (e: unknown): e is ClientTrackedEvent => typeof e === 'string' && CLIENT_EVENT_SET.has(e)

const BOT_RE = /bot|crawler|spider|slurp|mediapartners|facebookexternalhit|linkedinbot|twitterbot|whatsapp|telegrambot|discordbot|bingpreview|lighthouse|headless|phantomjs|puppeteer|playwright/i
export const isBotUserAgent = (ua: string | undefined | null): boolean => !!ua && BOT_RE.test(ua)

export function detectDevice(ua: string | undefined | null): 'mobile' | 'tablet' | 'desktop' {
  const s = String(ua ?? '')
  if (/ipad|tablet|playbook|silk|(android(?!.*mobi))/i.test(s)) return 'tablet'
  if (/mobi|iphone|ipod|android|blackberry|iemobile|opera mini/i.test(s)) return 'mobile'
  return 'desktop'
}

export function sanitizePath(raw: unknown): string {
  const s = String(raw ?? '').split('?')[0].split('#')[0].trim()
  if (!s) return '/'
  const p = s.startsWith('/') ? s : `/${s}`
  return p.slice(0, 120)
}

export function sanitizeShort(raw: unknown, max = 80): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().replace(/[\r\n\t]+/g, ' ')
  return s ? s.slice(0, max) : null
}

const SELF_HOST_RE = /(^|\.)(pokerbrio\.com|localhost|127\.0\.0\.1|vercel\.app)$/i
export function cleanReferrer(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const s = raw.trim()
  try {
    const u = new URL(s.includes('://') ? s : `https://${s}`)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    if (!host || SELF_HOST_RE.test(host)) return null
    return host.slice(0, 100)
  } catch {
    return null
  }
}

const PII_KEY = /mail|user_?id|^uid$|name|phone|token|password|^ip$|address/i
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/
export function sanitizeMeta(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string | number | boolean> = {}
  let count = 0
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 12) break
    if (PII_KEY.test(k)) continue
    const key = k.slice(0, 40)
    if (typeof v === 'number' && Number.isFinite(v)) { out[key] = v; count++ }
    else if (typeof v === 'boolean') { out[key] = v; count++ }
    else if (typeof v === 'string' && !EMAIL_LIKE.test(v)) { out[key] = v.slice(0, 80); count++ }
  }
  return out
}

export interface AnalyticsRow {
  id?: number
  created_at: string
  event: string
  path: string | null
  visitor_id: string | null
  user_id: string | null
  referrer: string | null
  utm_source: string | null
  utm_medium: string | null
  utm_campaign: string | null
  ref: string | null
  country: string | null
  device: string | null
  meta: Record<string, unknown> | null
}

export interface UserSummary {
  id: string
  email: string
  name: string
  pro: boolean
  plan: string | null
}

export function sourceOf(r: Pick<AnalyticsRow, 'utm_source' | 'ref' | 'referrer'>): string {
  if (r.ref) return `ref:${r.ref}`
  if (r.utm_source) return r.utm_source
  if (r.referrer) return r.referrer
  return 'Direct'
}

export function telegramAlertText(opts: {
  event: TrackedEvent
  email?: string | null
  name?: string | null
  country?: string | null
  device?: string | null
  source?: string | null
  meta?: Record<string, string | number | boolean>
}): string | null {
  if (opts.event !== 'signup_completed' && opts.event !== 'checkout_started' && opts.event !== 'pro_subscribed') return null
  const head =
    opts.event === 'pro_subscribed' ? '💰 NOUVEAU PRO PokerBrio !'
    : opts.event === 'signup_completed' ? '🆕 Nouvelle inscription PokerBrio'
    : '🛒 Clic Checkout PRO'
  const lines = [head]
  if (opts.name || opts.email) lines.push(`👤 ${[opts.name, opts.email].filter(Boolean).join(' · ')}`)
  if (opts.meta?.cycle) lines.push(`📦 Plan : ${String(opts.meta.cycle)}`)
  if (opts.meta?.method) lines.push(`🔑 Méthode : ${String(opts.meta.method)}`)
  const where = [opts.country ? `🌍 ${opts.country}` : null, opts.device ? `💻 ${opts.device}` : null, opts.source && opts.source !== 'Direct' ? `📣 ${opts.source}` : null].filter(Boolean)
  if (where.length) lines.push(where.join(' · '))
  return lines.join('\n')
}

export async function sendTelegramAlert(text: string | null): Promise<void> {
  const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim()
  const chatId = (process.env.TELEGRAM_CHAT_ID ?? '').trim()
  if (!text || !token || !chatId) return
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 3500)
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: ctrl.signal,
    })
    clearTimeout(timer)
    if (!r.ok) {
      const body = await r.text().catch(() => '')
      console.error('[telegram] send failed', r.status, body.slice(0, 200))
    }
  } catch (e: any) {
    console.error('[telegram] error', String(e?.message ?? e))
  }
}

const topList = (counts: Map<string, number>, limit = 8) =>
  [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([label, count]) => ({ label, count }))

export function aggregateAnalytics(rows: AnalyticsRow[], users: Map<string, UserSummary>, days: number, now = new Date()) {
  const visitors = new Set<string>()
  const activeUsers = new Set<string>()
  const pricingVisitors = new Set<string>()
  const checkoutVisitors = new Set<string>()
  const signupIds = new Set<string>()
  let pageViews = 0
  let logins = 0
  let signups = 0
  let pricingViews = 0
  let checkoutClicks = 0
  let gamesStarted = 0
  let proSubscribed = 0

  const sourceCounts = new Map<string, number>()
  const sourceSeen = new Set<string>()
  const countryCounts = new Map<string, number>()
  const countrySeen = new Set<string>()
  const deviceCounts = new Map<string, number>()
  const deviceSeen = new Set<string>()
  const pageCounts = new Map<string, number>()

  // Daily buckets (UTC YYYY-MM-DD)
  const dayBuckets = new Map<string, { day: string; visitors: Set<string>; users: Set<string>; signups: number; pageViews: number }>()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10)
    dayBuckets.set(d, { day: d, visitors: new Set(), users: new Set(), signups: 0, pageViews: 0 })
  }

  for (const r of rows) {
    const actor = r.visitor_id || r.user_id || ''
    const dayKey = String(r.created_at).slice(0, 10)
    const bucket = dayBuckets.get(dayKey)

    if (actor) {
      visitors.add(actor)
      if (bucket) bucket.visitors.add(actor)
    }
    if (r.user_id) {
      activeUsers.add(r.user_id)
      if (bucket) bucket.users.add(r.user_id)
    }

    if (r.event === 'page_view' || r.event === 'landing_view') {
      pageViews++
      if (bucket) bucket.pageViews++
      const p = r.path || '/'
      pageCounts.set(p, (pageCounts.get(p) ?? 0) + 1)
    }
    if (r.event === 'login') logins++
    if (r.event === 'signup_completed') {
      signups++
      if (bucket) bucket.signups++
      if (actor) signupIds.add(actor)
    }
    if (r.event === 'pricing_view') {
      pricingViews++
      if (actor) pricingVisitors.add(actor)
    }
    if (r.event === 'checkout_started') {
      checkoutClicks++
      if (actor) checkoutVisitors.add(actor)
    }
    if (r.event === 'game_start') gamesStarted++
    if (r.event === 'pro_subscribed') proSubscribed++

    // Count acquisition attributes once per visitor/actor
    if (actor) {
      const sk = `${actor}|${sourceOf(r)}`
      if (!sourceSeen.has(sk)) {
        sourceSeen.add(sk)
        const s = sourceOf(r)
        sourceCounts.set(s, (sourceCounts.get(s) ?? 0) + 1)
      }
      if (r.country && !countrySeen.has(actor)) {
        countrySeen.add(actor)
        countryCounts.set(r.country, (countryCounts.get(r.country) ?? 0) + 1)
      }
      if (r.device && !deviceSeen.has(actor)) {
        deviceSeen.add(actor)
        deviceCounts.set(r.device, (deviceCounts.get(r.device) ?? 0) + 1)
      }
    }
  }

  const daily = [...dayBuckets.values()].map(b => ({
    day: b.day,
    visitors: b.visitors.size,
    users: b.users.size,
    signups: b.signups,
    pageViews: b.pageViews,
  }))

  const recent = rows.slice(0, 80).map(r => {
    const u = r.user_id ? users.get(r.user_id) ?? null : null
    return {
      id: r.id ?? 0,
      createdAt: r.created_at,
      event: r.event,
      path: r.path || '/',
      source: sourceOf(r),
      country: r.country,
      device: r.device,
      meta: r.meta ?? {},
      user: u ? { id: u.id, email: u.email, name: u.name, pro: u.pro, plan: u.plan } : null,
      visitorId: r.visitor_id ? r.visitor_id.slice(0, 8) : null,
    }
  })

  return {
    kpis: {
      visitors: visitors.size,
      pageViews,
      activeUsers: activeUsers.size,
      logins,
      signups,
      pricingViews,
      checkoutClicks,
      gamesStarted,
      proSubscribed,
    },
    funnel: {
      visitors: visitors.size,
      signups: Math.max(signups, signupIds.size),
      pricing: pricingVisitors.size,
      checkout: checkoutVisitors.size,
      pro: proSubscribed,
    },
    daily,
    sources: topList(sourceCounts, 8),
    countries: topList(countryCounts, 8),
    devices: topList(deviceCounts, 4),
    pages: topList(pageCounts, 10),
    recent,
  }
}
