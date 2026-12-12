import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Check, Crown } from 'lucide-react'
import { PRICE } from '../lib/entitlements'
import { useAuthStore } from '../store/authStore'
import CheckoutConsent from './CheckoutConsent'

// The Free vs MEMBRE PRO grid — the SAME component on the landing (/welcome) and on the
// in-app Pricing page, so prices, discount and features can never drift apart.
const GOLD = 'linear-gradient(135deg,#f0d060,#c9a227)'
export type Cycle = 'yearly' | 'monthly'

/** −51 % for 89 €/year vs 12 × 14.99 €. */
export const yearlySave = () => Math.round((1 - PRICE.yearly / (PRICE.monthly * 12)) * 100)

/** "**bold** rest" → the feature's key words in white bold (i18n strings stay plain text). */
export const withBold = (s: string) => s.split('**').map((part, i) => i % 2 ? <strong key={i} className="text-white font-black">{part}</strong> : part)

export default function PricingCards({ onFree, onPro, proSlot, freeLabel }: {
  onFree: () => void
  onPro: (cycle: Cycle) => void
  /** replaces the PRO button (e.g. "you are PRO" inside the app) */
  proSlot?: ReactNode
  freeLabel?: string
}) {
  const { t, i18n } = useTranslation()
  const [cycle, setCycle] = useState<Cycle>('yearly')
  // CGV + immediate access + waiver of the 14-day withdrawal right, ticked BEFORE any Stripe redirect.
  // Signed out → the PRO button only leads to the account screen (startCheckout → 'auth'), so the
  // box is asked once signed in, right before the real payment.
  const signedIn = !!useAuthStore(s => s.user)
  const [consent, setConsent] = useState(false)
  const [consentErr, setConsentErr] = useState(false)
  const pro = () => {
    if (signedIn && !consent) { setConsentErr(true); return }
    onPro(cycle)
  }
  const money = (x: number) => x.toLocaleString(i18n.language, { minimumFractionDigits: Number.isInteger(x) ? 0 : 2, maximumFractionDigits: 2 })
  return (
    <>
      <div className="flex justify-center mb-6">
        <div className="inline-flex rounded-xl border border-white/10 bg-white/[0.04] p-1 text-[12px] font-black">
          {(['yearly', 'monthly'] as const).map(c => (
            <button key={c} onClick={() => setCycle(c)} className="px-4 py-2 rounded-lg transition-all"
              style={cycle === c ? { background: GOLD, color: '#0a0a0a' } : { color: 'rgba(255,255,255,0.6)' }}>
              {c === 'yearly' ? t('landing.cycleYearly', { save: yearlySave() }) : t('landing.cycleMonthly')}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 flex flex-col">
          <p className="text-[11px] uppercase tracking-widest text-white/45 font-black">{t('landing.freeName')}</p>
          <p className="text-3xl font-black mt-1 mb-4">0 {PRICE.currency}</p>
          <ul className="space-y-2 flex-1">
            {[1, 2, 3, 4].map(i => <li key={i} className="flex items-start gap-2 text-[12.5px] text-white/65"><Check size={14} className="text-white/35 mt-0.5 shrink-0" />{t(`landing.freeF${i}`)}</li>)}
          </ul>
          <button onClick={onFree} className="mt-5 w-full py-3 rounded-xl border border-white/20 text-[12.5px] font-black uppercase tracking-wide hover:bg-white/10 active:scale-95 transition-all">{freeLabel ?? t('landing.freeCta')}</button>
        </div>
        <div className="relative rounded-2xl border-2 border-[#c9a227]/60 p-5 flex flex-col" style={{ background: 'linear-gradient(170deg, rgba(201,162,39,0.14), transparent)' }}>
          <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-[10px] font-black uppercase tracking-wider whitespace-nowrap" style={{ background: GOLD, color: '#0a0a0a' }}>{t('landing.popular')}</span>
          <p className="text-[11px] uppercase tracking-widest text-[#c9a227] font-black flex items-center gap-1.5"><Crown size={13} /> {t('landing.proName')}</p>
          <p className="text-3xl font-black mt-1">
            {money(cycle === 'yearly' ? PRICE.yearly : PRICE.monthly)} {PRICE.currency}
            <span className="text-[13px] text-white/45 font-semibold">{cycle === 'yearly' ? t('landing.perYear') : t('landing.perMonth')}</span>
          </p>
          <p className="text-[11.5px] text-[#f0d060]/80 mb-4 h-4">{cycle === 'yearly' ? t('landing.yearlyEquiv', { price: money(Math.round(PRICE.yearly / 12 * 100) / 100), currency: PRICE.currency }) : ''}</p>
          <ul className="space-y-2 flex-1">
            {[1, 2, 3, 4, 5].map(i => <li key={i} className="flex items-start gap-2 text-[12.5px] text-white/85"><Check size={14} className="text-[#c9a227] mt-0.5 shrink-0" /><span>{withBold(t(`landing.proF${i}`))}</span></li>)}
          </ul>
          {proSlot ?? (<>
            {signedIn && <CheckoutConsent className="mt-4" checked={consent} onChange={v => { setConsent(v); if (v) setConsentErr(false) }} showError={consentErr} />}
            <button onClick={pro} aria-disabled={signedIn && !consent} className={`${signedIn ? 'mt-3' : 'mt-5'} w-full flex items-center justify-center gap-2 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95 ${signedIn && !consent ? 'opacity-60' : ''}`} style={{ background: GOLD, color: '#0a0a0a' }}>
              {t('landing.proCta')} <ArrowRight size={15} />
            </button>
          </>)}
        </div>
      </div>
    </>
  )
}
