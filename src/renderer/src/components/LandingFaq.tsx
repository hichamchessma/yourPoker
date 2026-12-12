import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'

/** The landing FAQ: an accessible accordion (one panel open at a time) + its FAQPage JSON-LD. */
const QUESTIONS = [1, 2, 3, 4, 5, 6] as const

export default function LandingFaq() {
  const { t } = useTranslation()
  const uid = useId()
  const [open, setOpen] = useState<number | null>(null)

  const items = QUESTIONS.map(i => ({ i, q: t(`faq.q${i}`), a: t(`faq.a${i}`) }))
  // Structured data for search engines, in the visitor's language ("<" escaped so the text can't close the tag).
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  }).replace(/</g, '\\u003c')

  return (
    <section id="faq" aria-labelledby={`${uid}-title`} className="relative z-10 max-w-3xl mx-auto px-4 md:px-6 pb-16">
      <h2 id={`${uid}-title`} className="text-2xl md:text-3xl font-black text-center">{t('faq.title')}</h2>
      <p className="text-[13px] text-white/45 text-center mt-1.5 mb-6">{t('faq.sub')}</p>
      <div className="space-y-2.5">
        {items.map(({ i, q, a }) => {
          const isOpen = open === i
          const btnId = `${uid}-q${i}`, panelId = `${uid}-a${i}`
          return (
            <div key={i} className={`rounded-2xl border transition-colors ${isOpen ? 'border-[#c9a227]/40 bg-white/[0.05]' : 'border-white/10 bg-white/[0.03] hover:border-white/25'}`}>
              <h3>
                <button id={btnId} type="button" aria-expanded={isOpen} aria-controls={panelId}
                  onClick={() => setOpen(isOpen ? null : i)}
                  className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left text-[14px] font-black rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f0d060]">
                  <span className={isOpen ? 'text-[#f0d060]' : 'text-white/90'}>{q}</span>
                  <ChevronDown size={17} aria-hidden className={`shrink-0 text-white/50 transition-transform duration-300 ${isOpen ? 'rotate-180 text-[#f0d060]' : ''}`} />
                </button>
              </h3>
              {/* grid-rows 0fr → 1fr: a smooth height transition without measuring or a motion lib */}
              <div id={panelId} role="region" aria-labelledby={btnId}
                className={`grid transition-[grid-template-rows] duration-300 ease-out ${isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
                <div className="overflow-hidden" aria-hidden={!isOpen}>
                  <p className="px-4 pb-4 text-[13px] text-white/65 leading-relaxed">{a}</p>
                </div>
              </div>
            </div>
          )
        })}
      </div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
    </section>
  )
}
