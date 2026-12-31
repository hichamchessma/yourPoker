// /admin — the owner's back office. Admin-only tool, French copy on purpose (no i18n keys).
// SECURITY: this page only hides itself; every read and write goes through POST /api/admin, which
// verifies the Supabase token AND that its e-mail equals ADMIN_EMAIL (server side). A non-admin is
// sent back to "/" as soon as the server answers 401/403.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft, Crown, RefreshCw, Search, ShieldCheck, Trash2, UserX, Database, Save, Plus,
  ExternalLink, Activity, Users, Globe, Smartphone, Monitor, Tablet, Bell, BellOff, X, Clock,
} from 'lucide-react'
import { supabase } from '../lib/supabase'

type AdminUser = {
  id: string; email: string; name: string; provider: string; createdAt: string; lastSignIn: string | null
  pro: boolean; status: string; plan: string | null; periodEnd: string | null
  stripeSub: string | null; stripeCustomer: string | null; stripeLive: boolean
}
type CountItem = { label: string; count: number }
type FeedEvent = {
  id: number; createdAt: string; event: string; path: string; source: string
  country: string | null; device: string | null; meta: Record<string, unknown>
  user: { id: string; email: string; name: string; pro: boolean; plan: string | null } | null
  visitorId: string | null
}
type AnalyticsData = {
  tableReady: boolean
  telegramConfigured: boolean
  days: number
  kpis: { visitors: number; pageViews: number; activeUsers: number; logins: number; signups: number; pricingViews: number; checkoutClicks: number; gamesStarted: number; proSubscribed: number }
  funnel: { visitors: number; signups: number; pricing: number; checkout: number; pro: number }
  daily: { day: string; visitors: number; users: number; signups: number; pageViews: number }[]
  sources: CountItem[]; countries: CountItem[]; devices: CountItem[]; pages: CountItem[]
  recent: FeedEvent[]
}
type UserEvent = {
  id: number; created_at: string; event: string; path: string | null; referrer: string | null
  utm_source: string | null; ref: string | null; country: string | null; device: string | null; meta: Record<string, unknown>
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

const EV_META: Record<string, { label: string; cls: string }> = {
  page_view: { label: 'Page vue', cls: 'bg-white/10 text-white/75' },
  landing_view: { label: 'Landing', cls: 'bg-sky-500/20 text-sky-300' },
  demo_started: { label: 'Démo lancée', cls: 'bg-indigo-500/20 text-indigo-300' },
  demo_completed: { label: 'Démo finie', cls: 'bg-indigo-500/30 text-indigo-200' },
  signup_completed: { label: 'Inscription', cls: 'bg-emerald-500/20 text-emerald-300' },
  login: { label: 'Connexion', cls: 'bg-teal-500/20 text-teal-300' },
  daily_limit_reached: { label: 'Limite 8/j', cls: 'bg-orange-500/20 text-orange-300' },
  pricing_view: { label: 'Vue Pricing', cls: 'bg-amber-500/20 text-amber-300' },
  checkout_started: { label: 'Clic Checkout', cls: 'bg-yellow-500/25 text-yellow-200' },
  game_start: { label: 'Partie lancée', cls: 'bg-purple-500/20 text-purple-300' },
  pro_subscribed: { label: 'NOUVEAU PRO', cls: 'bg-[#c9a227]/30 text-[#f0d060]' },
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
const fmtTime = (d: string) => new Date(d).toLocaleString('fr-FR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
const relTime = (d: string) => {
  const s = Math.max(0, Math.floor((Date.now() - +new Date(d)) / 1000))
  if (s < 60) return `il y a ${s} s`
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`
  return fmtTime(d)
}
const flagOf = (cc: string | null) => {
  if (!cc || cc.length !== 2) return '🌍'
  const c = cc.toUpperCase()
  return String.fromCodePoint(...[...c].map(ch => 127397 + ch.charCodeAt(0)))
}
const DeviceIcon = ({ d }: { d: string | null }) =>
  d === 'mobile' ? <Smartphone size={12} className="text-white/50" />
  : d === 'tablet' ? <Tablet size={12} className="text-white/50" />
  : <Monitor size={12} className="text-white/50" />

export default function AdminPage(): JSX.Element | null {
  const navigate = useNavigate()
  const [me, setMe] = useState<string | null>(null)
  const [tab, setTab] = useState<'analytics' | 'users' | 'editor'>('analytics')
  const [inspectUser, setInspectUser] = useState<{ id: string; email: string; name: string; pro: boolean; plan: string | null } | null>(null)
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
          <h1 className="text-xl font-black tracking-wide flex items-center gap-2"><ShieldCheck size={20} className="text-[#f0d060]" /> Admin PokerBrio</h1>
          <span className="text-[11px] text-white/40">{me}</span>
          <div className="ml-auto flex gap-1 p-1 rounded-xl bg-white/5 border border-white/10">
            {([['analytics', 'Trafic & Activité', Activity], ['users', 'Utilisateurs', Users], ['editor', 'Tables', Database]] as const).map(([k, lbl, Icon]) => (
              <button key={k} onClick={() => setTab(k)} className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-bold ${tab === k ? 'bg-[#c9a227] text-black' : 'text-white/60 hover:text-white'}`}>
                <Icon size={13} /> {lbl}
              </button>
            ))}
          </div>
        </div>
        {tab === 'analytics' && <AnalyticsTab flash={flash} onInspect={setInspectUser} />}
        {tab === 'users' && <UsersTab flash={flash} meEmail={me} onInspect={setInspectUser} />}
        {tab === 'editor' && <EditorTab flash={flash} />}
      </div>
      {inspectUser && <UserActivityModal user={inspectUser} onClose={() => setInspectUser(null)} flash={flash} />}
      {toast && <div className={`fixed bottom-4 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-xl text-[13px] font-semibold shadow-xl z-50 ${toast.ok ? 'bg-emerald-600' : 'bg-red-600'}`}>{toast.msg}</div>}
    </div>
  )
}

function AnalyticsTab({ flash, onInspect }: {
  flash: (ok: boolean, m: string) => void
  onInspect: (u: { id: string; email: string; name: string; pro: boolean; plan: string | null }) => void
}): JSX.Element {
  const [days, setDays] = useState<1 | 7 | 30>(7)
  const [data, setData] = useState<AnalyticsData | null>(null)
  const [evFilter, setEvFilter] = useState<string>('all')

  const load = useCallback(() => {
    setData(null)
    call<AnalyticsData>('analytics', { days }).then(setData).catch(e => { flash(false, e.message); setData(null) })
  }, [days, flash])
  useEffect(load, [load])

  const maxDaily = useMemo(() => Math.max(1, ...(data?.daily ?? []).map(d => Math.max(d.visitors, d.pageViews))), [data])
  const filteredFeed = useMemo(() => (data?.recent ?? []).filter(r => evFilter === 'all' || r.event === evFilter), [data, evFilter])

  const funnelSteps: [string, number, string][] = data ? [
    ['Visiteurs', data.funnel.visitors, 'bg-sky-500'],
    ['Inscrits', data.funnel.signups, 'bg-emerald-500'],
    ['Vue Pricing', data.funnel.pricing, 'bg-amber-500'],
    ['Clic Checkout', data.funnel.checkout, 'bg-yellow-400'],
    ['PRO payants', data.funnel.pro, 'bg-[#f0d060]'],
  ] : []
  const funnelMax = Math.max(1, data?.funnel.visitors ?? 1)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 p-1 rounded-xl bg-white/5 border border-white/10">
          {([[1, '24h'], [7, '7 j'], [30, '30 j']] as const).map(([v, lbl]) => (
            <button key={v} onClick={() => setDays(v)} className={`px-3 py-1 rounded-lg text-[12px] font-bold ${days === v ? 'bg-white/15 text-white' : 'text-white/50 hover:text-white'}`}>{lbl}</button>
          ))}
        </div>
        {data && (
          <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${data.telegramConfigured ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300' : 'bg-white/5 border-white/10 text-white/45'}`}>
            {data.telegramConfigured ? <Bell size={12} /> : <BellOff size={12} />}
            {data.telegramConfigured ? 'Alertes Telegram actives' : 'Alertes Telegram non configurées'}
          </span>
        )}
        <button onClick={load} className="ml-auto flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/15 text-[12px] hover:bg-white/5"><RefreshCw size={13} /> Actualiser</button>
      </div>

      {!data ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-8 text-center text-white/40 text-[13px]">Chargement des statistiques…</div>
      ) : !data.tableReady ? (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-5 text-[13px] text-amber-100 space-y-2">
          <p className="font-black text-amber-300">Table <code>analytics_events</code> non créée dans Supabase</p>
          <p className="text-white/75">Ouvre <b>Supabase → SQL Editor</b>, colle le bloc <code>FIRST-PARTY ANALYTICS</code> depuis <code>supabase/schema.sql</code> et clique sur <b>Run</b>. Le tracking démarrera instantanément !</p>
        </div>
      ) : (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            {[
              ['Visiteurs', data.kpis.visitors],
              ['Pages vues', data.kpis.pageViews],
              ['Joueurs actifs', data.kpis.activeUsers],
              ['Connexions', data.kpis.logins],
              ['Inscriptions', data.kpis.signups],
              ['Parties', data.kpis.gamesStarted],
              ['Vues Pricing', data.kpis.pricingViews],
              ['Clics PRO', data.kpis.checkoutClicks],
            ].map(([k, v]) => (
              <div key={k as string} className="rounded-xl bg-white/[0.04] border border-white/10 px-3 py-2.5">
                <p className="text-[10px] uppercase tracking-wider text-white/40">{k}</p>
                <p className="text-xl font-black mt-0.5">{v}</p>
              </div>
            ))}
          </div>

          {/* Daily chart + Funnel */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <div className="lg:col-span-2 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <div className="flex items-center justify-between mb-3">
                <p className="text-[12px] font-bold uppercase tracking-wider text-white/60">Visiteurs & pages vues par jour</p>
                <span className="flex items-center gap-3 text-[10.5px] text-white/45">
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-sky-500/40" /> Pages</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-[#c9a227]" /> Visiteurs</span>
                </span>
              </div>
              <div className="flex items-end gap-1.5 h-36 pt-2">
                {data.daily.map(d => {
                  const pvH = Math.max(2, Math.round((d.pageViews / maxDaily) * 100))
                  const vH = d.visitors ? Math.max(4, Math.round((d.visitors / maxDaily) * 100)) : 0
                  return (
                    <div key={d.day} className="flex-1 flex flex-col items-center gap-1 h-full justify-end group relative" title={`${d.day} : ${d.visitors} visiteurs · ${d.pageViews} pages · ${d.signups} inscrits`}>
                      <div className="w-full flex items-end justify-center gap-0.5 h-full">
                        <div className="w-1/2 rounded-t bg-sky-500/35 group-hover:bg-sky-400/60 transition-all" style={{ height: `${pvH}%` }} />
                        <div className="w-1/2 rounded-t bg-[#c9a227] group-hover:bg-[#f0d060] transition-all" style={{ height: `${vH}%` }} />
                      </div>
                      <span className="text-[9px] text-white/35 whitespace-nowrap">{data.daily.length <= 10 ? d.day.slice(5) : d.day.slice(8)}</span>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <p className="text-[12px] font-bold uppercase tracking-wider text-white/60 mb-3">Funnel de conversion</p>
              <div className="space-y-2.5">
                {funnelSteps.map(([lbl, count, cls]) => {
                  const pct = Math.round((count / funnelMax) * 100)
                  return (
                    <div key={lbl}>
                      <div className="flex justify-between text-[12px] mb-1">
                        <span className="text-white/75">{lbl}</span>
                        <span className="font-bold">{count} <span className="text-white/35 font-normal text-[11px]">({pct}%)</span></span>
                      </div>
                      <div className="h-2 rounded-full bg-white/10 overflow-hidden"><div className={`h-full rounded-full ${cls}`} style={{ width: `${Math.max(count ? 4 : 0, pct)}%` }} /></div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          {/* Breakdowns */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <RankCard title="Sources / Parrainage" items={data.sources} icon={<Globe size={13} />} />
            <RankCard title="Pays" items={data.countries.map(c => ({ label: `${flagOf(c.label)} ${c.label}`, count: c.count }))} />
            <RankCard title="Appareils" items={data.devices} icon={<Smartphone size={13} />} />
            <RankCard title="Pages populaires" items={data.pages} />
          </div>

          {/* Live feed */}
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-white/10">
              <p className="text-[12px] font-bold uppercase tracking-wider text-white/60 flex items-center gap-1.5"><Activity size={13} className="text-[#f0d060]" /> Fil d’activité récent</p>
              <select value={evFilter} onChange={e => setEvFilter(e.target.value)} className="input-dark w-auto ml-auto text-[11.5px] py-1">
                <option value="all">Tous les événements</option>
                {Object.entries(EV_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </div>
            <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
              <table className="w-full text-[12px]">
                <thead className="bg-white/5 text-white/45 text-[10px] uppercase tracking-wider sticky top-0">
                  <tr>{['Heure', 'Action', 'Utilisateur / Visiteur', 'Page', 'Source', 'Lieu / Appareil'].map(h => <th key={h} className="text-left px-3 py-2 whitespace-nowrap">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {!filteredFeed.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-white/35">Aucun événement sur cette période.</td></tr>}
                  {filteredFeed.map((r, i) => {
                    const em = EV_META[r.event] ?? { label: r.event, cls: 'bg-white/10 text-white/70' }
                    const extra = r.meta && Object.keys(r.meta).length ? Object.entries(r.meta).map(([k, v]) => `${k}:${v}`).join(' · ') : ''
                    return (
                      <tr key={r.id || i} className="border-t border-white/5 hover:bg-white/[0.03]">
                        <td className="px-3 py-2 whitespace-nowrap text-white/45" title={fmtTime(r.createdAt)}>{relTime(r.createdAt)}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${em.cls}`}>{em.label}</span>
                          {extra && <span className="ml-1.5 text-[10px] text-white/35">{extra}</span>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {r.user ? (
                            <button onClick={() => onInspect(r.user!)} className="text-left hover:underline">
                              <span className="font-semibold text-white">{r.user.name || r.user.email}</span>
                              {r.user.pro && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-[#c9a227]/20 text-[#f0d060] text-[9.5px] font-black">PRO</span>}
                              {r.user.name && <span className="block text-[10px] text-white/35">{r.user.email}</span>}
                            </button>
                          ) : <span className="text-white/35 font-mono text-[11px]">Visiteur #{r.visitorId ?? '—'}</span>}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-white/65">{r.path}</td>
                        <td className="px-3 py-2 text-white/55 whitespace-nowrap">{r.source}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5 text-white/55">{flagOf(r.country)} {r.country || '—'} <DeviceIcon d={r.device} /></span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function RankCard({ title, items, icon }: { title: string; items: CountItem[]; icon?: JSX.Element }): JSX.Element {
  const max = Math.max(1, ...items.map(i => i.count))
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <p className="text-[11px] font-bold uppercase tracking-wider text-white/55 mb-2.5 flex items-center gap-1.5">{icon} {title}</p>
      {!items.length ? <p className="text-[12px] text-white/30">Aucune donnée.</p> : (
        <div className="space-y-2">
          {items.map(i => (
            <div key={i.label}>
              <div className="flex justify-between text-[12px] mb-0.5 gap-2">
                <span className="truncate text-white/80">{i.label}</span>
                <span className="font-bold text-white/90">{i.count}</span>
              </div>
              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className="h-full rounded-full bg-[#c9a227]/75" style={{ width: `${Math.max(5, Math.round((i.count / max) * 100))}%` }} /></div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function UserActivityModal({ user, onClose, flash }: {
  user: { id: string; email: string; name: string; pro: boolean; plan: string | null }
  onClose: () => void
  flash: (ok: boolean, m: string) => void
}): JSX.Element {
  const [events, setEvents] = useState<UserEvent[] | null>(null)
  const [tableReady, setTableReady] = useState(true)

  useEffect(() => {
    setEvents(null)
    call<{ tableReady: boolean; events: UserEvent[] }>('user_activity', { userId: user.id, limit: 80 })
      .then(r => { setTableReady(r.tableReady); setEvents(r.events) })
      .catch(e => { flash(false, e.message); setEvents([]) })
  }, [user.id, flash])

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-[#0d1322] border border-white/15 overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between px-5 py-4 border-b border-white/10">
          <div>
            <h3 className="font-black text-lg flex items-center gap-2">
              {user.name || user.email}
              {user.pro && <span className="px-2 py-0.5 rounded-full bg-[#c9a227]/20 text-[#f0d060] text-[10px] font-black">PRO{user.plan === 'admin' ? ' offert' : ''}</span>}
            </h3>
            <p className="text-[12px] text-white/50">{user.email} · <span className="font-mono text-[10.5px]">{user.id}</span></p>
          </div>
          <button onClick={onClose} className="p-1 rounded-lg text-white/40 hover:text-white hover:bg-white/10"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!tableReady ? <p className="text-[13px] text-amber-300">Table <code>analytics_events</code> non créée dans Supabase.</p>
            : events === null ? <p className="text-[13px] text-white/40">Chargement de l’historique…</p>
            : !events.length ? <p className="text-[13px] text-white/40">Aucune activité enregistrée pour ce joueur.</p>
            : (
              <div className="space-y-1.5">
                {events.map(e => {
                  const em = EV_META[e.event] ?? { label: e.event, cls: 'bg-white/10 text-white/70' }
                  const src = e.ref ? `ref:${e.ref}` : e.utm_source || e.referrer || 'Direct'
                  return (
                    <div key={e.id} className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-white/[0.03] border border-white/5 text-[12px]">
                      <span className="text-white/40 text-[11px] inline-flex items-center gap-1 min-w-[110px]"><Clock size={11} /> {fmtTime(e.created_at)}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold ${em.cls}`}>{em.label}</span>
                      <span className="font-mono text-[11px] text-white/70">{e.path || '/'}</span>
                      <span className="ml-auto text-[11px] text-white/45 inline-flex items-center gap-1.5">{src} · {flagOf(e.country)} {e.country || '—'} <DeviceIcon d={e.device} /></span>
                    </div>
                  )
                })}
              </div>
            )}
        </div>
      </div>
    </div>
  )
}

function UsersTab({ flash, meEmail, onInspect }: {
  flash: (ok: boolean, m: string) => void
  meEmail: string
  onInspect: (u: { id: string; email: string; name: string; pro: boolean; plan: string | null }) => void
}): JSX.Element {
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
        {[['Comptes', users?.length ?? '…'], ['PRO', pros], ['Stripe', (users ?? []).filter(u => u.stripeLive).length], ['Gratuits', (users ?? []).length - pros]].map(([k, v]) => (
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
                <td className="px-3 py-2">
                  <button onClick={() => onInspect({ id: u.id, email: u.email, name: u.name, pro: u.pro, plan: u.plan })} className="text-left hover:underline">
                    <p className="font-semibold">{u.email}</p>
                    <p className="text-[10.5px] text-white/35">{u.name || '—'} · {u.provider}</p>
                  </button>
                </td>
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
                    <button onClick={() => onInspect({ id: u.id, email: u.email, name: u.name, pro: u.pro, plan: u.plan })} title="Voir l'activité"
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-sky-500/15 text-sky-300 text-[11px] font-bold"><Activity size={12} /> Activité</button>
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
