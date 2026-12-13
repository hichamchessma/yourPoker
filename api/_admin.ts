// The PURE half of the admin endpoint (api/admin.ts): who is admin, how a PRO grant extends,
// which tables the universal editor may touch and how a row is addressed. No I/O → pinned by the
// coach bench (section AA). The leading "_" keeps Vercel from exposing this file as an endpoint.

/** Exactly ONE admin: the caller's verified e-mail must equal ADMIN_EMAIL (trimmed, case-insensitive).
 *  Unset / empty ADMIN_EMAIL → nobody is admin (fail closed). */
export function isAdminEmail(email: unknown, adminEmail: unknown): boolean {
  const a = String(adminEmail ?? '').trim().toLowerCase()
  const e = String(email ?? '').trim().toLowerCase()
  return a.length > 3 && a.includes('@') && e === a
}

export interface SubLike {
  status?: string | null
  plan?: string | null
  ls_subscription_id?: string | null
  current_period_end?: string | null
}

/** Same rule as the client (lib/entitlements.ts refreshEntitlements): active (no end, or end in the
 *  future) or cancelled-but-paid-until-a-future-date. */
export function isProRow(row: SubLike | null | undefined, now: Date): boolean {
  if (!row) return false
  const end = row.current_period_end ? new Date(row.current_period_end) : null
  const later = !!end && !isNaN(+end) && end > now
  return (row.status === 'active' && (!end || later)) || (row.status === 'cancelled' && later)
}

/** A real Stripe subscription that is still live (it would renew / is paid) — the admin can't
 *  "grant" over it (the webhook owns that row) and a revoke must cancel it on Stripe first. */
export function hasLiveStripe(row: SubLike | null | undefined, now: Date): boolean {
  return !!row && /^sub_[A-Za-z0-9]+$/.test(String(row.ls_subscription_id ?? '')) && row.plan !== 'admin' && isProRow(row, now)
}

export const MAX_GRANT_DAYS = 3650

/** Free PRO grant / extension: +days from the current end if the account is already PRO, else from now. */
export function extendPro(row: SubLike | null | undefined, days: number, now: Date):
  { ok: true; row: { status: 'active'; plan: 'admin'; ls_subscription_id: null; current_period_end: string } } | { ok: false; error: 'bad_days' | 'stripe_managed' } {
  if (!Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS) return { ok: false, error: 'bad_days' }
  if (hasLiveStripe(row, now)) return { ok: false, error: 'stripe_managed' }
  const end = row?.current_period_end ? new Date(row.current_period_end) : null
  const base = isProRow(row, now) && end && end > now ? end : now
  return { ok: true, row: { status: 'active', plan: 'admin', ls_subscription_id: null, current_period_end: new Date(+base + days * 86_400_000).toISOString() } }
}

// ── universal editor ────────────────────────────────────────────────────────────────────────────
/** The ONLY tables the editor may read / write, with their primary key and known columns
 *  (supabase/schema.sql). Anything else is refused — no SQL, no arbitrary table names. */
export const EDITABLE_TABLES = {
  subscriptions: { pk: ['user_id'], cols: ['user_id', 'status', 'plan', 'ls_subscription_id', 'current_period_end', 'updated_at'] },
  daily_usage: { pk: ['user_id', 'day'], cols: ['user_id', 'day', 'hands', 'premium', 'updated_at'] },
  perf_scores: { pk: ['user_id', 'kind', 'scored_at'], cols: ['user_id', 'kind', 'scored_at', 'score', 'grade', 'decisions'] },
  sessions: { pk: ['user_id', 'id'], cols: ['id', 'user_id', 'kind', 'played_at', 'title', 'subtitle', 'result_bb', 'currency', 'hands', 'created_at'] },
} as const
export type EditableTable = keyof typeof EDITABLE_TABLES

export const isEditableTable = (t: unknown): t is EditableTable =>
  typeof t === 'string' && Object.prototype.hasOwnProperty.call(EDITABLE_TABLES, t)

/** The primary-key filter of a row, or null if a key column is missing. */
export function pkOf(table: EditableTable, row: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!row || typeof row !== 'object') return null
  const out: Record<string, unknown> = {}
  for (const k of EDITABLE_TABLES[table].pk) {
    const v = (row as Record<string, unknown>)[k]
    if (v === undefined || v === null || v === '') return null
    out[k] = v
  }
  return out
}

/** Keep only known, non-key columns of an update (a key change would silently move the row). */
export function cleanPatch(table: EditableTable, patch: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const spec = EDITABLE_TABLES[table]
  const out: Record<string, unknown> = {}
  if (!patch || typeof patch !== 'object') return out
  for (const [k, v] of Object.entries(patch)) {
    if ((spec.cols as readonly string[]).includes(k) && !(spec.pk as readonly string[]).includes(k)) out[k] = v
  }
  return out
}

/** Keep only known columns of a new row (all key columns required). */
export function cleanInsert(table: EditableTable, row: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!pkOf(table, row)) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) if ((EDITABLE_TABLES[table].cols as readonly string[]).includes(k)) out[k] = v
  return out
}
