// /admin — the owner's back office. Admin-only tool, French copy on purpose (no i18n keys).
// SECURITY: this page only hides itself; every read and write goes through POST /api/admin, which
// verifies the Supabase token AND that its e-mail equals ADMIN_EMAIL (server side). A non-admin is
// sent back to "/" as soon as the server answers 401/403.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Crown, RefreshCw, Search, ShieldCheck, Trash2, UserX, Database, Save, Plus, ExternalLink } from 'lucide-react'
import { supabase } from '../lib/supabase'

type AdminUser = {
  id: string; email: string; name: string; provider: string; createdAt: string; lastSignIn: string | null
  pro: boolean; status: string; plan: string | null; periodEnd: string | null
  stripeSub: string | null; stripeCustomer: string | null; stripeLive: boolean
}
type Table = 'subscriptions' | 'daily_usage' | 'perf_scores' | 'sessions'
const TABLES: Table[] = ['subscriptions', 'daily_usage', 'perf_scores', 'sessions']

const ERR: Record<string, string> = {
  unauthorized: 'Session expirée — reconnecte-toi.', forbidden: 'Accès refusé.', not_configured: 'ADMIN_EMAIL / clés Supabase absentes sur Vercel.',
  bad_days: 'Durée invalide (1 à 3650 jours).', stripe_managed: 'Abonnement Stripe actif : gère-le dans Stripe ou révoque-le d’abord.',
  stripe_cancel_failed: 'Stripe a refusé l’annulation.', stripe_not_configured: 'STRIPE_SECRET_KEY absente : impossible d’annuler l’abonnement Stripe.',
  cannot_delete_self: 'Tu ne peux pas supprimer ton propre compte admin ici.', active_subscription: 'Abonnement actif et clé Stripe absente.',
  bad_table: 'Table non autorisée.', bad_key: 'Clé primaire manquante.', empty_patch: 'Aucune colonne modifiable changée.', server_error: 'Erreur serveur.',
}

async function call<T = any>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  const r = await fetch('/api/admin', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` }, body: JSON.stringify({ action, ...payload }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { const e: any = new Error(ERR[j.error] ?? j.detail ?? j.error ?? `HTTP ${r.status}`); e.status = r.status; throw e }
  return j as T
}

const fmt = (d: string | null) => d ? new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

export default function AdminPage(): JSX.Element | null {
  const navigate = useNavigate()
  const [me, setMe] = useState<string | null>(null)
  const [tab, setTab] = useState<'users' | 'editor'>('users')
  const [toast, setToast] = useState<{ ok: boolean; msg: string } | null>(null)
  const flash = (ok: boolean, msg: string) => { setToast({ ok, msg }); setTimeout(() => setToast(null), 4000) }

  useEffect(() => {
    call<{ email: string }>('whoami').then(r => setMe(r.email)).catch(() => navigate('/', { replace: true }))
  }, [navigate])

  if (!me) return <div className="h-screen flex items-center justify-center bg-[#070b14]"><div className="w-8 h-8 border-2 border-poker-teal border-t-transparent rounded-full animate-spin" /></div>

  return (
    <div className="h-screen overflow-y-auto bg-[#070b14] text-white">
      <div className="max-w-7xl mx-auto px-4 py-5 safe-px">
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <button onClick={() => navigate('/lobby')} className="flex items-center gap-1.5 text-[12px] text-white/50 hover:text-white"><ArrowLeft size={14} /> App</button>
          <h1 className="text-xl font-black tracking-wide flex items-center gap-2"><ShieldCheck size={20} className="text-[#f0d060]" /> Admin YourPoker</h1>
          <span className="text-[11px] text-white/40">{me}</span>
          <div className="ml-auto flex gap-1 p-1 rounded-xl bg-white/5 border border-white/10">
            {(['users', 'editor'] as const).map(k => (
              <button key={k} onClick={() => setTab(k)} className={`px-3 py-1.5 rounded-lg text-[12px] font-bold ${tab === k ? 'bg-[#c9a227] text-black' : 'text-white/60 hover:text-white'}`}>
                {k === 'users' ? 'Utilisateurs' : 'Éditeur de tables'}
              </button>
            ))}
          </div>
        </div>
        {tab === 'users' ? <UsersTab flash={flash} meEmail={me} /> : <EditorTab flash={flash} />}
      </div>
      {toast && <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-xl text-[13px] font-semibold shadow-xl ${toast.ok ? 'bg-emerald-600' : 'bg-red-600'}`}>{toast.msg}</div>}
    </div>
  )
}

function UsersTab({ flash, meEmail }: { flash: (ok: boolean, m: string) => void; meEmail: string }): JSX.Element {
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'pro' | 'free' | 'stripe' | 'admin'>('all')
  const [days, setDays] = useState(30)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState<AdminUser | null>(null)
  const [typed, setTyped] = useState('')

  const load = useCallback(() => { setUsers(null); call<{ users: AdminUser[] }>('users').then(r => setUsers(r.users)).catch(e => { flash(false, e.message); setUsers([]) }) }, [flash])
  useEffect(load, [load])

  const shown = useMemo(() => (users ?? [])
    .filter(u => !q || `${u.email} ${u.name} ${u.id} ${u.stripeCustomer ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .filter(u => filter === 'all' || (filter === 'pro' && u.pro) || (filter === 'free' && !u.pro) || (filter === 'stripe' && !!u.stripeSub) || (filter === 'admin' && u.plan === 'admin'))
    .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)), [users, q, filter])

  const act = async (u: AdminUser, action: 'grant' | 'revoke' | 'delete') => {
    if (action === 'revoke' && !window.confirm(`Révoquer le PRO de ${u.email} ?${u.stripeLive ? '\n⚠️ Son abonnement Stripe sera annulé immédiatement.' : ''}`)) return
    setBusy(u.id)
    try {
      await call(action, { userId: u.id, days })
      flash(true, action === 'grant' ? `PRO +${days} j pour ${u.email}` : action === 'revoke' ? `PRO révoqué : ${u.email}` : `Compte supprimé : ${u.email}`)
      load()
    } catch (e: any) { flash(false, e.message) } finally { setBusy(null); setConfirmDel(null); setTyped('') }
  }

  const pros = (users ?? []).filter(u => u.pro).length
  return (
    <div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
        {[['Comptes', users?.length ?? '…'], ['PRO', pros], ['Stripe', (users ?? []).filter(u => u.stripeLive).length], ['Gratuits', (users?.length ?? 0) - pros]].map(([k, v]) => (
          <div key={k as string} className="rounded-xl bg-white/5 border border-white/10 px-3 py-2"><p className="text-[10px] uppercase tracking-widest text-white/40">{k}</p><p className="text-lg font-black">{v}</p></div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-white/40" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Recherche e-mail, pseudo, id, cus_…" className="input-dark pl-9 w-full" />
        </div>
        <select value={filter} onChange={e => setFilter(e.target.value as any)} className="input-dark w-auto">
          <option value="all">Tous</option><option value="pro">PRO</option><option value="free">Gratuits</option><option value="stripe">Stripe</option><option value="admin">PRO offert</option>
        </select>
        <label className="flex items-center gap-1.5 text-[12px] text-white/60">Durée PRO
          <select value={days} onChange={e => setDays(Number(e.target.value))} className="input-dark w-auto">
            {[7, 30, 90, 365].map(d => <option key={d} value={d}>+{d} j</option>)}
          </select>
        </label>
        <button onClick={load} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/15 text-[12px] hover:bg-white/5"><RefreshCw size={13} /> Actualiser</button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="w-full text-[12.5px]">
          <thead className="bg-white/5 text-white/50 text-[10.5px] uppercase tracking-wider">
            <tr>{['E-mail', 'Créé le', 'Dernière connexion', 'Statut', 'Fin', 'Stripe', 'Actions'].map(h => <th key={h} className="text-left px-3 py-2 whitespace-nowrap">{h}</th>)}</tr>
          </thead>
          <tbody>
            {users === null && <tr><td colSpan={7} className="px-3 py-6 text-center text-white/40">Chargement…</td></tr>}
            {users !== null && !shown.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-white/40">Aucun compte.</td></tr>}
            {shown.map(u => (
              <tr key={u.id} className="border-t border-white/5 hover:bg-white/[0.03]">
                <td className="px-3 py-2"><p className="font-semibold">{u.email}</p><p className="text-[10.5px] text-white/35">{u.name || '—'} · {u.provider}</p></td>
                <td className="px-3 py-2 whitespace-nowrap text-white/70">{fmt(u.createdAt)}</td>
                <td className="px-3 py-2 whitespace-nowrap text-white/50">{fmt(u.lastSignIn)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {u.pro ? <span className="px-2 py-0.5 rounded-full bg-[#c9a227]/20 text-[#f0d060] font-bold text-[11px]">PRO{u.plan === 'admin' ? ' offert' : u.status === 'cancelled' ? ' (résilié)' : ''}</span>
                    : <span className="px-2 py-0.5 rounded-full bg-white/10 text-white/60 text-[11px]">Gratuit</span>}
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-white/70">{fmt(u.periodEnd)}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  {u.stripeCustomer ? <a href={`https://dashboard.stripe.com/customers/${u.stripeCustomer}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-poker-teal hover:underline">{u.stripeCustomer} <ExternalLink size={11} /></a>
                    : <span className="text-white/30">{u.stripeSub ?? '—'}</span>}
                </td>
                <td className="px-3 py-2">
                  <div className="flex gap-1.5">
                    <button disabled={busy === u.id || u.stripeLive} title={u.stripeLive ? 'Abonnement Stripe actif' : `Offrir / prolonger PRO de ${days} jours`} onClick={() => act(u, 'grant')}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#c9a227]/20 text-[#f0d060] text-[11px] font-bold disabled:opacity-30"><Crown size={12} /> +{days} j</button>
                    <button disabled={busy === u.id || !u.pro} onClick={() => act(u, 'revoke')}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-white/10 text-white/80 text-[11px] font-bold disabled:opacity-30"><UserX size={12} /> Révoquer</button>
                    <button disabled={busy === u.id || u.email.toLowerCase() === meEmail.toLowerCase()} onClick={() => { setConfirmDel(u); setTyped('') }}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-red-500/15 text-red-300 text-[11px] font-bold disabled:opacity-30"><Trash2 size={12} /> Supprimer</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {confirmDel && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setConfirmDel(null)}>
          <div className="w-full max-w-md rounded-2xl bg-[#0d1322] border border-red-500/40 p-5" onClick={e => e.stopPropagation()}>
            <h3 className="font-black text-lg mb-2">Supprimer définitivement ce compte ?</h3>
            <p className="text-[13px] text-white/60 mb-3">Compte Supabase + sessions, scores, compteurs, abonnement{confirmDel.stripeLive ? ' — l’abonnement Stripe sera annulé immédiatement' : ''}. Irréversible.</p>
            <p className="text-[12px] text-white/50 mb-1">Tape l’e-mail pour confirmer : <b className="text-white">{confirmDel.email}</b></p>
            <input value={typed} onChange={e => setTyped(e.target.value)} className="input-dark w-full mb-3" autoFocus />
            <div className="flex gap-2 justify-end">
              <button onClick={() => setConfirmDel(null)} className="px-3 py-2 rounded-lg text-[12px] text-white/60">Annuler</button>
              <button disabled={typed.trim().toLowerCase() !== confirmDel.email.toLowerCase() || busy === confirmDel.id} onClick={() => act(confirmDel, 'delete')}
                className="px-3 py-2 rounded-lg bg-red-600 text-[12px] font-bold disabled:opacity-40">Supprimer</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function EditorTab({ flash }: { flash: (ok: boolean, m: string) => void }): JSX.Element {
  const [table, setTable] = useState<Table>('subscriptions')
  const [userId, setUserId] = useState('')
  const [data, setData] = useState<{ rows: Record<string, unknown>[]; pk: string[]; cols: string[] } | null>(null)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [newRow, setNewRow] = useState('')

  const load = useCallback(() => {
    setData(null); setDrafts({})
    call<{ rows: Record<string, unknown>[]; pk: string[]; cols: string[] }>('rows', { table, userId: userId.trim() || undefined, limit: 200 })
      .then(r => { setData(r); setNewRow(JSON.stringify(Object.fromEntries(r.cols.map(c => [c, null])), null, 2)) })
      .catch(e => { flash(false, e.message); setData({ rows: [], pk: [], cols: [] }) })
  }, [table, userId, flash])
  useEffect(load, [table]) // eslint-disable-line react-hooks/exhaustive-deps

  const keyLabel = (r: Record<string, unknown>) => (data?.pk ?? []).map(k => `${k}=${String(r[k]).slice(0, 24)}`).join(' · ')
  const save = async (i: number) => {
    const row = data!.rows[i]
    let next: Record<string, unknown>
    try { next = JSON.parse(drafts[i]) } catch { flash(false, 'JSON invalide'); return }
    const patch = Object.fromEntries(Object.entries(next).filter(([k, v]) => !data!.pk.includes(k) && JSON.stringify(v) !== JSON.stringify(row[k])))
    try { await call('update', { table, row, patch }); flash(true, 'Ligne mise à jour'); load() } catch (e: any) { flash(false, e.message) }
  }
  const remove = async (i: number) => {
    if (!window.confirm(`Supprimer la ligne ${keyLabel(data!.rows[i])} de ${table} ?`)) return
    try { await call('remove', { table, row: data!.rows[i] }); flash(true, 'Ligne supprimée'); load() } catch (e: any) { flash(false, e.message) }
  }
  const insert = async () => {
    let row: Record<string, unknown>
    try { row = JSON.parse(newRow) } catch { flash(false, 'JSON invalide'); return }
    try { await call('insert', { table, row: Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)) }); flash(true, 'Ligne ajoutée'); load() } catch (e: any) { flash(false, e.message) }
  }

  return (
    <div>
      <p className="text-[12px] text-white/45 mb-3 flex items-center gap-1.5"><Database size={13} /> Tables de l’app (liste blanche côté serveur). Les colonnes de clé ({data?.pk.join(', ') || '…'}) ne sont pas modifiables : supprime puis recrée la ligne.</p>
      <div className="flex flex-wrap gap-2 mb-3">
        <select value={table} onChange={e => setTable(e.target.value as Table)} className="input-dark w-auto">{TABLES.map(t => <option key={t} value={t}>{t}</option>)}</select>
        <input value={userId} onChange={e => setUserId(e.target.value)} placeholder="Filtrer par user_id (uuid)" className="input-dark flex-1 min-w-[220px]" />
        <button onClick={load} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/15 text-[12px] hover:bg-white/5"><RefreshCw size={13} /> Charger</button>
      </div>
      {!data ? <p className="text-white/40 text-[13px]">Chargement…</p> : (
        <div className="space-y-2">
          <p className="text-[11px] text-white/35">{data.rows.length} ligne(s) {data.rows.length >= 200 ? '(200 max — filtre par user_id)' : ''}</p>
          {data.rows.map((r, i) => {
            const text = drafts[i] ?? JSON.stringify(r, null, 2)
            const dirty = drafts[i] !== undefined && drafts[i] !== JSON.stringify(r, null, 2)
            return (
              <details key={i} className="rounded-xl border border-white/10 bg-white/[0.03]">
                <summary className="cursor-pointer px-3 py-2 text-[12px] font-mono text-white/75">{keyLabel(r)}</summary>
                <div className="px-3 pb-3">
                  <textarea value={text} onChange={e => setDrafts(d => ({ ...d, [i]: e.target.value }))} rows={Math.min(18, text.split('\n').length + 1)}
                    className="w-full font-mono text-[11.5px] bg-black/40 border border-white/10 rounded-lg p-2 text-white/85" spellCheck={false} />
                  <div className="flex gap-2 mt-2">
                    <button disabled={!dirty} onClick={() => save(i)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#c9a227] text-black text-[12px] font-bold disabled:opacity-30"><Save size={12} /> Enregistrer</button>
                    <button onClick={() => remove(i)} className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-500/15 text-red-300 text-[12px] font-bold"><Trash2 size={12} /> Supprimer</button>
                  </div>
                </div>
              </details>
            )
          })}
          <details className="rounded-xl border border-dashed border-white/15">
            <summary className="cursor-pointer px-3 py-2 text-[12px] text-white/60 flex items-center gap-1.5"><Plus size={13} /> Ajouter une ligne</summary>
            <div className="px-3 pb-3">
              <textarea value={newRow} onChange={e => setNewRow(e.target.value)} rows={10} className="w-full font-mono text-[11.5px] bg-black/40 border border-white/10 rounded-lg p-2" spellCheck={false} />
              <button onClick={insert} className="mt-2 px-3 py-1.5 rounded-lg bg-[#c9a227] text-black text-[12px] font-bold">Insérer</button>
            </div>
          </details>
        </div>
      )}
    </div>
  )
}
