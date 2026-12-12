// The PURE half of the account deletion endpoint (api/delete-account.ts): who is calling, and
// what must happen to the Stripe subscription before the account disappears. No I/O → pinned by
// the coach bench (section AA). The leading "_" keeps Vercel from exposing this file as an endpoint.

/** Tables holding the user's rows, deleted explicitly (even though their FK cascades on auth.users). */
export const USER_TABLES = ['sessions', 'perf_scores', 'daily_usage', 'subscriptions'] as const

export type DeletionError = 'active_subscription'

export interface SubRow {
  status?: string | null
  ls_subscription_id?: string | null
}

export type DeletionPlan =
  | { ok: true; cancelStripe: string | null }
  | { ok: false; error: DeletionError }

/** "Bearer <token>" → the token, or null. */
export function bearerOf(header: unknown): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header ?? ''))
  return m ? m[1] : null
}

/**
 * What to do with the Stripe subscription before deleting the account.
 *  - no row / admin grant (no sub_… id) / already 'expired' → nothing to cancel.
 *  - 'active' or 'cancelled' (cancel at period end) with a sub_… id → cancel it NOW on Stripe,
 *    so a deleted account can never be billed again and the subscription doesn't linger.
 *  - no Stripe secret key: an 'active' sub would renew → refuse ('active_subscription', the
 *    player cancels from the billing portal first). A 'cancelled' one will never bill again → go.
 */
export function deletionPlan(sub: SubRow | null | undefined, hasStripeKey: boolean): DeletionPlan {
  const id = sub?.ls_subscription_id ? String(sub.ls_subscription_id) : ''
  const status = String(sub?.status ?? '')
  const live = status === 'active' || status === 'cancelled'
  if (!sub || !id || !live) return { ok: true, cancelStripe: null }
  if (hasStripeKey) return { ok: true, cancelStripe: id }
  return status === 'active' ? { ok: false, error: 'active_subscription' } : { ok: true, cancelStripe: null }
}

/** Stripe DELETE /v1/subscriptions/{id}: 2xx = cancelled; 404 = already gone (nothing left to bill). */
export function stripeCancelOk(httpStatus: number): boolean {
  return (httpStatus >= 200 && httpStatus < 300) || httpStatus === 404
}
