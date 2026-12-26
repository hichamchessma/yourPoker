import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import { ArrowRight, Check, Crown, X } from 'lucide-react'
import { useUpgrade } from '../store/upgradeStore'
import { FREE_DAILY_HANDS, FREE_PREMIUM_TRIALS, PRICE } from '../lib/freemium'
import { withBold, yearlySave, type Cycle } from './PricingCards'
import { useAuthStore } from '../store/authStore'
import { startCheckout } from '../lib/entitlements'
import CheckoutConsent from './CheckoutConsent'

// The "Upgrade PRO" modal: why it opened (daily quota, premium trials, 🔥 PRO EXPLOIT, My Ranges),
// what PRO EXPLOIT would have played on the spot when there is one, and the way to PRO.
const GOLD = 'linear-gradient(135deg,#f0d060,#c9a227)'

export default function UpgradeModal() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { req, close } = useUpgrade()
  const user = useAuthStore(s => s.user)
  const money = (x: number) => x.toLocaleString(i18n.language, { minimumFractionDigits: Number.isInteger(x) ? 0 : 2, maximumFractionDigits: 2 })
  // CGV + immediate access + waiver of the 14-day withdrawal right: required before the Stripe
  // redirect (signed out → the buttons only lead to the account screen, no box needed yet).
  const [consent, setConsent] = useState(false)
  const [consentErr, setConsentErr] = useState(false)
  useEffect(() => { if (!req) { setConsent(false); setConsentErr(false) } }, [req])
  // one tap → the Stripe Payment Link of that cycle (signed out → account first; closed → Pricing)
  const goPro = async (cycle: Cycle) => {
    if (user && !consent) { setConsentErr(true); return }
    const r = await startCheckout(cycle, user)
    if (r === 'redirect') return
    close(); navigate(r === 'auth' ? '/auth' : '/pricing')
  }
  return (
    <AnimatePresence>
      {req && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close}
          className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4">
          <motion.div initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ type: 'spring', damping: 26, stiffness: 260 }}
            onClick={e => e.stopPropagation()} role="dialog" aria-modal="true"
            className="relative w-full sm:max-w-md max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border border-[#c9a227]/40 p-5 text-white"
            style={{ background: 'linear-gradient(170deg, #1a1508 0%, #0b0f1c 55%)', paddingBottom: 'max(20px, env(safe-area-inset-bottom))' }}>
            <button onClick={close} aria-label="close" className="absolute top-3 right-3 p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10"><X size={17} /></button>
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center mb-3" style={{ background: GOLD }}><Crown size={24} className="text-[#1a1206]" /></div>
            <h2 className="text-[19px] font-black leading-tight pr-8">{t(`upg.${req.reason}Title`, { n: FREE_DAILY_HANDS, trials: FREE_PREMIUM_TRIALS })}</h2>
            <p className="text-[12.5px] text-white/65 mt-1.5 leading-relaxed">{t(`upg.${req.reason}Desc`, { n: FREE_DAILY_HANDS, trials: FREE_PREMIUM_TRIALS })}</p>
            {req.detail && (
              <div className="mt-3 rounded-2xl border border-orange-400/40 bg-orange-500/[0.08] p-3">
                <p className="text-[10px] font-black uppercase tracking-[0.18em] text-orange-300 mb-1.5">{t('upg.proWouldPlay')}</p>
                {req.detail}
              </div>
            )}
            <ul className="mt-4 space-y-1.5">
              {[1, 2, 3, 4, 5].map(i => <li key={i} className="flex items-start gap-2 text-[12px] text-white/80"><Check size={14} className="text-[#c9a227] mt-0.5 shrink-0" /><span>{withBold(t(`landing.proF${i}`))}</span></li>)}
            </ul>
            {user && <CheckoutConsent className="mt-4" checked={consent} onChange={v => { setConsent(v); if (v) setConsentErr(false) }} showError={consentErr} />}
            <button onClick={() => goPro('yearly')} aria-disabled={!!user && !consent} className={`${user ? 'mt-3' : 'mt-5'} w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-[13px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95 ${user && !consent ? 'opacity-60' : ''}`} style={{ background: GOLD, color: '#0a0a0a' }}>
              {t('upg.payYearly', { price: money(PRICE.yearly), currency: PRICE.currency, save: yearlySave() })} <ArrowRight size={15} />
            </button>
            <button onClick={() => goPro('monthly')} aria-disabled={!!user && !consent} className={`mt-2 w-full py-3 rounded-xl border border-[#c9a227]/50 text-[12px] font-black uppercase tracking-wide text-[#f0d060] hover:bg-[#c9a227]/10 active:scale-95 transition-all ${user && !consent ? 'opacity-60' : ''}`}>
              {t('upg.payMonthly', { price: money(PRICE.monthly), currency: PRICE.currency })}
            </button>
            <button onClick={close} className="mt-2 w-full py-2 text-[11.5px] text-white/45 hover:text-white/75">{t(req.reason === 'quota' ? 'upg.laterQuota' : 'upg.later')}</button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
