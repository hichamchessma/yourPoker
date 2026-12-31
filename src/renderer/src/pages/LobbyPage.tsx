import { useState, useEffect, useMemo, useRef } from 'react'
import { motion } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Target, GraduationCap, Medal, FlaskConical, SlidersHorizontal, History,
  Wallet, TrendingUp, Trophy, Spade, ArrowRight, Crown, Play, X, Gift, LifeBuoy, Share2, Check, Lock, Flame
} from 'lucide-react'
import { computePlayerStats } from '../lib/playerStats'
import { useHistory } from '../lib/useHistory'
import { getRoster } from '../lib/leaderboard'
import { useDevice } from '../lib/useDevice'
import { useIsPro } from '../lib/entitlements'
import { currentUid } from '../lib/userStorage'
import { useWallet } from '../store/walletStore'
import { nextDailyBonusInfo, canClaimRescue, nextSalonOf, REFERRAL_BONUS, RESCUE_AMOUNT } from '../lib/walletCore'
import { useLiveSession, type LiveFormat, type ResumableSession } from '../store/liveSessionStore'
import { resumeGame } from '../lib/gameNav'
import OnboardingPassport from '../components/OnboardingPassport'
import ProBadge from '../components/ProBadge'


function KingCard({ rotation, glow }: { rotation: number; glow: string }) {
  return (
    <svg width="160" height="220" viewBox="0 0 160 220" style={{ transform: `rotate(${rotation}deg)`, filter: `drop-shadow(0 12px 40px ${glow}) drop-shadow(0 0 20px ${glow})` }}>
      <defs>
        <linearGradient id="kg1" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#162338" />
          <stop offset="100%" stopColor="#0a1520" />
        </linearGradient>
        <linearGradient id="kgold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f0d060" />
          <stop offset="100%" stopColor="#c9a227" />
        </linearGradient>
      </defs>
      {/* Card body */}
      <rect x="3" y="3" width="154" height="214" rx="12" fill="url(#kg1)" />
      {/* Gold border with glow */}
      <rect x="3" y="3" width="154" height="214" rx="12" fill="none" stroke="url(#kgold)" strokeWidth="2.5" />
      {/* Inner decorative border */}
      <rect x="10" y="10" width="140" height="200" rx="9" fill="none" stroke="rgba(201,162,39,0.25)" strokeWidth="1" />
      {/* Corner ornaments TL */}
      <text x="14" y="34" fill="url(#kgold)" fontSize="24" fontWeight="bold" fontFamily="Georgia,serif">K</text>
      <text x="16" y="52" fill="url(#kgold)" fontSize="18" fontFamily="Georgia,serif">♠</text>
      {/* Corner ornaments BR (rotated) */}
      <text x="146" y="192" textAnchor="middle" fill="url(#kgold)" fontSize="24" fontWeight="bold" fontFamily="Georgia,serif" transform="rotate(180 138 185)">K</text>
      <text x="144" y="210" textAnchor="middle" fill="url(#kgold)" fontSize="18" fontFamily="Georgia,serif" transform="rotate(180 138 202)">♠</text>
      {/* Decorative crown */}
      <g transform="translate(80,88)">
        <polygon points="-28,-20 -20,8 -28,8 28,8 20,8 28,-20 14,-8 0,-22 -14,-8" fill="none" stroke="url(#kgold)" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="-28" cy="-20" r="3" fill="url(#kgold)" />
        <circle cx="0" cy="-22" r="3" fill="url(#kgold)" />
        <circle cx="28" cy="-20" r="3" fill="url(#kgold)" />
        <rect x="-20" y="8" width="40" height="6" rx="2" fill="url(#kgold)" opacity="0.6" />
      </g>
      {/* Center spade */}
      <text x="80" y="148" textAnchor="middle" fill="url(#kgold)" fontSize="52" fontFamily="Georgia,serif">♠</text>
      {/* Decorative lines */}
      <line x1="25" y1="65" x2="135" y2="65" stroke="rgba(201,162,39,0.15)" strokeWidth="0.5" />
      <line x1="25" y1="160" x2="135" y2="160" stroke="rgba(201,162,39,0.15)" strokeWidth="0.5" />
      {/* Shine overlay */}
      <rect x="10" y="10" width="140" height="90" rx="9" fill="white" opacity="0.03" />
    </svg>
  )
}

function AceCard({ rotation, glow }: { rotation: number; glow: string }) {
  return (
    <svg width="160" height="220" viewBox="0 0 160 220" style={{ transform: `rotate(${rotation}deg)`, filter: `drop-shadow(0 12px 40px ${glow}) drop-shadow(0 0 20px ${glow})` }}>
      <defs>
        <linearGradient id="ag1" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0e2035" />
          <stop offset="100%" stopColor="#091525" />
        </linearGradient>
        <linearGradient id="ateal" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#66eeff" />
          <stop offset="100%" stopColor="#00d4ff" />
        </linearGradient>
      </defs>
      <rect x="3" y="3" width="154" height="214" rx="12" fill="url(#ag1)" />
      <rect x="3" y="3" width="154" height="214" rx="12" fill="none" stroke="url(#ateal)" strokeWidth="2.5" />
      <rect x="10" y="10" width="140" height="200" rx="9" fill="none" stroke="rgba(0,212,255,0.25)" strokeWidth="1" />
      {/* TL */}
      <text x="14" y="34" fill="url(#ateal)" fontSize="24" fontWeight="bold" fontFamily="Georgia,serif">A</text>
      <text x="16" y="52" fill="url(#ateal)" fontSize="18" fontFamily="Georgia,serif">♠</text>
      {/* BR */}
      <text x="146" y="192" textAnchor="middle" fill="url(#ateal)" fontSize="24" fontWeight="bold" fontFamily="Georgia,serif" transform="rotate(180 138 185)">A</text>
      <text x="144" y="210" textAnchor="middle" fill="url(#ateal)" fontSize="18" fontFamily="Georgia,serif" transform="rotate(180 138 202)">♠</text>
      {/* Giant center spade */}
      <text x="80" y="145" textAnchor="middle" fill="url(#ateal)" fontSize="90" fontFamily="Georgia,serif">♠</text>
      {/* Decorative lines */}
      <line x1="25" y1="65" x2="135" y2="65" stroke="rgba(0,212,255,0.12)" strokeWidth="0.5" />
      <line x1="25" y1="168" x2="135" y2="168" stroke="rgba(0,212,255,0.12)" strokeWidth="0.5" />
      <rect x="10" y="10" width="140" height="90" rx="9" fill="white" opacity="0.03" />
    </svg>
  )
}

function ChipStack() {
  const cfgs = {
    teal:  { grad: 'url(#csTeal)',  sideBot: '#003a4a', sideMid: '#006688', inner: '#00688a', dark: '#003344', text: '#00d4ff' },
    gold:  { grad: 'url(#csGold)',  sideBot: '#4a3204', sideMid: '#8B6810', inner: '#8B6810', dark: '#1a2840', text: '#e8c840' },
    red:   { grad: 'url(#csRed)',   sideBot: '#4a0808', sideMid: '#8a1010', inner: '#8a1a1a', dark: '#180808', text: '#ff5555' },
    green: { grad: 'url(#csGrn)',   sideBot: '#084208', sideMid: '#1a6010', inner: '#1a7020', dark: '#071507', text: '#44ee44' },
  } as const

  const rx = 40, ry = 10, sideH = 9, spacing = 13, baseY = 128

  const piles: { cx: number; chips: (keyof typeof cfgs)[]; glowColor: string }[] = [
    { cx: 62,  chips: ['red', 'red', 'gold'],              glowColor: '#dd2222' },
    { cx: 155, chips: ['teal', 'teal', 'green', 'gold', 'gold'], glowColor: '#00c8ee' },
    { cx: 248, chips: ['green', 'red', 'teal', 'gold'],    glowColor: '#22cc44' },
  ]

  return (
    <svg width="310" height="158" viewBox="0 0 310 158">
      <defs>
        <radialGradient id="csGold" cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#f5e070" /><stop offset="55%" stopColor="#c9a227" /><stop offset="100%" stopColor="#7a5508" />
        </radialGradient>
        <radialGradient id="csTeal" cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#88f4ff" /><stop offset="55%" stopColor="#00c8ee" /><stop offset="100%" stopColor="#005577" />
        </radialGradient>
        <radialGradient id="csRed" cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#ff9999" /><stop offset="55%" stopColor="#dd2222" /><stop offset="100%" stopColor="#660808" />
        </radialGradient>
        <radialGradient id="csGrn" cx="40%" cy="35%" r="65%">
          <stop offset="0%" stopColor="#99ffaa" /><stop offset="55%" stopColor="#22cc44" /><stop offset="100%" stopColor="#086620" />
        </radialGradient>
        <filter id="csGlow" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="7"/>
        </filter>
        <filter id="csGlowTop" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>

      {/* Per-pile ground glow */}
      {piles.map((p) => (
        <ellipse key={p.cx} cx={p.cx} cy={baseY + sideH + 12} rx={rx + 18} ry={11} fill={p.glowColor} opacity="0.4" filter="url(#csGlow)" />
      ))}

      {/* Chips — bottom to top per pile */}
      {piles.map((pile) =>
        pile.chips.map((color, i) => {
          const faceY = baseY - i * spacing
          const c = cfgs[color]
          const isTop = i === pile.chips.length - 1
          return (
            <g key={`${pile.cx}-${i}`}>
              <ellipse cx={pile.cx} cy={faceY + sideH} rx={rx} ry={ry} fill={c.sideBot} />
              <ellipse cx={pile.cx} cy={faceY} rx={rx} ry={ry} fill={c.sideMid} />
              {Array.from({length: 8}).map((_, ni) => {
                const a = ni * 45 * Math.PI / 180
                return (
                  <rect key={ni}
                    x={pile.cx + 36 * Math.cos(a) - 3.5} y={faceY + 9 * Math.sin(a) - 2.5}
                    width="7" height="5" rx="1.5" fill={c.sideBot} opacity="0.95"
                    transform={`rotate(${ni * 45} ${pile.cx + 36 * Math.cos(a)} ${faceY + 9 * Math.sin(a)})`}
                  />
                )
              })}
              <ellipse cx={pile.cx} cy={faceY} rx={rx} ry={ry + 0.5}
                fill={c.grad} filter={isTop ? 'url(#csGlowTop)' : undefined} />
              <ellipse cx={pile.cx} cy={faceY} rx={rx * 0.76} ry={ry * 0.76} fill={c.inner} />
              <ellipse cx={pile.cx} cy={faceY} rx={rx * 0.70} ry={ry * 0.70} fill={c.grad} opacity={0.75} />
              <ellipse cx={pile.cx} cy={faceY} rx={rx * 0.42} ry={ry * 0.42} fill={c.dark} />
              <text x={pile.cx} y={faceY + ry * 0.32} textAnchor="middle" fill={c.text} fontSize="9" fontFamily="serif">♠</text>
              <ellipse cx={pile.cx - 14} cy={faceY - ry * 0.45} rx="8" ry="3"
                fill="white" opacity={0.18} transform={`rotate(-22 ${pile.cx - 14} ${faceY - ry * 0.45})`} />
            </g>
          )
        })
      )}
    </svg>
  )
}

// The hero composition (2 cards + chips) is drawn at a fixed 400×300. Scale it down to
// whatever box the hero gets so a narrow phone or a short window never crops it.
const HERO_W = 400, HERO_H = 300
function useFitScale(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect
      setScale(Math.min(1, (width - 16) / HERO_W, (height - 8) / HERO_H))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, scale]
}

// ── Feature shortcut card (navigates to a trainer) ──────────────────────
// Resting: a faint accent-tinted gradient + a lit top edge give it depth. Hover/focus:
// lifts, the border lights up in the accent and a soft accent shadow pools underneath.
function fmtAgo(ts: number, t: (k: string, o?: Record<string, unknown>) => string): string {
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60_000))
  if (m < 1) return t('resume.justNow')
  if (m < 60) return t('resume.minsAgo', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('resume.hoursAgo', { n: h })
  return t('resume.daysAgo', { n: Math.floor(h / 24) })
}

function ResumeLobbyBanner(): JSX.Element | null {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const cash = useLiveSession(s => s.cash)
  const tournament = useLiveSession(s => s.tournament)
  const clearResumable = useLiveSession(s => s.clearResumable)

  const items: { fmt: LiveFormat; session: ResumableSession; accent: string; badge: string }[] = []
  if (cash) items.push({ fmt: 'cash', session: cash, accent: '#16c79a', badge: t('lobby.scCash') })
  if (tournament) items.push({ fmt: 'tournament', session: tournament, accent: '#f0d060', badge: t('lobby.scTournament') })
  if (!items.length) return null

  return (
    <div className="flex-shrink-0 space-y-2">
      <p className="text-[11px] uppercase tracking-[0.2em] font-bold px-1 flex items-center gap-1.5" style={{ color: '#f0d060' }}>
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
        {t('resume.lobbyHeading')}
      </p>
      <div className={`grid gap-2.5 ${items.length > 1 ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>
        {items.map(({ fmt, session, accent, badge }) => (
          <div key={fmt}
            className="relative flex flex-wrap sm:flex-nowrap items-center gap-3 rounded-2xl border px-4 py-3 overflow-hidden"
            style={{
              background: `linear-gradient(120deg, ${accent}16 0%, rgba(12,18,32,0.92) 55%, rgba(8,12,22,0.96) 100%)`,
              borderColor: `${accent}48`,
              boxShadow: `0 12px 32px -18px ${accent}80`,
            }}>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full border"
                  style={{ color: accent, borderColor: `${accent}50`, background: `${accent}14` }}>
                  {badge}
                </span>
                <span className="text-[11px] text-white/40">{fmtAgo(session.savedAt, t)}</span>
              </div>
              <p className="text-[13.5px] font-bold text-white mt-1 truncate">{session.label}</p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                onClick={() => navigate('/game', { state: resumeGame(fmt) })}
                className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-[12px] font-black uppercase tracking-wider transition-all hover:brightness-110 active:scale-[0.98]"
                style={{ background: fmt === 'cash' ? 'linear-gradient(135deg,#16c79a,#0e8f6e)' : 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#07120e', boxShadow: `0 0 20px -8px ${accent}` }}>
                <Play size={14} fill="currentColor" /> {t('resume.lobbyCta')}
              </button>
              <button
                onClick={() => clearResumable(fmt)}
                title={t('resume.discardTitle')}
                aria-label={t('resume.discardTitle')}
                className="p-2 rounded-lg text-white/35 hover:text-red-300 hover:bg-red-500/10 transition-colors">
                <X size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function ShortcutCard({ icon, title, desc, accent, pro = false, onClick }: { icon: React.ReactNode; title: string; desc: string; accent: string; pro?: boolean; onClick: () => void }) {
  return (
    <motion.button onClick={onClick}
      whileHover={{ y: -4 }} whileTap={{ scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 400, damping: 22 }}
      className="group relative min-h-[44px] text-left rounded-2xl border border-white/10 p-3.5 overflow-hidden outline-none transition-[border-color,box-shadow] duration-300 shadow-[0_6px_18px_-12px_rgba(0,0,0,0.9)] hover:border-[color:var(--accent-line)] hover:shadow-[0_14px_30px_-14px_var(--accent-glow),0_0_0_1px_var(--accent-line)] focus-visible:border-[color:var(--accent-line)] focus-visible:shadow-[0_0_0_2px_var(--accent-line)]"
      style={{
        ['--accent' as string]: accent,
        ['--accent-line' as string]: accent + '80',
        ['--accent-glow' as string]: accent + '66',
        background: `linear-gradient(160deg, ${accent}0f 0%, rgba(255,255,255,0.02) 45%, rgba(255,255,255,0.01) 100%)`
      }}>
      {/* lit top edge */}
      <span className="pointer-events-none absolute inset-x-4 top-0 h-px opacity-60 group-hover:opacity-100 transition-opacity"
        style={{ background: `linear-gradient(90deg, transparent, ${accent}99, transparent)` }} />
      {/* accent glow on hover */}
      <span className="pointer-events-none absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
        style={{ background: `radial-gradient(120% 80% at 0% 0%, ${accent}26, transparent 60%)` }} />
      <div className="relative flex items-center gap-2.5 mb-1.5">
        <span className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 group-hover:scale-110 transition-transform"
          style={{ background: accent + '2e', color: accent, boxShadow: `inset 0 0 0 1px ${accent}59, 0 0 14px -6px ${accent}` }}>{icon}</span>
        <span className="min-w-0 text-[12.5px] font-bold text-white/90 group-hover:text-white transition-colors leading-tight">{title}</span>
        {pro && <ProBadge className="flex-shrink-0" />}
        <ArrowRight size={14} className="ml-auto flex-shrink-0 text-white/30 group-hover:text-[color:var(--accent)] group-hover:translate-x-0.5 transition-all" />
      </div>
      <p className="relative text-[11px] text-white/50 leading-snug">{desc}</p>
    </motion.button>
  )
}

// ── Real stat tile ──────────────────────────────────────────────────────
function StatTile({ icon, label, value, accent = '#ffffff' }: { icon: React.ReactNode; label: string; value: string; accent?: string }) {
  return (
    <div className="bg-white/[0.03] rounded-lg p-2.5 flex flex-col gap-1">
      <span className="text-white/45">{icon}</span>
      <span className="text-[10.5px] font-semibold text-white/60 uppercase tracking-wide leading-tight">{label}</span>
      <span className="text-sm font-black font-mono" style={{ color: accent }}>{value}</span>
    </div>
  )
}

export default function LobbyPage(): JSX.Element {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const { reduceFx } = useDevice()
  const isPro = useIsPro()
  const [heroRef, heroScale] = useFitScale()
  const history = useHistory()
  const stats = useMemo(() => computePlayerStats(4), [history.version])

  // Unified play-money bankroll (per account, mirrored to Supabase `wallets`).
  const [owner] = useState(currentUid)
  const wallet = useWallet()
  const [bonusToast, setBonusToast] = useState<number | null>(null)
  const [refCopied, setRefCopied] = useState(false)
  useEffect(() => { void useWallet.getState().pullFromCloud() }, [])
  const bonusInfo = nextDailyBonusInfo(wallet)
  const canRescue = canClaimRescue(wallet)
  const salonInfo = nextSalonOf(wallet.balance)
  const refUrl = owner ? `https://pokerbrio.com/?ref=${owner.slice(0, 8)}` : 'https://pokerbrio.com'
  const salonLabel = (id: string) =>
    id === 'bronze' ? t('wallet.salonBronze')
      : id === 'argent' ? t('wallet.salonArgent')
        : id === 'or' ? t('wallet.salonOr')
          : t('wallet.salonMacao')
  const handleClaimBonus = () => {
    const got = wallet.claimBonus()
    if (got > 0) {
      setBonusToast(got)
      setTimeout(() => setBonusToast(null), 3200)
    }
  }
  const handleRescue = () => {
    const got = wallet.claimRescueChips()
    if (got > 0) {
      setBonusToast(got)
      setTimeout(() => setBonusToast(null), 3200)
    }
  }
  const handleCopyRef = async () => {
    try {
      await navigator.clipboard.writeText(refUrl)
      setRefCopied(true)
      setTimeout(() => setRefCopied(false), 2200)
    } catch { /* ignore */ }
  }

  // Lively community signals
  const topPlayers = useMemo(() => getRoster().slice(0, 3), [])

  return (
    <div className="flex flex-col h-full bg-poker-darker overflow-hidden">

      {/* ── CONTENT ── (stacks vertically + scrolls on phone, side-by-side on md+) */}
      <div className="flex-1 flex flex-col md:flex-row overflow-y-auto overflow-x-hidden md:overflow-hidden">

        {/* ── CENTER ── */}
        <div className="flex-none md:flex-1 flex flex-col p-4 gap-4 min-w-0 md:overflow-hidden">

          {/* Hero */}
          <div ref={heroRef} className="flex-1 relative rounded-2xl overflow-hidden min-h-[260px] md:min-h-0" style={{ background: 'radial-gradient(ellipse at 50% 35%, #0d2a4a 0%, #071020 50%, #04080e 100%)' }}>
            {/* ── ENHANCED BACKGROUND ── */}
            <svg className="absolute inset-0 w-full h-full" viewBox="0 0 600 350" preserveAspectRatio="xMidYMid slice">
              <defs>
                <filter id="lGlow" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="2.5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
                </filter>
                <filter id="nGlow" x="-120%" y="-120%" width="340%" height="340%">
                  <feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
                </filter>
                <radialGradient id="bgCenter" cx="50%" cy="52%" r="55%">
                  <stop offset="0%" stopColor="#0e3a6a" stopOpacity="0.85"/>
                  <stop offset="55%" stopColor="#071828" stopOpacity="0.35"/>
                  <stop offset="100%" stopColor="transparent" stopOpacity="0"/>
                </radialGradient>
              </defs>

              {/* Central atmosphere */}
              <ellipse cx="300" cy="182" rx="230" ry="155" fill="url(#bgCenter)"/>

              {/* ── LEFT TEAL ARCS (émanent de la carte gauche) ── */}
              <path id="lp1" d="M 238,125 C 185,85 118,50 32,16" stroke="#00d4ff" strokeWidth="1.4" fill="none" strokeDasharray="5 9" opacity="0.55" filter="url(#lGlow)"/>
              <circle r="3" fill="#66eeff" filter="url(#nGlow)"><animateMotion dur="3.2s" repeatCount="indefinite" href="#lp1"/></circle>

              <path id="lp2" d="M 225,160 L 148,160 L 148,112 L 72,92 L 14,82" stroke="#00d4ff" strokeWidth="1.1" fill="none" strokeDasharray="4 8" opacity="0.5" filter="url(#lGlow)"/>
              <circle cx="148" cy="112" r="4.5" fill="#00d4ff" opacity="0.85" filter="url(#nGlow)"/>
              <circle cx="148" cy="160" r="2.5" fill="#00d4ff" opacity="0.6"/>
              <circle r="2.5" fill="#88f4ff" filter="url(#nGlow)"><animateMotion dur="4s" repeatCount="indefinite" begin="0.9s" href="#lp2"/></circle>

              <path id="lp3" d="M 232,192 C 170,222 105,260 24,292" stroke="#00d4ff" strokeWidth="1.1" fill="none" strokeDasharray="5 10" opacity="0.42" filter="url(#lGlow)"/>
              <circle r="2.5" fill="#00d4ff" filter="url(#nGlow)"><animateMotion dur="4.8s" repeatCount="indefinite" begin="1.6s" href="#lp3"/></circle>

              <path id="lp4" d="M 220,205 L 145,205 L 145,252 L 58,272 L 6,266" stroke="#00d4ff" strokeWidth="0.8" fill="none" strokeDasharray="3 9" opacity="0.32"/>
              <circle cx="145" cy="252" r="3.5" fill="#00d4ff" opacity="0.75" filter="url(#nGlow)"/>
              <rect x="55" y="269" width="6" height="6" rx="1.5" fill="#00d4ff" opacity="0.65" filter="url(#nGlow)"/>

              {/* Labels left */}
              <text x="74" y="87" fill="#00d4ff" fontSize="7" opacity="0.5" fontFamily="monospace">EVx:+0.74</text>
              <text x="150" y="108" fill="#00d4ff" fontSize="7" opacity="0.55" fontFamily="monospace">+EV</text>
              <text x="28" y="108" fill="#00d4ff" fontSize="7" opacity="0.35" fontFamily="monospace">POT</text>

              {/* Suits left */}
              <text x="14" y="52" fill="#00d4ff" fontSize="28" opacity="0.55" fontFamily="serif" filter="url(#lGlow)">♥</text>
              <text x="5"  y="278" fill="#00d4ff" fontSize="22" opacity="0.38" fontFamily="serif">♣</text>
              <text x="22" y="310" fill="#00d4ff" fontSize="16" opacity="0.25" fontFamily="serif">♦</text>

              {/* ── RIGHT GOLD ARCS (émanent de la carte droite) ── */}
              <path id="rp1" d="M 362,125 C 415,85 482,50 568,16" stroke="#c9a227" strokeWidth="1.4" fill="none" strokeDasharray="5 9" opacity="0.5" filter="url(#lGlow)"/>
              <circle r="3" fill="#f0d060" filter="url(#nGlow)"><animateMotion dur="3.2s" repeatCount="indefinite" begin="0.5s" href="#rp1"/></circle>

              <path id="rp2" d="M 375,160 L 452,160 L 452,112 L 528,92 L 586,82" stroke="#c9a227" strokeWidth="1.1" fill="none" strokeDasharray="4 8" opacity="0.45" filter="url(#lGlow)"/>
              <circle cx="452" cy="112" r="4.5" fill="#c9a227" opacity="0.85" filter="url(#nGlow)"/>
              <circle cx="452" cy="160" r="2.5" fill="#c9a227" opacity="0.6"/>
              <circle r="2.5" fill="#f0d060" filter="url(#nGlow)"><animateMotion dur="4s" repeatCount="indefinite" begin="1.4s" href="#rp2"/></circle>

              <path id="rp3" d="M 368,192 C 430,222 495,260 576,292" stroke="#c9a227" strokeWidth="1.1" fill="none" strokeDasharray="5 10" opacity="0.38" filter="url(#lGlow)"/>
              <circle r="2.5" fill="#c9a227" filter="url(#nGlow)"><animateMotion dur="4.8s" repeatCount="indefinite" begin="2.2s" href="#rp3"/></circle>

              <path id="rp4" d="M 380,205 L 455,205 L 455,252 L 542,272 L 594,266" stroke="#c9a227" strokeWidth="0.8" fill="none" strokeDasharray="3 9" opacity="0.28"/>
              <circle cx="455" cy="252" r="3.5" fill="#c9a227" opacity="0.75" filter="url(#nGlow)"/>
              <rect x="539" y="269" width="6" height="6" rx="1.5" fill="#c9a227" opacity="0.65" filter="url(#nGlow)"/>

              {/* Labels right */}
              <text x="496" y="87" fill="#c9a227" fontSize="7" opacity="0.45" fontFamily="monospace">KA:88%</text>
              <text x="454" y="108" fill="#c9a227" fontSize="7" opacity="0.5" fontFamily="monospace">RAISE</text>
              <text x="540" y="108" fill="#c9a227" fontSize="7" opacity="0.32" fontFamily="monospace">3BET</text>

              {/* Suits right */}
              <text x="558" y="52" fill="#c9a227" fontSize="28" opacity="0.5" fontFamily="serif" filter="url(#lGlow)">♠</text>
              <text x="568" y="278" fill="#c9a227" fontSize="22" opacity="0.35" fontFamily="serif">♦</text>
              <text x="558" y="310" fill="#c9a227" fontSize="16" opacity="0.22" fontFamily="serif">♣</text>

              {/* ── CENTER PULSE ── */}
              <circle cx="300" cy="175" r="7" fill="none" stroke="#00d4ff" strokeWidth="0.8" opacity="0.35">
                <animate attributeName="r" values="6;12;6" dur="3s" repeatCount="indefinite"/>
                <animate attributeName="opacity" values="0.35;0.08;0.35" dur="3s" repeatCount="indefinite"/>
              </circle>
              <circle cx="300" cy="175" r="3" fill="#00d4ff" opacity="0.5" filter="url(#nGlow)">
                <animate attributeName="opacity" values="0.3;0.9;0.3" dur="2s" repeatCount="indefinite"/>
              </circle>

              {/* Ambient dashed rings */}
              <circle cx="300" cy="175" r="100" fill="none" stroke="#00d4ff" strokeWidth="0.3" strokeDasharray="2 16" opacity="0.15"/>
              <circle cx="300" cy="175" r="190" fill="none" stroke="#00d4ff" strokeWidth="0.2" strokeDasharray="1 20" opacity="0.08"/>
            </svg>
            {/* Top glow */}
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full h-40 opacity-40" style={{ background: 'radial-gradient(ellipse at 50% 0%, #1a5080 0%, transparent 70%)' }} />

            {/* Cards + chips composition */}
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="relative flex-shrink-0" style={{ width: HERO_W, height: HERO_H, transform: `scale(${heroScale})` }}>
                {/* A card — behind, tilted left */}
                <motion.div className="absolute" style={{ left: 55, top: 15, zIndex: 1 }}
                  animate={reduceFx ? { y: 0 } : { y: [-8, 8, -8] }}
                  transition={reduceFx ? { duration: 0 } : { duration: 7, repeat: Infinity, ease: 'easeInOut' }}>
                  <AceCard rotation={-14} glow="rgba(0,212,255,0.6)" />
                </motion.div>
                {/* K card — in front, tilted right */}
                <motion.div className="absolute" style={{ right: 55, top: 15, zIndex: 2 }}
                  animate={reduceFx ? { y: 0 } : { y: [8, -8, 8] }}
                  transition={reduceFx ? { duration: 0 } : { duration: 7, repeat: Infinity, ease: 'easeInOut', delay: 0.6 }}>
                  <KingCard rotation={13} glow="rgba(201,162,39,0.6)" />
                </motion.div>
                {/* 3 chip piles — spread across cards (centred with framer's `x`: a CSS transform would be overwritten by the `y` animation) */}
                <motion.div className="absolute" style={{ bottom: 4, left: '50%', x: '-50%', zIndex: 3 }}
                  animate={reduceFx ? { y: 0 } : { y: [-5, 5, -5] }}
                  transition={reduceFx ? { duration: 0 } : { duration: 5, repeat: Infinity, ease: 'easeInOut', delay: 0.3 }}>
                  <ChipStack />
                </motion.div>
              </div>
            </div>
          </div>

          {/* Active saved sessions — one-click resume directly from the lobby */}
          <ResumeLobbyBanner />

          {/* Progressive 5-step onboarding passport */}
          <OnboardingPassport />

          {/* Quick-launch shortcuts to the trainers */}
          <div className="flex-shrink-0">
            <p className="text-[11px] text-white/55 uppercase tracking-[0.2em] font-bold mb-2 px-1">{t('lobby.launchTraining')}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <ShortcutCard icon={<Target size={17} />} title={t('lobby.scHandTrainer')} accent="#00d4ff"
                desc={t('lobby.scHandTrainerD')} onClick={() => navigate('/handtrainer')} />
              <ShortcutCard icon={<GraduationCap size={17} />} title={t('lobby.scCash')} accent="#22c55e"
                desc={t('lobby.scCashD')} onClick={() => navigate('/training')} />
              <ShortcutCard icon={<Medal size={17} />} title={t('lobby.scTournament')} accent="#c9a227"
                desc={t('lobby.scTournamentD')} onClick={() => navigate('/tournament')} />
              <ShortcutCard icon={<FlaskConical size={17} />} title={t('lobby.scSim')} accent="#a855f7" pro={!isPro}
                desc={t('lobby.scSimD')} onClick={() => navigate('/simulation')} />
              <ShortcutCard icon={<SlidersHorizontal size={17} />} title={t('lobby.scScenario')} accent="#e0457b" pro={!isPro}
                desc={t('lobby.scScenarioD')} onClick={() => navigate('/setup')} />
              <ShortcutCard icon={<History size={17} />} title={t('lobby.scHistory')} accent="#9aa4b2"
                desc={t('lobby.scHistoryD')} onClick={() => navigate('/history')} />
            </div>
          </div>
        </div>

        {/* ── RIGHT PANEL ── (full-width below the hero on phone, side rail on md+) */}
        <aside className="w-full md:w-64 flex-shrink-0 border-t md:border-t-0 md:border-l border-poker-border flex flex-col gap-3 p-3 md:overflow-y-auto" style={{ background: 'rgba(6,11,20,0.6)' }}>

          {/* Unified Bankroll / Daily Bonus / Salon Progress / Anti-broke Rescue */}
          <div className="glass-card p-4">
            <div className="flex items-center gap-2 mb-3">
              <div className="w-5 h-5 rounded bg-poker-gold/20 flex items-center justify-center">
                <Wallet size={11} className="text-poker-gold" />
              </div>
              <p className="text-[11px] font-bold text-white/80 uppercase tracking-wider">{t('lobby.balance')}</p>
              <span className="ml-auto text-[9px] px-1.5 py-0.5 rounded bg-poker-teal/15 text-poker-teal font-bold uppercase tracking-wide">{t('lobby.fictive')}</span>
            </div>

            <div className="mb-3">
              <div className="flex items-baseline gap-2">
                <p className="text-2xl font-bold text-poker-gold font-mono leading-none">{wallet.balance.toLocaleString()}</p>
                {bonusToast !== null && (
                  <span className="text-[11px] font-black text-emerald-400 animate-bounce">+{bonusToast.toLocaleString()}</span>
                )}
              </div>
              <div className="flex items-center justify-between mt-1.5">
                <p className="text-[10.5px] font-semibold text-white/55 uppercase tracking-wide">{t('lobby.balanceUnit')}</p>
                {wallet.lifetimeProfit !== 0 && (
                  <span className={`text-[10px] font-mono font-bold ${wallet.lifetimeProfit > 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {wallet.lifetimeProfit > 0 ? '+' : ''}{wallet.lifetimeProfit.toLocaleString()}
                  </span>
                )}
              </div>
            </div>

            {/* Salon progress bar */}
            <div className="mb-3 rounded-xl border border-white/10 bg-black/25 p-2.5">
              <div className="flex items-center justify-between text-[10px] mb-1.5">
                <span className="font-bold uppercase tracking-wider" style={{ color: salonInfo.current.accent }}>
                  {salonLabel(salonInfo.current.id)}
                </span>
                {salonInfo.next ? (
                  <span className="text-white/45 flex items-center gap-1">
                    <Lock size={9} /> {salonLabel(salonInfo.next.id)}
                  </span>
                ) : (
                  <span className="text-poker-gold font-bold">MAX</span>
                )}
              </div>
              <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div className="h-full rounded-full transition-all duration-500" style={{ width: `${salonInfo.pct}%`, background: salonInfo.next ? salonInfo.next.accent : salonInfo.current.accent }} />
              </div>
              {salonInfo.next && (
                <p className="text-[9.5px] text-white/45 mt-1 font-mono">
                  {t('wallet.nextSalonHint', { missing: salonInfo.missing.toLocaleString(), salon: salonLabel(salonInfo.next.id) })}
                </p>
              )}
            </div>

            {/* 7-day Daily Bonus */}
            {bonusInfo.canClaim ? (
              <button
                onClick={handleClaimBonus}
                className="w-full mb-2 flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-xl text-[11px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-[0.98]"
                style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#0a0a0a', boxShadow: '0 0 18px -6px rgba(201,162,39,0.75)' }}>
                <Gift size={14} /> {t('wallet.claimBonus', { amt: bonusInfo.amount.toLocaleString(), day: bonusInfo.dayNum })}
              </button>
            ) : (
              <div className="w-full mb-2 flex items-center justify-between px-2.5 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-[10px] font-bold text-emerald-300">
                <span className="flex items-center gap-1"><Flame size={12} className="text-amber-400" /> {t('wallet.streakLabel', { day: bonusInfo.dayNum })}</span>
                <span className="text-emerald-300/80">{t('wallet.claimedToday')}</span>
              </div>
            )}

            {/* Anti-broke rescue (only when < 500 chips, once/day) */}
            {canRescue && (
              <button
                onClick={handleRescue}
                className="w-full mb-2 flex items-center justify-center gap-1.5 min-h-[38px] px-3 py-1.5 rounded-xl border border-sky-400/45 bg-sky-500/15 text-sky-200 text-[10.5px] font-bold hover:bg-sky-500/25 transition-colors">
                <LifeBuoy size={13} /> {t('wallet.rescueCta', { amt: RESCUE_AMOUNT.toLocaleString() })}
              </button>
            )}

            <p className="text-[9px] text-white/35 leading-snug text-center">{t('wallet.legalNote')}</p>
          </div>

          {/* Referral card */}
          {owner && (
            <div className="glass-card p-3.5">
              <div className="flex items-center gap-2 mb-1.5">
                <Share2 size={12} className="text-poker-teal" />
                <p className="text-[10.5px] font-bold text-white/80 uppercase tracking-wider">{t('wallet.refTitle')}</p>
              </div>
              <p className="text-[10px] text-white/50 leading-snug mb-2">
                {t('wallet.refDesc', { amt: REFERRAL_BONUS.toLocaleString() })}
              </p>
              <button
                onClick={() => void handleCopyRef()}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg border border-poker-teal/35 bg-poker-teal/10 text-poker-teal text-[10.5px] font-bold hover:bg-poker-teal/20 transition-colors">
                {refCopied ? <><Check size={12} /> {t('wallet.refCopied')}</> : <><Share2 size={12} /> {t('wallet.refCopy')}</>}
              </button>
            </div>
          )}

          {/* Top classement — social proof + CTA */}
          <button onClick={() => navigate('/leaderboard')} className="glass-card p-4 text-left hover:bg-white/[0.04] transition-colors group">
            <div className="flex items-center gap-2 mb-3">
              <Trophy size={13} className="text-[#c9a227]" />
              <p className="text-[11px] font-bold text-white/80 uppercase tracking-wider">{t('nav.leaderboard')}</p>
              <ArrowRight size={13} className="ml-auto text-white/20 group-hover:text-white/60 group-hover:translate-x-0.5 transition-all" />
            </div>
            <div className="space-y-1.5">
              {topPlayers.map((p, i) => (
                <div key={p.id} className="flex items-center gap-2">
                  <span className="font-mono font-black text-[11px] w-4" style={{ color: i === 0 ? '#f0d060' : i === 1 ? '#c0c8d4' : '#cd8a54' }}>{i + 1}</span>
                  <span className="text-[11px] text-white/75 truncate flex-1">{p.flag} {p.name}</span>
                  <span className="text-[10.5px] font-mono font-bold" style={{ color: p.tierColor }}>{p.rating}</span>
                </div>
              ))}
            </div>
          </button>

          {/* Tes stats — real, derived from history */}
          <div className="glass-card p-4">
            <div className="flex items-center gap-2 mb-3">
              <p className="text-[11px] font-bold text-white/80 uppercase tracking-wider">{t('lobby.yourStats')}</p>
              <button onClick={() => navigate('/profile')} className="ml-auto -my-2 md:my-0 min-h-[44px] md:min-h-0 text-[10px] text-poker-teal hover:text-poker-gold transition-colors uppercase tracking-wide font-bold">{t('lobby.profileLink')} →</button>
            </div>
            {stats.hasData ? (
              <div className="grid grid-cols-2 gap-2">
                <StatTile icon={<Spade size={13} />} label={t('lobby.statSessions')} value={String(stats.totalSessions)} />
                <StatTile icon={<TrendingUp size={13} />} label={t('lobby.statHands')} value={String(stats.totalHands)} />
                <StatTile icon={<Crown size={13} />} label={t('lobby.statItm')} value={stats.tourPlayed ? `${stats.tourItmPct}%` : '—'} accent="#c9a227" />
                <StatTile icon={<Trophy size={13} />} label={t('lobby.statNetCash')} value={`${stats.cashNetBB > 0 ? '+' : ''}${stats.cashNetBB} BB`} accent={stats.cashNetBB >= 0 ? '#4ade80' : '#f87171'} />
              </div>
            ) : history.state !== 'loading' && (
              <p className="text-[11px] text-white/50 leading-relaxed text-center py-2">
                {t('lobby.noStats')}
              </p>
            )}
          </div>

          {/* Dernières sessions — real recent history */}
          <div className="glass-card p-4">
            <div className="flex items-center gap-2 mb-3">
              <p className="text-[11px] font-bold text-white/80 uppercase tracking-wider">{t('lobby.recentSessions')}</p>
              {stats.recent.length > 0 && (
                <button onClick={() => navigate('/history')} className="ml-auto -my-2 md:my-0 min-h-[44px] md:min-h-0 text-[10px] text-poker-teal hover:text-poker-gold transition-colors uppercase tracking-wide font-bold">{t('lobby.seeAll')} →</button>
              )}
            </div>
            {stats.recent.length > 0 ? (
              <div className="space-y-1.5">
                {stats.recent.map(s => (
                  <button key={s.id} onClick={() => navigate('/history')}
                    className="w-full min-h-[44px] flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-white/5 transition-colors text-left group">
                    <span className="w-6 h-6 rounded-md flex items-center justify-center flex-shrink-0"
                      style={{ background: s.kind === 'tournament' ? '#c9a2271f' : '#00d4ff1f', color: s.kind === 'tournament' ? '#c9a227' : '#00d4ff' }}>
                      {s.kind === 'tournament' ? <Medal size={12} /> : <GraduationCap size={12} />}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[11px] font-semibold text-white/80 truncate group-hover:text-white transition-colors">{s.title}</span>
                      <span className="block text-[10.5px] text-white/55 truncate mt-0.5">{s.subtitle}</span>
                    </span>
                    <span className={`text-[11px] font-black font-mono flex-shrink-0 ${s.resultBB > 0 ? 'text-emerald-400' : s.resultBB < 0 ? 'text-red-400' : 'text-white/40'}`}>
                      {s.resultBB > 0 ? '+' : s.resultBB < 0 ? '-' : ''}{s.kind === 'tournament' ? `$${Math.abs(s.resultBB).toLocaleString()}` : `${Math.abs(s.resultBB)}BB`}
                    </span>
                  </button>
                ))}
              </div>
            ) : history.state !== 'loading' && (
              <p className="text-[11px] text-white/50 leading-relaxed text-center py-2">
                {t('lobby.noSessions')}
              </p>
            )}
          </div>

        </aside>
      </div>
    </div>
  )
}
