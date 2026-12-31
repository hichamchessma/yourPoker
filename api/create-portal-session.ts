// ─────────────────────────────────────────────────────────────────────────────
// Stripe customer portal (Vercel serverless function): "Gérer ou résilier mon abonnement".
// The client POSTs with `Authorization: Bearer <supabase access token>`; we verify it with the
// service role, read the caller's `subscriptions` row, ask Stripe for the subscription's customer,
// then create a billing-portal session and return { url } (the browser leaves for Stripe).
//
// Env (Vercel): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, STRIPE_SECRET_KEY (rk_… restricted key:
// Subscriptions read/write, Customers read, Customer portal write). Optional APP_URL (return origin).
// The portal itself must be configured once in Stripe → Settings → Billing → Customer portal.
//
// Errors (JSON { error }): unauthorized 401 · no_subscription 404 · not_configured 503 · stripe_error 502.
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@supabase/supabase-js'
import { bearerOf, portalEligibility, portalReturnUrl, customerOf } from './_portal'

const STRIPE = 'https://api.stripe.com/v1'

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return }
  res.setHeader('Cache-Control', 'no-store')

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const stripeKey = (process.env.STRIPE_SECRET_KEY ?? '').trim()
  if (!supabaseUrl || !serviceKey || !stripeKey) { res.status(503).json({ error: 'not_configured' }); return }

  // 1) Who is calling? (the Supabase access token, verified server-side)
  const token = bearerOf(req.headers?.authorization)
  if (!token) { res.status(401).json({ error: 'unauthorized' }); return }
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } })
  const { data: auth, error: authErr } = await db.auth.getUser(token)
  const user = auth?.user
  if (authErr || !user) { res.status(401).json({ error: 'unauthorized' }); return }

  // 2) Their subscription row (service role — the client can't forge it)
  const { data: row, error: rowErr } = await db.from('subscriptions').select('plan,ls_subscription_id').eq('user_id', user.id).maybeSingle()
  if (rowErr) { res.status(503).json({ error: 'not_configured' }); return }
  const elig = portalEligibility(row)
  if (!elig.ok) { res.status(404).json({ error: elig.reason }); return }

  try {
    // 3) Subscription → customer
    const subR = await fetch(`${STRIPE}/subscriptions/${encodeURIComponent(elig.subscriptionId)}`, { headers: { Authorization: `Bearer ${stripeKey}` } })
    if (subR.status === 404) { res.status(404).json({ error: 'no_subscription' }); return }
    if (!subR.ok) { res.status(502).json({ error: 'stripe_error' }); return }
    const customer = customerOf(await subR.json())
    if (!customer) { res.status(502).json({ error: 'stripe_error' }); return }

    // 4) Portal session
    const body = new URLSearchParams({ customer, return_url: portalReturnUrl(process.env.APP_URL, req.headers?.origin) })
    const pR = await fetch(`${STRIPE}/billing_portal/sessions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    const session: any = pR.ok ? await pR.json() : null
    if (!session || typeof session.url !== 'string') { res.status(502).json({ error: 'stripe_error' }); return }
    res.status(200).json({ url: session.url })
  } catch {
    res.status(502).json({ error: 'stripe_error' })
  }
}
