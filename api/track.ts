// First-party analytics ingestion endpoint (Vercel serverless function).
//   POST /api/track
// Uses service-role to insert into public.analytics_events. Never leaks data, skips bots,
// verifies optional Bearer token server-side (never trusts a client-supplied user_id),
// and always answers 204 on soft failure so tracking can never disrupt the app.
import { createClient } from '@supabase/supabase-js'
import { bearerOf } from './_account'
import {
  isTrackedEvent, isBotUserAgent, detectDevice, sanitizePath, sanitizeShort,
  cleanReferrer, sanitizeMeta, sourceOf, telegramAlertText, sendTelegramAlert,
} from './_analytics'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).end(); return }
  res.setHeader('Cache-Control', 'no-store')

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
      body = req.body
    }
  } catch {
    res.status(204).end(); return
  }

  if (!isTrackedEvent(body?.event)) { res.status(204).end(); return }

  const country = sanitizeShort(req.headers?.['x-vercel-ip-country'] ?? null, 8)?.toUpperCase() ?? null
  const device = detectDevice(ua)
  const path = sanitizePath(body.path)
  const visitor_id = sanitizeShort(body.visitorId, 64)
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

    // High-value alerts (silently skipped unless TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID are set)
    if (body.event === 'signup_completed' || body.event === 'checkout_started') {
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
