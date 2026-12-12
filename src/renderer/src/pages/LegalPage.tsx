import { useState, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Copy, Check, Mail, Scale, ShieldCheck, FileText, MessageCircle, Trash2, CreditCard } from 'lucide-react'
import LanguageSwitcher from '../components/LanguageSwitcher'
import { LEGAL, isLegalDoc, legalVars, type LegalDoc } from '../lib/legalInfo'
import { useAuthStore } from '../store/authStore'

// The four PUBLIC legal documents (/legal/mentions · cgv · privacy · contact), readable without a
// session. Texts live in i18n (namespace "legal"); the identity of the publisher comes from
// lib/legalInfo.ts and is interpolated, so filling the placeholders there updates every document.

/** Number of numbered sections of each document (keys legal.<doc>.s1 … sN). */
const SECTIONS: Record<Exclude<LegalDoc, 'contact'>, number> = { mentions: 6, cgv: 16, privacy: 10 }
const ICONS: Record<LegalDoc, ReactNode> = {
  mentions: <FileText size={14} />, cgv: <Scale size={14} />, privacy: <ShieldCheck size={14} />, contact: <MessageCircle size={14} />,
}
const GOLD = 'linear-gradient(135deg,#f0d060,#c9a227)'

/** "line\n- item\n- item" → paragraphs and bullet lists. */
function Body({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let items: string[] = []
  const flush = () => {
    if (items.length) blocks.push(<ul key={`u${blocks.length}`} className="list-disc pl-5 space-y-1 marker:text-[#c9a227]/70">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>)
    items = []
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('- ')) { items.push(line.slice(2)); continue }
    flush()
    if (line.trim()) blocks.push(<p key={`p${blocks.length}`}>{line}</p>)
  }
  flush()
  return <div className="space-y-2 text-[13px] leading-relaxed text-white/70 break-words">{blocks}</div>
}

function ContactDoc() {
  const { t } = useTranslation()
  const session = useAuthStore(s => s.session)
  const [copied, setCopied] = useState(false)
  const email = LEGAL.supportEmail
  const placeholder = email.startsWith('[')
  const copy = async () => {
    try { await navigator.clipboard.writeText(email); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { /* clipboard blocked */ }
  }
  return (
    <div className="space-y-4">
      <p className="text-[13px] leading-relaxed text-white/70">{t('legal.contact.intro')}</p>
      <div className="rounded-2xl border border-[#c9a227]/30 p-4" style={{ background: 'linear-gradient(170deg, rgba(201,162,39,0.10), transparent)' }}>
        <p className="text-[10px] uppercase tracking-widest font-black text-[#c9a227]">{t('legal.contact.emailLabel')}</p>
        <p className="mt-1 text-[16px] font-black text-white break-all select-all">{email}</p>
        <div className="mt-3 flex flex-col sm:flex-row gap-2">
          <a href={placeholder ? undefined : `mailto:${email}`} aria-disabled={placeholder}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-[12px] font-black uppercase tracking-wide transition-all ${placeholder ? 'opacity-50 pointer-events-none' : 'hover:brightness-110 active:scale-95'}`}
            style={{ background: GOLD, color: '#0a0a0a' }}>
            <Mail size={14} /> {t('legal.contact.write')}
          </a>
          <button onClick={copy} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-white/20 text-[12px] font-black uppercase tracking-wide hover:bg-white/10 active:scale-95 transition-all">
            {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />} {copied ? t('legal.contact.copied') : t('legal.contact.copy')}
          </button>
        </div>
        <p className="mt-3 text-[12px] text-white/55">{t('legal.contact.delay', { days: LEGAL.responseDays })}</p>
        <p className="mt-1 text-[11.5px] text-white/40">{t('legal.contact.tips')}</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <p className="flex items-center gap-2 text-[12px] font-black text-white/85"><CreditCard size={14} className="text-[#c9a227]" /> {t('legal.contact.subTitle')}</p>
          <p className="mt-1.5 text-[12px] text-white/55 leading-relaxed">{t('legal.contact.subBody')}</p>
        </div>
        <div className="rounded-2xl border border-red-500/25 bg-red-500/[0.04] p-4">
          <p className="flex items-center gap-2 text-[12px] font-black text-white/85"><Trash2 size={14} className="text-red-300" /> {t('legal.contact.delTitle')}</p>
          <p className="mt-1.5 text-[12px] text-white/55 leading-relaxed">{t('legal.contact.delBody')}</p>
        </div>
      </div>
      <Link to={session ? '/profile' : '/auth'} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-[#c9a227]/40 text-[12px] font-black uppercase tracking-wide text-[#f0d060] hover:bg-[#c9a227]/10 transition-all">
        {t('legal.contact.toProfile')}
      </Link>
    </div>
  )
}

export default function LegalPage() {
  const { doc } = useParams<{ doc: string }>()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  if (!isLegalDoc(doc)) return <Navigate to="/legal/mentions" replace />

  const vars = legalVars()
  const date = new Date(LEGAL.lastUpdated + 'T12:00:00').toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric' })
  // "← Back": the previous page when there is one (opened from the app / landing), else the landing.
  const back = () => { if (window.history.length > 1) navigate(-1); else navigate('/welcome') }

  return (
    <div className="h-[100dvh] w-full overflow-y-auto text-white" style={{ background: 'radial-gradient(130% 100% at 50% -10%, #14223a 0%, #0a1120 45%, #060912 100%)' }}>
      <div className="max-w-3xl mx-auto px-4 md:px-6 pt-5 pb-12 safe-px safe-pb">
        <div className="flex items-center justify-between gap-3 mb-4">
          <button onClick={back} className="text-[12px] text-white/45 hover:text-white/80 transition-colors">{t('legal.back')}</button>
          <LanguageSwitcher />
        </div>

        {/* nav between the 4 documents — scrolls sideways on a 375px screen */}
        <nav aria-label={t('legal.docsAria')} className="-mx-4 px-4 md:mx-0 md:px-0 overflow-x-auto mb-6">
          <div className="inline-flex gap-1 rounded-xl border border-white/10 bg-white/[0.04] p-1 text-[12px] font-black whitespace-nowrap">
            {(['mentions', 'cgv', 'privacy', 'contact'] as const).map(d => (
              <Link key={d} to={`/legal/${d}`} replace aria-current={d === doc ? 'page' : undefined}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg transition-all"
                style={d === doc ? { background: GOLD, color: '#0a0a0a' } : { color: 'rgba(255,255,255,0.6)' }}>
                {ICONS[d]} {t(`legal.nav.${d}`)}
              </Link>
            ))}
          </div>
        </nav>

        <h1 className="text-2xl md:text-3xl font-black tracking-tight">{t(`legal.${doc}.title`)}</h1>
        <p className="text-[11px] text-white/35 mt-1 mb-6">{t('legal.updated', { date })}</p>

        {doc === 'contact' ? <ContactDoc /> : (
          <article className="space-y-5">
            <p className="text-[13px] leading-relaxed text-white/70">{t(`legal.${doc}.intro`, vars)}</p>
            {Array.from({ length: SECTIONS[doc] }, (_, i) => i + 1).map(n => (
              <section key={n} className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
                <h2 className="text-[14px] font-black text-[#f0d060] mb-2">{t(`legal.${doc}.s${n}.t`, vars)}</h2>
                <Body text={t(`legal.${doc}.s${n}.b`, vars)} />
              </section>
            ))}
          </article>
        )}

        <p className="mt-10 text-center text-[10px] text-white/25">© {new Date().getFullYear()} {LEGAL.serviceName}</p>
      </div>
    </div>
  )
}
