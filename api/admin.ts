// ─────────────────────────────────────────────────────────────────────────────
// Admin endpoint (Vercel serverless function) behind the /admin page.
//
//   POST /api/admin   Authorization: Bearer <Supabase access token>   body: { action, ... }
//
// EVERY call: the token is verified (service-role auth.getUser) AND the account's e-mail must be
// exactly ADMIN_EMAIL (api/_admin.ts isAdminEmail) — otherwise 401 / 403, nothing is read. The
// /admin page only hides itself; THIS is the security boundary.
//
// Actions:
//   whoami                                   → { email }
//   users                                    → { users: [...] }  (auth users ⨝ subscriptions ⨝ Stripe customer)
//   grant   { userId, days }                 → free PRO / extension (plan 'admin')
//   revoke  { userId }                       → PRO off (a live Stripe subscription is cancelled first)
//   delete  { userId }                       → full purge (same path as "Supprimer mon compte")
//   rows    { table, userId?, limit? }       → rows of an editable table
//   update  { table, row, patch }            → update one row (key columns immutable)
//   insert  { table, row }                   → insert one row
//   remove  { table, row }                   → delete one row
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ADMIN_EMAIL (required) · STRIPE_SECRET_KEY (Stripe ids / cancel).
// ─────────────────────────────────────────────────────────────────────────────
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { bearerOf } from './_account'
import { purgeAccount } from './_accountOps'
import { isAdminEmail, isProRow, hasLiveStripe, extendPro, isEditableTable, pkOf, cleanPatch, cleanInsert, EDITABLE_TABLES } from './_admin'

const STRIPE = 'https://api.stripe.com/v1'

async function stripeCustomers(key: string | undefined): Promise<Map<string, string>> {
  // sub_… → cus_… for every subscription (paginated, capped) — one list call instead of one per user
  const map = new Map<string, string>()
  if (!key) return map
  let after = ''
  for (let page = 0; page < 20; page++) {
    const r = await fetch(`${STRIPE}/subscriptions?status=all&limit=100${after ? `&starting_after=${after}` : ''}`, { headers: { Authorization: `Bearer ${key}` } })
    if (!r.ok) break
    const j: any = await r.json()
    for (const s of j.data ?? []) map.set(s.id, typeof s.customer === 'string' ? s.customer : s.customer?.id)
    if (!j.has_more || !j.data?.length) break
    after = j.data[j.data.length - 1].id
  }
  return map
}

async function allUsers(db: SupabaseClient) {
  const out: any[] = []
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(error.message)
    out.push(...data.users)
    if (data.users.length < 1000) break
  }
  return out
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return }
  res.setHeader('Cache-Control', 'no-store')

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const adminEmail = process.env.ADMIN_EMAIL
  const stripeKey = (process.env.STRIPE_SECRET_KEY ?? '').trim() || undefined
  if (!supabaseUrl || !serviceKey || !adminEmail) { res.status(503).json({ error: 'not_configured' }); return }

  const token = bearerOf(req.headers?.authorization)
  if (!token) { res.status(401).json({ error: 'unauthorized' }); return }
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: auth, error: authErr } = await db.auth.getUser(token)
  const me = auth?.user
  if (authErr || !me) { res.status(401).json({ error: 'unauthorized' }); return }
  if (!isAdminEmail(me.email, adminEmail)) { res.status(403).json({ error: 'forbidden' }); return }

  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body) } catch { return {} } })() : (req.body ?? {})
  const action = String(body.action ?? '')
  const now = new Date()
  const log = (what: string) => console.log(`[admin] ${me.email} ${what}`)

  try {
    switch (action) {
      case 'whoami': { res.status(200).json({ email: me.email }); return }

      case 'users': {
        const [users, subsQ, customers] = await Promise.all([
          allUsers(db),
          db.from('subscriptions').select('user_id,status,plan,ls_subscription_id,current_period_end'),
          stripeCustomers(stripeKey),
        ])
        if (subsQ.error) throw new Error(subsQ.error.message)
        const subs = new Map((subsQ.data ?? []).map((s: any) => [s.user_id, s]))
        res.status(200).json({
          users: users.map(u => {
            const s: any = subs.get(u.id) ?? null
            return {
              id: u.id, email: u.email ?? '', name: (u.user_metadata as any)?.full_name || (u.user_metadata as any)?.name || '',
              provider: (u.app_metadata as any)?.provider ?? 'email', createdAt: u.created_at, lastSignIn: u.last_sign_in_at ?? null,
              pro: isProRow(s, now), status: s?.status ?? 'free', plan: s?.plan ?? null, periodEnd: s?.current_period_end ?? null,
              stripeSub: s?.ls_subscription_id ?? null, stripeCustomer: s?.ls_subscription_id ? customers.get(s.ls_subscription_id) ?? null : null,
              stripeLive: hasLiveStripe(s, now),
            }
          }),
          stripe: !!stripeKey,
        })
        return
      }

      case 'grant': {
        const userId = String(body.userId ?? '')
        const { data: row, error } = await db.from('subscriptions').select('status,plan,ls_subscription_id,current_period_end').eq('user_id', userId).maybeSingle()
        if (error) throw new Error(error.message)
        const g = extendPro(row, Number(body.days), now)
        if (!g.ok) { res.status(409).json({ error: g.error }); return }
        const { error: upErr } = await db.from('subscriptions').upsert({ user_id: userId, ...g.row, updated_at: now.toISOString() }, { onConflict: 'user_id' })
        if (upErr) throw new Error(upErr.message)
        log(`grant ${userId} +${body.days}d → ${g.row.current_period_end}`)
        res.status(200).json({ ok: true, periodEnd: g.row.current_period_end }); return
      }

      case 'revoke': {
        const userId = String(body.userId ?? '')
        const { data: row, error } = await db.from('subscriptions').select('status,plan,ls_subscription_id,current_period_end').eq('user_id', userId).maybeSingle()
        if (error) throw new Error(error.message)
        if (hasLiveStripe(row, now)) {
          if (!stripeKey) { res.status(409).json({ error: 'stripe_not_configured' }); return }
          const r = await fetch(`${STRIPE}/subscriptions/${encodeURIComponent(String(row!.ls_subscription_id))}`, { method: 'DELETE', headers: { Authorization: `Bearer ${stripeKey}` } })
          if (!(r.ok || r.status === 404)) { res.status(502).json({ error: 'stripe_cancel_failed' }); return }
        }
        if (row) {
          const { error: upErr } = await db.from('subscriptions').update({ status: 'expired', current_period_end: now.toISOString(), updated_at: now.toISOString() }).eq('user_id', userId)
          if (upErr) throw new Error(upErr.message)
        }
        log(`revoke ${userId}`)
        res.status(200).json({ ok: true }); return
      }

      case 'delete': {
        const userId = String(body.userId ?? '')
        if (userId === me.id) { res.status(409).json({ error: 'cannot_delete_self' }); return }
        const r = await purgeAccount(db, userId, stripeKey)
        if (!r.ok) { res.status(r.status).json({ error: r.error }); return }
        log(`delete ${userId}`)
        res.status(200).json({ ok: true }); return
      }

      case 'rows': {
        if (!isEditableTable(body.table)) { res.status(400).json({ error: 'bad_table' }); return }
        const limit = Math.max(1, Math.min(500, Number(body.limit) || 100))
        let q = db.from(body.table).select(EDITABLE_TABLES[body.table].cols.join(',')).limit(limit)
        if (body.userId) q = q.eq('user_id', String(body.userId))
        const order = body.table === 'subscriptions' ? 'updated_at' : body.table === 'daily_usage' ? 'day' : body.table === 'perf_scores' ? 'scored_at' : 'played_at'
        const { data, error } = await q.order(order, { ascending: false })
        if (error) throw new Error(error.message)
        res.status(200).json({ rows: data ?? [], pk: EDITABLE_TABLES[body.table].pk, cols: EDITABLE_TABLES[body.table].cols }); return
      }

      case 'update': case 'remove': case 'insert': {
        if (!isEditableTable(body.table)) { res.status(400).json({ error: 'bad_table' }); return }
        const table = body.table
        if (action === 'insert') {
          const row = cleanInsert(table, body.row)
          if (!row) { res.status(400).json({ error: 'bad_key' }); return }
          const { error } = await db.from(table).insert(row)
          if (error) { res.status(400).json({ error: 'db_error', detail: error.message }); return }
          log(`insert ${table} ${JSON.stringify(pkOf(table, row))}`)
          res.status(200).json({ ok: true }); return
        }
        const key = pkOf(table, body.row)
        if (!key) { res.status(400).json({ error: 'bad_key' }); return }
        const patch = cleanPatch(table, body.patch)
        if (action === 'update' && !Object.keys(patch).length) { res.status(400).json({ error: 'empty_patch' }); return }
        let q: any = action === 'update' ? db.from(table).update(patch) : db.from(table).delete()
        for (const [k, v] of Object.entries(key)) q = q.eq(k, v)
        const { error } = await q
        if (error) { res.status(400).json({ error: 'db_error', detail: error.message }); return }
        log(`${action} ${table} ${JSON.stringify(key)}`)
        res.status(200).json({ ok: true }); return
      }

      default: res.status(400).json({ error: 'bad_action' })
    }
  } catch (e: any) {
    console.error('[admin]', action, String(e?.message ?? e))
    res.status(500).json({ error: 'server_error' })
  }
}
