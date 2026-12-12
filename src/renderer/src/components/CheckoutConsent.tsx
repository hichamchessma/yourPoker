import { useHref } from 'react-router-dom'
import { useTranslation } from 'react-i18next'

// The mandatory consent BEFORE any Stripe redirect: acceptance of the CGV + express request for
// immediate access + express waiver of the 14-day withdrawal right (art. L221-28 13° Code de la
// consommation). Shared by PricingCards (landing + Pricing page) and UpgradeModal so the wording
// can never drift. `showError` = the player clicked "pay" without ticking it.
export default function CheckoutConsent({ checked, onChange, showError, className = '' }: {
  checked: boolean
  onChange: (v: boolean) => void
  showError?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const cgvHref = useHref('/legal/cgv')   // right under BrowserRouter (web) AND HashRouter (Electron)
  return (
    <div className={className}>
      <label className={`flex items-start gap-2.5 rounded-xl border p-2.5 cursor-pointer text-left transition-colors ${showError && !checked ? 'border-red-400/60 bg-red-500/[0.07]' : 'border-white/10 bg-white/[0.03] hover:border-white/20'}`}>
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} required aria-invalid={showError && !checked}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[#c9a227] cursor-pointer" />
        <span className="text-[11px] leading-snug text-white/70">
          {t('legal.consent.before')}
          <a href={cgvHref} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
            className="text-[#f0d060] underline underline-offset-2 hover:text-white">{t('legal.consent.cgv')}</a>
          {t('legal.consent.after')}
        </span>
      </label>
      {showError && !checked && <p role="alert" className="mt-1.5 text-[11px] font-semibold text-red-300">{t('legal.consent.required')}</p>}
    </div>
  )
}
