import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Crown, ArrowLeft } from 'lucide-react'
import { useAuthStore } from '../store/authStore'
import { useIsPro, startCheckout } from '../lib/entitlements'
import PricingCards, { type Cycle } from '../components/PricingCards'
import ManageSubscriptionButton from '../components/ManageSubscriptionButton'
import { trackAppEvent } from '../lib/analytics'

// In-app Pricing: the SAME grid as the landing (PricingCards). "Passer PRO maintenant" opens a Stripe
// Checkout Session created server-side for the signed-in account (api/create-checkout-session.ts), so
// the webhook writes the subscription on that account. No client-side unlock.
export default function PricingPage() {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const { user } = useAuthStore()
  const isPro = useIsPro()
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => { trackAppEvent('pricing_view') }, [])

  const goPro = async (cycle: Cycle) => {
    const r = await startCheckout(cycle, user)
    if (r === 'auth') navigate('/auth')
    else if (r === 'off') setUnavailable(true)
  }

  return (
    <div className="h-full w-full overflow-y-auto" style={{ background: 'radial-gradient(130% 100% at 50% -10%, #14223a 0%, #0a1120 45%, #060912 100%)' }}>
      <div className="max-w-3xl mx-auto px-4 md:px-6 py-8 text-white">
        <button onClick={() => navigate(-1)} className="flex items-center gap-1.5 text-[12px] text-white/40 hover:text-white/70 transition-colors mb-4">
          <ArrowLeft size={14} /> {t('pricing.back')}
        </button>
        <div className="text-center mb-6">
          <h1 className="text-2xl md:text-3xl font-black tracking-tight">{t('landing.pricingTitle')}</h1>
          <p className="text-[13px] text-white/45 mt-2">{t('pricing.sub')}</p>
        </div>
        {isPro && (
          <div className="mb-6 rounded-2xl border border-[#c9a227]/25 bg-white/[0.03] px-4 py-4 flex flex-col items-center gap-3">
            <p className="inline-flex items-center gap-2 text-[13px] font-black text-[#f0d060]"><Crown size={15} fill="#f0d060" /> {t('billing.memberLine')}</p>
            <ManageSubscriptionButton />
          </div>
        )}
        <PricingCards
          onFree={() => navigate('/handtrainer')}
          freeLabel={t('pricing.freeGo')}
          onPro={goPro}
          proSlot={isPro ? (
            <p className="mt-5 w-full inline-flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[13px] font-black"><Crown size={15} /> {t('pricing.youArePro')}</p>
          ) : undefined}
        />
        {unavailable && <p className="mt-4 text-center text-[12px] text-amber-300/90">{t('pricing.checkoutOff')}</p>}
        <p className="text-center text-[11px] text-white/30 mt-6">{t('pricing.disclaimer')}</p>
      </div>
    </div>
  )
}
