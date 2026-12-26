// Refund of a DUPLICATE subscription's payment (api/_stripe.ts attach → deps.refundSub). The real Stripe
// calls, with `fetch` injected → the coach bench (AA) runs THIS code against a simulated Stripe.
// The leading "_" keeps Vercel from exposing this file as an endpoint.
//
// Only what is really duplicated is refunded: a paid invoice of the duplicate whose service period starts
// while the KEPT subscription was already running (1-day tolerance: two checkouts a few seconds apart).
// Never "refunded" without Stripe saying so:
//   • a refund pending at Stripe → 'pending' (the webhook errors → Stripe retries the event and re-checks);
//   • a paid invoice without a card charge, a period straddling the kept one's start, a failed / refused
//     refund, an unreadable invoice → 'review' (manual review, said in the result — never a success);
//   • network / 5xx / 429 → throws (nothing decided, Stripe retries).
// Idempotent: the charge's existing refunds are read first; a new refund only when none succeeded or is pending.

export const STRIPE_API = 'https://api.stripe.com/v1'
/** Pinned so `invoice.charge` and `line.type` keep their shape whatever the account's default version. */
export const STRIPE_VERSION = '2024-06-20'
export const OVERLAP_TOLERANCE_S = 24 * 3600

export type RefundState = 'refunded' | 'nothing' | 'pending' | 'review'
export interface RefundOutcome { state: RefundState; detail: string }
type Fetch = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

class Transient extends Error {}

async function call(f: Fetch, key: string, path: string, init: { method?: string; form?: Record<string, string>; idem?: string } = {}): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION }
  if (init.form) headers['Content-Type'] = 'application/x-www-form-urlencoded'
  if (init.idem) headers['Idempotency-Key'] = init.idem
  let r
  try { r = await f(`${STRIPE_API}${path}`, { method: init.method ?? 'GET', headers, body: init.form ? new URLSearchParams(init.form).toString() : undefined }) }
  catch (e: any) { throw new Transient(`stripe unreachable: ${e?.message ?? e}`) }
  const body = await r.json().catch(() => null)
  if (r.status === 429 || r.status >= 500) throw new Transient(`stripe ${r.status} on ${path.split('?')[0]}`)
  return { status: r.status, body }
}

async function listAll(f: Fetch, key: string, path: string): Promise<any[] | null> {
  const out: any[] = []
  for (let after = '', page = 0; page < 20; page++) {
    const r = await call(f, key, `${path}&limit=100${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`)
    if (r.status !== 200 || !Array.isArray(r.body?.data)) return null
    out.push(...r.body.data)
    if (!r.body.has_more || !r.body.data.length) return out
    after = String(r.body.data[r.body.data.length - 1].id)
  }
  return null
}

/** The service period of an invoice's subscription lines, or null if unreadable. */
function periodOf(inv: any): { start: number; end: number } | null {
  const lines = (inv?.lines?.data ?? []).filter((l: any) => l?.type === 'subscription' && Number.isFinite(l?.period?.start) && Number.isFinite(l?.period?.end))
  if (!lines.length || inv?.lines?.has_more) return null
  return { start: Math.min(...lines.map((l: any) => l.period.start)), end: Math.max(...lines.map((l: any) => l.period.end)) }
}

/** One paid invoice's charge → refunded / pending / review (reads its refunds first: idempotent). */
async function refundCharge(f: Fetch, key: string, dupId: string, inv: any, charge: string): Promise<RefundOutcome> {
  const refunds = await listAll(f, key, `/refunds?charge=${encodeURIComponent(charge)}`)
  if (!refunds) return { state: 'review', detail: `${inv.id}: refunds of ${charge} unreadable` }
  const ok = refunds.filter(r => r?.status === 'succeeded').reduce((s, r) => s + Number(r?.amount ?? 0), 0)
  if (ok >= Number(inv.amount_paid)) return { state: 'refunded', detail: `${inv.id}: refunded` }
  if (refunds.some(r => r?.status === 'pending' || r?.status === 'requires_action')) return { state: 'pending', detail: `${inv.id}: refund pending` }
  if (refunds.some(r => r?.status === 'failed' || r?.status === 'canceled')) return { state: 'review', detail: `${inv.id}: an earlier refund failed` }
  if (ok > 0) return { state: 'review', detail: `${inv.id}: partly refunded already` }
  const r = await call(f, key, '/refunds', {
    method: 'POST', idem: `refund-duplicate-${inv.id}`,
    form: { charge, reason: 'duplicate', 'metadata[subscription]': dupId, 'metadata[invoice]': String(inv.id) },
  })
  if (r.status !== 200) {
    return { state: 'review', detail: `${inv.id}: refund refused (${r.body?.error?.code ?? r.status})` }
  }
  const st = r.body?.status
  if (st === 'succeeded') return { state: 'refunded', detail: `${inv.id}: refunded` }
  if (st === 'pending' || st === 'requires_action') return { state: 'pending', detail: `${inv.id}: refund pending` }
  return { state: 'review', detail: `${inv.id}: refund ${st ?? 'unknown'}` }
}

const RANK: Record<RefundState, number> = { nothing: 0, refunded: 1, review: 2, pending: 3 }

/** Refund what duplicate `dupId` was paid for the time `kept` (the live kept subscription) was already billing. */
export async function refundDuplicate(f: Fetch, key: string, dupId: string, kept: any): Promise<RefundOutcome> {
  const keptStart = Number(kept?.start_date)
  if (!Number.isFinite(keptStart) || keptStart <= 0) return { state: 'review', detail: 'kept subscription start unknown' }
  const invoices = await listAll(f, key, `/invoices?subscription=${encodeURIComponent(dupId)}&status=paid`)
  if (!invoices) return { state: 'review', detail: `invoices of ${dupId} unreadable` }
  const out: RefundOutcome[] = []
  for (const inv of invoices) {
    if (inv?.status !== 'paid' || !(Number(inv?.amount_paid) > 0)) continue
    const p = periodOf(inv)
    if (!p) { out.push({ state: 'review', detail: `${inv?.id}: period unreadable` }); continue }
    if (p.end <= keptStart) continue                                         // before the kept one existed: not a duplicate
    if (p.start < keptStart - OVERLAP_TOLERANCE_S) { out.push({ state: 'review', detail: `${inv.id}: period straddles the kept subscription's start` }); continue }
    const charge = typeof inv.charge === 'string' ? inv.charge : inv.charge?.id
    if (typeof charge !== 'string') { out.push({ state: 'review', detail: `${inv.id}: paid without a card charge` }); continue }
    out.push(await refundCharge(f, key, dupId, inv, charge))
  }
  if (!out.length) return { state: 'nothing', detail: 'no duplicated payment' }
  const worst = out.reduce((a, b) => (RANK[b.state] > RANK[a.state] ? b : a))
  return { state: worst.state, detail: out.map(o => o.detail).join('; ') }
}
