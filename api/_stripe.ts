// The PURE half of the Stripe webhook (api/stripe-webhook.ts): signature check + mapping of a
// Stripe subscription onto our `subscriptions` row. No I/O → covered by the coach bench (AA).
// The leading "_" keeps Vercel from exposing this file as an endpoint.
import crypto from 'crypto'
import type { RefundOutcome } from './_refund'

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

// ── The event logic (pure: the database and Stripe are injected — api/stripe-webhook.ts gives the real ones, the
// coach bench (AA) in-memory ones) ──────────────────────────────────────────────────────────────────────────────
// ONE rule makes repeated and out-of-order events harmless: the event only says WHICH subscription changed; its state is
// always read LIVE from Stripe (getSub), and the row is set from that. A canceled Stripe subscription can never come
// back (Stripe's rule), anything else can (unpaid → paid, paused → resumed): no state of ours is "final".
//
// ONE live subscription per account: the account's row points at it (ls_subscription_id). A new one bought while the
// row's subscription will still bill is a DUPLICATE: cancelled at once, the existing reference kept. Every linked
// subscription carries the account in its metadata (user_id): an event about a subscription no row points at (two
// checkouts processed at the same time, the second overwrote the first) still finds its account and is judged again.

export interface SubRecord { user_id: string; status: string; plan: string | null; ls_subscription_id: string | null; current_period_end: string | null }
export type Fields = Pick<SubRecord, 'status' | 'plan' | 'ls_subscription_id' | 'current_period_end'>
export interface WebhookDeps {
  rowOfUser(userId: string): Promise<SubRecord | null>
  rowOfSub(subId: string): Promise<SubRecord | null>
  /** ATOMIC compare-and-swap on the account's row: write `fields` only if its subscription reference is
   *  still `expected` (null = no row, or a row without reference). false = another request changed it
   *  first → re-read and decide again. Two webhooks running at the same time can never both "win". */
  swap(userId: string, expected: string | null, fields: Fields): Promise<boolean>
  /** The live subscription, 'gone' if Stripe no longer has it; THROWS on any other failure (→ 500 → Stripe retries). */
  getSub(subId: string): Promise<any | 'gone'>
  /** Cancel now; true once it is cancelled (already cancelled / gone counts). */
  cancelSub(subId: string, why: string): Promise<boolean>
  /** Refund what DUPLICATE `subId` was paid while `kept` (live) was billing — api/_refund.ts refundDuplicate.
   *  Idempotent; says what Stripe says (pending / review are never a success); throws on transient failures. */
  refundSub(subId: string, kept: any): Promise<RefundOutcome>
}

/** Will it charge the customer again? */
export const billing = (sub: any): boolean => sub !== 'gone' && ['active', 'trialing', 'past_due'].includes(String(sub?.status)) && !sub?.cancel_at_period_end
/** Not billing now but may start again by itself (an unpaid invoice paid, a pause resumed). */
const revivable = (sub: any): boolean => sub !== 'gone' && ['unpaid', 'paused', 'incomplete'].includes(String(sub?.status))
export const fieldsOf = (subId: string, sub: any): Fields => sub === 'gone'
  ? { status: 'expired', plan: null, ls_subscription_id: subId, current_period_end: null }
  : { status: statusOf(sub), plan: planOf(sub), ls_subscription_id: subId, current_period_end: periodEndOf(sub) }
/** The account a subscription was created for (api/_checkout.ts writes it at creation, server-side). */
export const ownerOf = (sub: any): string | null => (sub !== 'gone' && typeof sub?.metadata?.user_id === 'string' && sub.metadata.user_id) || null

/** The subscription this one was cancelled as a duplicate of (our own cancellation comment), or null. */
export const duplicateOf = (sub: any): string | null => {
  const m = sub !== 'gone' && sub?.status === 'canceled' ? /^duplicate of (sub_[A-Za-z0-9]+)/.exec(String(sub?.cancellation_details?.comment ?? '')) : null
  return m ? m[1] : null
}
export const REVIEW = 'MANUAL REVIEW'

/** Refund (as far as Stripe confirms), then stop the duplicate's billing. Pending → error (Stripe retries the
 *  event; the cancelled duplicate is recognised by its comment and re-checked). Review → said, never a success. */
async function settleDuplicate(d: WebhookDeps, had: string, old: any, subId: string): Promise<string> {
  const r = await d.refundSub(subId, old)                                 // a transient failure throws here: nothing cancelled yet
  if (!await d.cancelSub(subId, `duplicate of ${had}${r.state === 'review' ? ` — refund: ${REVIEW}` : ''}`)) throw new Error(`could not cancel duplicate ${subId}`)
  if (r.state === 'pending') throw new Error(`duplicate ${subId} cancelled, refund still pending (${r.detail}) — retry`)
  if (r.state === 'review') return `${REVIEW}: duplicate ${subId} of ${had} cancelled, refund not confirmed (${r.detail})`
  return `duplicate: kept ${had}, ${r.state === 'refunded' ? 'refunded' : 'nothing duplicated to refund'} and cancelled ${subId} (${r.detail})`
}

const TRIES = 4
const done = (subId: string, sub: any) => `${subId} → ${fieldsOf(subId, sub).status}`

/** One decision for `subId` (live state `sub`) owned by `userId`; null = the row changed under us (lost a swap). */
async function attachOnce(d: WebhookDeps, userId: string, subId: string, sub: any): Promise<string | null> {
  const row = await d.rowOfUser(userId), had = row?.ls_subscription_id ?? null
  if (had === subId) return await d.swap(userId, subId, fieldsOf(subId, sub)) ? done(subId, sub) : null
  if (had) {
    const old = await d.getSub(had)
    if (billing(old)) {
      if (!billing(sub) && duplicateOf(sub) !== had) return `kept ${had}: ${subId} does not bill`
      if (!await d.swap(userId, had, fieldsOf(had, old))) return null     // the existing reference, refreshed — still ours?
      return settleDuplicate(d, had, old, subId)                          // also re-checks a duplicate we already cancelled
    }
    if (!billing(sub)) return `kept ${had}: neither bills`
    if (revivable(old) && !await d.cancelSub(had, `replaced by ${subId}`)) throw new Error(`could not cancel replaced ${had}`)
  }
  return await d.swap(userId, had, fieldsOf(subId, sub)) ? done(subId, sub) : null
}

/** `subId` belongs to `userId`: link it, keep the existing one, or refund + cancel it as a duplicate.
 *  Every write is a compare-and-swap: two concurrent checkouts of one account → one links, the other
 *  loses its swap, re-reads, sees the first and is refunded + cancelled. No metadata event is needed. */
async function attach(d: WebhookDeps, userId: string, subId: string, sub: any): Promise<string> {
  const owner = ownerOf(sub)
  if (owner && owner !== userId) return `skipped: ${subId} was created for another account`     // never link a payment to the wrong account
  for (let i = 0; i < TRIES; i++) { const r = await attachOnce(d, userId, subId, sub); if (r !== null) return r }
  throw new Error(`contention on ${userId}`)                                                       // 500 → Stripe retries later
}

export async function processEvent(event: any, d: WebhookDeps): Promise<string> {
  const obj = event?.data?.object
  switch (event?.type) {
    case 'checkout.session.completed': {
      const userId = obj?.client_reference_id                                 // set by api/_checkout.ts from the VERIFIED token
      const subId = typeof obj?.subscription === 'string' ? obj.subscription : obj?.subscription?.id
      if (obj?.mode !== 'subscription' || !subId) return 'skipped: not a subscription checkout'
      if (!userId) return 'skipped: no client_reference_id (paid without being signed in?)'
      return attach(d, String(userId), subId, await d.getSub(subId))
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed': {
      const subId = obj?.id
      if (!subId) return 'skipped: no subscription id'
      const sub = await d.getSub(subId)
      for (let i = 0; i < TRIES; i++) {
        const row = await d.rowOfSub(subId)
        if (row) { if (await d.swap(row.user_id, subId, fieldsOf(subId, sub))) return done(subId, sub); continue }
        const owner = ownerOf(sub)
        if (!owner) return `skipped: ${subId} not linked to an account yet`       // its checkout links it
        return attach(d, owner, subId, sub)
      }
      throw new Error(`contention on ${subId}`)
    }
    default: return `ignored ${event?.type}`
  }
}
