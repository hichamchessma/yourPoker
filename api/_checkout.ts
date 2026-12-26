// The PURE half of api/create-checkout-session.ts: the Stripe Checkout Session is created SERVER-SIDE
// for the account of the VERIFIED Supabase token — never from an id the browser sends. No I/O here
// → covered by the coach bench (AA). The leading "_" keeps Vercel from exposing this file as an endpoint.
//
// Prevention BEFORE any payment:
//  • already billed → 409 already_pro, no session (the row's subscription is read LIVE at Stripe);
//  • the same account asking again for the same cycle within a 30-min window (two devices, a double
//    click) gets the SAME session back (Stripe Idempotency-Key) → it can be paid only once;
//  • the session AND its subscription carry the account (client_reference_id + metadata user_id), so
//    the webhook (api/_stripe.ts) always links the payment to the right account. Two sessions paid at
//    the same time anyway (two devices, two cycles) → the webhook keeps one and refunds + cancels the other.
import { bearerOf, appOrigin } from './_portal'
import { billing } from './_stripe'

export type Cycle = 'monthly' | 'yearly'
export const CHECKOUT_WINDOW_MS = 30 * 60_000
export const SUCCESS_PATH = '/profile?checkout=success'
export const CANCEL_PATH = '/pricing'

/** `{ cycle }` (parsed JSON or its text) → the billing cycle, or null. */
export function cycleOf(body: unknown): Cycle | null {
  let b: any = body
  if (typeof b === 'string') { try { b = JSON.parse(b) } catch { return null } }
  return b?.cycle === 'monthly' || b?.cycle === 'yearly' ? b.cycle : null
}

/** Same account + same cycle + same 30-min window → same key → Stripe returns the same session. */
export const checkoutKey = (userId: string, cycle: Cycle, now: number): string => `checkout-${userId}-${cycle}-${Math.floor(now / CHECKOUT_WINDOW_MS)}`

/** The Checkout Session parameters. Deterministic within a window (Stripe refuses a reused key with other
 *  parameters): `expires_at` = window start + 65 min → the session outlives the window by ≥ 35 min. */
export function checkoutForm(o: { userId: string; email?: string | null; cycle: Cycle; price: string; origin: string; now: number }): Record<string, string> {
  const start = Math.floor(o.now / CHECKOUT_WINDOW_MS) * CHECKOUT_WINDOW_MS
  const f: Record<string, string> = {
    mode: 'subscription',
    'line_items[0][price]': o.price,
    'line_items[0][quantity]': '1',
    client_reference_id: o.userId,
    'metadata[user_id]': o.userId,
    'subscription_data[metadata][user_id]': o.userId,
    success_url: o.origin + SUCCESS_PATH,
    cancel_url: o.origin + CANCEL_PATH,
    expires_at: String(Math.floor((start + 2 * CHECKOUT_WINDOW_MS + 5 * 60_000) / 1000)),
  }
  if (o.email) f.customer_email = o.email
  return f
}

export interface CheckoutDeps {
  /** The account of a Supabase access token (verified with the service role), or null. */
  userOf(token: string): Promise<{ id: string; email?: string | null } | null>
  rowOfUser(userId: string): Promise<{ ls_subscription_id?: string | null } | null>
  /** Live subscription, 'gone' on 404; throws otherwise. */
  getSub(subId: string): Promise<any | 'gone'>
  /** POST /v1/checkout/sessions with this Idempotency-Key; the session JSON, or null on refusal. */
  createSession(key: string, form: Record<string, string>): Promise<{ url?: unknown } | null>
}
export interface CheckoutEnv { prices: Partial<Record<Cycle, string>>; appUrl?: unknown; now: number }
export interface CheckoutReq { authorization: unknown; body: unknown; origin: unknown }
export type CheckoutRes = { status: number; body: { url?: string; error?: string } }

export async function createCheckout(req: CheckoutReq, env: CheckoutEnv, d: CheckoutDeps): Promise<CheckoutRes> {
  const token = bearerOf(req.authorization)
  if (!token) return { status: 401, body: { error: 'unauthorized' } }
  const cycle = cycleOf(req.body)
  if (!cycle) return { status: 400, body: { error: 'bad_cycle' } }
  const price = String(env.prices[cycle] ?? '').trim()
  if (!/^price_[A-Za-z0-9]+$/.test(price)) return { status: 503, body: { error: 'not_configured' } }
  try {
    const user = await d.userOf(token)
    if (!user?.id) return { status: 401, body: { error: 'unauthorized' } }
    const had = (await d.rowOfUser(user.id))?.ls_subscription_id
    if (had && billing(await d.getSub(had))) return { status: 409, body: { error: 'already_pro' } }
    const form = checkoutForm({ userId: user.id, email: user.email, cycle, price, origin: appOrigin(env.appUrl, req.origin), now: env.now })
    const s = await d.createSession(checkoutKey(user.id, cycle, env.now), form)
    return typeof s?.url === 'string' && s.url.startsWith('https://') ? { status: 200, body: { url: s.url } } : { status: 502, body: { error: 'stripe_error' } }
  } catch {
    return { status: 502, body: { error: 'stripe_error' } }
  }
}
