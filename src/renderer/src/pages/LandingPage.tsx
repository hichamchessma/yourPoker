import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Sparkles, Check, X, ShieldCheck, Play, Timer, Grid3x3, Layers, Flame, FastForward, Eye, Megaphone, RotateCcw, ArrowRight } from 'lucide-react'
import PricingCards, { type Cycle } from '../components/PricingCards'
import { useAuthStore } from '../store/authStore'
import { BRAND } from '../lib/brand'
import BrandLogo from '../components/BrandLogo'
import { startCheckout } from '../lib/entitlements'
import LanguageSwitcher from '../components/LanguageSwitcher'
import LandingFaq from '../components/LandingFaq'
import LegalLinks from '../components/LegalLinks'
import HeroBackdrop, { HeroSceneDots, useHeroReel } from '../components/HeroBackdrop'
import { track } from '../lib/analytics'

// The full-screen demo runs the real coach engine → its own chunk, fetched on the first hover / tap.
const loadDemo = () => import('../components/LandingDemo')
const LandingDemo = lazy(loadDemo)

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

/** The hero's table preview: a static picture of the demo's first spot — one tap opens it full screen. */
function DemoPreview({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation()
  const seat = (pos: string, tag: string, color: string, style: CSSProperties) => (
    <span className="absolute flex items-center gap-1 rounded-lg border border-white/25 bg-black/75 px-2 py-1 text-[10px] font-black whitespace-nowrap" style={style}>
      <span className="flex -space-x-1.5"><span className="w-3.5 h-5 rounded-[3px] bg-gradient-to-br from-red-700 to-red-900 border border-white/30" /><span className="w-3.5 h-5 rounded-[3px] bg-gradient-to-br from-red-700 to-red-900 border border-white/30" /></span>
      {pos} <span style={{ color }}>{tag}</span>
    </span>
  )
  return (
    <button onClick={onOpen} onMouseEnter={() => void loadDemo()} onTouchStart={() => void loadDemo()} aria-label={t('landing.ctaDemo')}
      className="group relative w-full rounded-3xl border border-[#f0d060]/40 bg-[#070b15]/82 backdrop-blur-md p-3 sm:p-4 text-left shadow-[0_24px_80px_rgba(0,0,0,0.72),0_0_40px_rgba(240,208,96,0.10)] transition-transform hover:scale-[1.015] active:scale-[0.99]"
      style={{ animation: 'hero-card-float 6.5s ease-in-out infinite' }}>
      <div className="flex items-center justify-between mb-2.5">
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-orange-300">🔥 PRO EXPLOIT · Barrel Mastery</span>
        <span className="text-[10px] font-bold text-white/55">{t('demo.previewFree', { n: 3 })}</span>
      </div>
      <div className="relative rounded-[999px] border-[6px] border-[#5b3a1a]" style={{ aspectRatio: '16 / 10', background: 'radial-gradient(ellipse at center, #1f6b45 0%, #0f3f28 80%)' }}>
        {seat('BTN', 'STATION', '#38bdf8', { left: '8%', top: '10%' })}
        {seat('BB', 'REG', '#4ade80', { right: '8%', top: '10%' })}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5">
          <div className="flex gap-1">{['9♥', '8♥', '5♠'].map(c => <MiniCard key={c} c={c} w={34} />)}</div>
          <span className="text-[11px] font-black text-[#f5c542]">Pot 7 BB</span>
        </div>
        <div className="absolute left-1/2 -translate-x-1/2 -bottom-4 flex items-end gap-1.5">
          <span className="flex -space-x-2"><span className="-rotate-6"><MiniCard c="A♦" w={36} /></span><span className="rotate-6"><MiniCard c="J♣" w={36} /></span></span>
          <span className="mb-1 rounded-lg border border-orange-400/80 bg-orange-500/30 px-2 py-0.5 text-[10px] font-black">{t('mk.you')} · CO</span>
        </div>
        {/* play badge — beside the board, never on it */}
        <span className="absolute right-[6%] top-1/2 -translate-y-1/2 flex items-center justify-center w-11 h-11 sm:w-14 sm:h-14 rounded-full shadow-[0_0_36px_rgba(240,208,96,0.55)] transition-transform group-hover:scale-110 animate-pulse" style={{ background: GOLD }}>
          <Play size={20} fill="#0a0a0a" className="text-[#0a0a0a] ml-0.5" />
        </span>
      </div>
      <p className="mt-7 text-[12.5px] font-bold text-white/90 text-center">{t('demo.previewQ')}</p>
      <span className="mt-2.5 w-full flex items-center justify-center gap-2 py-3 rounded-xl text-[12px] font-black uppercase tracking-wide" style={{ background: GOLD, color: '#0a0a0a' }}>
        <Play size={14} fill="#0a0a0a" /> {t('demo.previewCta')}
      </span>
    </button>
  )
}

export default function LandingPage() {
  useEffect(() => { track('landing_view') }, [])
  const navigate = useNavigate()
  const { t } = useTranslation()
  const cta = () => navigate('/auth')
  const signup = () => navigate('/auth?mode=signup')   // every "start free" CTA lands on the sign-up form
  const user = useAuthStore(s => s.user)
  const goPro = async (cycle: Cycle) => {
    const r = await startCheckout(cycle, user)
    if (r === 'auth') signup()
    else if (r === 'off' || r === 'pro') navigate('/pricing')
  }
  const [demoOpen, setDemoOpen] = useState(false)
  const toDemo = () => { void loadDemo(); setDemoOpen(true) }

  // Full-page continuous animated poker reel + scroll state for header, scrim & quick-action bar
  const reel = useHeroReel()
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [scrollY, setScrollY] = useState(0)
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const onScroll = () => setScrollY(el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [])
  const compactHeader = scrollY > 40
  const deepenedBackdrop = scrollY > 260
  const showStickyBar = scrollY > 420

  const pillars = [
    { icon: <Grid3x3 size={18} />, c: '#f97316', t: t('landing.p1T'), d: t('landing.p1D') },
    { icon: <Timer size={18} />, c: '#22d3ee', t: t('landing.p2T'), d: t('landing.p2D') },
    { icon: <Layers size={18} />, c: '#a78bfa', t: t('landing.p3T'), d: t('landing.p3D') },
    { icon: <Flame size={18} />, c: '#fb923c', t: t('landing.p4T'), d: t('landing.p4D') },
  ]
  const liveFeatures = [
    { icon: <FastForward size={17} />, c: '#22d3ee', t: t('landing.l1T'), d: t('landing.l1D') },
    { icon: <Eye size={17} />, c: '#a78bfa', t: t('landing.l2T'), d: t('landing.l2D') },
    { icon: <Megaphone size={17} />, c: '#f87171', t: t('landing.l3T'), d: t('landing.l3D') },
    { icon: <RotateCcw size={17} />, c: '#34d399', t: t('landing.l4T'), d: t('landing.l4D') },
  ]

  return (
    <div ref={scrollerRef} className="relative h-screen w-screen overflow-y-auto overflow-x-hidden text-white bg-[#05070e]">
      {/* CONTINUOUS FULL-PAGE ANIMATED POKER BACKDROP (visible from Hero all the way to Footer) */}
      <HeroBackdrop index={reel.index} reduced={reel.reduced} deepened={deepenedBackdrop} />

      {/* STICKY NAV — quick Sign in + Start free always within 1 tap */}
      <header className={`sticky top-0 z-30 transition-all duration-300 ${compactHeader ? 'bg-[#05070e]/78 backdrop-blur-md border-b border-white/10 shadow-[0_8px_32px_rgba(0,0,0,0.45)]' : 'bg-transparent border-b border-transparent'}`}>
        <div className="flex items-center justify-between px-4 md:px-10 py-3.5 max-w-6xl mx-auto">
          <BrandLogo kind="horizontal" className="w-[145px] md:w-[185px] h-auto flex-shrink-0" />
          <div className="flex items-center gap-2">
            <LanguageSwitcher />
            <button onClick={cta} className="px-3.5 py-2 rounded-lg text-[12.5px] font-bold border border-white/20 bg-black/30 hover:bg-white/10 transition-colors whitespace-nowrap">
              {t('landing.signIn')}
            </button>
            <button onClick={signup} className="hidden sm:inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95 whitespace-nowrap" style={{ background: GOLD, color: '#0a0a0a' }}>
              {t('landing.freeCta')}
            </button>
          </div>
        </div>
      </header>

      {/* 1. HERO — Dual CTA above the fold + playable table preview (zero scroll needed to play or sign up) */}
      <section className="relative z-10 max-w-6xl mx-auto px-4 md:px-8 pt-6 md:pt-12 pb-10 md:pb-14">
        <div className="grid grid-cols-1 lg:grid-cols-[1.12fr_1fr] gap-8 lg:gap-12 items-center">
          <motion.div initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }} className="text-center lg:text-left">
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-orange-500/15 backdrop-blur-sm border border-orange-400/35 text-[10.5px] md:text-[11px] font-black tracking-wide text-orange-200 mb-5">
              {t('landing.badge')}
            </span>
            <h1 className="text-[30px] md:text-6xl font-black leading-[1.05] tracking-tight drop-shadow-[0_4px_24px_rgba(0,0,0,0.72)]">
              {t('landing.heroTitle1')}<br />
              <span style={{ background: 'linear-gradient(90deg,#f0d060,#f97316)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{t('landing.heroTitle2')}</span>
            </h1>
            <p className="hidden lg:block text-lg text-white/80 mt-4 max-w-xl leading-relaxed drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]">{t('landing.heroSub')}</p>

            {/* Dual fast-action CTAs: try instantly OR create free account */}
            <div className="flex flex-col sm:flex-row items-center lg:items-start gap-3 mt-6">
              <button onClick={toDemo} className="w-full sm:w-auto shrink-0 sm:whitespace-nowrap inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl text-[13px] font-black uppercase tracking-wide shadow-[0_10px_32px_rgba(240,208,96,0.30)] transition-all hover:brightness-110 hover:scale-[1.02] active:scale-95" style={{ background: GOLD, color: '#0a0a0a' }}>
                <Play size={16} fill="#0a0a0a" className="shrink-0" /> {t('landing.ctaDemo')}
              </button>
              <button onClick={signup} className="w-full sm:w-auto shrink-0 sm:whitespace-nowrap inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl text-[13px] font-bold border border-white/25 bg-[#070b15]/60 backdrop-blur-sm text-white hover:bg-white/10 hover:border-[#f0d060]/50 transition-all active:scale-95">
                {t('landing.freeCta')} <ArrowRight size={15} className="shrink-0 text-[#f0d060]" />
              </button>
            </div>

            {/* Instant reassurance micro-strip + Guest 20-hand trial shortcut */}
            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-x-4 gap-y-2 mt-4 text-[11.5px] font-medium text-white/75 drop-shadow-[0_1px_8px_rgba(0,0,0,0.9)]">
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-400 shrink-0" /> {t('landing.ctaDemoNote')}</span>
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="text-emerald-400 shrink-0" /> {t('landing.freeF4')}</span>
              <button
                onClick={() => navigate('/guest')}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-500/15 px-3 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25 transition-colors">
                <Play size={11} className="shrink-0" /> {t('guest.tryBtn')}
              </button>
            </div>
          </motion.div>

          <motion.div id="demo" initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.15 }} className="w-full max-w-md mx-auto">
            <DemoPreview onOpen={toDemo} />
          </motion.div>

          {/* Phone: short pitch below the playable preview */}
          <p className="lg:hidden text-[14.5px] text-white/75 text-center leading-relaxed -mt-2 drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">{t('landing.heroSub')}</p>
        </div>

        {/* Clickable progress bars for the 5 poker cinema scenes */}
        <HeroSceneDots index={reel.index} setIndex={reel.setIndex} reduced={reel.reduced} />
      </section>

      {/* 2. THE 4 PILLARS — show instantly what you get */}
      <section className="relative z-10 max-w-6xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center drop-shadow-[0_2px_16px_rgba(0,0,0,0.85)]">{t('landing.pillarsTitle')}</h2>
        <p className="text-[13px] text-white/65 text-center mt-1.5 mb-7 drop-shadow-[0_1px_10px_rgba(0,0,0,0.9)]">{t('landing.pillarsSub')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {pillars.map((p, i) => (
            <motion.div key={i} initial={{ opacity: 0, y: 16 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.07 }}
              className="rounded-2xl border border-white/15 bg-[#070b15]/68 backdrop-blur-md p-4 hover:border-[#f0d060]/40 transition-colors shadow-[0_12px_40px_rgba(0,0,0,0.45)]">
              <div className="rounded-xl border border-white/10 bg-black/50 p-2 mb-3"><Preview kind={i as 0 | 1 | 2 | 3} /></div>
              <p className="flex items-center gap-2 text-[14px] font-black" style={{ color: p.c }}>{p.icon} {p.t}</p>
              <p className="text-[12px] text-white/65 mt-1 leading-relaxed">{p.d}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* 3. PRICING — moved high up so visitors can sign up immediately without scrolling to the bottom */}
      <section className="relative z-10 max-w-3xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center mb-5 drop-shadow-[0_2px_16px_rgba(0,0,0,0.85)]">{t('landing.pricingTitle')}</h2>
        <div className="rounded-3xl border border-white/10 bg-[#070b15]/62 backdrop-blur-md p-3 sm:p-5 shadow-[0_18px_60px_rgba(0,0,0,0.5)]">
          <PricingCards onFree={signup} onPro={goPro} />
        </div>
      </section>

      {/* 4. BEFORE / AFTER — conviction punch */}
      <section className="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pb-16">
        <h2 className="text-2xl md:text-3xl font-black text-center mb-6 drop-shadow-[0_2px_16px_rgba(0,0,0,0.85)]">{t('landing.baTitle')}</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <motion.div initial={{ opacity: 0, x: -16 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} className="rounded-2xl border border-red-500/35 bg-[#1a090d]/72 backdrop-blur-md p-5 shadow-[0_12px_40px_rgba(0,0,0,0.45)]">
            <p className="text-[14px] font-black text-red-300 mb-3">{t('landing.baBeforeTitle')}</p>
            <ul className="space-y-2.5">
              {[1, 2, 3].map(i => <li key={i} className="flex items-start gap-2 text-[13px] text-white/80"><X size={15} className="text-red-400 mt-0.5 shrink-0" />{t(`landing.baBefore${i}`)}</li>)}
            </ul>
          </motion.div>
          <motion.div initial={{ opacity: 0, x: 16 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} className="rounded-2xl border border-emerald-500/40 bg-[#071913]/72 backdrop-blur-md p-5 shadow-[0_12px_40px_rgba(0,0,0,0.45)]">
            <p className="text-[14px] font-black text-emerald-300 mb-3">{t('landing.baAfterTitle')}</p>
            <ul className="space-y-2.5">
              {[1, 2, 3].map(i => <li key={i} className="flex items-start gap-2 text-[13px] text-white/85"><Check size={15} className="text-emerald-400 mt-0.5 shrink-0" />{t(`landing.baAfter${i}`)}</li>)}
            </ul>
          </motion.div>
        </div>
      </section>

      {/* 5. LIVE TABLE EXTRAS */}
      <section className="relative z-10 max-w-5xl mx-auto px-4 md:px-6 pb-16">
        <h3 className="text-xl md:text-2xl font-black text-center drop-shadow-[0_2px_16px_rgba(0,0,0,0.85)]">{t('landing.liveTitle')}</h3>
        <p className="text-[13px] text-white/65 text-center mt-1.5 mb-6 max-w-xl mx-auto drop-shadow-[0_1px_10px_rgba(0,0,0,0.9)]">{t('landing.liveSub')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {liveFeatures.map((f, i) => (
            <motion.div key={i} initial={{ opacity: 0, y: 12 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ delay: i * 0.06 }}
              className="flex items-start gap-3 rounded-2xl border border-white/15 bg-[#070b15]/68 backdrop-blur-md p-4 hover:border-white/30 transition-colors shadow-[0_12px_40px_rgba(0,0,0,0.45)]">
              <span className="shrink-0 w-9 h-9 rounded-xl flex items-center justify-center border border-white/10" style={{ color: f.c, background: `${f.c}1a` }}>{f.icon}</span>
              <div>
                <p className="text-[14px] font-black" style={{ color: f.c }}>{f.t}</p>
                <p className="text-[12px] text-white/65 mt-1 leading-relaxed">{f.d}</p>
              </div>
            </motion.div>
          ))}
        </div>
      </section>

      {/* 6. FAQ */}
      <LandingFaq />

      {/* 7. FINAL CTA */}
      <section className="relative z-10 max-w-3xl mx-auto px-4 md:px-6 pb-12 text-center">
        <div className="rounded-3xl border border-[#c9a227]/40 bg-[#070b15]/74 backdrop-blur-md p-7 shadow-[0_18px_60px_rgba(0,0,0,0.55)]" style={{ backgroundImage: 'radial-gradient(80% 120% at 50% 0%, rgba(201,162,39,0.18), transparent)' }}>
          <h2 className="text-2xl md:text-3xl font-black">{t('landing.finalTitle')}</h2>
          <p className="text-[13px] text-white/65 mt-2">{t('landing.finalSub')}</p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 mt-5">
            <button onClick={toDemo} className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide border border-white/25 hover:bg-white/10 active:scale-95 transition-all"><Play size={15} /> {t('landing.ctaDemoShort')}</button>
            <button onClick={signup} className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95" style={{ background: GOLD, color: '#0a0a0a' }}><Sparkles size={15} /> {t('landing.finalCta')}</button>
          </div>
        </div>
      </section>

      {/* FOOTER */}
      <footer className="relative z-10 max-w-5xl mx-auto px-6 pt-8 pb-24 border-t border-white/10 text-center">
        <p className="flex items-center justify-center gap-2 text-[11px] text-white/50">
          <ShieldCheck size={13} /> {t('landing.footerDisclaimer')}
        </p>
        <p className="text-[10px] text-white/40 mt-3">© {new Date().getFullYear()} {BRAND.name}</p>
        <LegalLinks className="mt-1.5 text-[10.5px] text-white/50" />
      </footer>

      {/* FLOATING QUICK-ACTION BAR (appears after scrolling past the hero → 1 tap to play or sign up from anywhere) */}
      <AnimatePresence>
        {showStickyBar && !demoOpen && (
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.22 }}
            className="fixed bottom-3 left-1/2 -translate-x-1/2 z-40 safe-pb w-[calc(100%-24px)] max-w-md"
          >
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#f0d060]/35 bg-[#070b15]/88 backdrop-blur-md px-3 py-2.5 shadow-[0_14px_50px_rgba(0,0,0,0.75)]">
              <button onClick={toDemo} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-[12px] font-black uppercase tracking-wide border border-white/20 text-white hover:bg-white/10 active:scale-95 transition-all whitespace-nowrap">
                <Play size={13} className="shrink-0 text-[#f0d060]" /> {t('landing.ctaDemoShort')}
              </button>
              <button onClick={signup} className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-[12px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95 whitespace-nowrap" style={{ background: GOLD, color: '#0a0a0a' }}>
                <Sparkles size={13} className="shrink-0" /> {t('landing.freeCta')}
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* the 3-hand demo, full screen */}
      <AnimatePresence>
        {demoOpen && (
          <Suspense fallback={<div className="fixed inset-0 z-50 flex items-center justify-center bg-[#05070e]"><span className="w-10 h-10 rounded-full border-2 border-[#c9a227] border-t-transparent animate-spin" /></div>}>
            <LandingDemo onClose={() => setDemoOpen(false)} onSignup={signup} />
          </Suspense>
        )}
      </AnimatePresence>
    </div>
  )
}
