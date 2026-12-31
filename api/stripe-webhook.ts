// ─────────────────────────────────────────────────────────────────────────────
// Stripe webhook (Vercel serverless function). The "S'abonner" buttons open a Checkout Session that
// api/create-checkout-session.ts created SERVER-SIDE for the verified account (client_reference_id +
// subscription metadata user_id = that account); Stripe POSTs the events here, we verify
// the signature (native `crypto`, no Stripe SDK), READ THE SUBSCRIPTION LIVE from Stripe and write
// the account's PRO status into the Supabase `subscriptions` table with the SERVICE-ROLE key.
// The decisions (repeated / out-of-order events, duplicates, revival after an unpaid invoice) are
// in api/_stripe.ts processEvent, pure and covered by the coach bench (AA). Every write to the row is a
// compare-and-swap (UPDATE … WHERE ls_subscription_id = <expected> / INSERT … ON CONFLICT DO NOTHING):
// two webhooks of one account racing can never both link their subscription.
//
// INERT until ALL of these are set in Vercel (else 500 → Stripe keeps retrying, nothing is lost):
//   STRIPE_WEBHOOK_SECRET       (whsec_… — Stripe → Developers → Webhooks → the endpoint)
//   STRIPE_SECRET_KEY           (rk_… restricted: Subscriptions read/write, Checkout Sessions write, Invoices read,
//                                Refunds write, Customers read, Customer portal write)
//   SUPABASE_URL                (same value as VITE_SUPABASE_URL)
//   SUPABASE_SERVICE_ROLE_KEY   (Supabase → Settings → API → service_role — SECRET)
//
// Events: checkout.session.completed, customer.subscription.created / updated / deleted / paused / resumed.
// The Stripe subscription id is stored in the historical `ls_subscription_id` column.
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@supabase/supabase-js'
import { verifyStripeSignature, processEvent, REVIEW, type Fields, type SubRecord, type WebhookDeps } from './_stripe'
import { refundDuplicate } from './_refund'
import { telegramAlertText, sendTelegramAlert } from './_analytics'

// We need the RAW body to verify the signature, so disable Vercel's body parser.
export const config = { api: { bodyParser: false } }

const STRIPE = 'https://api.stripe.com/v1'
const COLS = 'user_id,status,plan,ls_subscription_id,current_period_end'

const MAX_RAW_BODY = 1_048_576 // 1 MB cap
async function readRawBody(req: any): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buf.length
    if (size > MAX_RAW_BODY) throw new Error('payload_too_large')
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function depsFor(supabaseUrl: string, serviceKey: string, stripeKey: string): WebhookDeps {
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  const auth = { Authorization: `Bearer ${stripeKey}` }
  const getSub = async (id: string): Promise<any | 'gone'> => {
    const r = await fetch(`${STRIPE}/subscriptions/${encodeURIComponent(id)}`, { headers: auth })
    if (r.status === 404) return 'gone'
    if (!r.ok) throw new Error(`stripe ${r.status}`)
    return r.json()
  }
  const one = async (col: string, v: string): Promise<SubRecord | null> => {
    const { data, error } = await db.from('subscriptions').select(COLS).eq(col, v).maybeSingle()
    if (error) throw new Error(error.message)
    return (data as SubRecord | null) ?? null
  }
  return {
    rowOfUser: id => one('user_id', id),
    rowOfSub: id => one('ls_subscription_id', id),
    swap: async (userId: string, expected: string | null, f: Fields) => {
      const row = { ...f, updated_at: new Date().toISOString() }
      if (expected === null) {
        // no row yet → INSERT … ON CONFLICT DO NOTHING RETURNING (only the request that inserted gets a row back)
        const ins = await db.from('subscriptions').upsert({ user_id: userId, ...row }, { onConflict: 'user_id', ignoreDuplicates: true }).select('user_id')
        if (ins.error) throw new Error(ins.error.message)
        if (ins.data?.length) return true
      }
      // a row exists → UPDATE only while it still references `expected` (row lock + re-check in PostgreSQL)
      const q = db.from('subscriptions').update(row).eq('user_id', userId)
      const up = await (expected === null ? q.is('ls_subscription_id', null) : q.eq('ls_subscription_id', expected)).select('user_id')
      if (up.error) throw new Error(up.error.message)
      return (up.data?.length ?? 0) > 0
    },
    getSub,
    cancelSub: async (id: string, why: string) => {
      const r = await fetch(`${STRIPE}/subscriptions/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ 'cancellation_details[comment]': why.slice(0, 200) }).toString() })
      if (r.ok || r.status === 404) return true
      const live = await getSub(id)                             // already cancelled answers with an error too
      return live === 'gone' || live?.status === 'canceled'
    },
    refundSub: (id: string, kept: any) => refundDuplicate(fetch as any, stripeKey, id, kept),
  }
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'method not allowed' }); return }

  const secret = process.env.STRIPE_WEBHOOK_SECRET
  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const stripeKey = (process.env.STRIPE_SECRET_KEY ?? '').trim()
  if (!secret || !supabaseUrl || !serviceKey || !stripeKey) { res.status(500).json({ error: 'payments not configured' }); return }

  // 1) Verify the signature over the raw body.
  const raw = await readRawBody(req)
  if (!verifyStripeSignature(raw, String(req.headers['stripe-signature'] || ''), secret)) {
    res.status(400).json({ error: 'invalid signature' }); return
  }

  // 2) Parse the event.
  let event: any
  try { event = JSON.parse(raw.toString('utf8')) } catch { res.status(400).json({ error: 'bad json' }); return }

  // 3) Decide from the LIVE subscription and write with the service role. A thrown error → 500 → Stripe retries.
  try {
    const result = await processEvent(event, depsFor(supabaseUrl, serviceKey, stripeKey))
    if (result.startsWith(REVIEW)) console.error(`[stripe-webhook] ${result}`)        // Vercel logs: a duplicate's refund to settle by hand
    // Non-blocking first-party telemetry + Telegram alert for brand-new PRO conversions (deduped by sessionId)
    if (event?.type === 'checkout.session.completed' && result.endsWith('→ active')) {
      try {
        const obj = event?.data?.object ?? {}
        const sessionId = typeof obj?.id === 'string' ? obj.id : null
        const uid = typeof obj?.client_reference_id === 'string' ? obj.client_reference_id : null
        const email = obj?.customer_details?.email || obj?.customer_email || null
        const name = obj?.customer_details?.name || null
        const country = obj?.customer_details?.address?.country || null
        const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
        let dup = false
        if (sessionId) {
          const existing = await db.from('analytics_events').select('id').eq('event', 'pro_subscribed').filter('meta->>sessionId', 'eq', sessionId).limit(1)
          dup = !!(existing.data && existing.data.length > 0)
        }
        if (!dup) {
          await db.from('analytics_events').insert({
            event: 'pro_subscribed',
            path: '/pricing',
            user_id: uid,
            country,
            meta: {
              sessionId,
              amount: typeof obj?.amount_total === 'number' ? obj.amount_total / 100 : null,
              currency: obj?.currency ?? null,
            },
          })
          await sendTelegramAlert(telegramAlertText({ event: 'pro_subscribed', email, name, country }))
        }
      } catch { /* telemetry never breaks a webhook */ }
    }
    res.status(200).json({ ok: true, result })
  } catch (e: any) {
    console.error('[stripe-webhook] error', String(e?.message ?? e))
    res.status(500).json({ error: 'webhook_error' })
  }
}
