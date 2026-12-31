// ─────────────────────────────────────────────────────────────────────────────
// Stripe Checkout (Vercel serverless function): "Passer PRO". The client POSTs { cycle } with
// `Authorization: Bearer <supabase access token>`; the account comes from THAT token (verified with
// the service role), never from the browser. Decisions in api/_checkout.ts (pure, coach bench AA):
// already billed → 409, same account + cycle within 30 min → the same session (Idempotency-Key).
//
// Env (Vercel): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, STRIPE_SECRET_KEY (rk_… restricted key, see
// api/stripe-webhook.ts), STRIPE_PRICE_MONTHLY, STRIPE_PRICE_YEARLY (price_… ids). Optional APP_URL.
//
// Errors (JSON { error }): unauthorized 401 · bad_cycle 400 · already_pro 409 · not_configured 503 · stripe_error 502.
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@supabase/supabase-js'
import { createCheckout } from './_checkout'

const STRIPE = 'https://api.stripe.com/v1'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return }
  res.setHeader('Cache-Control', 'no-store')

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const stripeKey = (process.env.STRIPE_SECRET_KEY ?? '').trim()
  if (!supabaseUrl || !serviceKey || !stripeKey) { res.status(503).json({ error: 'not_configured' }); return }

  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  const auth = { Authorization: `Bearer ${stripeKey}` }
  const r = await createCheckout(
    { authorization: req.headers?.authorization, body: req.body, origin: req.headers?.origin },
    { prices: { monthly: process.env.STRIPE_PRICE_MONTHLY, yearly: process.env.STRIPE_PRICE_YEARLY }, appUrl: process.env.APP_URL, now: Date.now() },
    {
      userOf: async token => {
        const { data, error } = await db.auth.getUser(token)
        return error || !data?.user ? null : { id: data.user.id, email: data.user.email ?? null }
      },
      rowOfUser: async id => {
        const { data, error } = await db.from('subscriptions').select('ls_subscription_id').eq('user_id', id).maybeSingle()
        if (error) throw new Error(error.message)
        return data ?? null
      },
      getSub: async id => {
        const s = await fetch(`${STRIPE}/subscriptions/${encodeURIComponent(id)}`, { headers: auth })
        if (s.status === 404) return 'gone'
        if (!s.ok) throw new Error(`stripe ${s.status}`)
        return s.json()
      },
      createSession: async (key, form) => {
        const s = await fetch(`${STRIPE}/checkout/sessions`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': key },
          body: new URLSearchParams(form).toString(),
        })
        if (!s.ok) {
          const err = await s.json().catch(() => null) as any
          console.error('[checkout] stripe refused', s.status, err?.error?.type, err?.error?.code, err?.error?.message)
          return null
        }
        return (await s.json()) as any
      },
    },
  )
  res.status(r.status).json(r.body)
}
