import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { LEGAL_DOCS } from '../lib/legalInfo'
import { openConsent } from '../lib/consent'
import { hasGatedProvider } from '../lib/analyticsCore'
import { analyticsEnv } from '../lib/analytics'

// "Mentions légales · CGV · Confidentialité · Contact" — small inline footer links to the public
// /legal/* pages. Drop it in any footer (landing, auth, app menu).
export default function LegalLinks({ className = '' }: { className?: string }) {
  const { t, i18n } = useTranslation()
  const lang = (i18n.language || 'fr').slice(0, 2)
  const glossaryHref = lang === 'es' ? '/glosario-poker.html' : lang === 'en' ? '/poker-glossary.html' : '/glossaire-poker.html'
  const glossaryText = lang === 'es' ? 'Glosario' : lang === 'en' ? 'Glossary' : 'Glossaire'
  const guideText = lang === 'es' ? 'Guías' : lang === 'en' ? 'Guides' : 'Guides'
  return (
    <nav aria-label={t('legal.docsAria')} className={`flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 ${className}`}>
      <a href={glossaryHref} className="hover:text-white/70 underline-offset-2 hover:underline transition-colors">{glossaryText}</a>
      <span aria-hidden className="opacity-60">·</span>
      <a href="/guides/cotes-du-pot.html" className="hover:text-white/70 underline-offset-2 hover:underline transition-colors">{guideText}</a>
      <span aria-hidden className="opacity-60">·</span>
      {LEGAL_DOCS.map((doc, i) => (
        <Fragment key={doc}>
          {i > 0 && <span aria-hidden className="opacity-60">·</span>}
          <Link to={`/legal/${doc}`} className="hover:text-white/70 underline-offset-2 hover:underline transition-colors">{t(`legal.links.${doc}`)}</Link>
        </Fragment>
      ))}
      {/* reopen the cookie choice — only when a consent-gated tracker (PostHog / Pixel) is configured */}
      {hasGatedProvider(analyticsEnv) && (<>
        <span aria-hidden className="opacity-60">·</span>
        <button type="button" onClick={openConsent} className="hover:text-white/70 underline-offset-2 hover:underline transition-colors">{t('consent.manage')}</button>
      </>)}
    </nav>
  )
}
