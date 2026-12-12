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
import { bearerOf, deletionPlan, stripeCancelOk, USER_TABLES } from './_account'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method_not_allowed' }); return }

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
    // 1) the subscription first: nobody gets billed for a deleted account
    const { data: sub, error: subErr } = await db.from('subscriptions').select('status,ls_subscription_id').eq('user_id', userId).maybeSingle()
    if (subErr) throw new Error(subErr.message)
    const plan = deletionPlan(sub, !!stripeKey)
    if (!plan.ok) { res.status(409).json({ error: plan.error }); return }
    if (plan.cancelStripe) {
      const r = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(plan.cancelStripe)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      if (!stripeCancelOk(r.status)) { res.status(502).json({ error: 'stripe_cancel_failed' }); return }
    }

    // 2) the user's data, table by table
    for (const table of USER_TABLES) {
      const { error } = await db.from(table).delete().eq('user_id', userId)
      if (error) throw new Error(`${table}: ${error.message}`)
    }

    // 3) the account itself
    const { error: delErr } = await db.auth.admin.deleteUser(userId)
    if (delErr) throw new Error(delErr.message)

    res.status(200).json({ ok: true })
  } catch (e: any) {
    console.error('[delete-account]', String(e?.message ?? e))
    res.status(500).json({ error: 'delete_failed' })
  }
}
