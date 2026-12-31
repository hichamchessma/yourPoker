// Account purge, shared by "Supprimer mon compte" (api/delete-account.ts) and the admin panel
// (api/admin.ts): ONE path, so an admin deletion is exactly as clean as a self-deletion.
// 1) a live Stripe subscription is cancelled first (nobody is billed for a deleted account),
// 2) the user's rows are deleted table by table, 3) the auth user itself.
import type { SupabaseClient } from '@supabase/supabase-js'
import { deletionPlan, stripeCancelOk, USER_TABLES } from './_account'

export type PurgeResult = { ok: true } | { ok: false; status: number; error: string }

export async function purgeAccount(db: SupabaseClient, userId: string, stripeKey: string | undefined): Promise<PurgeResult> {
  const { data: sub, error: subErr } = await db.from('subscriptions').select('status,ls_subscription_id').eq('user_id', userId).maybeSingle()
  if (subErr) throw new Error(subErr.message)
  const plan = deletionPlan(sub, !!stripeKey)
  if (!plan.ok) return { ok: false, status: 409, error: plan.error }
  if (plan.cancelStripe) {
    const r = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(plan.cancelStripe)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    if (!stripeCancelOk(r.status)) return { ok: false, status: 502, error: 'stripe_cancel_failed' }
  }
  for (const table of USER_TABLES) {
    const { error } = await db.from(table).delete().eq('user_id', userId)
    if (error) throw new Error(`${table}: ${error.message}`)
  }
  // GDPR erasure for first-party analytics (soft-skip if table isn't provisioned yet)
  try { await db.from('analytics_events').delete().eq('user_id', userId) } catch { /* ignore */ }
  const { error: delErr } = await db.auth.admin.deleteUser(userId)
  if (delErr) throw new Error(delErr.message)
  return { ok: true }
}
