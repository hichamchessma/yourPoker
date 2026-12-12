import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CreditCard, Loader2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useIsPro } from '../lib/entitlements'

// "Gérer ou résilier mon abonnement" → Stripe customer portal (api/create-portal-session.ts).
// Renders nothing for FREE players. The entitlements store only knows `isPro`, so the
// "cancelled — PRO until <date>" line reads the player's own subscriptions row (RLS: select own).

type PortalError = 'no_subscription' | 'not_configured' | 'unauthorized' | 'stripe_error' | 'network'
const KNOWN: PortalError[] = ['no_subscription', 'not_configured', 'unauthorized', 'stripe_error']

interface SubInfo { status: string | null; plan: string | null; end: string | null }

export default function ManageSubscriptionButton({ className = '', compact = false }: { className?: string; compact?: boolean }) {
  const { t, i18n } = useTranslation()
  const isPro = useIsPro()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<PortalError | null>(null)
  const [sub, setSub] = useState<SubInfo | null>(null)

  useEffect(() => {
    if (!isPro) return
    let alive = true
    ;(async () => {
      try {
        const { data: auth } = await supabase.auth.getUser()
        if (!auth?.user) return
        const { data } = await supabase.from('subscriptions').select('status,plan,current_period_end').eq('user_id', auth.user.id).maybeSingle()
        if (alive && data) setSub({ status: data.status ?? null, plan: data.plan ?? null, end: data.current_period_end ?? null })
      } catch { /* offline / not configured → no status line */ }
    })()
    return () => { alive = false }
  }, [isPro])

  if (!isPro) return null

  const open = async () => {
    if (loading) return
    setLoading(true); setError(null)
    try {
      const { data } = await supabase.auth.getSession()
      const token = data?.session?.access_token
      if (!token) { setError('unauthorized'); setLoading(false); return }
      const r = await fetch('/api/create-portal-session', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      const body: any = await r.json().catch(() => null)
      if (r.ok && typeof body?.url === 'string') { window.location.href = body.url; return }   // stays "loading" while leaving
      const code = body?.error as PortalError
      setError(KNOWN.includes(code) ? code : r.status === 404 ? 'no_subscription' : 'stripe_error')
    } catch {
      setError('network')
    }
    setLoading(false)
  }

  const endDate = sub?.end ? new Date(sub.end) : null
  const dateLabel = endDate && !isNaN(endDate.getTime())
    ? endDate.toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric' })
    : null
  const isAdmin = sub?.plan === 'admin'

  return (
    <div className={`flex flex-col items-center gap-1.5 ${className}`}>
      {sub?.status === 'cancelled' && dateLabel && (
        <p className="text-[12px] text-amber-300/90 text-center">{t('billing.cancelledUntil', { date: dateLabel })}</p>
      )}
      {sub?.status === 'active' && dateLabel && !compact && (
        <p className="text-[11px] text-white/40 text-center">{t('billing.renewsOn', { date: dateLabel })}</p>
      )}
      {isAdmin ? (
        <p className="text-[11px] text-white/40 text-center">{t('billing.adminGrant')}</p>
      ) : (
        <button
          type="button"
          onClick={open}
          disabled={loading}
          className={`inline-flex items-center justify-center gap-2 rounded-xl border border-[#c9a227]/60 text-[#f0d060] font-black hover:bg-[#c9a227]/10 hover:border-[#f0d060] transition-colors disabled:opacity-60 disabled:cursor-wait ${compact ? 'px-3 py-1.5 text-[12px]' : 'px-5 py-2.5 text-[13px]'}`}
        >
          {loading ? <Loader2 size={compact ? 13 : 15} className="animate-spin" /> : <CreditCard size={compact ? 13 : 15} />}
          {loading ? t('billing.opening') : t('billing.manage')}
        </button>
      )}
      {error && <p role="alert" className="text-[11.5px] text-rose-300/90 text-center max-w-sm">{t(`billing.err_${error}`)}</p>}
    </div>
  )
}
