import { lazy, Suspense, useState, type ReactNode } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Sparkles, ArrowRight, Check, X, Spade, Crown, ShieldCheck, Play, Timer, Grid3x3, Layers, Flame } from 'lucide-react'
import { PRICE } from '../lib/entitlements'
import LanguageSwitcher from '../components/LanguageSwitcher'

// The live demo runs the real coach engine → its own chunk, the landing stays light.
const LandingDemo = lazy(() => import('../components/LandingDemo'))

const GOLD = 'linear-gradient(135deg,#f0d060,#c9a227)'
const SUITS_RED = new Set(['♥', '♦'])

/** A tiny static card for the module previews (no image load on the landing). */
function MiniCard({ c, w = 22 }: { c: string; w?: number }) {
  return (
    <span className="inline-flex items-center justify-center rounded-[4px] bg-white font-black shadow-[0_2px_4px_rgba(0,0,0,0.5)]"
      style={{ width: w, height: Math.round(w * 1.4), fontSize: Math.round(w * 0.42), color: SUITS_RED.has(c.slice(-1)) ? '#dc2626' : '#111' }}>
      <span className="leading-none text-center">{c.slice(0, -1)}<br />{c.slice(-1)}</span>
    </span>
  )
}
const ScoreBadge = () => <span className="absolute top-2 right-2 rounded-md border border-[#f5c542]/60 bg-black/70 px-1.5 py-0.5 text-[9px] font-black text-[#f5c542]">S · 100/100</span>
const Felt = ({ children }: { children: ReactNode }) => (
  <div className="relative h-24 rounded-[999px] border-4 border-[#5b3a1a] flex flex-col items-center justify-center gap-1" style={{ background: 'radial-gradient(ellipse at center, #1f6b45 0%, #0f3f28 80%)' }}>{children}</div>
)

/** The 4 module previews: a miniature of the real UI + the score badge. */
function Preview({ kind }: { kind: 0 | 1 | 2 | 3 }) {
  if (kind === 0) {
    // a 13×13 chart: pairs + broadways + suited aces raise, a call band, the rest folds
    return (
      <div className="relative h-24 flex items-center justify-center">
        <div className="grid gap-px" style={{ gridTemplateColumns: 'repeat(13, 6px)' }}>
          {Array.from({ length: 169 }, (_, n) => {
            const i = Math.floor(n / 13), j = n % 13
            const raise = i === j ? i < 11 : i < j ? (i === 0 || (i < 5 && j < 9) || j - i === 1 && i < 8) : (j < 3 && i < 6)
            const call = !raise && (i < j ? i < 7 && j < 11 : j < 5 && i < 9)
            return <span key={n} className="w-1.5 h-1.5 rounded-[1px]" style={{ background: raise ? '#f97316' : call ? '#22c55e' : '#1f2937' }} />
          })}
        </div>
        <ScoreBadge />
      </div>
    )
  }
  if (kind === 1) {
    return (
      <div className="relative h-24 flex items-end justify-center gap-3 pb-1">
        <div className="relative mb-1 w-14 h-14 rounded-full border-4 border-cyan-400/80 flex items-center justify-center text-cyan-200 font-black text-lg"><Timer size={13} className="absolute -top-1 -left-1 text-cyan-300" />8s</div>
        <div className="flex flex-col gap-1">
          {['FOLD', 'CALL', 'RAISE'].map((b, i) => <span key={b} className={`w-16 text-center rounded-md border text-[9px] font-black py-0.5 ${i === 2 ? 'border-cyan-400/70 text-cyan-100 bg-cyan-500/15' : 'border-slate-600 text-slate-300'}`}>{b}</span>)}
        </div>
        <ScoreBadge />
      </div>
    )
  }
  if (kind === 2) {
    return (
      <div className="relative">
        <Felt>
          <div className="flex gap-0.5">{['9♥', '8♥', '5♠', 'K♦'].map(c => <MiniCard key={c} c={c} />)}</div>
          <div className="flex gap-1 text-[8px] font-black">
            <span className="rounded bg-cyan-500/25 text-cyan-100 px-1">33 %</span><span className="text-white/40">→</span>
            <span className="rounded bg-violet-500/25 text-violet-100 px-1">66 %</span><span className="text-white/40">→</span>
            <span className="rounded bg-orange-500/25 text-orange-100 px-1">100 %</span>
          </div>
        </Felt>
        <ScoreBadge />
      </div>
    )
  }
  return (
    <div className="relative">
      <Felt>
        <div className="flex items-center gap-1">
          {['PRE', 'FLOP', 'TURN', 'RIVER'].map((s, i) => (
            <span key={s} className="flex items-center gap-1"><span className="rounded-full bg-black/60 border border-orange-400/60 px-1.5 text-[8px] font-black text-orange-200">{s}</span>{i < 3 && <span className="w-2 h-px bg-orange-300/60" />}</span>
          ))}
        </div>
        <span className="rounded bg-sky-500/25 text-sky-200 text-[8px] font-black px-1.5">MULTIWAY · 3-WAY</span>
      </Felt>
      <ScoreBadge />
    </div>
  )
}

export default function LandingPage() {
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const [cycle, setCycle] = useState<'yearly' | 'monthly'>('yearly')
  const cta = () => navigate('/auth')
  const toDemo = () => document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  const money = (x: number) => x.toLocaleString(i18n.language, { minimumFractionDigits: Number.isInteger(x) ? 0 : 2, maximumFractionDigits: 2 })
  const save = Math.round((1 - PRICE.yearly / (PRICE.monthly * 12)) * 100)

  const pillars = [
    { icon: <Grid3x3 size={18} />, c: '#f97316', t: t('landing.p1T'), d: t('landing.p1D') },
    { icon: <Timer size={18} />, c: '#22d3ee', t: t('landing.p2T'), d: t('landing.p2D') },
    { icon: <Layers size={18} />, c: '#a78bfa', t: t('landing.p3T'), d: t('landing.p3D') },
    { icon: <Flame size={18} />, c: '#fb923c', t: t('landing.p4T'), d: t('landing.p4D') },
  ]

  return (
    <div className="h-screen w-screen overflow-y-auto overflow-x-hidden text-white" style={{ background: 'radial-gradient(120% 80% at 50% -10%, #102341 0%, #0a1120 45%, #05070e 100%)' }}>
      {/* Ambient glows */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute top-[-10%] left-[15%] w-[600px] h-[400px] opacity-20" style={{ background: 'radial-gradient(ellipse, #00d4ff 0%, transparent 70%)' }} />
        <div className="absolute bottom-[5%] right-[10%] w-[500px] h-[400px] opacity-15" style={{ background: 'radial-gradient(ellipse, #f97316 0%, transparent 70%)' }} />
      </div>

      {/* NAV */}
      <header className="relative z-10 flex items-center justify-between px-4 md:px-12 py-4 max-w-6xl mx-auto">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-full bg-poker-gold/20 border border-poker-gold/40 flex items-center justify-center">
            <Spade size={18} className="text-poker-gold" fill="#c9a227" />
          </div>
          <div className="leading-none">
            <p className="font-display font-bold tracking-widest uppercase text-sm">Your<span className="text-poker-gold">Poker</span></p>
            <p className="text-poker-gold/70 text-[9px] tracking-[0.3em] uppercase">Elite Coaching</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <LanguageSwitcher />
          <button onClick={cta} className="px-4 py-2 rounded-lg text-[13px] font-bold border border-white/15 hover:bg-white/10 transition-colors">{t('landing.signIn')}</button>
        </div>
      </header>

      {/* HERO + the live demo (right on desktop, right under the title on a phone) */}
      <section className="relative z-10 max-w-6xl mx-auto px-4 md:px-8 pt-6 md:pt-14 pb-14 grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] gap-8 lg:gap-12 items-center">
        <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="text-center lg:text-left">
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-orange-500/10 border border-orange-400/30 text-[10.5px] md:text-[11px] font-black tracking-wide text-orange-200 mb-5">{t('landing.badge')}</span>
          <h1 className="text-[30px] md:text-6xl font-black leading-[1.05] tracking-tight">
            {t('landing.heroTitle1')}<br />
            <span style={{ background: 'linear-gradient(90deg,#f0d060,#f97316)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{t('landing.heroTitle2')}</span>
          </h1>
          <p className="hidden lg:block text-lg text-white/60 mt-4 max-w-xl leading-relaxed">{t('landing.heroSub')}</p>
          <div className="flex flex-col sm:flex-row items-center lg:items-start gap-2 sm:gap-4 mt-6">
            <button onClick={toDemo} className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl text-[13px] font-black uppercase tracking-wide transition-all hover:brightness-110 hover:scale-[1.02] active:scale-95" style={{ background: GOLD, color: '#0a0a0a' }}>
              <Play size={16} fill="#0a0a0a" /> {t('landing.ctaDemo')}
            </button>
            <span className="text-[11.5px] text-white/40 sm:self-center">{t('landing.ctaDemoNote')}</span>
          </div>
        </motion.div>
        <motion.div id="demo" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.15 }} className="w-full max-w-md mx-auto">
          <Suspense fallback={<div className="h-[420px] rounded-3xl border border-white/10 bg-white/[0.03] animate-pulse" />}>
            <LandingDemo onSignup={cta} />
          </Suspense>
        </motion.div>
        {/* phone: the demo comes right under the title, the pitch after it */}
        <p className="lg:hidden text-[14.5px] text-white/60 text-center leading-relaxed -mt-2">{t('landing.heroSub')}</p>
      </section>

      {/* BEFORE / AFTER */}
      <section className="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center mb-6">{t('landing.baTitle')}</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <motion.div initial={{ opacity: 0, x: -16 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} className="rounded-2xl border border-red-500/25 bg-red-500/[0.05] p-5">
            <p className="text-[14px] font-black text-red-300 mb-3">{t('landing.baBeforeTitle')}</p>
            <ul className="space-y-2.5">
              {[1, 2, 3].map(i => <li key={i} className="flex items-start gap-2 text-[13px] text-white/70"><X size={15} className="text-red-400 mt-0.5 shrink-0" />{t(`landing.baBefore${i}`)}</li>)}
            </ul>
          </motion.div>
          <motion.div initial={{ opacity: 0, x: 16 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.06] p-5">
            <p className="text-[14px] font-black text-emerald-300 mb-3">{t('landing.baAfterTitle')}</p>
            <ul className="space-y-2.5">
              {[1, 2, 3].map(i => <li key={i} className="flex items-start gap-2 text-[13px] text-white/80"><Check size={15} className="text-emerald-400 mt-0.5 shrink-0" />{t(`landing.baAfter${i}`)}</li>)}
            </ul>
          </motion.div>
        </div>
      </section>

      {/* THE 4 PILLARS */}
      <section className="relative z-10 max-w-6xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center">{t('landing.pillarsTitle')}</h2>
        <p className="text-[13px] text-white/45 text-center mt-1.5 mb-7">{t('landing.pillarsSub')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {pillars.map((p, i) => (
            <motion.div key={i} initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.07 }}
              className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 hover:border-white/25 transition-colors">
              <div className="rounded-xl border border-white/10 bg-black/40 p-2 mb-3"><Preview kind={i as 0 | 1 | 2 | 3} /></div>
              <p className="flex items-center gap-2 text-[14px] font-black" style={{ color: p.c }}>{p.icon} {p.t}</p>
              <p className="text-[12px] text-white/55 mt-1 leading-relaxed">{p.d}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* PRICING */}
      <section className="relative z-10 max-w-3xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center mb-4">{t('landing.pricingTitle')}</h2>
        <div className="flex justify-center mb-6">
          <div className="inline-flex rounded-xl border border-white/10 bg-white/[0.04] p-1 text-[12px] font-black">
            {(['yearly', 'monthly'] as const).map(c => (
              <button key={c} onClick={() => setCycle(c)} className="px-4 py-2 rounded-lg transition-all"
                style={cycle === c ? { background: GOLD, color: '#0a0a0a' } : { color: 'rgba(255,255,255,0.6)' }}>
                {c === 'yearly' ? t('landing.cycleYearly', { save }) : t('landing.cycleMonthly')}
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
            <button onClick={cta} className="mt-5 w-full py-3 rounded-xl border border-white/20 text-[12.5px] font-black uppercase tracking-wide hover:bg-white/10 active:scale-95 transition-all">{t('landing.freeCta')}</button>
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
              {[1, 2, 3, 4, 5].map(i => <li key={i} className="flex items-start gap-2 text-[12.5px] text-white/85"><Check size={14} className="text-[#c9a227] mt-0.5 shrink-0" />{t(`landing.proF${i}`)}</li>)}
            </ul>
            <button onClick={cta} className="mt-5 w-full flex items-center justify-center gap-2 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95" style={{ background: GOLD, color: '#0a0a0a' }}>
              {t('landing.proCta')} <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </section>

      {/* FINAL CTA */}
      <section className="relative z-10 max-w-3xl mx-auto px-4 md:px-6 pb-12 text-center">
        <div className="rounded-3xl border border-[#c9a227]/30 p-7" style={{ background: 'radial-gradient(80% 120% at 50% 0%, rgba(201,162,39,0.14), transparent)' }}>
          <h2 className="text-2xl md:text-3xl font-black">{t('landing.finalTitle')}</h2>
          <p className="text-[13px] text-white/50 mt-2">{t('landing.finalSub')}</p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 mt-5">
            <button onClick={toDemo} className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide border border-white/20 hover:bg-white/10 active:scale-95 transition-all"><Play size={15} /> {t('landing.ctaDemoShort')}</button>
            <button onClick={cta} className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95" style={{ background: GOLD, color: '#0a0a0a' }}><Sparkles size={15} /> {t('landing.finalCta')}</button>
          </div>
        </div>
      </section>

      {/* FOOTER */}
      <footer className="relative z-10 max-w-5xl mx-auto px-6 py-8 border-t border-white/5 text-center">
        <p className="flex items-center justify-center gap-2 text-[11px] text-white/35">
          <ShieldCheck size={13} /> {t('landing.footerDisclaimer')}
        </p>
        <p className="text-[10px] text-white/25 mt-3">© {new Date().getFullYear()} YourPoker · CGU · Confidentialité · Contact</p>
      </footer>
    </div>
  )
}
