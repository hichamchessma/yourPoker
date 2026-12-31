// First-party analytics ingestion endpoint (Vercel serverless function).
//   POST /api/track
// Uses service-role to insert into public.analytics_events. Never leaks data, skips bots,
// rejects server-only events ('pro_subscribed'), enforces Origin + body size + sliding-window
// rate limit, verifies optional Bearer token server-side, and deduplicates Telegram alerts.
import { createClient } from '@supabase/supabase-js'
import { bearerOf } from './_account'
import {
  isClientTrackedEvent, isBotUserAgent, detectDevice, sanitizePath, sanitizeShort,
  cleanReferrer, sanitizeMeta, sourceOf, telegramAlertText, sendTelegramAlert,
} from './_analytics'

const ALLOWED_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*(pokerbrio\.com|vercel\.app)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i

// Best-effort per-instance sliding-window rate limit (protects DB & Telegram against floods).
const buckets = new Map<string, number[]>()
const alertDedupe = new Map<string, number>()

function allowRate(key: string, max: number, windowMs: number, now: number): boolean {
  const hits = (buckets.get(key) ?? []).filter(t => now - t < windowMs)
  if (hits.length >= max) { buckets.set(key, hits); return false }
  hits.push(now)
  buckets.set(key, hits)
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) { if (!v.length || now - v[v.length - 1] > windowMs) buckets.delete(k) }
  }
  return true
}

function shouldAlert(key: string, cooldownMs: number, now: number): boolean {
  const last = alertDedupe.get(key) ?? 0
  if (now - last < cooldownMs) return false
  alertDedupe.set(key, now)
  if (alertDedupe.size > 1000) {
    for (const [k, t] of alertDedupe) { if (now - t > cooldownMs) alertDedupe.delete(k) }
  }
  return true
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).end(); return }
  res.setHeader('Cache-Control', 'no-store')

  const origin = String(req.headers?.origin ?? '').trim()
  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) { res.status(204).end(); return }

  const ua = String(req.headers?.['user-agent'] ?? '')
  if (isBotUserAgent(ua)) { res.status(204).end(); return }

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceKey) { res.status(204).end(); return }

  let body: any = {}
  try {
    if (typeof req.body === 'string') {
      if (req.body.length > 4096) { res.status(204).end(); return }
      body = JSON.parse(req.body)
    } else if (req.body && typeof req.body === 'object') {
      if (JSON.stringify(req.body).length > 4096) { res.status(204).end(); return }
      body = req.body
    }
  } catch {
    res.status(204).end(); return
  }

  if (!isClientTrackedEvent(body?.event)) { res.status(204).end(); return }

  const now = Date.now()
  const ip = String(req.headers?.['x-forwarded-for'] ?? req.headers?.['x-real-ip'] ?? 'unknown').split(',')[0].trim().slice(0, 64)
  const visitor_id = sanitizeShort(body.visitorId, 64)
  if (!allowRate(`ip:${ip}`, 60, 60_000, now)) { res.status(204).end(); return }
  if (visitor_id && !allowRate(`vid:${visitor_id}`, 40, 60_000, now)) { res.status(204).end(); return }

  const country = sanitizeShort(req.headers?.['x-vercel-ip-country'] ?? null, 8)?.toUpperCase() ?? null
  const device = detectDevice(ua)
  const path = sanitizePath(body.path)
  const referrer = cleanReferrer(body.referrer)
  const utm_source = sanitizeShort(body.utmSource, 60)
  const utm_medium = sanitizeShort(body.utmMedium, 60)
  const utm_campaign = sanitizeShort(body.utmCampaign, 80)
  const ref = sanitizeShort(body.ref, 60)
  const meta = sanitizeMeta(body.meta)

  try {
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    let user_id: string | null = null
    let userEmail: string | null = null
    let userName: string | null = null

    const token = bearerOf(req.headers?.authorization)
    if (token) {
      const { data } = await db.auth.getUser(token)
      if (data?.user) {
        user_id = data.user.id
        userEmail = data.user.email ?? null
        userName = (data.user.user_metadata as any)?.full_name || (data.user.user_metadata as any)?.name || null
      }
    }

    await db.from('analytics_events').insert({
      event: body.event,
      path,
      visitor_id,
      user_id,
      referrer,
      utm_source,
      utm_medium,
      utm_campaign,
      ref,
      country,
      device,
      meta,
    })

    // High-value Telegram alerts: deduplicated & checkout_started requires a verified signed-in user.
    const canAlert =
      (body.event === 'checkout_started' && !!user_id) ||
      (body.event === 'signup_completed' && allowRate(`tg_su:${ip}`, 3, 10 * 60_000, now))
    if (canAlert && shouldAlert(`${body.event}:${user_id ?? visitor_id ?? ip}`, 60_000, now)) {
      const text = telegramAlertText({
        event: body.event,
        email: userEmail,
        name: userName,
        country,
        device,
        source: sourceOf({ utm_source, ref, referrer }),
        meta,
      })
      await sendTelegramAlert(text)
    }
  } catch { /* silent: analytics never disrupts the app */ }

  res.status(204).end()
}
