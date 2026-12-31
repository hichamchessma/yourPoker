// ─────────────────────────────────────────────────────────────────────────────
// Account deletion (Vercel serverless function) — GDPR "right to erasure", triggered by
// "Supprimer mon compte" in the profile page.
//
//   POST /api/delete-account   Authorization: Bearer <Supabase access token>
//   → 200 { ok: true }  ·  4xx/5xx { error: <code> }
//
// 1. the caller is identified by its OWN access token (service-role `auth.getUser(token)`),
//    so nobody can delete someone else's account;
// 2. a live Stripe subscription is cancelled IMMEDIATELY first (no billing after deletion) —
//    without STRIPE_SECRET_KEY an active one is refused with 'active_subscription';
// 3. the rows of sessions / perf_scores / daily_usage / subscriptions are deleted explicitly
//    (the FKs cascade too, but we don't rely on it), then the auth user itself.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (required) · STRIPE_SECRET_KEY (to cancel).
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@supabase/supabase-js'
import { bearerOf } from './_account'
import { purgeAccount } from './_accountOps'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return }
  res.setHeader('Cache-Control', 'no-store')

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const stripeKey = process.env.STRIPE_SECRET_KEY
  if (!supabaseUrl || !serviceKey) { res.status(500).json({ error: 'not_configured' }); return }

  const token = bearerOf(req.headers?.authorization)
  if (!token) { res.status(401).json({ error: 'unauthorized' }); return }

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: auth, error: authErr } = await db.auth.getUser(token)
  const userId = auth?.user?.id
  if (authErr || !userId) { res.status(401).json({ error: 'unauthorized' }); return }

  try {
    const r = await purgeAccount(db, userId, stripeKey)
    if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
    res.status(200).json({ ok: true })
  } catch (e: any) {
    console.error('[delete-account]', String(e?.message ?? e))
    res.status(500).json({ error: 'delete_failed' })
  }
}
