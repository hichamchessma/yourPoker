// The PURE half of the Stripe webhook (api/stripe-webhook.ts): signature check + mapping of a
// Stripe subscription onto our `subscriptions` row. No I/O → covered by the coach bench (AA).
// The leading "_" keeps Vercel from exposing this file as an endpoint.
import crypto from 'crypto'

const TOLERANCE_S = 300        // Stripe's default replay window

export type Status = 'active' | 'cancelled' | 'expired'
export type Plan = 'monthly' | 'yearly'

/** Stripe-Signature: "t=<unix>,v1=<hex>[,v1=<hex>…]" — HMAC-SHA256 of "<t>.<raw body>". */
export function verifyStripeSignature(raw: Buffer, header: string, secret: string, nowS = Math.floor(Date.now() / 1000)): boolean {
  const parts = header.split(',').map(p => p.trim().split('='))
  const t = Number(parts.find(([k]) => k === 't')?.[1])
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '')
  if (!Number.isFinite(t) || !sigs.length || Math.abs(nowS - t) > TOLERANCE_S) return false
  const expected = crypto.createHmac('sha256', secret).update(`${t}.`).update(raw).digest('hex')
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)))
}

/** Stripe subscription status → ours. Cancel-at-period-end = 'cancelled' (still PRO until the
 *  paid date, see refreshProFromServer). past_due keeps PRO while Stripe retries the card; it
 *  ends as canceled / unpaid → 'expired'. */
export function statusOf(sub: any): Status {
  const s = String(sub?.status ?? '')
  if (s === 'active' || s === 'trialing' || s === 'past_due') return sub?.cancel_at_period_end ? 'cancelled' : 'active'
  return 'expired'   // canceled, unpaid, incomplete, incomplete_expired, paused
}

export function planOf(sub: any): Plan | null {
  const interval = sub?.items?.data?.[0]?.price?.recurring?.interval ?? sub?.plan?.interval
  return interval === 'year' ? 'yearly' : interval === 'month' ? 'monthly' : null
}

/** current_period_end moved onto the subscription ITEM in recent API versions — read both. */
export function periodEndOf(sub: any): string | null {
  const ts = sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end
  return typeof ts === 'number' ? new Date(ts * 1000).toISOString() : null
}
