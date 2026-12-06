// ─────────────────────────────────────────────────────────────────────────────
// Stripe webhook (Vercel serverless function). The "S'abonner" buttons open a Stripe Payment
// Link with ?client_reference_id=<supabase user id>; Stripe POSTs the events here, we verify
// the signature (native `crypto`, no Stripe SDK) and write the user's PRO status into the
// Supabase `subscriptions` table with the SERVICE-ROLE key (never the client).
//
// INERT until these are set in Vercel:
//   STRIPE_WEBHOOK_SECRET       (whsec_… — Stripe → Developers → Webhooks → the endpoint)
//   SUPABASE_URL                (same value as VITE_SUPABASE_URL)
//   SUPABASE_SERVICE_ROLE_KEY   (Supabase → Settings → API → service_role — SECRET)
// Optional:
//   STRIPE_SECRET_KEY           (sk_… / rk_… with read access to subscriptions) — at checkout,
//                               reads the exact plan + period end; without it they are inferred
//                               from the amount and corrected by the next subscription event.
//
// Events: checkout.session.completed (links the sub_… to the user), customer.subscription.updated
// (renewal, cancel at period end, payment trouble), customer.subscription.deleted (ended).
// The Stripe subscription id is stored in the historical `ls_subscription_id` column.
// ─────────────────────────────────────────────────────────────────────────────
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { verifyStripeSignature, statusOf, planOf, periodEndOf, type Status, type Plan } from './_stripe'

// We need the RAW body to verify the signature, so disable Vercel's body parser.
export const config = { api: { bodyParser: false } }

const YEARLY_MIN_CENTS = 5000  // 89 € yearly vs 14,99 € monthly — only used without STRIPE_SECRET_KEY
const GRACE_DAYS = 2           // fallback period end = 1 interval + grace, until the next event fixes it

async function readRawBody(req: any): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  return Buffer.concat(chunks)
}

async function fetchSubscription(id: string): Promise<any | null> {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return null
  try {
    const r = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` } })
    return r.ok ? await r.json() : null
  } catch { return null }
}

/** checkout.session.completed → the first link between the Stripe subscription and the account. */
async function onCheckoutCompleted(db: SupabaseClient, session: any): Promise<string> {
  const userId = session?.client_reference_id
  const subId = typeof session?.subscription === 'string' ? session.subscription : session?.subscription?.id
  if (session?.mode !== 'subscription' || !subId) return 'skipped: not a subscription checkout'
  if (!userId) return 'skipped: no client_reference_id (paid without being signed in?)'

  const sub = await fetchSubscription(subId)
  let status: Status, plan: Plan | null, periodEnd: string | null
  if (sub) {
    status = statusOf(sub); plan = planOf(sub); periodEnd = periodEndOf(sub)
  } else {
    // No API key: the session itself says it's paid; plan from the amount, period end = one
    // interval + grace (the renewal's customer.subscription.updated moves it forward).
    status = session.payment_status === 'paid' || session.payment_status === 'no_payment_required' ? 'active' : 'expired'
    plan = Number(session.amount_total) >= YEARLY_MIN_CENTS ? 'yearly' : 'monthly'
    const end = new Date()
    if (plan === 'yearly') end.setFullYear(end.getFullYear() + 1); else end.setMonth(end.getMonth() + 1)
    end.setDate(end.getDate() + GRACE_DAYS)
    periodEnd = end.toISOString()
  }
  const { error } = await db.from('subscriptions').upsert({
    user_id: userId, status, plan, ls_subscription_id: subId, current_period_end: periodEnd, updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' })
  if (error) throw new Error(error.message)
  return `linked ${subId} → ${status}`
}

/** customer.subscription.updated / .deleted → find the account by its sub_… id. */
async function onSubscriptionChange(db: SupabaseClient, sub: any, deleted: boolean): Promise<string> {
  const subId = sub?.id
  if (!subId) return 'skipped: no subscription id'
  const { data: row, error: readErr } = await db.from('subscriptions').select('user_id,status').eq('ls_subscription_id', subId).maybeSingle()
  if (readErr) throw new Error(readErr.message)
  // Not linked yet (checkout.session.completed not received) → it will read the live state itself.
  if (!row) return `skipped: ${subId} not linked to an account yet`
  // A deleted subscription is terminal: a late, out-of-order "updated" must not revive it.
  if (row.status === 'expired' && !deleted) return 'skipped: subscription already ended'
  const { error } = await db.from('subscriptions').update({
    status: deleted ? 'expired' : statusOf(sub),
    plan: planOf(sub),
    current_period_end: periodEndOf(sub),
    updated_at: new Date().toISOString(),
  }).eq('user_id', row.user_id).eq('ls_subscription_id', subId)
  if (error) throw new Error(error.message)
  return `${subId} → ${deleted ? 'expired' : statusOf(sub)}`
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return }

  const secret = process.env.STRIPE_WEBHOOK_SECRET
  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret || !supabaseUrl || !serviceKey) { res.status(500).json({ error: 'payments not configured' }); return }

  // 1) Verify the signature over the raw body.
  const raw = await readRawBody(req)
  if (!verifyStripeSignature(raw, String(req.headers['stripe-signature'] || ''), secret)) {
    res.status(400).json({ error: 'invalid signature' }); return
  }

  // 2) Parse the event.
  let event: any
  try { event = JSON.parse(raw.toString('utf8')) } catch { res.status(400).json({ error: 'bad json' }); return }
  const obj = event?.data?.object

  // 3) Write with the service role (bypasses RLS — server only). A thrown error → 500 → Stripe retries.
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  try {
    let result: string
    switch (event?.type) {
      case 'checkout.session.completed': result = await onCheckoutCompleted(db, obj); break
      case 'customer.subscription.updated': result = await onSubscriptionChange(db, obj, false); break
      case 'customer.subscription.deleted': result = await onSubscriptionChange(db, obj, true); break
      default: result = `ignored ${event?.type}`
    }
    res.status(200).json({ ok: true, result })
  } catch (e: any) {
    res.status(500).json({ error: String(e?.message ?? e) })
  }
}
