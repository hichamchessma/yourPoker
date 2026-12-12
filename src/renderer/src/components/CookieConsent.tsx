// The cookie banner — a small bottom card, Accept / Refuse with EQUAL prominence (GDPR), a link to
// the privacy policy. Shown only when there is something to consent to (PostHog or the Meta Pixel
// configured — see needsConsentBanner) and the choice is still open; never over the live table
// (/game, /handtrainer: their action bars live at the bottom) unless explicitly reopened via openConsent().
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router-dom'
import { useConsent, setConsent, closeConsent } from '../lib/consent'
import { hasGatedProvider, needsConsentBanner } from '../lib/analyticsCore'
import { analyticsEnv } from '../lib/analytics'

export { openConsent } from '../lib/consent'

// screens whose action bar sits at the bottom: the banner waits for the next page there
const HIDE_ON = ['/game', '/handtrainer']

export default function CookieConsent() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const consent = useConsent(s => s.consent)
  const reopened = useConsent(s => s.reopened)

  const show = reopened
    ? hasGatedProvider(analyticsEnv)
    : needsConsentBanner(analyticsEnv, consent) && !HIDE_ON.some(p => pathname.startsWith(p))
  if (!show) return null

  const btn = 'flex-1 min-h-[40px] rounded-xl border px-3 text-[12px] font-black uppercase tracking-wide transition-all active:scale-95 hover:brightness-125'
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pointer-events-none safe-pb">
      <div role="dialog" aria-live="polite" aria-label={t('consent.title')}
        className="pointer-events-auto mb-3 w-full max-w-md rounded-2xl border border-[#c9a227]/30 bg-[#0b0f1c]/95 p-3.5 text-white shadow-2xl"
        style={{ backdropFilter: 'blur(10px)' }}>
        <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[#f0d060]">{t('consent.title')}</p>
        <p className="mt-1 text-[12px] leading-snug text-white/70">
          {t('consent.text')}{' '}
          <Link to="/legal/privacy" className="underline text-white/85 hover:text-[#f0d060]">{t('consent.policy')}</Link>
        </p>
        <div className="mt-3 flex gap-2">
          <button onClick={() => setConsent('denied')} className={`${btn} border-white/25 bg-white/[0.06] text-white`}>{t('consent.decline')}</button>
          <button onClick={() => setConsent('granted')} className={`${btn} border-white/25 bg-white/[0.06] text-white`}>{t('consent.accept')}</button>
        </div>
        {reopened && consent !== 'unknown' && (
          <button onClick={closeConsent} className="mt-2 w-full text-[11px] text-white/45 hover:text-white/75">
            {t(consent === 'granted' ? 'consent.currentGranted' : 'consent.currentDenied')} · {t('consent.close')}
          </button>
        )}
      </div>
    </div>
  )
}
