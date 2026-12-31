import { useState, useRef, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n'
import { motion, AnimatePresence } from 'framer-motion'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Play, Pause, Square, Keyboard, RefreshCw, Eye, FastForward, Target, ChevronRight, Brain, History, Coffee, Siren, Sparkles, Menu, MoreVertical, X, Flame, Gift, Wallet } from 'lucide-react'
import BrandLogo from '../components/BrandLogo'
import { useDevice } from '../lib/useDevice'
import PlayerAvatar, { avatarForSeat } from '../components/PlayerAvatar'
import { PlayingCard, FaceDown, EmptySlot, ChipStack, FlyingStack, DealerButtonToken, TableSVG, Room, preloadCardImages, type RoomVariant } from '../components/tableVisuals'
import RangeAssistant from '../components/RangeAssistant'
import RangeEvolution, { type RangeStep } from '../components/RangeEvolution'
import { handKeyFromCards } from '../lib/preflopRanges'
import { handCatLabel, EXPLOIT_TAG_KEY } from '../lib/postflopAdvisor'
import { accumulateHand, profileOf, type ProfileCounts, type ExploitRead } from '../lib/playerProfiler'
import { bestHandScore, computeSidePots, distributePayouts, resolveAction } from '../lib/pokerEngine'
import { setCurrency, setMoneyLocale, money, curSymbol, bbLabel } from '../lib/money'
import { isElectron } from '../lib/platform'
import { playSound, playDeal, playSiren } from '../lib/sound'
import SoundToggle from '../components/SoundToggle'
import LanguageSwitcher from '../components/LanguageSwitcher'
import {
  initRange, applyAction, rangeView, actionSummary, preflopProbs, preflopStrength, HAND_KEYS, POS_BONUS,
  // madeStrength / hasStrongDraw live in the estimator so the BOTS and the shown RANGES
  // read a hand exactly the same way (they used to be duplicated here and drifted apart).
  madeStrength, hasStrongDraw,
  type RangeWeights, type ActCat,
} from '../lib/rangeEstimator'
import {
  type Speed as TourSpeed, blindStructure,
  placesPaid, payoutTable, prizeForPlace, fieldRemaining, estimateRank,
} from '../lib/tournament'
import { saveSession, deleteSession, type SessionKind } from '../lib/historyStore'
// The hand-history vocabulary, the replay reconstruction, the coach verdict and the
// replay UI now live outside this file (lib/handTypes, lib/handCritique,
// components/HandHistoryModal). GamePage orchestrates the LIVE table, nothing else.
import type { Suit, Phase, Card, HistoryAction, HandHistoryRecord, SessionEval } from '../lib/handTypes'
import { computeStepState, reconstructRanges, evaluateSessionAsync } from '../lib/handCritique'
import { buildSpotContext, liveSnapshot, coachPreflopMap, coachPostflopAdvice, coachPreflopSize, coachPostflopSize } from '../lib/spotContext'
import { POT_POS, betOffset } from '../lib/tableGeometry'
import { isCasinoTableV2, getDealerSpeed, setDealerSpeed, isBurnCardEnabled, setBurnCardEnabled, type DealerSpeed } from '../lib/tableV2Flag'
import { getTableDenominations } from '../lib/chipsV2'
import { getDealTiming, burnCountForBoard, getShoePosPct } from '../lib/dealerQueue'
import { TableSVGV2, RoomV2 } from '../components/tableV2/CasinoTableV2'
import { DealerShoe } from '../components/tableV2/DealerShoe'
import { DealerFigureV2, DealerBustV2, type DealerGesture } from '../components/tableV2/DealerFigureV2'
import { BoardCardV2 } from '../components/tableV2/BoardCardV2'
import { ChipStackV2 } from '../components/tableV2/ChipStackV2'
import { PotClusterV2, type VisualPot } from '../components/tableV2/PotClusterV2'
import { ChipFlightLayerV2 } from '../components/tableV2/ChipFlightLayerV2'
import { HoleCardFlightLayerV2, type HoleCardFlightV2 } from '../components/tableV2/HoleCardFlightLayerV2'
import HandHistoryModal from '../components/HandHistoryModal'
import AllInShowdownOverlay, { type CinePlayer } from '../components/AllInShowdownOverlay'
import { useFxStore } from '../store/fxStore'
import { hudLabel, hudStep, hudHoverStyle, hudVisible, splitBroadwayMarkers, type HudLine, type HudCat, type HudAction, type Street } from '../lib/rangeHud'
import { useIsPro } from '../lib/entitlements'
import { useUpgrade } from '../store/upgradeStore'
import { useWallet } from '../store/walletStore'
import { useGuest, GUEST_MAX_HANDS } from '../store/guestStore'
import { createTableLife } from '../lib/tableLife'
import type { Uid } from '../lib/userStorage'
import { recentPerfs, savePerf } from '../lib/perfStore'
import PerfReportModal from '../components/PerfReportModal'
import { useLiveSession, type ResumableSession, type LiveFormat } from '../store/liveSessionStore'
import { useOnboarding } from '../store/onboardingStore'
import DealerCoachTip from '../components/DealerCoachTip'
import { resumeGame } from '../lib/gameNav'

// ─── Types ──────────────────────────────────────────────────────────────────

interface Seat {
  idx: number; name: string; isHero: boolean; stack: number
  holeCards: [Card | null, Card | null]; cardsFaceUp: boolean
  bet: number; totalBet: number; isFolded: boolean; isAllIn: boolean
  isActive: boolean; lastAction: string | null; level: number
  // Raise level at which this seat last voluntarily acted THIS street. With the table's
  // raiseLevel, this enforces the incomplete-raise rule: a seat may re-raise only if a
  // FULL raise has happened since it last acted (raiseLevel > actedLevel). -1 = not yet.
  actedLevel?: number
  position: string; isDealer: boolean; isSB: boolean; isBB: boolean
  handStrength?: string; handScore?: number; isWinner?: boolean
  isEliminated: boolean; isSittingOut: boolean
  seatType: 'bot' | 'human'
  /** All-in cinematic aura: 'agg' = first all-in of the hand, 'call' = paid / re-shoved over it. */
  fire?: 'agg' | 'call'
}
interface GState {
  phase: Phase; deck: Card[]; seats: Seat[]; community: (Card | null)[]
  pot: number; currentBet: number; minRaise: number; actQueue: number[]
  // Count of FULL bets/raises on the current street (incomplete all-ins don't bump it).
  // Re-raising is only re-opened to a seat whose actedLevel is below this. Reset each street.
  raiseLevel?: number
  lastFullBet?: number
  dealerIdx: number; handNum: number; log: string[]; winners: number[]
  paused: boolean; autoRunning: boolean
}
export interface GameConfig {
  numPlayers: number; selectedSeat: number; stackBB: number; sb: number
  bb: number; ante: number; decisionTimer: number; displayName: string; currency?: string
  /** Table pacing picked in the setup — scales how long the bots take to act. */
  gameSpeed?: 'slow' | 'normal' | 'fast'
  /** Anonymous table: the hero is seated under a neutral name (nothing personal on screen). */
  anonymousMode?: boolean
  slots: Array<{ type: string; level: number; stackBB?: number }>
  /** "Brouillard de guerre": bot levels are hidden (neutral names / avatars, and the coach
   *  and Range Vision read every opponent as a standard reg) — profile them by their play. */
  hideProfiles?: boolean
  /** Cash: a busted bot re-buys automatically for a random stack in [min, max] BB. */
  autoRebuyBB?: [number, number]
  /** "live": low-stakes live dynamic (limps, wide calls, multiway; regs iso wider). */
  tableStyle?: 'live'
  scenario?: ScenarioCfg
  playLive?: boolean
  tournament?: TournamentCfg
  /** Present when re-entering a paused cash/tournament session (see liveSessionStore). */
  resume?: ResumableSession
}
// MTT config coming from TournamentSetupPage.
interface TournamentCfg {
  field: number; tableSize: number; startBB: number; speed: TourSpeed; levelMinutes: number; antes: boolean
  buyIn: number; paidPct: number; curve: 'standard' | 'topheavy' | 'flat'
  reentry: boolean; botLevel: number
  noHelp?: boolean   // "serious session": all assists off + hero on the clock
}
// Custom-scenario start state coming from SetupPositionPage.
interface ScenarioCfg {
  numPlayers: number; heroPos: string; stackBB: number; sb: number; bb: number
  startStreet: 'preflop' | 'flop' | 'turn' | 'river'
  heroCards: [Card | null, Card | null]
  board: (Card | null)[]
  potBB: number
  opponents: Array<{ level: number; discipline: string; cards?: [Card | null, Card | null] }>
}
interface ChipFlight {
  id: number; fromX: number; fromY: number; toX: number; toY: number
  amount: number; kind: 'action' | 'collect' | 'payout'
}

// ─── Constants ───────────────────────────────────────────────────────────────
const SUITS: Suit[] = ['♠', '♥', '♦', '♣']
const RANKS = ['2','3','4','5','6','7','8','9','T','J','Q','K','A']
const POS: Record<number, string[]> = {
  2:['BTN/SB','BB'], 3:['BTN','SB','BB'], 4:['BTN','SB','BB','UTG'],
  5:['BTN','SB','BB','UTG','CO'], 6:['BTN','SB','BB','UTG','HJ','CO'],
  7:['BTN','SB','BB','UTG','UTG+1','HJ','CO'],
  8:['BTN','SB','BB','UTG','UTG+1','MP','HJ','CO'],
  9:['BTN','SB','BB','UTG','UTG+1','MP','MP+1','HJ','CO'],
}
// 3 bot tiers (1 Amateur, 2 Pro, 3 Expert) + a Human-style pool.
const BNAMES: Record<number, string[]> = {
  1:['Lucky Luke','Fish Bob','Passive Pete','Rookie Ray','Calling Carl','Avg Joe','Loose Lou','Basic Ben'],
  2:['Solid Steve','Tag Mike','Thinking Tim','Steady Sam','Range Rita','Poker Pat','Sharp Shawn','Pro Paul'],
  3:['Semi-Pro Kim','GTO Greg','Smart Sara','Exploit Ed','Optimal Opus','Solver Sven','PIO Master','Balanced Bo'],
}
const HUMAN_NAMES = ['Alex','Marco','Nadia','Leo','Sofia','Yanis','Karim','Lina','Diego','Emma','Hugo','Inès']
// Hidden-profile tables: the hero's own read of a player, set by tapping his avatar.
// It feeds the coach and Range Vision as that player's level (they know nothing else).
type PlayerTag = 'fish' | 'tight' | 'aggro'
const TAG_ORDER: (PlayerTag | undefined)[] = [undefined, 'fish', 'tight', 'aggro']
const TAG_LEVEL: Record<PlayerTag, number> = { fish: 1, tight: 2, aggro: 3 }
const TAG_COLOR: Record<PlayerTag, string> = { fish: '#22c55e', tight: '#eab308', aggro: '#ef4444' }
const TAG_LABEL_KEY: Record<PlayerTag | 'none', string> = { none: 'game.tag_none', fish: 'game.tag_fish', tight: 'game.tag_tight', aggro: 'game.tag_aggro' }
const tagLevels = (tags: Record<number, PlayerTag>): Record<number, number> =>
  Object.fromEntries(Object.entries(tags).map(([k, v]) => [Number(k), TAG_LEVEL[v]]))
// Hidden-profile tables: names that say nothing about how the player plays.
const NEUTRAL_NAMES = ['Youssef','Karim','Salma','Mehdi','Nadia','Omar','Rachid','Amine','Hamza','Leila','Anas','Zineb','Ayoub','Ilyas','Soukaina','Driss']
const LGRAD: Record<number,[string,string]> = {
  0:['#0d2235','#00d4ff'], 1:['#0d2a0d','#22aa44'], 2:['#2a2008','#c9a227'], 3:['#300818','#cc3366'],
}
const HUMAN_GRAD: [string,string] = ['#1a0830','#9933dd']
const PHASE_LABEL: Record<Phase, string> = {
  idle:'Prêt', dealing:'Distribution', preflop:'Pré-flop',
  flop:'Flop', turn:'Turn', river:'River', showdown:'Showdown',
}

// ─── Range → concrete cards sampling (used by "Revive situation") ─────────────
// Expand a 169-hand key (e.g. "AKs", "99", "T9o") into every concrete two-card
// combo that doesn't collide with already-used cards (board + other hands).
function combosForKey(key: string, used: Set<string>): [Card, Card][] {
  const r1 = key[0], r2 = key[1], kind = key[2] // 's' | 'o' | undefined (pair)
  const out: [Card, Card][] = []
  const free = (r: string, s: Suit) => !used.has(r + s)
  if (r1 === r2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++)
      if (free(r1, SUITS[i]) && free(r1, SUITS[j])) out.push([{ rank: r1, suit: SUITS[i] }, { rank: r1, suit: SUITS[j] }])
  } else if (kind === 's') {
    for (const s of SUITS) if (free(r1, s) && free(r2, s)) out.push([{ rank: r1, suit: s }, { rank: r2, suit: s }])
  } else {
    for (const s1 of SUITS) for (const s2 of SUITS)
      if (s1 !== s2 && free(r1, s1) && free(r2, s2)) out.push([{ rank: r1, suit: s1 }, { rank: r2, suit: s2 }])
  }
  return out
}
// Draw ONE concrete hand from a weighted range, ∝ each hand's posterior weight
// (the weight already encodes how the player's actions narrowed their range).
// Respects card removal so two players never share a card with the board/hero.
function sampleHandFromRange(range: RangeWeights, used: Set<string>): [Card, Card] | null {
  const feasible: { combos: [Card, Card][]; w: number }[] = []
  let total = 0
  for (const key of HAND_KEYS) {
    const w = range[key] ?? 0
    if (w <= 0) continue
    const combos = combosForKey(key, used)
    if (combos.length === 0) continue
    feasible.push({ combos, w }); total += w
  }
  if (total <= 0 || feasible.length === 0) return null
  let r = Math.random() * total
  for (const f of feasible) { r -= f.w; if (r <= 0) return f.combos[Math.floor(Math.random() * f.combos.length)] }
  const last = feasible[feasible.length - 1]
  return last.combos[Math.floor(Math.random() * last.combos.length)]
}

// ─── Bot AI helpers ───────────────────────────────────────────────────────────
// Preflop hand strength: imported from lib/rangeEstimator (ONE scale for bots + estimator).

// ─── Deck & evaluation ───────────────────────────────────────────────────────
function mkDeck(): Card[] { return SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s }))) }
function shuffle(d: Card[]): Card[] {
  const a = [...d]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]] }
  return a
}
// Thin localized wrapper over the pure engine evaluator (score → translated label).
function bestHand(cards: Card[]): { score: number; name: string } {
  const { score, cat } = bestHandScore(cards)
  return { score, name: score === 0 ? '—' : handCatLabel(cat) }
}
// ─── Seat Panel ───────────────────────────────────────────────────────────────
// One tool in the table's side docks: a 44px tap target with an icon, and a label that
// slides out toward the felt on hover (desktop) or while `tipOpen` (tap-to-explain).
function DockButton({ icon, label, hint, onClick, side, tone, active = false, badge, tipOpen = false, disabled = false }: {
  icon: React.ReactNode; label: string; /** Extra one-line help in the native tooltip. */ hint?: string; onClick?: () => void; side: 'left' | 'right'
  /** Colours when active (border / background / text). */
  tone?: { border: string; bg: string; fg: string }
  active?: boolean; badge?: React.ReactNode; tipOpen?: boolean; disabled?: boolean
}) {
  const on = active && tone
  return (
    <button onClick={onClick} disabled={disabled} aria-label={label} title={hint ? `${label} — ${hint}` : label}
      className="app-drag-none group relative w-11 h-11 rounded-xl border flex items-center justify-center transition-all disabled:opacity-30 enabled:hover:scale-[1.06]"
      style={on
        ? { borderColor: on.border, background: on.bg, color: on.fg, boxShadow: `0 0 14px -4px ${on.border}` }
        : { borderColor: 'rgba(255,255,255,0.1)', background: 'rgba(7,13,26,0.82)', color: 'rgba(255,255,255,0.62)' }}>
      {icon}
      {badge}
      <span className={`pointer-events-none absolute top-1/2 -translate-y-1/2 ${side === 'left' ? 'left-full ml-2' : 'right-full mr-2'} z-10 whitespace-nowrap px-2 py-1 rounded-md text-[10px] font-bold uppercase tracking-widest bg-[#070d1a] border border-white/15 text-white/85 shadow-lg shadow-black/50 transition-opacity
        ${tipOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 [@media(pointer:coarse)]:hidden'}`}>
        {label}
      </span>
    </button>
  )
}

// EXPLOIT archetype colours (seat chips): station green, nit sky, reg gold, maniac red.
const PROFILE_COLOR: Record<ExploitRead['tag'], string> = { station: '#4ade80', nit: '#38bdf8', reg: '#facc15', maniac: '#f87171' }

// ─── Portrait (phone held upright) table geometry ─────────────────────────────
// The hero sits bottom-centre; the opponents follow a "U" around the vertical oval:
// up the left flank, across the top, down the right flank — 9-max = 3 left, 2 top,
// 3 right, and fewer players spread evenly on the same path (heads-up = top centre).
const PORTRAIT_POT = { x: 50, y: 58 }
const P_LEFT = 13, P_RIGHT = 87, P_TOP = 9, P_LOW = 82, P_TOP_X = [33, 67]
function portraitSeatPos(offset: number, total: number): { left: string; top: string; transform: string } {
  if (offset === 0) return { left: '50%', top: '86%', transform: 'translate(-50%,-50%)' }
  // Path in "units": left flank 0..3, top 3..5, right flank 5..8 (8 = one unit per 9-max opponent).
  const u = ((offset - 0.5) / (total - 1)) * 8
  let x: number, y: number
  if (u < 3) { x = P_LEFT; y = P_LOW - (u / 3) * (P_LOW - P_TOP - 8) }
  else if (u <= 5) { x = P_TOP_X[0] + ((u - 3.5) / 1) * (P_TOP_X[1] - P_TOP_X[0]); y = P_TOP; x = Math.max(P_TOP_X[0] - 6, Math.min(P_TOP_X[1] + 6, x)) }
  else { x = P_RIGHT; y = P_TOP + 8 + ((u - 5) / 3) * (P_LOW - P_TOP - 8) }
  return { left: `${x}%`, top: `${y}%`, transform: 'translate(-50%,-50%)' }
}
// Bet chips in portrait: toward the felt's centre, clear of the narrow seat cards.
// `py` = extra pixels: the hero's chips sit a FIXED gap above his cards (a % of a short
// real-phone felt landed them on his first card), between his cards and the pot.
function portraitBetOffset(leftPct: number, topPct: number): { x: number; y: number; py?: number } {
  if (topPct > 80) return { x: 0, y: 0, py: -112 }             // hero: just above the hole cards
  if (topPct < 14) return { x: leftPct < 50 ? 5 : -5, y: 10 }   // top seats: below the panel
  if (topPct > 60) return { x: leftPct < 50 ? 20 : -20, y: -6 } // low flanks: up + in, off the hero's cards
  return { x: leftPct < 50 ? 24 : -24, y: 0 }                   // flanks: in toward the board
}
function portraitDealerOffset(leftPct: number, topPct: number): [number, number] {
  if (topPct > 80) return [-25, -1]                            // hero: left of the panel
  if (topPct < 14) return [leftPct < 50 ? -9 : 9, 9]           // top seats: outer corner, below
  return [leftPct < 50 ? 19 : -19, -9]                         // flanks: on the felt, by their cards / chips
}
// Phone tournament HUD: one solid line under the top bar (two in portrait); the felt
// starts below it so it never sits on a seat.
const HUD_STRIP_H = 20
const PORTRAIT_DOCK = 'absolute z-40 flex-row flex-wrap justify-center gap-1.5 p-1.5 rounded-2xl border border-white/12 bg-[#070d1a]/95 shadow-xl shadow-black/60 '

// A jagged lightning path between two points (percent coords) for the all-in energy arc.
function boltPoints(x1: number, y1: number, x2: number, y2: number): string {
  const n = 9, dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1
  const px = -dy / len, py = dx / len
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, j = i === 0 || i === n ? 0 : (i % 2 ? 1 : -1) * (1 + Math.random() * 2)
    return `${(x1 + dx * t + px * j).toFixed(2)},${(y1 + dy * t + py * j).toFixed(2)}`
  }).join(' ')
}

// The pure engine labels a sized action "RAISE $300" (it knows nothing of currencies) —
// show it in the table's currency ("RAISE 300 DH").
function actionLabel(label: string): string {
  const m = /^(BET|RAISE) \$(\d+(?:\.\d+)?)$/.exec(label)
  return m ? `${m[1]} ${money(Number(m[2]))}` : label
}

function SeatPanel({ seat, style, isWinner, isShowdown, onRebuy, onAddChips, turnSeconds=25, turnNonce, turnPaused, hideTimer, onHover, onHoverCards, onTapCards, avatarSize=42, compact=false, bbUnit=0, hideLevel=false, tagColor, tagTitle, onTag, fire, profile, onEnter, hud, stackChips, stackSide }: {
  seat:Seat; style:React.CSSProperties; isWinner:boolean; isShowdown:boolean; onRebuy?:()=>void; onAddChips?:()=>void; turnSeconds?:number; turnNonce?:string; turnPaused?:boolean; hideTimer?:boolean; onHover?:(entering:boolean, e?:React.MouseEvent)=>void; onHoverCards?:(entering:boolean, e?:React.MouseEvent)=>void; onTapCards?:(e:React.MouseEvent)=>void; avatarSize?:number; compact?:boolean
  /** Big blind to also read stacks in BB ("$147 · 49 BB"); 0 hides it. */
  bbUnit?:number
  /** Hidden-profile table: no level-coded colours / avatars. */
  hideLevel?:boolean
  /** The hero's note on this player (ring colour) + tapping the avatar cycles it. */
  tagColor?:string; tagTitle?:string; onTag?:()=>void
  /** All-in fire aura (orange = first all-in, blue = who paid it). */
  fire?:'agg'|'call'
  /** EXPLOIT mode: the profiler's read of this opponent (archetype chip + VPIP/PFR). */
  profile?:ExploitRead
  /** Live Range HUD: hovering the seat replays its range bubble. */
  onEnter?:()=>void
  /** Live Range HUD bubble, anchored on this panel (towards the table centre). */
  hud?:React.ReactNode
  /** Casino Table V2 visual chip stack anchored strictly outside this panel's edge. */
  stackChips?:React.ReactNode
  stackSide?:'left'|'right'
}) {
  const { t } = useTranslation()
  const shownLevel = hideLevel ? 2 : seat.level
  const [bgD,bgL] = seat.seatType === 'human' ? HUMAN_GRAD : (LGRAD[shownLevel] ?? LGRAD[2])
  const initial = seat.name[0].toUpperCase()
  const hasCard0 = seat.holeCards[0] !== null
  const hasCard1 = seat.holeCards[1] !== null
  const isLoser = isShowdown && !isWinner && !seat.isFolded

  if (seat.isEliminated) {
    return (
      <div className="absolute flex flex-col items-center gap-0.5" style={{...style,zIndex:4}}>
        <div className="rounded-2xl border border-red-900/40 min-w-[100px] overflow-hidden"
          style={{background:'rgba(8,0,0,0.85)'}}>
          <div className="px-2.5 py-1.5 flex items-center gap-2">
            <div className="w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs border border-red-900/40 shrink-0 text-red-900/50"
              style={{background:`linear-gradient(135deg,${bgL}22,${bgD})`}}>{initial}</div>
            <div className="flex-1 min-w-0">
              <p className="text-[9px] font-bold text-red-900/50 truncate">{seat.name}</p>
              <p className="text-[7px] text-red-900/40">{t('sess.eliminated')}</p>
            </div>
          </div>
          {onRebuy && (
            <button onClick={onRebuy}
              className="w-full flex items-center justify-center gap-1 px-2 py-1 border-t border-red-900/30 text-[7px] font-bold text-emerald-400/70 hover:text-emerald-400 hover:bg-emerald-900/20 transition-all uppercase tracking-widest">
              <RefreshCw size={8}/> Rebuy
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className={`absolute flex flex-col items-center gap-0.5 transition-all duration-500 ${seat.isSittingOut?'opacity-50':''}`}
      style={{...style,zIndex:hud?55:seat.isActive?20:8}}   /* range bubble above bet stacks (22-26) and chip flights (50) */ onMouseEnter={onEnter}>
      <AnimatePresence>{hud}</AnimatePresence>
      {/* Hole cards — hovering here shows the RANGE (not the bet panel). Only the
          cards are dimmed when folded; name & stack stay readable. Height is RESERVED
          permanently (always 80) so the profile zone never shifts up/down during the
          deal — only the cards themselves animate (fly in). The cards sit at the BOTTOM of
          that space, against the panel (face-down cards are shorter than the 80px). */}
      <div className={`flex justify-center items-end relative mb-0.5 transition-all duration-500 ${seat.isFolded?'opacity-20 grayscale':''}`}
        style={{height:80,overflow:'visible',minWidth:80}}
        onMouseEnter={onHoverCards ? (e) => onHoverCards(true, e) : undefined}
        onMouseLeave={onHoverCards ? () => onHoverCards(false) : undefined}
        onClick={onTapCards}>
        <AnimatePresence>
          {hasCard0 && (
            <motion.div key="c0" initial={{y:-18,opacity:0,scale:0.86}} animate={{y:0,opacity:1,scale:1}}
              transition={{type:'spring',stiffness:520,damping:30}}>
              {seat.cardsFaceUp&&seat.holeCards[0]
                ? <PlayingCard rank={seat.holeCards[0].rank} suit={seat.holeCards[0].suit} w={56} h={78}/>
                : <FaceDown w={40} h={56}/>}
            </motion.div>
          )}
          {hasCard1 && (
            <motion.div key="c1" initial={{y:-18,opacity:0,scale:0.86}} animate={{y:0,opacity:1,scale:1}}
              transition={{type:'spring',stiffness:520,damping:30}} style={{marginLeft:-18,marginTop:-4}}>
              {seat.cardsFaceUp&&seat.holeCards[1]
                ? <PlayingCard rank={seat.holeCards[1].rank} suit={seat.holeCards[1].suit} w={56} h={78}/>
                : <FaceDown w={40} h={56}/>}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* EXPLOIT mode: archetype chip (+ VPIP/PFR), astride the cards / panel seam */}
      {profile && (
        <span className="absolute left-1/2 -translate-x-1/2 z-10 px-1.5 py-px rounded-full border text-[9px] font-black tracking-wider whitespace-nowrap pointer-events-none"
          style={{ top: 70, color: PROFILE_COLOR[profile.tag], borderColor: `${PROFILE_COLOR[profile.tag]}aa`, background: 'rgba(4,8,18,0.92)' }}>
          {t(EXPLOIT_TAG_KEY[profile.tag])} <span className="text-white/60 font-mono">{Math.round(profile.vpip * 100)}/{Math.round(profile.pfr * 100)}</span>
        </span>
      )}

      {/* Info panel — hovering here (name / stack) shows the BET panel in manual mode */}
      <div className={`relative rounded-2xl border backdrop-blur-md overflow-hidden transition-all duration-500 ${compact?'min-w-[86px]':'min-w-[115px]'} ${fire ? `fire-${fire}` : ''}
        ${seat.isActive?'border-[#00d4ff]/55 shadow-[0_0_20px_rgba(0,212,255,0.28)]'
        :isWinner?'border-[#c9a227]/80 shadow-[0_0_30px_rgba(201,162,39,0.65)]'
        :isLoser?'border-white/5':'border-white/10'}`}
        style={{background:isLoser?'rgba(0,0,0,0.8)':'rgba(4,10,24,0.94)'}}
        onMouseEnter={onHover ? (e) => onHover(true, e) : undefined}
        onMouseLeave={onHover ? () => onHover(false) : undefined}>
        {seat.isActive&&<div className="h-[2px] bg-gradient-to-r from-transparent via-[#00d4ff] to-transparent"/>}
        {isWinner&&<div className="h-[2px] bg-gradient-to-r from-transparent via-[#c9a227] to-transparent"/>}
        {seat.isSB&&!seat.isDealer&&(
          <span className="absolute -top-3 -left-1.5 w-6 h-6 rounded-full bg-blue-500 text-white text-[10px] font-black flex items-center justify-center shadow z-10">SB</span>
        )}
        {seat.isBB&&(
          <span className="absolute -top-3 -left-1.5 w-6 h-6 rounded-full bg-red-600 text-white text-[10px] font-black flex items-center justify-center shadow z-10">BB</span>
        )}
        {seat.isActive&&!hideTimer&&(
          <div className="mx-2.5 mt-1.5 h-[3px] rounded-full bg-white/8 overflow-hidden">
            <div key={`${turnNonce}:${turnPaused ? 'p' : 'r'}`} className="h-full rounded-full bg-[#00d4ff]"
              style={{ animation:`turnDrain ${turnSeconds}s linear forwards`, animationPlayState: turnPaused ? 'paused' : 'running' }}/>
          </div>
        )}
        <div className={`flex items-center ${compact?'gap-1.5 px-1.5 pt-1 pb-1':'gap-2 px-2.5 pt-1.5 pb-1'}`}>
          <div className={`relative shrink-0 rounded-full ${onTag ? 'cursor-pointer' : ''} ${fire ? `fire-${fire}` : ''}`}
            title={onTag ? tagTitle : undefined}
            onClick={onTag ? (e) => { e.stopPropagation(); onTag() } : undefined}
            style={{boxShadow: tagColor
              ? `${seat.isActive ? '0 0 0 2px rgba(0,212,255,0.7), ' : ''}0 0 0 ${seat.isActive ? 4.5 : 2.5}px ${tagColor}`
              : seat.isActive?'0 0 0 2px rgba(0,212,255,0.6)':'0 0 0 1px rgba(255,255,255,0.12)'}}>
            <PlayerAvatar spec={avatarForSeat(shownLevel, seat.idx, seat.isHero, seat.seatType === 'human')} size={avatarSize} photo={seat.isHero ? '/assets/player-avatar.webp' : undefined}/>
            {seat.isActive&&(
              <div className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#00d4ff] border-2 border-[#040a18]">
                <div className="w-full h-full rounded-full bg-[#00d4ff] animate-ping opacity-70"/>
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5">
              <p className={`text-[11px] font-bold font-display truncate transition-colors duration-500 ${isLoser?'text-white/60':'text-white'}`}>{seat.name}</p>
              <span className="text-[10px] font-bold px-1 rounded text-[#c9a227] bg-[#c9a227]/12 border border-[#c9a227]/25 shrink-0 leading-tight">{seat.position}</span>
            </div>
            <div className="flex items-center gap-1 mt-0.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/80 shrink-0 shadow-[0_0_4px_rgba(52,211,153,0.7)]"/>
              <span className={`text-[12px] font-bold font-mono tabular-nums tracking-tight whitespace-nowrap ${isLoser?'text-emerald-300/60':'text-emerald-300'}`}
                style={{textShadow:'0 1px 3px rgba(0,0,0,0.9)'}}>
                {money(seat.stack)}
              </span>
              {bbUnit > 0 && !seat.isEliminated && (
                <span className="text-[10px] font-mono tabular-nums text-white/50 whitespace-nowrap">· {bbLabel(seat.stack, bbUnit)}</span>
              )}
              {/* Sandbox: top this seat up (deep-play any player, incl. yourself) */}
              {onAddChips && (
                <button onClick={(e) => { e.stopPropagation(); onAddChips() }}
                  title="+50 BB" aria-label="+50 BB"
                  className="shrink-0 ml-0.5 w-4 h-4 rounded-full flex items-center justify-center text-[11px] font-black leading-none text-[#c9a227] bg-[#c9a227]/15 border border-[#c9a227]/40 hover:bg-[#c9a227]/35 hover:text-white transition-colors">+</button>
              )}
            </div>
          </div>
        </div>
        {seat.isSittingOut&&(
          <div className="mx-2 mb-1.5 px-2 py-0.5 rounded text-center text-[10px] font-bold uppercase tracking-widest border text-amber-300/70 bg-amber-900/15 border-amber-700/25">
            {t('sess.sittingOut')}
          </div>
        )}
        {seat.lastAction&&!seat.isSittingOut&&(
          <div className={`mx-2 mt-1 mb-1.5 px-2 py-0.5 rounded text-center text-[10px] font-bold uppercase tracking-widest border
            ${seat.lastAction==='FOLD'?'text-red-400/60 bg-red-900/15 border-red-700/20'
            :seat.lastAction.startsWith('RAISE')||seat.lastAction.startsWith('BET')?'text-yellow-300 bg-yellow-900/30 border-yellow-700/40'
            :seat.lastAction==='ALL-IN'?'text-purple-300 bg-purple-900/30 border-purple-700/40'
            :seat.lastAction==='CHECK'?'text-sky-400 bg-sky-900/20 border-sky-700/30'
            :'text-emerald-400 bg-emerald-900/30 border-emerald-700/40'}`}>
            {actionLabel(seat.lastAction)}
          </div>
        )}
        {isWinner&&seat.handStrength&&(
          <motion.div initial={{opacity:0,y:4}} animate={{opacity:1,y:0}} transition={{delay:0.2}}
            className="mx-2 mb-1.5 px-2 py-0.5 text-[10px] text-[#c9a227] font-bold text-center bg-[#c9a227]/12 rounded border border-[#c9a227]/35">
            🏆 {seat.handStrength}
          </motion.div>
        )}
        {isLoser&&seat.handStrength&&(
          <div className="mx-2 mb-1.5 text-[10px] text-white/30 text-center">{seat.handStrength}</div>
        )}
        {isLoser&&(
          <motion.div initial={{opacity:0}} animate={{opacity:1}} transition={{delay:0.25,duration:0.4}}
            className="absolute inset-0 rounded-2xl pointer-events-none" style={{background:'rgba(0,0,0,0.28)'}}/>
        )}
      </div>
      {/* Casino Table V2: player's chip pile anchored strictly outside the panel border — zero overlap guaranteed. */}
      {stackChips && (
        <div
          className="absolute pointer-events-none select-none"
          style={{
            bottom: 6,
            ...(stackSide === 'left' ? { right: 'calc(100% + 10px)' } : { left: 'calc(100% + 10px)' }),
            zIndex: 4,
            opacity: seat.isFolded ? 0.42 : 0.96,
          }}
        >
          {stackChips}
        </div>
      )}
    </div>
  )
}





// Angry Coach: collapse an action to its strategic CLASS so we only scold real
// disagreements (FOLD vs CALL), not sizing nuances (RAISE vs ALL-IN are both "aggro").
function heroActClass(a: string): 'fold' | 'check' | 'call' | 'aggro' {
  const u = a.toUpperCase()
  return u === 'FOLD' ? 'fold' : u === 'CHECK' ? 'check' : u === 'CALL' ? 'call' : 'aggro'
}

// ─── Main GamePage Component ──────────────────────────────────────────────────
// `config` null = a bare /game (idle table). `owner` = the account this table belongs to for its
// whole life: every save is made in ITS name, even one that lands after a sign-out (GameRoute).
// `guestMode` = unauthenticated 20-hand trial (/guest) with pending winnings escrow.
export default function GamePage({ owner, config, guestMode = false }: { owner: Uid | null; config: Partial<GameConfig> | null; guestMode?: boolean }): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const cfg = config ?? {}
  const [life] = useState(() => createTableLife(owner))   // every engine timer goes through life.later
  // Denominate every on-table amount in the currency picked at table creation ($/€/DH).
  // (A resumed session spreads its saved cfg, so cfg.currency is already present.)
  setCurrency(cfg.currency)
  setMoneyLocale(i18n.language)   // group numbers by the in-app language (fr "8 100" / en "8,100")

  const numPlayers = cfg.numPlayers ?? 6
  const selectedSeat = cfg.selectedSeat ?? 0
  const stackBB = cfg.stackBB ?? 100
  const displayName = cfg.displayName ?? 'Hero'
  // Random button at the start of a fresh game → your POSITION (BTN/SB/BB/UTG…) is
  // random each time instead of always the button (positions rotate off the dealer).
  const randomDealer = () => Math.floor(Math.random() * Math.max(1, numPlayers))
  const slots: GameConfig['slots'] = cfg.slots ?? Array.from({length: numPlayers - 1}, () => ({type:'bot', level:2}))
  const decisionTimer = cfg.decisionTimer && cfg.decisionTimer > 0 ? cfg.decisionTimer : 25
  // Table pacing from the setup: the bots think longer (slow) or snappier (fast). The
  // accelerator/turbo override it entirely, so this only shapes NORMAL-speed play.
  const speedMul = cfg.gameSpeed === 'slow' ? 1.6 : cfg.gameSpeed === 'fast' ? 0.55 : 1
  // Anonymous table → the hero sits under a neutral name instead of their account name
  // (so a screenshot / stream never leaks it).
  const heroName = cfg.anonymousMode ? 'Hero' : displayName

  // ─── Tournament (MTT) — escalating blinds + field model ────────────────────
  const tournament = cfg.tournament
  // "Serious session" (tournament option): every assist is OFF (no coach panel, no
  // opponent ranges, no follow-coach / turbo / angry coach) and the hero plays on a
  // real clock that auto-checks/folds when it runs out.
  const noHelp = !!tournament?.noHelp
  // Stacks & pot also read in big blinds ("$147 · 49 BB") — a training aid, so it is
  // hidden in a serious session along with the other assists.
  const showBB = !noHelp

  // ─── Live-session resume (cash / tournament only) ──────────────────────────
  const saveResumable = useLiveSession(s => s.saveResumable)
  const clearResumable = useLiveSession(s => s.clearResumable)
  const setActiveFormat = useLiveSession(s => s.setActive)
  const sessionFormat: LiveFormat | null = (guestMode || cfg.scenario) ? null : (tournament ? 'tournament' : 'cash')
  const lastBoundaryRef = useRef<{ seats: Seat[]; dealerIdx: number; prevHandNum: number } | null>(null)
  const creditedHandRef = useRef(-1)
  const guestState = useGuest()
  const [guestNudgeDismissed, setGuestNudgeDismissed] = useState(false)
  const [guestDone, setGuestDone] = useState(() => guestMode && useGuest.getState().handsPlayed >= GUEST_MAX_HANDS)

  // ─── Mobile: touch + orientation. On a touch device the range/coach open on TAP
  //     instead of hover. A phone held upright gets its own vertical table (portraitTable).
  const { isTouch, isPhone, isPortrait, width: viewportW, height: viewportH, reduceFx } = useDevice()
  // Portrait phone: vertical oval, 9 seats on a U around the felt, one-hand thumb bar.
  const portraitTable = isPortrait && viewportW < 768
  // A phone in LANDSCAPE is wide (~850px) so width-based isPhone is false there — the
  // table must compact based on the short viewport HEIGHT instead.
  const compactTable = isTouch && viewportH < 540
  // Header buttons on the phone table: a taller tap target (they were ~25px).
  const hdrTap = compactTable ? 'min-h-[36px]' : ''
  const tourLevels = useMemo(() => (tournament ? blindStructure(tournament.speed, tournament.antes) : []), [tournament])
  const [tourLevelIdx, setTourLevelIdx] = useState(0)
  const tourRef = useRef({ levelIdx: 0, secondsLeft: (tournament?.levelMinutes ?? 5) * 60, playersLeft: tournament?.field ?? 0, finalTable: false, busted: false, place: 0 })
  const [tourHud, setTourHud] = useState({ playersLeft: tournament?.field ?? 0, secondsLeft: (tournament?.levelMinutes ?? 5) * 60 })
  const [tourResult, setTourResult] = useState<{ place: number; prize: number } | null>(null)
  const handHistoryRef = useRef<HandHistoryRecord[]>([]) // complete list (state lags via setState)
  const savedSessionRef = useRef(false)                  // guard against double-persisting
  const tourBuyInsRef = useRef(1)                         // bullets fired (re-entries) → net = prize − buyIn×bullets
  const prevTourSessionIdRef = useRef<number | null>(null) // superseded record to remove when a re-entry ends
  const [cashCleared, setCashCleared] = useState(false)  // cash: table emptied (all bots busted) → auto-deal halted
  const cashClearedRef = useRef(false)
  // Fast-forward: bots act near-instantly; the flow only "stops" on the hero's turn.
  const [fastFwd, setFastFwd] = useState(false)   // bots act instantly (fast OR turbo)
  const fastFwdRef = useRef(false)
  // TURBO: on top of fast, auto-play (skip) the hero's spot when the coach would FOLD or
  // CHECK — only STOP for a real money decision (call / bet / raise / all-in). Lets you
  // breeze past hands where you're not involved; the level clock is still charged the
  // virtual time of each skipped action so the blinds rise at a logical pace.
  const [turbo, setTurbo] = useState(false)
  const turboRef = useRef(false)
  // Engine-safe current blinds (read from the ref so timer-driven hands use the
  // up-to-date level even across stale closures).
  const tourBlinds = () => {
    if (!tournament || tourLevels.length === 0) return { sb: cfg.sb ?? 1, bb: cfg.bb ?? 2, ante: cfg.ante ?? 0 }
    const L = tourLevels[Math.min(tourRef.current.levelIdx, tourLevels.length - 1)]
    return { sb: L.sb, bb: L.bb, ante: L.ante }
  }
  const tourPayouts = () => tournament ? payoutTable(tournament.buyIn * tournament.field, placesPaid(tournament.field, tournament.paidPct), tournament.curve, tournament.field) : []
  const curLevel = tournament && tourLevels.length ? tourLevels[Math.min(tourLevelIdx, tourLevels.length - 1)] : null
  const sbAmt = curLevel ? curLevel.sb : (cfg.sb ?? 1)
  const bbAmt = curLevel ? curLevel.bb : (cfg.bb ?? 2)

  // ─── State ───────────────────────────────────────────────────────────────
  const [gs, setGs] = useState<GState>(() => ({
    phase: 'idle', deck: [], seats: [], community: [null,null,null,null,null],
    pot: 0, currentBet: 0, minRaise: bbAmt, actQueue: [],
    dealerIdx: 0, handNum: 0, log: [], winners: [],
    paused: false, autoRunning: false,
  }))
  const [chipFlights, setChipFlights] = useState<ChipFlight[]>([])
  // ── Casino Table V2 (feature-flagged: ENABLE_CASINO_TABLE_V2 / ?table=v1|v2) ──
  const casinoV2 = useMemo(() => isCasinoTableV2(), [])
  const [dealerSpeed, setDealerSpeedState] = useState<DealerSpeed>(() => getDealerSpeed())
  const dealerSpeedRef = useRef<DealerSpeed>(dealerSpeed)
  const cycleDealerSpeed = () => {
    const next: DealerSpeed = dealerSpeedRef.current === 'normal' ? 'fast' : dealerSpeedRef.current === 'fast' ? 'instant' : 'normal'
    dealerSpeedRef.current = next; setDealerSpeedState(next); setDealerSpeed(next)
  }
  const [burnEnabled, setBurnEnabledState] = useState<boolean>(() => isBurnCardEnabled())
  const burnEnabledRef = useRef(burnEnabled)
  const toggleBurn = () => {
    const next = !burnEnabledRef.current
    burnEnabledRef.current = next; setBurnEnabledState(next); setBurnCardEnabled(next)
  }
  const [shuffleNonce, setShuffleNonce] = useState(0)
  const [dealerGesture, setDealerGesture] = useState<{ kind: DealerGesture; nonce: number; sec: number }>({ kind: 'idle', nonce: 0, sec: 0.45 })
  const [dealerAim, setDealerAim] = useState<{ x: number; nonce: number }>({ x: 0, nonce: 0 })
  const [holeFlights, setHoleFlights] = useState<HoleCardFlightV2[]>([])
  const holeFlightIdRef = useRef(0)
  const triggerDealer = (kind: DealerGesture, sec: number) => {
    if (!casinoV2) return
    setDealerGesture(prev => ({ kind, nonce: prev.nonce + 1, sec }))
  }
  const innerTableRef = useRef<HTMLDivElement>(null)
  const [tableBox, setTableBox] = useState({ w: 0, h: 0 })
  const [tableOuterBox, setTableOuterBox] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const outer = tableRef.current
    const inner = innerTableRef.current
    if (!outer && !inner) return
    const measure = () => {
      if (outer) {
        const roRect = outer.getBoundingClientRect()
        setTableOuterBox(prev => (prev.w === roRect.width && prev.h === roRect.height ? prev : { w: roRect.width, h: roRect.height }))
      }
      if (inner) {
        const riRect = inner.getBoundingClientRect()
        setTableBox(prev => (prev.w === riRect.width && prev.h === riRect.height ? prev : { w: riRect.width, h: riRect.height }))
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (outer) ro.observe(outer)
    if (inner) ro.observe(inner)
    return () => ro.disconnect()
  }, [])
  const [heroBetAmt, setHeroBetAmt] = useState(bbAmt * 2)
  // Custom raise amount visible by default on desktop (⌨ toggles it); folded on a short
  // phone screen, where the sizing chips take its place in the bar.
  const [showBetInput, setShowBetInput] = useState(() => !(window.matchMedia('(pointer: coarse)').matches && window.innerHeight < 540))
  const [handHistory, setHandHistory] = useState<HandHistoryRecord[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyReview, setHistoryReview] = useState<{ id: number; step: number } | null>(null) // open history on a flagged spot
  const pausedByHistoryRef = useRef(false) // we auto-paused for the history modal → auto-resume on close
  // ── Session perf report ("Évaluer ma perf") ──
  const [perfEval, setPerfEval] = useState<SessionEval | null>(null)
  const [perfOpen, setPerfOpen] = useState(false)
  const [perfLoading, setPerfLoading] = useState(false)
  const [perfTrend, setPerfTrend] = useState<{ avg: number | null; prevCount: number }>({ avg: null, prevCount: 0 })
  const perfReturnRef = useRef(false) // history was opened FROM the perf report → reopen it on close
  const coachMoveRef = useRef<() => void>(() => {}) // latest "follow the coach" executor (fresh closure each render)
  // ── "Revive situation" — replay a historical spot as a playable sandbox.
  const [simMode, setSimMode] = useState(false)
  const simModeRef = useRef(false)
  // Free daily quota (lib/freemium liveHandUse): true once THIS tournament has been paid its
  // registration hand → a started MTT is never cut. Reset by restartTournament.
  const tourRegisteredRef = useRef(false)
  const [simResult, setSimResult] = useState<GState | null>(null)   // set at sim showdown → prompt
  const simSeedRef = useRef<{ record: HandHistoryRecord; stepIdx: number } | null>(null)
  // ── Scenario "manual authoring" mode: you drive every action in turn order by
  // clicking the on-turn player; bots never auto-play; the coach updates live.
  const [manualMode, setManualMode] = useState(false)
  const manualModeRef = useRef(false)
  const [manualPanel, setManualPanel] = useState<number | null>(null) // seat whose action panel is open
  const [manualBet, setManualBet] = useState('')                       // bet/raise "to" amount input (in BB)
  // Undo stack for manual authoring — one snapshot per action so you can step back.
  const manualUndoRef = useRef<Array<{ gs: GState; actions: HistoryAction[]; ranges: Record<number, RangeWeights>; rangeMeta: Record<number, { move: string; effect: string }> }>>([])
  const [manualUndoDepth, setManualUndoDepth] = useState(0)
  const savedRealRef = useRef<null | {
    gs: GState; actions: HistoryAction[]; handStartStacks: Record<number, number>
    ranges: Record<number, RangeWeights>; rangeMeta: Record<number, { move: string; effect: string }>
    mood: Record<number, number>
  }>(null)
  const [sitOut, setSitOut] = useState(false)
  const [rebuyAmt, setRebuyAmt] = useState(stackBB * bbAmt)
  // Pre-action ("check box") queued while waiting for the hero's turn.
  // Keep 'check' and 'call' separate and lock the exact currentBet seen when clicked so a
  // later bet/raise/all-in NEVER silently turns a queued Check (or small Call) into a big auto-call.
  const [preAction, setPreActionState] = useState<'none' | 'fold' | 'checkfold' | 'check' | 'call'>('none')
  const preActionRef = useRef<'none' | 'fold' | 'checkfold' | 'check' | 'call'>('none')
  const preBetRef = useRef<number | null>(null)
  function setPreAction(v: 'none' | 'fold' | 'checkfold' | 'check' | 'call', lockedBet: number | null = null) {
    preActionRef.current = v
    preBetRef.current = v === 'check' || v === 'call' ? lockedBet : null
    setPreActionState(v)
  }
  function togglePreAction(v: 'fold' | 'checkfold' | 'check' | 'call') {
    if (preActionRef.current === v) { setPreAction('none'); return }
    setPreAction(v, v === 'check' || v === 'call' ? gsRef.current.currentBet : null)
  }
  // ── Range Vision: estimated ranges, tracked live per seat — ALWAYS ON now.
  // Hover any in-hand player → their range. Hover your own profile → range +
  // full coach advice (no buttons to click; it's a hover-card kept open while
  // the cursor is over the profile or the panel).
  const [hoverSeat, setHoverSeat] = useState<number | null>(null)
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const [heroPanelHover, setHeroPanelHover] = useState(false)
  // Phone table with a FULL ring (7+ seats): the side seats fill the whole height of the
  // screen edges, so the docks fold into the free top corners (menu + "tools") and only
  // unfold on demand.
  const [dockOpen, setDockOpen] = useState(false)
  // Session limp tracking (hidden tables): a seat that limps ≥35% of its hands (≥4 seen) reads
  // as a recreational. Frozen for the hand being played so the replay judges with the same list.
  const limpStatsRef = useRef<Record<number, { hands: number; limps: number }>>({})
  // EXPLOIT mode: per-seat session stats (VPIP / PFR / limp / fold-to-c-bet / WTSD), keyed
  // by seat + name (a new player in the seat starts fresh), blended with the level prior.
  const profileCountsRef = useRef<Record<string, ProfileCounts>>({})
  const [, setProfileVersion] = useState(0)
  const coachMode = useFxStore(s => s.coachMode)
  const toggleCoach = useFxStore(s => s.toggleCoachMode)
  const proMember = useIsPro()
  // 🔥 PRO EXPLOIT is a PRO feature: a free player gets the upgrade modal instead
  const toggleCoachMode = () => {
    if (!proMember && useFxStore.getState().coachMode === 'gto') { useUpgrade.getState().open({ reason: 'proMode' }); return }
    toggleCoach()
  }
  // The read of every opponent at this table (hidden profiles: the hero's note, else a reg prior).
  const exploitReads = (seats: Seat[]): Record<number, ExploitRead> => {
    const out: Record<number, ExploitRead> = {}
    const notes = tagLevels(playerTagsRef.current)
    for (const s of seats) {
      if (s.isHero || s.isEliminated) continue
      const pf = profileOf(profileCountsRef.current[`${s.idx}:${s.name}`], cfg.hideProfiles ? (notes[s.idx] ?? 2) : s.level)
      out[s.idx] = { tag: pf.tag, name: s.name, vpip: pf.vpip, pfr: pf.pfr }
    }
    return out
  }
  const handFreqLimpersRef = useRef<number[]>([])
  const [playerTags, setPlayerTags] = useState<Record<number, PlayerTag>>({})
  const playerTagsRef = useRef(playerTags)
  const cycleTag = (idx: number): void => setPlayerTags(prev => {
    const next = TAG_ORDER[(TAG_ORDER.indexOf(prev[idx]) + 1) % TAG_ORDER.length]
    const n = { ...prev }
    if (next) n[idx] = next; else delete n[idx]
    playerTagsRef.current = n
    return n
  })
  // True responsive desktop scaling: design the table ONCE on a canonical 1240×700 canvas and
  // proportionally scale with a single GPU transform so EVERY seat, badge, stack, card, dealer
  // and board slot keeps identical proportions at any resolution (with sidebar open or closed).
  const DESKTOP_W = 1240
  const DESKTOP_H = 700
  const useScaledCanvas = !portraitTable && !compactTable && tableOuterBox.w > 0 && tableOuterBox.h > 0
  const padTopPx = casinoV2 ? 64 : 12
  const padBotPx = 56
  const padSidePx = 92 // clears left/right docks cleanly even with the sidebar open
  const tableScale = useScaledCanvas
    ? Math.max(0.32, Math.min(1.35, (tableOuterBox.w - padSidePx) / DESKTOP_W, (tableOuterBox.h - padTopPx - padBotPx) / DESKTOP_H))
    : 1
  // Flight/board coordinate space matches the unscaled inner canvas when scaled.
  const logicalTableW = useScaledCanvas ? DESKTOP_W : tableBox.w
  const logicalTableH = useScaledCanvas ? DESKTOP_H : tableBox.h
  // Board cards: one line that fits between the side seats on a portrait phone.
  const boardW = portraitTable ? 37 : compactTable ? 40 : 62
  const boardH = portraitTable ? 52 : compactTable ? 56 : 88
  const chipOffset = (l: number, tp: number): { x: number; y: number; py?: number } => portraitTable ? portraitBetOffset(l, tp) : betOffset(l, tp)
  const potPos = portraitTable ? PORTRAIT_POT : POT_POS
  // Phones (portrait AND landscape): the side docks fold into a popover under the top bar
  // (⋮ in the header) — on the short landscape felt they covered the side seats + the HUD.
  const popDock = portraitTable || compactTable
  const crowdedDock = !popDock && compactTable && gs.seats.length >= 7
  const [toolsOpen, setToolsOpen] = useState(false)
  // Portrait thumb bar: the sizing panel slides up above the three big buttons.
  const [raiseOpen, setRaiseOpen] = useState(false)
  // Side docks — the "how does this work" tip on the look-at-a-player tool (tap to show).
  const [lookTip, setLookTip] = useState(false)
  useEffect(() => { if (!lookTip) return; const tm = setTimeout(() => setLookTip(false), 2600); return () => clearTimeout(tm) }, [lookTip])
  // The hero coach cards can be folded into a pill (remembered across hands/sessions).
  const [coachMin, setCoachMin] = useState(() => { try { return localStorage.getItem('yp_coach_min') === '1' } catch { return false } })
  const setCoachMinimized = (v: boolean) => { setCoachMin(v); try { localStorage.setItem('yp_coach_min', v ? '1' : '0') } catch { /* ignore */ } }
  const heroPanelHoverRef = useRef(false)

  // ─── Angry Coach mode ──────────────────────────────────────────────────────
  // Toggle on → each decision that disagrees with the coach triggers an escalating
  // scold (siren + the angry-coach image, levels 1→3). Three aligned decisions in a
  // row calm him back down. The game freezes during the scold (we intercept the
  // action, show the coach panel, then replay the move once you dismiss it).
  const [angryMode, setAngryMode] = useState(false)
  const angryModeRef = useRef(false)
  const [angerLevel, setAngerLevel] = useState(0)
  const angerLevelRef = useRef(0)
  const goodStreakRef = useRef(0)
  const [angry, setAngry] = useState<{ level: number; phase: 'alarm' | 'message' } | null>(null)
  const angryActiveRef = useRef(false)
  const angryWaitingRef = useRef(false)
  const angryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingHeroActionRef = useRef<{ action: string; amount: number } | null>(null)
  const coachOpenRef = useRef(false) // mirrors coachOpen so the tournament clock can read it
  // Coach "details" view, driven by the panel's DETAILS button and the W shortcut
  // (W: coach → details → closed).
  const [coachDetails, setCoachDetails] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const coachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visionRef = useRef(true)
  const rangeRef = useRef<Record<number, RangeWeights>>({})
  const rangeMetaRef = useRef<Record<number, { move: string; effect: string }>>({})
  // Per-seat HISTORY of range snapshots (one per action) so the hover popup can
  // replay the "film" of how that player's range narrowed across the hand.
  const rangeHistoryRef = useRef<Record<number, RangeStep[]>>({})
  // ── Live Range HUD: one line per voluntary action, per seat, for the current hand (lib/rangeHud) ──
  const hudLinesRef = useRef<Record<number, HudLine[]>>({})
  const [rangeHud, setRangeHud] = useState<boolean>(() => { try { return localStorage.getItem('yourpoker_range_hud') === '1' } catch { return false } })
  const rangeHudRef = useRef(rangeHud)
  const [hudPop, setHudPop] = useState<Record<number, { n: number; style: 'active' | 'folded'; out?: boolean }>>({})
  const hudNonce = useRef(0)
  const popHud = (idx: number, style: 'active' | 'folded') => {
    const n = ++hudNonce.current
    setHudPop(p => ({ ...p, [idx]: { n, style } }))
    // Fade out IN PLACE first (the seat keeps its raised z-index while it fades, so no bet chip
    // pops over the text), then drop the entry.
    setTimeout(() => setHudPop(p => (p[idx]?.n === n ? { ...p, [idx]: { ...p[idx], out: true } } : p)), 3000)
    setTimeout(() => setHudPop(p => (p[idx]?.n === n ? (({ [idx]: _, ...rest }) => rest)(p) : p)), 3300)
  }
  const toggleRangeHud = () => {
    const v = !rangeHudRef.current
    rangeHudRef.current = v; setRangeHud(v); if (!v) setHudPop({})
    try { localStorage.setItem('yourpoker_range_hud', v ? '1' : '0') } catch { /* private mode */ }
  }
  // Opponent range popup kept open while the cursor is over it (so the scrubber is
  // usable); a short grace timer lets the cursor travel from the cards to the popup.
  const [oppPanelHover, setOppPanelHover] = useState(false)
  const oppPanelHoverRef = useRef(false)
  const rangeFilmRef = useRef(false) // mirrors rangeFilmOpen for timer reads
  // When the film is "pinned" (the user clicked it or pressed Space) it stays open
  // even if the mouse leaves its zone — only the ✕ / Échap closes it then.
  const [filmPinned, setFilmPinned] = useState(false)

  const gsRef = useRef<GState>(gs)
  // Bumped on every flow transition (revive / exit-sim / stop / next-hand) so a
  // deferred street-transition timer (showdown/dealCommunity) from a previous
  // context bails instead of mutating the wrong game state. Pause does NOT bump
  // it — paused transitions must still resolve, exactly as before.
  const flowGenRef = useRef(0)
  // All-in cinematic in progress: the board is pre-drawn from the real deck; the hand
  // resolves (showdown + chip transfer) ONCE, when the overlay ends or is skipped.
  interface Cine { gen: number; players: CinePlayer[]; deck: Card[]; community: Card[]; known: number; dealt: Phase[] }
  const [cine, setCine] = useState<Cine | null>(null)
  const cineRef = useRef<Cine | null>(null)
  const allInCinematic = useFxStore(s => s.allInCinematic)
  const toggleAllInCinematic = useFxStore(s => s.toggleAllInCinematic)
  const cineAllowedRef = useRef(false)
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nextHandTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dealTimeoutsRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const sitOutRef = useRef(false)
  // Per-seat "mood" for Human-style players (-1 tilted … 0 neutral … +1 confident).
  const moodRef = useRef<Record<number, number>>({})
  const chipIdRef = useRef(0)
  const currentHandActionsRef = useRef<HistoryAction[]>([])
  const handStartStacksRef = useRef<Record<number, number>>({})
  const tableRef = useRef<HTMLDivElement>(null)

  useEffect(() => { gsRef.current = gs }, [gs])

  // Auto-start a custom scenario (from SetupPositionPage) once, on mount. The guard
  // is checked when the timer FIRES (not when scheduled) so React StrictMode's
  // mount→cleanup→remount in dev can't cancel it permanently.
  const scenarioStartedRef = useRef(false)
  useEffect(() => {
    if (!cfg.scenario) return
    const t = setTimeout(() => {
      if (scenarioStartedRef.current) return
      scenarioStartedRef.current = true
      startScenario(cfg.scenario as ScenarioCfg, cfg.playLive !== false)
    }, 250)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Tournament CLOCK — levels rise on a real timer; the field shrinks with level
  // progress. Frozen while paused / once the hero is out.
  useEffect(() => {
    if (!tournament) return
    const id = setInterval(() => {
      const t = tourRef.current
      // Frozen while paused, busted, OR while you're studying (coach card open over
      // your cards) — like calling a clock-pause to think; blinds won't go up.
      if (gsRef.current.paused || t.busted || coachOpenRef.current || rangeFilmRef.current) return
      if (t.secondsLeft > 0) t.secondsLeft -= 1
      // The level keeps ADVANCING past the last printed level (blinds clamp to the top
      // level via tourBlinds()), so levelFloat keeps rising and the field keeps shrinking
      // to the final table instead of freezing at the last level (it used to stick ~13).
      if (t.secondsLeft <= 0) {
        t.levelIdx += 1; t.secondsLeft = tournament.levelMinutes * 60; setTourLevelIdx(t.levelIdx)
      }
      if (!t.finalTable) {
        const lf = t.levelIdx + (1 - t.secondsLeft / Math.max(1, tournament.levelMinutes * 60))
        const fm = fieldRemaining(tournament.field, lf)
        if (fm <= tournament.tableSize) t.finalTable = true
        else t.playersLeft = Math.max(tournament.tableSize, fm)
      }
      if (t.finalTable) t.playersLeft = gsRef.current.seats.filter(s => !s.isEliminated && (s.stack > 0 || s.isHero || s.isAllIn)).length
      setTourHud({ playersLeft: t.playersLeft, secondsLeft: t.secondsLeft })
    }, 1000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tournament])

  // Fast-forward only: bots act in ~0 real time, so the level clock would barely
  // move while a realistic number of hands flies by. Charge each skipped decision
  // its "virtual" think time (~1.5s/player) to the level clock, so blinds rise at
  // the same hands-per-level rate as live play. (Hero's own thinking is real time
  // and is already counted by the 1-second ticker above.)
  function consumeTourTime(secs: number) {
    if (!tournament) return
    const t = tourRef.current
    if (t.busted || gsRef.current.paused) return
    t.secondsLeft -= secs
    // Level keeps advancing past the last printed level (blinds clamp) so the field
    // keeps converging to the final table — see the clock above.
    while (t.secondsLeft <= 0) {
      t.levelIdx += 1
      t.secondsLeft += tournament.levelMinutes * 60
      setTourLevelIdx(t.levelIdx)
    }
    if (!t.finalTable) {
      const lf = t.levelIdx + (1 - t.secondsLeft / Math.max(1, tournament.levelMinutes * 60))
      const fm = fieldRemaining(tournament.field, lf)
      if (fm <= tournament.tableSize) t.finalTable = true
      else t.playersLeft = Math.max(tournament.tableSize, fm)
    }
    if (t.finalTable) t.playersLeft = gsRef.current.seats.filter(s => !s.isEliminated && (s.stack > 0 || s.isHero || s.isAllIn)).length
    setTourHud({ playersLeft: t.playersLeft, secondsLeft: t.secondsLeft })
  }

  // Persist a CASH session when leaving the table (quit / sidebar nav / unmount).
  // Tournaments persist at bust/win instead, so they're skipped here.
  useEffect(() => {
    return () => { if (!tournament) persistCash() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Auto-start once on mount when arriving from a setup screen — the player already
  // clicked "Lancer" / "Confirmer & Commencer", so no extra "Démarrer" step. A bare
  // /game (no router state) keeps the idle overlay; scenarios and resumed tables
  // start through their own effects.
  const autoStartedRef = useRef(false)
  useEffect(() => {
    if (!config || cfg.scenario || cfg.resume) return
    if (guestMode && useGuest.getState().handsPlayed >= GUEST_MAX_HANDS) { setGuestDone(true); return }
    const t = setTimeout(() => {
      if (autoStartedRef.current) return
      autoStartedRef.current = true
      startHand(createSeats(), randomDealer(), 0)
    }, 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Clear the live-game flag on unmount (it's raised at the first checkpoint, so the
  // guard only fires once a hand has actually started — never on an idle table).
  useEffect(() => {
    return () => { if (owner) setActiveFormat(null, owner) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Resume a paused session: rebuild the exact mid-hand state when present (same cards,
  // board, pot, bets, player to act, tournament clock), otherwise start the next hand cleanly.
  const resumedRef = useRef(false)
  useEffect(() => {
    const r = cfg.resume
    if (!r) return
    const tm = setTimeout(() => {
      if (resumedRef.current) return
      resumedRef.current = true
      if (tournament && r.tour) {
        tourRegisteredRef.current = true   // resuming a tournament already under way
        tourRef.current = { ...tourRef.current, ...(r.tour.ref as typeof tourRef.current) }
        if (typeof (r.tour.ref as any).buyIns === 'number' && (r.tour.ref as any).buyIns >= 1) tourBuyInsRef.current = (r.tour.ref as any).buyIns
        autoStartedRef.current = true
        setTourLevelIdx(tourRef.current.levelIdx)
        setTourHud({ playersLeft: tourRef.current.playersLeft, secondsLeft: tourRef.current.secondsLeft })
      }
      const liveGs = r.live?.gs as unknown as GState | undefined
      const canRestoreMidHand =
        !!liveGs &&
        (liveGs.phase === 'preflop' || liveGs.phase === 'flop' || liveGs.phase === 'turn' || liveGs.phase === 'river') &&
        Array.isArray(liveGs.seats) && liveGs.seats.length > 0 && Array.isArray(liveGs.deck)
      if (canRestoreMidHand && liveGs) {
        lastBoundaryRef.current = { seats: (r.seats as Seat[]).map(s => ({ ...s })), dealerIdx: r.dealerIdx, prevHandNum: r.prevHandNum }
        handStartStacksRef.current = { ...(r.live?.handStartStacks ?? {}) }
        currentHandActionsRef.current = [...((r.live?.handActions ?? []) as HistoryAction[])]
        const restoredRanges: Record<number, RangeWeights> = {}
        const savedRanges = r.live?.ranges ?? {}
        for (const s of liveGs.seats) {
          if (!s.isSittingOut) restoredRanges[s.idx] = savedRanges[s.idx] ? { ...savedRanges[s.idx] } : initRange()
        }
        rangeRef.current = restoredRanges
        rangeMetaRef.current = {}; rangeHistoryRef.current = {}
        hudLinesRef.current = {}; setHudPop({})
        if (sessionFormat && owner) setActiveFormat(sessionFormat, owner)
        const restored: GState = { ...liveGs, paused: false, autoRunning: true }
        setGs(restored)
        gsRef.current = restored
        // Keep history entry pointing to the resumable session on subsequent F5 reloads.
        if (sessionFormat) {
          try {
            const st = (window.history.state && typeof window.history.state === 'object') ? window.history.state : {}
            window.history.replaceState({ ...st, usr: resumeGame(sessionFormat) }, '')
          } catch { /* ignore */ }
        }
        processNextAction(restored)
        return
      }
      startHand(r.seats as Seat[], r.dealerIdx, r.prevHandNum)
    }, 180)
    return () => clearTimeout(tm)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── Helpers ─────────────────────────────────────────────────────────────
  function getSeatPosPct(idx: number, total: number): { left: string; top: string; transform: string } {
    if (portraitTable) return portraitSeatPos(((idx - selectedSeat) + total) % total, total)
    // Hero always at bottom center (index maps to anglular position)
    // seats are ordered: hero at bottom, others clockwise
    const heroLocal = selectedSeat
    const offset = ((idx - heroLocal) + total) % total
    const angle = (offset / total) * 2 * Math.PI + Math.PI / 2

    // Ellipse radii in percent of container — seats sit just outside the felt.
    // Tighter on a compact (phone-landscape) table so the scaled-down panels don't clip.
    const rx = compactTable ? 45 : 45
    const ry = compactTable ? 39 : 40
    const cx = 50, cy = compactTable ? 47 : 49
    const x = cx + rx * Math.cos(angle)
    let y = cy + ry * Math.sin(angle)
    // Lift the hero (offset 0, bottom-centre) above the floating action bar.
    // Combined with the table container's bottom clearance, this keeps name/stack/BB visible on short laptop viewports.
    if (offset === 0) y -= compactTable ? 11 : 7
    // Short phone felt: the top seats sit up on the rim, right under their cards.
    if (compactTable && y < 20) y -= 2
    return { left: `${x}%`, top: `${y}%`, transform: 'translate(-50%,-50%)' }
  }

  /** Postflop HUD line: the range's families on the board, one short line ("Top paire (9x) 34 %, Tirage couleur ♦ 18 %"). */
  function hudCatsText(cats: HudCat[]): string {
    if (!cats.length) return '—'
    return cats.map(c => `${t(`hud.cat.${c.k}`, { r: c.r ?? '' })}\u00a0${c.p}\u202f%`).join(', ')
  }

  /** Live Range HUD bubble of one seat — a child of its SeatPanel, anchored TOWARDS the table centre
   *  with a clear gap so it never covers the avatar / name: left-side seats → to the right of the panel,
   *  right-side seats → to its left, top seats → below it, bottom (hero) seat → above its cards.
   *  `k` = the panel's own scale (compact / portrait): the bubble is counter-scaled to stay readable. */
  function hudBubble(idx: number, pos: { left: string; top: string }, k: number): React.ReactNode {
    const v = hudPop[idx], lines = hudLinesRef.current[idx]
    if (!rangeHud || noHelp || !v || !lines?.length) return null
    const x = parseFloat(pos.left), y = parseFloat(pos.top)
    // Where the bubble opens, always towards the felt and off every avatar:
    //  - flank seats of the middle band → beside the panel (inner side);
    //  - LOW flank seats (next to the hero, e.g. CO / SB at 8-9 max) → ABOVE their own cards,
    //    flush with their inner edge — beside them it landed on the hero's cards / badge;
    //  - top seats → below the panel; the hero → well above his hole cards.
    const side: 'L' | 'R' | 'T' | 'B' = x < 33 ? 'L' : x > 67 ? 'R' : y < 50 ? 'T' : 'B'
    const low = (side === 'L' || side === 'R') && y >= 62
    const g = (px: number) => `calc(100% + ${px / k}px)`
    const upper = y < 50                                   // side seats of the upper half grow downwards
    const box: React.CSSProperties =
      low ? { bottom: g(8), ...(side === 'L' ? { left: 0 } : { right: 0 }) }
      : side === 'L' ? { left: g(10), ...(upper ? { top: 80 } : { bottom: 0 }) }
      : side === 'R' ? { right: g(10), ...(upper ? { top: 80 } : { bottom: 0 }) }
      : side === 'T' ? { top: g(8), left: '50%' }
      : portraitTable ? { bottom: g(8), left: '50%' }      // portrait: no room beside the hero → just above his cards
      : { left: g(10), top: 80 }                           // landscape: RIGHT of the hero's cards, clear of POT TOTAL
    const heroSide = side === 'B' && !portraitTable
    const origin = low ? (side === 'L' ? 'left bottom' : 'right bottom')
      : side === 'L' ? (upper ? 'left top' : 'left bottom') : side === 'R' ? (upper ? 'right top' : 'right bottom')
      : side === 'T' ? 'center top' : heroSide ? 'left bottom' : 'center bottom'
    const folded = v.style === 'folded'
    // The latest line always shows its WHOLE range; an earlier line keeps its range only when it is
    // short (a tight open, a 3-bet) — a wide limp / call earlier in the hand collapses to « label + % ».
    const shown = hudVisible(lines)
    const hiShown = shown.reduce((h, l, i) => (l.fold ? h : i), -1)
    return (
      <motion.div key="hud" className="absolute pointer-events-none" style={{ ...box, transform: heroSide ? 'translateY(-100%)' : side === 'T' || side === 'B' ? 'translateX(-50%)' : undefined }}
        initial={{ opacity: 0 }} animate={{ opacity: v.out ? 0 : folded ? 0.85 : 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
        <div className={`flex flex-col gap-1 overflow-visible rounded-xl border px-2.5 py-1.5 shadow-2xl ${folded ? 'border-white/15 bg-[#1a1d24]/95 grayscale' : 'border-emerald-400/45 bg-[#06130f]/95'}`}
          style={{ width: 'max-content', maxWidth: heroSide ? 'min(190px, 15vw)' : portraitTable ? (side === 'L' || side === 'R' ? 'min(185px, 47vw)' : side === 'B' ? 'min(190px, 48vw)' : 'min(210px, 54vw)') : 270, whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 11, transform: k !== 1 ? `scale(${1 / k})` : undefined, transformOrigin: origin, textAlign: 'left' }}>
          {folded && <span className="self-start inline-block px-1.5 py-[1px] rounded bg-white/10 text-[9px] font-bold uppercase tracking-wider text-white/55">{t('hud.folded')}</span>}
          {shown.map((l, i) => {
            const on = i === hiShown && !folded
            const detail = i === hiShown                       // only the latest action is spelled out
            return (
              <div key={i} className={`leading-[1.4] ${on ? 'text-white' : 'text-white/45'}`}>
                <span className={`font-black ${l.fold ? 'text-red-300/70' : on ? 'text-emerald-300' : ''}`}>{l.label}</span>
                {!l.fold && !detail && <span className="font-semibold"> · {l.pct}{'\u202f'}%</span>}
                {!l.fold && detail && <span className={`ml-1 inline-block leading-none px-1 py-[2px] rounded text-[9px] font-bold align-[1px] ${on ? 'bg-emerald-400/15 text-emerald-200/90' : 'bg-white/5 text-white/40'}`}>{t('hud.pct', { pct: l.pct })}</span>}
                {!l.fold && detail && <span className="font-semibold tracking-tight"> : {l.all ? t('hud.all') : l.cats ? hudCatsText(l.cats)
                  : splitBroadwayMarkers(l.text).map((part, j) => part.mark
                    ? <span key={j} className={on ? 'text-amber-200/90' : ''} style={{ fontSize: '0.78em' }}>{part.t}</span>
                    : <span key={j}>{part.t}</span>)}</span>}
              </div>
            )
          })}
        </div>
      </motion.div>
    )
  }

  // Fire a short GPU chip flight from a player's seat toward their bet zone on action.
  function fireActionChips(seatIdx: number, amount: number, total: number) {
    if (!casinoV2 || amount <= 0 || fastFwdRef.current) return
    const pos = getSeatPosPct(seatIdx, total)
    const fromX = parseFloat(pos.left), fromY = parseFloat(pos.top)
    const off = chipOffset(fromX, fromY)
    const id = chipIdRef.current++
    const flight: ChipFlight = { id, fromX, fromY, toX: fromX + off.x, toY: fromY + off.y, amount, kind: 'action' }
    setChipFlights(f => [...f, flight])
    setTimeout(() => setChipFlights(f => f.filter(c => c.id !== id)), 350)
  }

  // Collect a player's committed bet stack and slide it into the central pot.
  // The stack starts beside the seat (same spot the live bet stack is drawn)
  // and travels to the pot, where it merges into the displayed pot chips.
  function fireStackToPot(fromSeatIdx: number, amount: number, total: number, startDelay = 0) {
    if (amount <= 0) return
    setTimeout(() => {
      const id = chipIdRef.current++
      const seatPos = getSeatPosPct(fromSeatIdx, total)
      const fromX = parseFloat(seatPos.left)
      const fromY = parseFloat(seatPos.top)
      const off = chipOffset(fromX, fromY)
      const flight: ChipFlight = {
        id, fromX: fromX + off.x, fromY: fromY + off.y,
        toX: potPos.x, toY: potPos.y, amount, kind: 'collect',
      }
      setChipFlights(f => [...f, flight])
      setTimeout(() => setChipFlights(f => f.filter(c => c.id !== id)), casinoV2 ? 530 : 750)
    }, startDelay)
  }

  // Collect every live bet on the table into the pot, staggered so the stacks
  // visibly file in one after another before merging. Returns the time (ms) until
  // the LAST collected stack lands in the pot, so callers can sequence the payout
  // AFTER the collection finishes (never overlapping the two animations).
  const COLLECT_FLIGHT_MS = 600   // matches the 'collect' flight transition (0.6s)
  function collectBetsToPot(seats: Seat[]): number {
    let delay = 0
    let lastStart = -1
    seats.forEach(s => {
      if (s.bet > 0) { fireStackToPot(s.idx, s.bet, seats.length, delay); lastStart = delay; delay += 110 }
    })
    return lastStart < 0 ? 0 : lastStart + COLLECT_FLIGHT_MS
  }

  function fireStackToWinner(toSeatIdx: number, amount: number, total: number, startDelay = 0) {
    if (amount <= 0) return
    setTimeout(() => {
      const id = chipIdRef.current++
      const seatPos = getSeatPosPct(toSeatIdx, total)
      const toX = parseFloat(seatPos.left)
      const toY = parseFloat(seatPos.top)
      const flight: ChipFlight = {
        id, fromX: potPos.x, fromY: potPos.y,
        toX, toY, amount, kind: 'payout',
      }
      setChipFlights(f => [...f, flight])
      setTimeout(() => setChipFlights(f => f.filter(c => c.id !== id)), 850)
    }, startDelay)
  }

  function recordAction(action: Omit<HistoryAction, 'potAfter'>, pot: number) {
    currentHandActionsRef.current.push({ ...action, potAfter: pot })
  }

  function saveCurrentHand(finalGs: GState) {
    // In a "Revive" sandbox we don't persist to history nor auto-deal a new
    // hand — the showdown is reached, so prompt to replay or quit the sim.
    if (simModeRef.current) { setSimResult(finalGs); return }
    updateMoods(finalGs)
    const heroSeat = finalGs.seats.find(s => s.isHero)
    const heroBefore = handStartStacksRef.current[heroSeat?.idx ?? -1] ?? 0
    const heroAfter = heroSeat?.stack ?? 0
    const heroProfit = bbAmt > 0 ? Math.round(((heroAfter - heroBefore) / bbAmt) * 10) / 10 : 0
    const heroChipDelta = heroSeat ? Math.round(heroAfter - heroBefore) : 0
    const winnerNames = finalGs.winners.map(wi => finalGs.seats[wi]?.name ?? '?')

    // Wallet / Guest escrow sync — guarded by handNum so a re-render/F5 never double-credits.
    if (creditedHandRef.current !== finalGs.handNum) {
      creditedHandRef.current = finalGs.handNum
      if (guestMode) {
        useGuest.getState().recordHand(heroChipDelta)
        if (useGuest.getState().handsPlayed >= GUEST_MAX_HANDS) {
          setGuestDone(true)
        }
      } else if (!tournament && owner && heroChipDelta !== 0) {
        useWallet.getState().applyCashDelta(heroChipDelta)
      }
    }

    // 🔊 win / loss sting — only when the hero actually had a result this hand.
    if (heroSeat) {
      if (finalGs.winners.includes(heroSeat.idx) && heroProfit > 0) playSound('win')
      else if (heroProfit <= -1) playSound('lose')
    }

    const record: HandHistoryRecord = {
      id: Date.now(),
      handNum: finalGs.handNum,
      date: new Date(),
      players: finalGs.seats.map(s => ({
        idx: s.idx,
        name: s.name,
        isHero: s.isHero,
        position: s.position,
        startStack: handStartStacksRef.current[s.idx] ?? s.stack,
        endStack: s.stack,
        holeCards: s.holeCards,
        isFolded: s.isFolded,
        isWinner: finalGs.winners.includes(s.idx),
        level: s.level, seatType: s.seatType,
      })),
      board: finalGs.community,
      actions: [...currentHandActionsRef.current],
      // The live pot is already 0 here (awarded to the winner), so take the real
      // size from the largest recorded pot during the hand.
      finalPot: currentHandActionsRef.current.reduce((m, a) => Math.max(m, a.potAfter), finalGs.pot),
      sb: sbAmt,
      bb: bbAmt,
      heroProfit,
      winnerNames,
      icmTighten: handIcmRef.current.icm,
      hiddenProfiles: cfg.hideProfiles || undefined,
      readLevels: cfg.hideProfiles ? tagLevels(playerTagsRef.current) : undefined,
      frequentLimpers: handFreqLimpersRef.current.length ? handFreqLimpersRef.current : undefined,
      tableStyle: cfg.tableStyle,
      coachMode: useFxStore.getState().coachMode,
      exploitProfiles: useFxStore.getState().coachMode === 'exploit' ? exploitReads(finalGs.seats) : undefined,
    }
    handHistoryRef.current = [...handHistoryRef.current, record]
    // Update the session limp stats with this hand, for the NEXT hand's read.
    {
      let top = bbAmt, raised = false
      const limped = new Set<number>()
      for (const a of record.actions) {
        if (a.phase !== 'preflop' || a.seatIdx < 0 || a.actionType === 'SB' || a.actionType === 'BB') continue
        if (a.amount > top + 1e-6 && a.actionType !== 'CALL') { top = a.amount; raised = true }
        else if (a.actionType === 'CALL' && !raised) limped.add(a.seatIdx)
      }
      record.players.forEach(p => {
        if (p.isHero || (p.holeCards[0] === null && p.holeCards[1] === null)) return
        const st = limpStatsRef.current[p.idx] ?? { hands: 0, limps: 0 }
        limpStatsRef.current[p.idx] = { hands: st.hands + 1, limps: st.limps + (limped.has(p.idx) ? 1 : 0) }
      })
      handFreqLimpersRef.current = Object.entries(limpStatsRef.current)
        .filter(([, st]) => st.hands >= 4 && st.limps / st.hands >= 0.35).map(([k]) => Number(k))
    }
    // …and the profiler's stats (the NEXT hand reads them).
    accumulateHand(profileCountsRef.current,
      idx => { const pl = record.players.find(x => x.idx === idx); return pl ? `${idx}:${pl.name}` : null },
      record.players.map(pl => ({ idx: pl.idx, isHero: pl.isHero, dealt: pl.holeCards[0] !== null || pl.holeCards[1] !== null, foldedAtEnd: pl.isFolded })),
      record.actions, bbAmt)
    setProfileVersion(v => v + 1)
    setHandHistory(handHistoryRef.current)
    currentHandActionsRef.current = []
    // Tournament: if the hero just busted (freezeout), finish the tournament with
    // their placement + prize, and SAVE the session. Re-entry is offered after.
    if (tournament && !tourRef.current.busted && heroIsBusted(finalGs)) {
      tourRef.current.busted = true
      const place = Math.max(2, tourRef.current.playersLeft || tournament.field)
      const prize = prizeForPlace(place, tourPayouts())
      setTourResult({ place, prize })
      persistTournament(place, prize)
      return
    }
    scheduleNextHand()
  }

  // Persist a finished session to the history store (highlights only). Tournament
  // ends on bust/win; cash ends on leaving the table.
  function persistTournament(place: number, prize: number) {
    if (!tournament || savedSessionRef.current || !owner) return
    savedSessionRef.current = true
    if (prize > 0) useWallet.getState().creditPrize(prize)
    clearResumable('tournament', owner)   // the tournament is over — nothing left to resume
    setActiveFormat(null, owner)
    // A re-entry made an earlier bust record obsolete → remove it so history keeps ONE
    // record reflecting the FINAL bullet, with the net accounting for every buy-in paid.
    if (prevTourSessionIdRef.current != null) { deleteSession('tournament', prevTourSessionIdRef.current, owner); prevTourSessionIdRef.current = null }
    const saved = saveSession('tournament',
      { title: t('sess.tourTitle', { buyIn: tournament.buyIn, n: tournament.field }),
        subtitle: `${place === 1 ? t('sess.tourWinner') : t('sess.tourElim', { place })} · ${prize > 0 ? `+$${prize.toLocaleString()}` : t('sess.tourNoPrize')}`,
        resultBB: prize - tournament.buyIn * tourBuyInsRef.current },
      handHistoryRef.current, owner)
    prevTourSessionIdRef.current = saved?.id ?? null
  }
  function persistCash() {
    if (guestMode || !owner || tournament || savedSessionRef.current || handHistoryRef.current.length === 0) return
    savedSessionRef.current = true
    const netBB = Math.round(handHistoryRef.current.reduce((s, h) => s + (h.heroProfit || 0), 0) * 10) / 10
    saveSession('cash',
      { title: isScenario ? t('sess.cashScenario') : t('sess.cashTitle', { n: numPlayers, sb: cfg.sb, bb: cfg.bb }),
        subtitle: t('sess.cashSubtitle', { sign: netBB > 0 ? '+' : '', bb: netBB, count: handHistoryRef.current.length }),
        resultBB: netBB, currency: cfg.currency },   // so the replay formats €/DH, not a stale "$"
      handHistoryRef.current, owner)
  }

  // ─── Blind / seat setup ──────────────────────────────────────────────────
  function findBlinds(seats: Seat[], dealerIdx: number): { sbIdx: number; bbIdx: number } {
    // In a TOURNAMENT an absent (sit-out) player is still blinded — they post SB/BB/ante
    // and auto-fold, so they bleed down and bust like real life (no immortal deep run).
    // In cash, sitting out genuinely sits you out (no blinds).
    const isLive = (s?: Seat) => !!s && !s.isEliminated && s.stack > 0 && (!!tournament || !s.isSittingOut)
    const active = seats.filter(isLive)
    const n = active.length
    // Fewer than 2 active players (e.g. you sit out heads-up): never charge a
    // sitting-out player — point both blinds at the lone active seat.
    if (n < 2) { const only = active[0]?.idx ?? dealerIdx; return { sbIdx: only, bbIdx: only } }
    // SB/BB are the next LIVE seats after the button — SKIP eliminated/empty seats.
    // (At a final table players bust without replacement, so dealer+1 / dealer+2 by raw
    // index can land on an empty seat → blinds never posted. This walks to live seats.)
    const nextLive = (from: number) => { let i = (from + 1) % seats.length, g = 0; while (g++ < seats.length && !isLive(seats[i])) i = (i + 1) % seats.length; return i }
    if (n === 2) {
      // HU: dealer is SB (or, if the button sits on a dead seat, the first live seat).
      const sb = isLive(seats[dealerIdx]) ? dealerIdx : active[0].idx
      const bb = active.find(s => s.idx !== sb)?.idx ?? nextLive(sb)
      return { sbIdx: sb, bbIdx: bb }
    }
    const sbIdx = nextLive(dealerIdx)
    const bbIdx = nextLive(sbIdx)
    return { sbIdx, bbIdx }
  }

  function createSeats(): Seat[] {
    const stack = stackBB * bbAmt
    const positions = POS[numPlayers] ?? POS[6]
    const botNames = { ...BNAMES }
    const usedNames: Set<string> = new Set()

    return Array.from({ length: numPlayers }, (_, i) => {
      const isHero = i === selectedSeat
      let name: string
      let level: number
      let seatType: 'bot' | 'human' = 'bot'

      if (isHero) {
        name = heroName
        level = 0
      } else {
        const slotIdx = i < selectedSeat ? i : i - 1
        const slot = slots[slotIdx] ?? { type: 'bot', level: 2 }
        seatType = slot.type === 'human' ? 'human' : 'bot'
        // Clamp to the 3 bot tiers; a human plays on a Pro base + a live mood.
        level = Math.max(1, Math.min(3, slot.level ?? 2))
        const pool = seatType === 'human' ? HUMAN_NAMES : cfg.hideProfiles ? NEUTRAL_NAMES : (botNames[level as keyof typeof botNames] ?? botNames[2])
        const available = pool.filter(n => !usedNames.has(n))
        name = available.length > 0
          ? available[Math.floor(Math.random() * available.length)]
          : `Bot ${i + 1}`
        usedNames.add(name)
      }

      const slotStackBB = isHero ? undefined : slots[i < selectedSeat ? i : i - 1]?.stackBB
      return {
        idx: i, name, isHero, stack: slotStackBB ? Math.round(slotStackBB) * bbAmt : stack, level, seatType,
        holeCards: [null, null], cardsFaceUp: isHero,
        bet: 0, totalBet: 0, isFolded: false, isAllIn: false,
        isActive: false, lastAction: null,
        position: positions[i] ?? `S${i+1}`,
        isDealer: false, isSB: false, isBB: false,
        isEliminated: false, isSittingOut: false,
      }
    })
  }

  function updateSeatsForHand(seats: Seat[], dealerIdx: number): Seat[] {
    // Decide who is dealt out this hand: the hero if they chose to sit out, and
    // anyone with no chips left (busted / eliminated). Sitting-out players start
    // the hand "folded" so every action/contention filter skips them.
    const rebuy = !tournament ? cfg.autoRebuyBB : undefined
    const prepared = seats.map(s => {
      // Live cash: a busted bot re-buys straight away (40-60 BB on the Marrakech preset).
      const re = rebuy && !s.isHero && s.seatType === 'bot' && (s.stack <= 0 || s.isEliminated)
        ? { stack: Math.round(rebuy[0] + Math.random() * (rebuy[1] - rebuy[0])) * bbAmt, isEliminated: false }
        : null
      const t = re ? { ...s, ...re } : s
      return { ...t, isSittingOut: (t.isHero && sitOutRef.current) || t.stack <= 0 || t.isEliminated }
    })
    const { sbIdx, bbIdx } = findBlinds(prepared, dealerIdx)
    const aliveIdxs = prepared.filter(s => !s.isSittingOut).map(s => s.idx)
    const activeCount = Math.max(2, aliveIdxs.length)
    const positions = POS[activeCount] ?? POS[numPlayers] ?? POS[6]
    const n = prepared.length
    const posByIdx: Record<number, string> = {}
    if (aliveIdxs.length > 0) {
      let step = 0
      for (let off = 0; off < n; off++) {
        const idx = (dealerIdx + off) % n
        if (!prepared[idx].isSittingOut) {
          posByIdx[idx] = positions[step] ?? `S${idx + 1}`
          step++
        }
      }
    }
    return prepared.map((s, i) => ({
      ...s,
      isDealer: i === dealerIdx,
      isSB: i === sbIdx,
      isBB: i === bbIdx,
      // Position is relative to the dealer button among ALIVE players (so HU final table is BTN/SB & BB).
      position: posByIdx[i] ?? (positions[((i - dealerIdx) % n + n) % n] ?? `S${i+1}`),
      holeCards: [null, null],
      bet: 0, totalBet: 0, actedLevel: -1,   // fresh hand → nobody has acted yet (else a stale
      // raise level from the previous hand blocks re-raising — "RAISE button missing" bug)
      isFolded: s.isSittingOut, isAllIn: false, fire: undefined,
      isActive: false, lastAction: null,
      cardsFaceUp: s.isHero && !s.isSittingOut,
      handStrength: undefined, handScore: undefined, isWinner: undefined,
    }))
  }

  // ─── Bot AI ──────────────────────────────────────────────────────────────
  // Anti-cheat: hand a bot a BLINDED view of the game — every other player's
  // hole cards are stripped, and the deck is emptied. A bot physically cannot
  // see opponents' cards or future board cards, no matter how the AI evolves.
  function blindStateForBot(state: GState, actingIdx: number): GState {
    return {
      ...state,
      deck: [],
      seats: state.seats.map(s =>
        s.idx === actingIdx ? s : { ...s, holeCards: [null, null] as [Card | null, Card | null] }),
    }
  }

  // Decision knobs for an archetype (all 0..1-ish).
  interface BotParams {
    betValue: number      // min made-hand strength to value-bet when checked to
    betFreqStrong: number // how often a value hand actually bets (vs trap-check)
    semiBluff: number     // freq to bet/raise draws as a semi-bluff
    bluff: number         // freq of a pure bluff
    raiseValue: number    // min strength to raise for value vs a bet
    callEdge: number      // strength margin above pot odds needed to call
    spew: number          // chance to ignore ranges (loose call) — tilt only
  }
  const BASE_PARAMS: Record<number, BotParams> = {
    1: { betValue: 0.62, betFreqStrong: 0.70, semiBluff: 0.15, bluff: 0.05, raiseValue: 0.82, callEdge: -0.06, spew: 0.10 }, // Amateur (loose-passive station)
    2: { betValue: 0.55, betFreqStrong: 0.86, semiBluff: 0.55, bluff: 0.08, raiseValue: 0.78, callEdge: 0.07, spew: 0 },     // Pro (solid TAG)
    3: { betValue: 0.52, betFreqStrong: 0.92, semiBluff: 0.66, bluff: 0.13, raiseValue: 0.74, callEdge: 0.04, spew: 0 },     // Expert (aggressive, balanced)
  }

  function decideBotAction(seat: Seat, state: GState): { action: string; amount: number } {
    const c1 = seat.holeCards[0], c2 = seat.holeCards[1]
    if (!c1 || !c2) return { action: 'FOLD', amount: 0 }

    const tier = Math.max(1, Math.min(3, seat.level))
    const posBonus = POS_BONUS[seat.position] ?? 0.75
    const toCall = state.currentBet - seat.bet
    // Priced in / pot-committed: a tiny call into a big pot (≈9:1+) — or a small bump
    // over what we've ALREADY put in this street — is mandatory, whatever the hand. No
    // one folds $12000 for $710. Overrides ONLY the fold (pre- & post-flop), never the
    // raise/call lines, so normal aggression is untouched. `effCall` caps at our stack
    // so a pot-committed short stack still calls all-in for the price.
    const effCall = Math.min(toCall, seat.stack)
    const effOdds = state.pot > 0 ? effCall / (state.pot + effCall) : 0
    const pricedIn = toCall > 0
      && (effOdds <= 0.10 || (seat.bet > 0 && effCall <= seat.bet * 0.30))
    const board = state.community.filter(Boolean) as Card[]
    const onBoard = board.length >= 3
    const strength = onBoard ? madeStrength([c1, c2], board) : (preflopStrength(c1, c2) * posBonus) / 10
    const draw = onBoard ? hasStrongDraw([c1, c2], board) : false
    const rand = Math.random()

    // Build params: bots use their tier; Humans use a Pro base modulated by mood.
    let p: BotParams = { ...BASE_PARAMS[tier] }
    if (seat.seatType === 'human') {
      const m = moodRef.current[seat.idx] ?? 0
      const tilt = Math.max(0, -m), conf = Math.max(0, m)
      p = { ...BASE_PARAMS[2] }
      p.betValue -= conf * 0.04
      p.bluff += tilt * 0.24 + conf * 0.05          // tilt/over-confidence → more bluffs
      p.semiBluff += tilt * 0.15
      p.callEdge -= tilt * 0.13                      // tilt → calls much looser
      p.raiseValue -= tilt * 0.08
      p.spew = tilt * 0.30                           // tilt → ignore ranges (loose calls)
    }

    // Sizing helpers (target "raise to" totals).
    const minTo = state.currentBet + state.minRaise
    const allInTo = seat.bet + seat.stack
    const roundBB = (x: number) => Math.max(bbAmt, Math.round(x / bbAmt) * bbAmt)
    const betTo = (frac: number) => Math.min(allInTo, roundBB(state.pot * frac))
    const raiseTo = (frac: number) => Math.min(allInTo, Math.max(minTo, state.currentBet + roundBB((state.pot + toCall) * frac)))
    const valueBetFrac = () => (strength >= 0.85 ? 0.78 : 0.62)
    const valueRaiseFrac = () => (strength >= 0.85 ? 0.95 : 0.65)

    // ── Pre-flop ── decision shared with the range estimator (preflopProbs), keyed
    // on how many raises have been made before us → open / 3-bet / 4-bet logic.
    if (!onBoard) {
      const psv = preflopStrength(c1, c2)            // 1..10 hand chart value
      // Count GENUINE raises (the bet level actually INCREASED), not action labels: a short
      // all-in CALL is labelled 'ALL-IN' (must NOT count — else everyone behind is wrongly
      // pushed into the vs-3bet tier) and a BB iso-raise is labelled 'BET' (must count).
      // Blinds excluded; maxTo starts at the BB, so only a bet-to above it is a raise.
      let maxTo = bbAmt, preRaises = 0, limpers = 0
      for (const a of currentHandActionsRef.current) {
        if (a.phase !== 'preflop' || a.seatIdx < 0 || a.actionType === 'SB' || a.actionType === 'BB') continue
        if (a.amount > maxTo + 1e-6) { preRaises++; maxTo = a.amount }
        else if (preRaises === 0 && a.actionType === 'CALL') limpers++
      }
      // Effective stack vs the deepest live opponent, and the REAL price of the call
      // (capped at our stack) — a big re-jam is called off on the pot odds.
      const oppDeep = Math.max(0, ...state.seats.filter(s => s.idx !== seat.idx && !s.isFolded && !s.isEliminated).map(s => s.stack + s.bet))
      const effBB = bbAmt > 0 ? Math.min(seat.stack + seat.bet, oppDeep) / bbAmt : 0
      const pp = preflopProbs(psv, posBonus, preRaises, tier, toCall, bbAmt > 0 ? toCall / bbAmt : 0,
        { key: handKeyFromCards(c1, c2), live: cfg.tableStyle === 'live', limpers, potOdds: effOdds, effBB })
      let acc = pp.aggr
      if (rand < acc) {
        const size = preRaises === 0 ? 0.8 : 0.9     // opens a touch smaller than re-raises
        return toCall === 0
          ? { action: 'BET', amount: raiseTo(size) }
          : { action: 'RAISE', amount: raiseTo(size) }
      }
      acc += pp.call
      if (rand < acc) return toCall > 0 ? { action: 'CALL', amount: toCall } : { action: 'CHECK', amount: 0 }
      acc += pp.check
      if (rand < acc) return { action: 'CHECK', amount: 0 }
      // Nothing to call (BB's option after a limp, or an all-in behind us for ≤ our bet):
      // seeing the flop is FREE — never fold the option, always check.
      if (toCall <= 0) return { action: 'CHECK', amount: 0 }
      return pricedIn ? { action: 'CALL', amount: effCall } : { action: 'FOLD', amount: 0 }
    }

    // ── Post-flop ──
    if (toCall === 0) {
      // Checked to us → bet for value, semi-bluff draws, or occasionally bluff.
      if (strength >= p.betValue) {
        if (rand < p.betFreqStrong) return { action: 'BET', amount: betTo(valueBetFrac()) }
        return { action: 'CHECK', amount: 0 } // trap
      }
      if (draw && rand < p.semiBluff) return { action: 'BET', amount: betTo(0.5) }
      if (rand < p.bluff) return { action: 'BET', amount: betTo(0.55) }
      return { action: 'CHECK', amount: 0 }
    }
    // Facing a bet/raise.
    if (strength >= p.raiseValue) return { action: 'RAISE', amount: raiseTo(valueRaiseFrac()) }       // value raise
    if (draw && rand < p.semiBluff * 0.7) return { action: 'RAISE', amount: raiseTo(0.8) }            // semi-bluff raise
    if (strength >= effOdds + p.callEdge) return { action: 'CALL', amount: effCall }                  // call with showdown value (effective price)
    if (draw && strength + 0.18 >= effOdds) return { action: 'CALL', amount: effCall }                // call the draw on the effective odds
    if (rand < p.spew) return { action: 'CALL', amount: toCall }                                      // tilt: loose call
    if (tier >= 2 && rand < p.bluff * 0.6) return { action: 'RAISE', amount: raiseTo(0.8) }           // occasional bluff raise
    return pricedIn ? { action: 'CALL', amount: effCall } : { action: 'FOLD', amount: 0 }              // never fold when pot-committed
  }

  // Update Human players' mood at the end of each hand: big losses tilt them
  // (looser/wilder), wins make them confident; moods drift back to neutral.
  function updateMoods(finalGs: GState) {
    finalGs.seats.forEach(s => {
      if (s.seatType !== 'human') return
      const start = handStartStacksRef.current[s.idx] ?? s.stack
      const deltaBB = bbAmt > 0 ? (s.stack - start) / bbAmt : 0
      let m = (moodRef.current[s.idx] ?? 0) * 0.7 // drift toward neutral
      if (deltaBB <= -15) m -= 0.5
      else if (deltaBB < 0) m -= 0.15
      else if (deltaBB >= 30) m += 0.3
      else if (deltaBB > 0) m += 0.1
      moodRef.current[s.idx] = Math.max(-1, Math.min(1, m))
    })
  }

  // Narrow a player's estimated range by the action they just took (Vision mode).
  function trackRange(seatIdx: number, action: string, currentGs: GState, amount?: number) {
    if (!visionRef.current) return
    const seat = currentGs.seats[seatIdx]
    if (!seat) return
    const cat: ActCat = action === 'FOLD' ? 'fold' : action === 'CHECK' ? 'check' : action === 'CALL' ? 'call' : 'aggr'
    const preflop = currentGs.phase === 'preflop'
    const board = currentGs.community.filter(Boolean) as Card[]
    const toCall = Math.max(0, currentGs.currentBet - seat.bet)
    const potOdds = toCall > 0 ? toCall / (currentGs.pot + toCall) : 0
    const phaseActs = currentHandActionsRef.current.filter(a => a.phase === currentGs.phase && a.seatIdx >= 0)
    const numCallers = phaseActs.filter(a => a.actionType === 'CALL').length
    let maxSeen = preflop ? bbAmt : 0, raisesSoFar = 0
    for (const a of phaseActs) {
      if (a.actionType === 'SB' || a.actionType === 'BB') { if (a.amount > maxSeen) maxSeen = a.amount; continue }
      if ((a.actionType === 'RAISE' || a.actionType === 'BET' || a.actionType === 'ALL-IN') && a.amount > maxSeen + 1e-6) {
        raisesSoFar++
        maxSeen = a.amount
      }
    }
    if (!rangeRef.current[seatIdx]) rangeRef.current[seatIdx] = initRange(board)
    // Seed the film with the starting range (all hands) as step 0 — keyed on the
    // HISTORY, not rangeRef (which may be pre-seeded with initRange at hand start).
    if (!rangeHistoryRef.current[seatIdx]) {
      rangeHistoryRef.current[seatIdx] = [{
        view: rangeView(rangeRef.current[seatIdx]), move: t('rev.startMove'),
        effect: t('rev.startEffect'), caption: t('rev.startCaption'),
      }]
    }
    // Build the action context ONCE and reuse it for the range update AND the
    // snapshot (so a clicked cell can be explained with the exact same inputs).
    const ctx = {
      preflop, board, toCall, potOdds,
      posBonus: POS_BONUS[seat.position] ?? 0.75,
      tier: cfg.hideProfiles ? (tagLevels(playerTagsRef.current)[seatIdx] ?? 2) : Math.max(1, Math.min(3, seat.level)),
      human: seat.seatType === 'human',
      mood: moodRef.current[seatIdx] ?? 0,
      priorRaises: raisesSoFar,
      live: cfg.tableStyle === 'live',
      limpers: preflop && raisesSoFar === 0 ? numCallers : 0,  // # of raises this player faced (0/1/2/≥3) → open/3-bet/4-bet logic
      // The PRICE in big blinds — a jam is a call-off, not a flat-call. The bots already
      // decide on it (preflopProbs priceBB); without it here the SHOWN range stayed wide
      // on exactly the spots that matter most (a 100bb shove).
      priceBB: preflop && bbAmt > 0 ? toCall / bbAmt : 0,
      // size of a BET or RAISE as a fraction of the pot before this action → a big size polarizes
      // the read (medium hands cut), a small one merges it (thin value included).
      // Use `amount` (actual committed bet target), NOT stale `seat.bet` (0 on first postflop bet!).
      betFrac: !preflop && cat === 'aggr' && currentGs.pot > 0 ? Math.max(0, (amount ?? seat.bet) - seat.bet) / currentGs.pot : undefined,
    }
    rangeRef.current[seatIdx] = applyAction(rangeRef.current[seatIdx], cat, ctx)
    const meta = actionSummary(cat, { preflop, numCallers, was3betPlus: cat === 'aggr' && raisesSoFar >= 1 })
    rangeMetaRef.current[seatIdx] = meta
    // Append this action's snapshot to the film (for the animated hover popup).
    const phaseLabel = t(preflop ? 'crit.phasePreflop' : board.length === 3 ? 'crit.phaseFlop' : board.length === 4 ? 'crit.phaseTurn' : 'crit.phaseRiver')
    const amt = amount ? ` ${money(amount)}` : ''
    const actLabel = action === 'FOLD' ? t('rev.actFold') : action === 'CHECK' ? t('rev.actCheck')
      : action === 'CALL' ? t('rev.actCall') + amt
      : action === 'ALL-IN' ? t('rev.actAllin') + amt
      : (action === 'BET' ? t('rev.actBet') : t('rev.actRaise')) + amt
    // Explicit "sizing read": a big bet polarizes the range (nuts/bluffs), a small one
    // caps it (thin value included) — make the lesson visible in the film.
    const sizingRead = ctx.betFrac !== undefined
      ? (ctx.betFrac >= 0.9 ? t('rev.sizeBig') : ctx.betFrac >= 0.45 ? t('rev.sizeMed') : t('rev.sizeSmall'))
      : ''
    ;(rangeHistoryRef.current[seatIdx] ??= []).push({
      view: rangeView(rangeRef.current[seatIdx]), move: meta.move, effect: meta.effect + sizingRead,
      caption: `${phaseLabel} · ${actLabel}`, ctx, observed: cat,
    })
    // Live Range HUD: write the narrowed range down as a new line (a first-action fold adds
    // nothing; a fold after acting adds a silent "Fold" line — no bubble).
    if ((['CHECK', 'CALL', 'BET', 'RAISE', 'ALL-IN', 'FOLD'] as string[]).includes(action)) {
      const street: Street = preflop ? 'preflop' : board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river'
      const step = hudStep(hudLinesRef.current[seatIdx], action as HudAction,
        hudLabel(action as HudAction, street, raisesSoFar, ctx.limpers), rangeRef.current[seatIdx], board)
      if (step) {
        ;(hudLinesRef.current[seatIdx] ??= []).push(step.line)
        if (step.pop && rangeHudRef.current && !noHelp) popHud(seatIdx, 'active')
      }
    }
  }

  // ─── Action execution ────────────────────────────────────────────────────
  function activatePlayer(seatIdx: number) {
    setGs(prev => ({
      ...prev,
      seats: prev.seats.map((s, i) => ({ ...s, isActive: i === seatIdx })),
    }))
  }

  function executeAction(seatIdx: number, action: string, rawAmount: number, currentGs: GState): GState {
    const seats = currentGs.seats.map(s => ({ ...s }))
    const seat = seats[seatIdx]
    if (!seat) return currentGs

    // Resolve the bet math + the incomplete-raise rule in the pure engine (the same
    // code tools/engine-bench.ts tests). It enforces re-opening (an illegal bet/raise
    // or an over-the-call all-in is demoted to a call) and the raise-level tracking.
    const r = resolveAction(
      { bet: seat.bet, stack: seat.stack, totalBet: seat.totalBet, actedLevel: seat.actedLevel, isFolded: seat.isFolded },
      action, rawAmount,
      { currentBet: currentGs.currentBet, minRaise: currentGs.minRaise, raiseLevel: currentGs.raiseLevel, lastFullBet: currentGs.lastFullBet },
    )
    seat.bet = r.bet; seat.stack = r.stack; seat.totalBet = r.totalBet; seat.actedLevel = r.actedLevel
    seat.isFolded = r.isFolded; seat.isAllIn = r.isAllIn
    seat.lastAction = r.lastAction
    seat.isActive = false
    action = r.action                       // effective base action (after any demotion) — drives sound + range tracking
    // All-in cinematic: the first all-in catches fire (orange); whoever pays it — or shoves
    // over it — lights up blue. Only an all-in made on THIS street counts as "to pay".
    if (!seat.fire && !seat.isFolded) {
      const lit = seats.some(s => s.idx !== seatIdx && !s.isFolded && s.fire)
      if (seat.isAllIn) seat.fire = lit ? 'call' : 'agg'
      else if (action === 'CALL' && seats.some(s => s.idx !== seatIdx && !s.isFolded && s.isAllIn && s.bet > 0)) seat.fire = 'call'
    }
    const lastAction = r.lastAction
    const actualAmount = r.amount
    const newPot = currentGs.pot + r.committed
    const newBet = r.currentBet
    const newMinRaise = r.minRaise
    const newRaiseLevel = r.raiseLevel
    const newLastFullBet = r.lastFullBet

    // 🔊 Sound for the action (all-in trumps the base action).
    {
      const fx = seat.isAllIn ? 'allin'
        : action === 'FOLD' ? 'fold'
        : action === 'CHECK' ? 'check'
        : action === 'CALL' ? 'call'
        : action === 'BET' ? 'bet'
        : action === 'RAISE' ? 'raise'
        : null
      if (fx) playSound(fx)
    }

    // Range Vision: narrow this player's estimated range (uses pre-action context).
    trackRange(seatIdx, action, currentGs, actualAmount)

    // Casino V2: animate chips flying from the player's stack to their bet zone.
    if (casinoV2 && r.committed > 0 && (action === 'BET' || action === 'CALL' || action === 'RAISE' || seat.isAllIn)) {
      fireActionChips(seatIdx, r.committed, seats.length)
    }

    // Record the action
    const phase = currentGs.phase
    recordAction({
      phase, seatIdx, name: seat.name, isHero: seat.isHero,
      actionType: lastAction.split(' ')[0],
      amount: actualAmount,
    }, newPot)

    const newLog = [...currentGs.log, `${seat.name}: ${actionLabel(lastAction)}`]
    return {
      ...currentGs,
      seats,
      pot: newPot,
      currentBet: newBet,
      minRaise: newMinRaise,
      raiseLevel: newRaiseLevel,
      lastFullBet: newLastFullBet,
      log: newLog,
    }
  }

  function foldWin(seatIdx: number, state: GState): GState {
    // Pull any live bets into the pot FIRST, then — once they've merged — push the
    // whole pot to the winner. Sequencing on the collect duration avoids the chips
    // flying to the centre and to the winner at the same time.
    const potTotal = state.pot
    const collectMs = collectBetsToPot(state.seats)
    fireStackToWinner(seatIdx, potTotal, state.seats.length, (collectMs > 0 ? collectMs + 140 : 200))
    // In the Revive sandbox the point is to ANALYSE: even when everyone folds (no
    // showdown), reveal EVERY player's cards — the lone winner who never had to show
    // AND the folders — so you can see exactly what you were up against.
    const revealAll = simModeRef.current
    const seats = state.seats.map(s => ({ ...s, isActive: false, bet: 0,
      cardsFaceUp: s.cardsFaceUp || (revealAll && (!!s.holeCards[0] || !!s.holeCards[1])) }))
    const winner = seats[seatIdx]
    if (winner) {
      winner.stack += potTotal
      winner.isWinner = true
      winner.handStrength = i18n.t('xtra.allFolded') as string
    }
    const log = [...state.log, i18n.t('xtra.winAllFoldedLog', { name: winner?.name ?? '?', pot: potTotal }) as string]
    return { ...state, seats, pot: 0, currentBet: 0, winners: [seatIdx], phase: 'showdown', log, autoRunning: false }
  }

  // ─── Street management ───────────────────────────────────────────────────
  function buildActQueue(seats: Seat[], firstToAct: number): number[] {
    const active = seats
      .filter(s => !s.isFolded && !s.isAllIn && !s.isEliminated && s.stack > 0)
      .map(s => s.idx)
    if (active.length === 0) return []
    const sorted: number[] = []
    const cur = firstToAct
    for (let i = 0; i < seats.length; i++) {
      const idx = (cur + i) % seats.length
      if (active.includes(idx)) sorted.push(idx)
    }
    return sorted
  }

  // Compute the action queue after a player acts. A bet/raise that increases
  // the current bet re-opens the round: every other live player must act again.
  // A call/check/fold simply advances to the next player in the existing queue.
  function nextQueueAfter(stateAfter: GState, actedIdx: number, prev: GState): number[] {
    const seats = stateAfter.seats
    // A player can still be given the floor only if they're live AND have chips
    // (an all-in / 0-stack player must never be re-prompted).
    const canAct = (idx: number) => {
      const s = seats[idx]
      return !!s && !s.isFolded && !s.isAllIn && !s.isEliminated && s.stack > 0
    }
    const aggressive = stateAfter.currentBet > prev.currentBet
    if (!aggressive) {
      // Advance past the actor, dropping anyone who can no longer act.
      return stateAfter.actQueue.slice(1).filter(canAct)
    }
    // A raise re-opens the round for every other live player.
    const sorted: number[] = []
    for (let i = 1; i <= seats.length; i++) {
      const idx = (actedIdx + i) % seats.length
      if (idx !== actedIdx && canAct(idx)) sorted.push(idx)
    }
    return sorted
  }

  // First active player to act on a post-flop street: first non-folded,
  // non-all-in seat clockwise from the dealer (SB seat, or next live seat).
  function firstActivePostflop(seats: Seat[], dealerIdx: number): number {
    for (let i = 1; i <= seats.length; i++) {
      const idx = (dealerIdx + i) % seats.length
      const s = seats[idx]
      if (s && !s.isFolded && !s.isAllIn && !s.isEliminated && s.stack > 0) return idx
    }
    return -1
  }

  // TOURNAMENT rule: at an all-in showdown (2+ players in the hand and no further
  // betting possible — the rest are all-in), the players TURN THEIR CARDS FACE UP
  // before the board runs out. Cash games keep them hidden until showdown. Returns
  // the SAME state ref when nothing changes (not tournament / betting still open /
  // already shown) so callers can detect a real reveal.
  function revealAllInCards(state: GState): GState {
    if (!tournament) return state
    const live = state.seats.filter(s => !s.isFolded && !s.isEliminated)
    if (live.length < 2) return state
    if (live.filter(s => !s.isAllIn).length > 1) return state                 // betting still open
    if (live.every(s => s.cardsFaceUp || !(s.holeCards[0] || s.holeCards[1]))) return state // already up
    return { ...state, seats: state.seats.map(s =>
      (!s.isFolded && !s.isEliminated && (s.holeCards[0] || s.holeCards[1])) ? { ...s, cardsFaceUp: true } : s) }
  }

  // A between-street transition timer (collect→reveal→showdown, or deal the next board)
  // that SURVIVES a pause: while paused it re-polls instead of firing, so it never commits
  // its pre-pause snapshot and silently un-pauses the table (the old bare setTimeouts did).
  // flowGen still supersedes it on undo / restart / a new hand. Resumes exactly where it
  // left off the instant the game unpauses.
  function scheduleFlow(gen: number, ms: number, fn: () => void) {
    const tick = () => {
      if (flowGenRef.current !== gen) return                        // superseded → drop
      if (gsRef.current.paused) { life.later(tick, 150); return }   // paused → keep waiting
      fn()
    }
    life.later(tick, ms)
  }

  function endStreet(state: GState): void {
    // Slide every committed bet into the central pot, then reset the bets.
    const collectMs = collectBetsToPot(state.seats)
    const seats = state.seats.map(s => ({ ...s, bet: 0, lastAction: null, isActive: false, actedLevel: -1 }))
    const newState = { ...state, seats, currentBet: 0, minRaise: tourBlinds().bb, raiseLevel: 0, lastFullBet: 0 }

    if (newState.phase === 'river' || newState.phase === 'showdown') {
      // Clear the front bets now so they merge into the pot, then reveal — but only
      // AFTER the collected stacks have landed, so the payout never overlaps them.
      setGs(newState); gsRef.current = newState
      scheduleFlow(flowGenRef.current, fastFwdRef.current ? 60 : Math.max(650, collectMs + 140), () => showdown(gsRef.current))
    } else {
      const nextPhase: Phase =
        newState.phase === 'preflop' ? 'flop' :
        newState.phase === 'flop' ? 'turn' :
        newState.phase === 'turn' ? 'river' : 'showdown'
      // Tournament all-in showdown → flip cards FACE UP and pause before the board
      // runs out (so you see the cards turn over first). Otherwise deal straight away.
      const revealed = revealAllInCards(newState)
      if (startCinematic(revealed, collectMs)) return
      if (revealed !== newState) {
        setGs(revealed); gsRef.current = revealed
        scheduleFlow(flowGenRef.current, fastFwdRef.current ? 80 : 900, () => dealCommunity(gsRef.current, nextPhase))
      } else {
        dealCommunity(newState, nextPhase)
      }
    }
  }

  // ── All-in cinematic (cash + tournament) ──
  // Betting closed with an all-in and 2+ hands live → instead of dealing the board on the
  // felt, pre-draw it from the REAL deck (same order as dealCommunity) and let the overlay
  // play the runout. Returns false (normal flow) when the cinematic doesn't apply.
  // Accéléré / Turbo only speed up the bots' routine actions — an all-in showdown always
  // gets the full cinematic (the player can still "Skip" it or switch it off with 🔥).
  function startCinematic(state: GState, collectMs: number): boolean {
    if (!cineAllowedRef.current || simModeRef.current || manualModeRef.current) return false
    const live = state.seats.filter(s => !s.isFolded && !s.isEliminated && s.holeCards[0] && s.holeCards[1])
    if (live.length < 2 || !live.some(s => s.isAllIn)) return false
    if (live.filter(s => !s.isAllIn && s.stack > 0).length > 1) return false   // betting still open
    const deck = [...state.deck], community = [...state.community]
    const known = community.filter(Boolean).length
    const dealt: Phase[] = []
    if (!community[0]) { community[0] = deck.pop() ?? null; community[1] = deck.pop() ?? null; community[2] = deck.pop() ?? null; dealt.push('flop') }
    if (!community[3]) { community[3] = deck.pop() ?? null; dealt.push('turn') }
    if (!community[4]) { community[4] = deck.pop() ?? null; dealt.push('river') }
    if (!dealt.length || community.some(c => !c)) return false
    const hasAgg = live.some(s => s.fire === 'agg')
    const firstAllIn = live.find(s => s.isAllIn)?.idx
    const players: CinePlayer[] = live.map(s => ({
      idx: s.idx, name: s.name, position: s.position, isHero: s.isHero,
      hole: [s.holeCards[0]!, s.holeCards[1]!],
      fire: s.fire ?? (!hasAgg && s.idx === firstAllIn ? 'agg' : 'call'),
      avatar: avatarForSeat(cfg.hideProfiles ? 2 : s.level, s.idx, s.isHero, s.seatType === 'human'),
      photo: s.isHero ? '/assets/player-avatar.webp' : undefined,
    }))
    // Heads-up: the hero (else the first all-in) on the left.
    if (players.length === 2 && (players[1].isHero || (!players[0].isHero && players[1].fire === 'agg'))) players.reverse()
    setGs(state); gsRef.current = state
    const gen = flowGenRef.current
    scheduleFlow(gen, Math.max(450, collectMs + 120), () => {
      const c: Cine = { gen, players, deck, community: community as Card[], known, dealt }
      cineRef.current = c; setCine(c)
    })
    return true
  }

  // End of the cinematic (or "Skip"): commit the pre-drawn board ONCE, then the normal
  // showdown pays the pot (chips fly to the winner as usual).
  function finishCinematic() {
    const c = cineRef.current
    cineRef.current = null; setCine(null)
    if (!c || flowGenRef.current !== c.gen) return
    const cur = gsRef.current
    c.dealt.forEach(ph => recordAction({ phase: ph, seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL[ph], amount: 0 }, cur.pot))
    const st: GState = { ...cur, deck: c.deck, community: c.community, phase: 'river', currentBet: 0, minRaise: bbAmt, raiseLevel: 0,
      seats: cur.seats.map(s => ({ ...s, actedLevel: -1 })) }
    setGs(st); gsRef.current = st
    scheduleFlow(c.gen, 380, () => showdown(gsRef.current))
  }

  function dealCommunity(state: GState, phase: Phase) {
    const deck = [...state.deck]
    const community = [...state.community]

    if (phase === 'flop') {
      community[0] = deck.pop() ?? null
      community[1] = deck.pop() ?? null
      community[2] = deck.pop() ?? null
    } else if (phase === 'turn') {
      community[3] = deck.pop() ?? null
    } else if (phase === 'river') {
      community[4] = deck.pop() ?? null
    }

    // 🔊 board cards landing on the felt (V2 plays burn + pro flop pack→flip→spread gesture)
    const v2Timing = getDealTiming(dealerSpeedRef.current)
    const doBurnV2 = casinoV2 && burnEnabledRef.current && !fastFwdRef.current && v2Timing.burnMs > 0
    const boardGesture: DealerGesture = phase === 'flop' ? 'dealFlop' : phase === 'turn' ? 'dealTurn' : 'dealRiver'
    const flopTotalMs = Math.round(v2Timing.boardSlideMs * 2.2 + v2Timing.boardFlipMs * 0.92)
    const boardGestureSec = (phase === 'flop' ? flopTotalMs + 160 : v2Timing.boardSlideMs + v2Timing.boardFlipMs) / 1000
    if (doBurnV2) {
      playSound('burn')
      triggerDealer('burn', v2Timing.burnMs / 1000)
      const dealDelay = Math.max(80, Math.round(v2Timing.burnMs * 0.72))
      scheduleFlow(flowGenRef.current, dealDelay, () => {
        triggerDealer(boardGesture, boardGestureSec)
        if (phase === 'flop') {
          playSound('deal') // pull gathered pack
          const spreadAt = Math.round(v2Timing.boardSlideMs * 1.05 + v2Timing.boardFlipMs * 0.92)
          scheduleFlow(flowGenRef.current, spreadAt, () => playDeal(2, 0.09)) // crisp ribbon-spread slide
        } else {
          playDeal(1, 0.13)
        }
      })
    } else {
      if (casinoV2 && !fastFwdRef.current && v2Timing.boardSlideMs > 0) triggerDealer(boardGesture, boardGestureSec)
      playDeal(phase === 'flop' ? 3 : 1, 0.13)
    }

    // Record phase event
    recordAction({ phase, seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL[phase], amount: 0 }, state.pot)

    const newState = { ...state, deck, community, phase, currentBet: 0, minRaise: tourBlinds().bb, raiseLevel: 0, lastFullBet: 0,
      seats: state.seats.map(s => ({ ...s, actedLevel: -1 })) }
    setGs(newState)
    gsRef.current = newState
    // Let the board land (plus V2 burn/pack/flip/spread choreography), then open betting on this street.
    const landWait = fastFwdRef.current ? 70
      : casinoV2 ? Math.max(750, (doBurnV2 ? Math.round(v2Timing.burnMs * 0.72) : 0) + (phase === 'flop' ? flopTotalMs + 220 : v2Timing.boardSlideMs + v2Timing.boardFlipMs + 80))
      : 750
    scheduleFlow(flowGenRef.current, landWait, () => {
      const first = firstActivePostflop(newState.seats, newState.dealerIdx)
      startStreet(newState, first)
    })
  }

  function startStreet(state: GState, firstToAct: number) {
    const queue = firstToAct < 0 ? [] : buildActQueue(state.seats, firstToAct)
    const activePlayers = state.seats.filter(s => !s.isFolded && !s.isEliminated)

    // Only one player left in the hand → award immediately.
    if (activePlayers.length <= 1) {
      if (activePlayers.length === 1) {
        const winner = foldWin(activePlayers[0].idx, state)
        setGs(winner); gsRef.current = winner
        saveCurrentHand(winner)
      }
      return
    }

    // 0 or 1 player can still act (others all-in) → no more betting, run the
    // rest of the board out to showdown. Tournament: make sure the all-in cards are
    // face up (endStreet does it first, this keeps later run-out streets consistent).
    if (queue.length <= 1) {
      const rs = revealAllInCards(state)
      if (rs !== state) { setGs(rs); gsRef.current = rs }
      const gen = flowGenRef.current
      // scheduleFlow (not a bare timer): a PAUSE must hold the showdown here as well,
      // otherwise an all-in river run-out resolves under the player's feet.
      if (rs.phase === 'river') scheduleFlow(gen, fastFwdRef.current ? 50 : 400, () => showdown(rs))
      else {
        const nextPhase: Phase =
          rs.phase === 'preflop' ? 'flop' :
          rs.phase === 'flop' ? 'turn' :
          rs.phase === 'turn' ? 'river' : 'showdown'
        dealCommunity(rs, nextPhase)
      }
      return
    }

    if (manualModeRef.current) {
      // Manual authoring: just light up the first player to act and wait for input.
      const first = queue[0]
      const ns = { ...state, actQueue: queue, seats: state.seats.map((s, i) => ({ ...s, isActive: i === first })) }
      setGs(ns); gsRef.current = ns
      return
    }
    const newState = { ...state, actQueue: queue }
    setGs(newState)
    gsRef.current = newState
    scheduleAutoNext(newState, 300)
  }

  function showdown(state: GState) {
    const contenders = state.seats.filter(s => !s.isFolded && !s.isEliminated)
    if (contenders.length === 0) {
      setGs(prev => ({ ...prev, phase: 'showdown', autoRunning: false }))
      return
    }

    // Compute hand strengths (don't reveal cards yet — muck rules decide that).
    const board = state.community.filter(Boolean) as Card[]
    const evaluated = state.seats.map(s => {
      if (s.isFolded || !s.holeCards[0] || !s.holeCards[1]) return { ...s, isActive: false }
      const allCards = [...(s.holeCards.filter(Boolean) as Card[]), ...board]
      const { score, name } = bestHand(allCards)
      return { ...s, isActive: false, handScore: score, handStrength: name }
    })

    // Compute side pots + award chips via the pure engine (tested by tools/engine-bench.ts):
    // dead money (a tournament BB ante) joins the main pot, ties split, and an odd chip goes
    // left of the button. DEAD money = pot chips not tied to any contested wager (normally 0).
    const sidePots = computeSidePots(evaluated)
    const scoreByIdx = (idx: number) => evaluated.find(e => e.idx === idx)?.handScore ?? 0
    const totalContested = evaluated.reduce((a, s) => a + (s.totalBet || 0), 0)
    const deadMoney = Math.max(0, state.pot - totalContested)
    const payouts = distributePayouts(sidePots, deadMoney, contenders.map(c => c.idx), scoreByIdx, state.dealerIdx, state.seats.length)
    // Only players who won a CONTESTED pot (eligible >= 2) are marked winners; an uncalled-bet
    // refund (single-eligible side pot) is returned silently without claiming victory.
    const contestedWinnerSet = new Set<number>()
    const contestedPots = sidePots.length > 0
      ? sidePots.map((p, i) => i === 0 ? { ...p, amount: p.amount + Math.max(0, deadMoney) } : p)
      : (contenders.length > 0 && deadMoney > 0 ? [{ amount: deadMoney, eligible: contenders.map(c => c.idx) }] : [])
    for (const sp of contestedPots) {
      if (sp.eligible.length < 2 || sp.amount <= 0) continue
      const best = Math.max(...sp.eligible.map(scoreByIdx))
      for (const idx of sp.eligible) if (scoreByIdx(idx) === best) contestedWinnerSet.add(idx)
    }
    const winnerSet = contestedWinnerSet.size > 0
      ? contestedWinnerSet
      : new Set<number>(Object.keys(payouts).map(Number).filter(idx => payouts[idx] > 0))

    // ── International showdown order + muck rules ──
    // The last aggressor (last bet/raise/all-in) shows first; if there was no bet
    // on the last street, the first live player left of the button shows first.
    // Going in order, a player only TABLES their hand if it beats (or ties) the
    // best hand shown so far — otherwise they MUCK (cards stay hidden). Winners
    // always table. The hero always sees their own cards.
    const n = state.seats.length
    const contenderIdxs = evaluated.filter(s => !s.isFolded && !s.isSittingOut && !!s.holeCards[0] && !!s.holeCards[1]).map(s => s.idx)
    const aggrActs = currentHandActionsRef.current.filter(a => a.seatIdx >= 0 && (a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN'))
    let startIdx = aggrActs.length ? aggrActs[aggrActs.length - 1].seatIdx : -1
    if (startIdx < 0 || !contenderIdxs.includes(startIdx)) {
      startIdx = -1
      for (let i = 1; i <= n; i++) { const idx = (state.dealerIdx + i) % n; if (contenderIdxs.includes(idx)) { startIdx = idx; break } }
    }
    const order: number[] = []
    for (let i = 0; i < n; i++) { const idx = (startIdx + i) % n; if (contenderIdxs.includes(idx)) order.push(idx) }
    const scoreOf = (idx: number) => evaluated.find(e => e.idx === idx)?.handScore ?? -1
    const isAllInSeat = (idx: number) => !!evaluated.find(e => e.idx === idx)?.isAllIn
    const reveal = new Set<number>()
    let bestShown = -1
    // All-in players are FORCED to table their hand (they have no action left).
    order.forEach(idx => { if (isAllInSeat(idx)) { reveal.add(idx); bestShown = Math.max(bestShown, scoreOf(idx)) } })
    // Then show/muck in order: the aggressor (order[0]) always tables; everyone
    // else only tables if they beat (or tie) the best hand shown so far.
    order.forEach((idx, i) => {
      if (reveal.has(idx)) return
      const sc = scoreOf(idx)
      if (i === 0 || sc >= bestShown) { reveal.add(idx); bestShown = Math.max(bestShown, sc) }
    })
    winnerSet.forEach(w => reveal.add(w)) // winners must table to claim
    // In the Revive sandbox the whole point is to ANALYSE the hand — reveal every
    // contender's cards (no muck) so the player can study what the opponents had.
    if (simModeRef.current) contenderIdxs.forEach(idx => reveal.add(idx))

    // Sandbox (Revive): also flip the FOLDED players' cards face-up so the whole
    // table is visible for analysis. They render dimmed/greyed (folded styling), like
    // the hand-history replay — you keep the "who folded what" information.
    const revealFolded = simModeRef.current
    const finalSeats = evaluated.map(s => {
      const shown = revealFolded
        ? (!!s.holeCards[0] || !!s.holeCards[1])           // sandbox: reveal the whole table, folders included
        : (!s.isFolded && (s.isHero || reveal.has(s.idx))) // normal muck rules
      return {
        ...s,
        cardsFaceUp: shown,
        // A folder's "made hand" at the river is misleading — only label hands that
        // actually reached showdown (non-folded).
        handStrength: (shown && !s.isFolded) ? s.handStrength : undefined,
        stack: s.stack + (payouts[s.idx] ?? 0),
        isWinner: winnerSet.has(s.idx),
        isEliminated: s.stack + (payouts[s.idx] ?? 0) === 0 && !s.isHero,
      }
    })

    // Fire winner chips from the pot to each winning seat
    let payDelay = 200
    for (const [idxStr, amount] of Object.entries(payouts)) {
      fireStackToWinner(parseInt(idxStr), amount, state.seats.length, payDelay)
      payDelay += 150
    }

    const winners = [...winnerSet]
    const winLog = winners.map(wi => {
      const s = finalSeats.find(x => x.idx === wi)
      return i18n.t('xtra.winWithLog', { name: s?.name ?? '?', pay: payouts[wi] ?? 0, hand: s?.handStrength ?? '?' }) as string
    })

    const finalState: GState = {
      ...state,
      seats: finalSeats,
      pot: 0,
      winners,
      phase: 'showdown',
      log: [...state.log, ...winLog],
      autoRunning: false,
    }

    setGs(finalState)
    gsRef.current = finalState
    saveCurrentHand(finalState)
  }

  // ─── Auto-advance logic ──────────────────────────────────────────────────
  function scheduleAutoNext(state: GState, delay: number) {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (state.paused || manualModeRef.current) return  // manual mode never auto-advances
    delay = fastFwdRef.current ? 20 : Math.round(delay * speedMul)

    timeoutRef.current = life.later(() => {
      const cur = gsRef.current
      if (cur.paused) return
      processNextAction(cur)
    }, delay)
  }

  function processNextAction(state: GState) {
    const queue = [...state.actQueue]
    if (queue.length === 0) {
      endStreet(state)
      return
    }

    const nextIdx = queue[0]
    const seat = state.seats[nextIdx]

    if (!seat || seat.isFolded || seat.isAllIn || seat.isEliminated || seat.stack === 0) {
      const newState = { ...state, actQueue: queue.slice(1) }
      setGs(newState)
      gsRef.current = newState
      scheduleAutoNext(newState, 100)
      return
    }

    // Check if only one player left → award the pot and move on (must apply the
    // result, otherwise the hand stalls — e.g. when you sit out heads-up).
    const activePlayers = state.seats.filter(s => !s.isFolded && !s.isEliminated)
    if (activePlayers.length === 1) {
      const winner = foldWin(activePlayers[0].idx, { ...state, actQueue: [] })
      setGs(winner); gsRef.current = winner
      saveCurrentHand(winner)
      return
    }
    if (activePlayers.length === 0) { // safety: nobody left → just end the hand
      setGs(prev => ({ ...prev, phase: 'showdown', autoRunning: false })); return
    }

    if (seat.isHero) {
      // Hero's turn — activate and wait for input
      activatePlayer(nextIdx)
      const newState = { ...state, actQueue: queue, seats: state.seats.map((s,i) => ({...s, isActive: i===nextIdx})) }
      setGs(newState)
      gsRef.current = newState
      return
    }

    // Bot's turn
    activatePlayer(nextIdx)
    const botDelay = fastFwdRef.current ? 20 : Math.round((600 + Math.random() * 800) * speedMul)

    timeoutRef.current = life.later(() => {
      const cur = gsRef.current
      if (cur.paused) return
      const botSeat = cur.seats[nextIdx]
      if (!botSeat || botSeat.isFolded) {
        const ns = { ...cur, actQueue: cur.actQueue.slice(1) }
        setGs(ns); gsRef.current = ns
        scheduleAutoNext(ns, 100)
        return
      }
      // Decide from a blinded view — the bot can't see anyone else's cards.
      const { action, amount } = decideBotAction(botSeat, blindStateForBot(cur, nextIdx))
      // Fast-forward: this decision took ~0 real time → charge its virtual think
      // time to the level clock so blinds keep rising at a realistic pace.
      if (fastFwdRef.current) consumeTourTime(1.5)
      let newState = executeAction(nextIdx, action, amount, cur)
      newState = { ...newState, actQueue: nextQueueAfter(newState, nextIdx, cur) }

      // Check if all others folded
      const stillIn = newState.seats.filter(s => !s.isFolded && !s.isEliminated)
      if (stillIn.length === 1) {
        const winner = foldWin(stillIn[0].idx, newState)
        setGs(winner); gsRef.current = winner
        saveCurrentHand(winner)
        return
      }

      setGs(newState); gsRef.current = newState
      scheduleAutoNext(newState, 400)
    }, botDelay)
  }

  // A busted bot seat is re-seated with a fresh player (moved from a breaking
  // table) so the table stays full while the field is still big.
  function refillSeat(s: Seat, chips: number, used: Set<string> = new Set()): Seat {
    const lvl = Math.max(1, Math.min(3, s.level || tournament?.botLevel || 2))
    const pool = BNAMES[lvl as keyof typeof BNAMES] ?? BNAMES[2]
    // Avoid cloning a name already at the table (refills used to spawn 4× "Solid Steve").
    // Prefer the seat's own tier pool, then any bot name, then a numbered fallback.
    let free = pool.filter(n => !used.has(n))
    if (!free.length) free = ([] as string[]).concat(...Object.values(BNAMES)).filter(n => !used.has(n))
    const name = free.length ? free[Math.floor(Math.random() * free.length)] : `Bot ${Math.floor(Math.random() * 900 + 100)}`
    return {
      ...s, stack: chips, isEliminated: false, isFolded: false, isAllIn: false,
      isSittingOut: false, bet: 0, totalBet: 0, holeCards: [null, null], cardsFaceUp: false,
      isWinner: false, handStrength: undefined, handScore: undefined, lastAction: null,
      name,
    }
  }

  function advanceToNextHand() {
    flowGenRef.current++; cineRef.current = null; setCine(null)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    let seats = gsRef.current.seats
    if (tournament) {
      const t = tourRef.current
      if (!t.finalTable) {
        // Table balancing — refill busted bots with incoming players, but CONSERVE the
        // tournament's chips: an arrival's stack is drawn from the OFF-TABLE chip budget
        // (total − what's already on this table), so the table can never hold more than the
        // whole tournament owns (it used to bloat to >100M in a 25M event). Arrivals are
        // ~the field MEDIAN (right-skewed field → below the mean) so a hero who accumulates
        // stays ahead. When the budget runs dry the seat stays empty → the table shrinks
        // toward the final table.
        const startChips = tournament.startBB * tourLevels[0].bb
        const totalChips = tournament.field * startChips
        const onTable = seats.reduce((a, s) => a + ((s.isHero || (!s.isEliminated && s.stack > 0)) ? s.stack : 0), 0)
        let budget = Math.max(0, totalChips - onTable)
        const median = (totalChips / Math.max(1, t.playersLeft)) * 0.55
        const minStack = Math.round(startChips * 0.15)
        const usedNames = new Set<string>(seats.filter(s => !(s.isEliminated && !s.isHero)).map(s => s.name))
        seats = seats.map(s => {
          if (!(s.isEliminated && !s.isHero)) return s
          const desired = Math.max(minStack, Math.round(median * (0.4 + Math.random() * 1.4)))
          const stack = Math.min(desired, budget)
          if (stack < minStack) return s   // off-table chips depleted → leave the seat empty
          budget -= stack
          const r = refillSeat(s, stack, usedNames)
          usedNames.add(r.name)
          return r
        })
        // Off-table budget exhausted → the hero holds (essentially) ALL the tournament's
        // chips, so no arrival can be seated and the table can't be repopulated. That IS a
        // win, even though the time-based field model hasn't ticked down to the final table
        // yet. Without this the hero is dealt solo hands ("Tous foldé", $0 pot) forever.
        const liveAfter = seats.filter(s => !s.isEliminated && (s.stack > 0 || s.isHero || s.isAllIn))
        if (liveAfter.length === 1 && liveAfter[0].isHero && !t.busted) {
          t.busted = true; t.place = 1
          const prize = prizeForPlace(1, tourPayouts())
          setTourResult({ place: 1, prize })
          persistTournament(1, prize)
          return
        }
      } else {
        // Final table: no refill. If the hero is the last one standing → victory.
        const alive = seats.filter(s => !s.isEliminated && (s.stack > 0 || s.isHero || s.isAllIn))
        if (alive.length === 1 && alive[0].isHero && !t.busted) {
          t.busted = true; t.place = 1
          const prize = prizeForPlace(1, tourPayouts())
          setTourResult({ place: 1, prize })
          persistTournament(1, prize)
          return
        }
        t.playersLeft = alive.length
        setTourHud(h => ({ ...h, playersLeft: alive.length }))
      }
    }
    // Advance the button to the next LIVE seat — at a final table eliminated seats aren't
    // refilled, so a raw +1 would park the button on an empty seat (and skew the blinds).
    const liveSeat = (i: number) => { const s = seats[i]; return !!s && !s.isEliminated && s.stack > 0 && !s.isSittingOut }
    let newDealerIdx = (gsRef.current.dealerIdx + 1) % numPlayers
    for (let g = 0; g < numPlayers && !liveSeat(newDealerIdx); g++) newDealerIdx = (newDealerIdx + 1) % numPlayers
    startHand(seats, newDealerIdx, gsRef.current.handNum)
  }

  // Continuous flow: after a hand resolves, automatically deal the next one
  // unless the player has paused or chosen to sit out.
  function heroIsBusted(state: GState): boolean {
    const h = state.seats.find(s => s.isHero)
    return !!h && h.stack <= 0
  }

  // Players who can still be dealt in (not busted). Hero always counts (can rebuy).
  function liveCount(state: GState): number {
    return state.seats.filter(s => !s.isEliminated && (s.stack > 0 || s.isHero || s.isAllIn)).length
  }
  // Cash: after a rebuy / top-up brings a busted bot back, resume the halted table.
  function maybeResumeCash() {
    if (cashClearedRef.current && liveCount(gsRef.current) >= 2) {
      cashClearedRef.current = false; setCashCleared(false)
      scheduleNextHand()
    }
  }

  function scheduleNextHand() {
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    // A manually-authored scenario is a one-off spot — never auto-deal a new hand.
    if (manualModeRef.current) return
    // Don't deal a new hand while the hero is busted (waiting on a rebuy) or the
    // tournament is already decided (won/out). Sitting out does NOT halt the table.
    if (heroIsBusted(gsRef.current) || tourRef.current.busted) return
    if (guestMode && useGuest.getState().handsPlayed >= GUEST_MAX_HANDS) { setGuestDone(true); return }
    // Cash: the hero busted every bot (all eliminated) → don't deal solo hands forever.
    // Halt and surface a "table cleared" state; the seat rebuy / "+" buttons bring a bot
    // back, and maybeResumeCash() restarts the flow once ≥2 players are live again.
    if (!tournament && liveCount(gsRef.current) < 2) { cashClearedRef.current = true; setCashCleared(true); return }
    nextHandTimeoutRef.current = life.later(() => {
      nextHandTimeoutRef.current = null   // mark "fired" so the flow watchdog can detect a stall
      if (heroIsBusted(gsRef.current) || tourRef.current.busted) return
      // Paused (history modal open) → don't drop the hand: poll again so it deals the
      // moment you resume, instead of stranding the table until a mode toggle.
      if (gsRef.current.paused) { scheduleNextHand(); return }
      advanceToNextHand()
    }, fastFwdRef.current ? 350 : 3800)
  }

  // ─── Hand start ──────────────────────────────────────────────────────────
  // Snapshot the table at a clean hand boundary so the session can be resumed later.
  function buildResumeLabel(seats: Seat[], handNum: number, phase?: Phase): string {
    const heroS = seats.find(s => s.isHero)?.stack ?? 0
    const phaseSuffix = phase && (phase === 'preflop' || phase === 'flop' || phase === 'turn' || phase === 'river')
      ? ` · ${PHASE_LABEL[phase]}` : ''
    if (tournament) {
      const lvlIdx = tourRef.current.levelIdx
      const bbA = tourLevels[Math.min(lvlIdx, tourLevels.length - 1)]?.bb ?? (cfg.bb ?? 2)
      const startChips = tournament.startBB * (tourLevels[0]?.bb ?? 1)
      const avg = (tournament.field * startChips) / Math.max(1, tourRef.current.playersLeft)
      const place = estimateRank(heroS, avg, tourRef.current.playersLeft)
      return t('resume.tourLabel', { lvl: lvlIdx + 1, bb: Math.round(heroS / bbA), place, field: tournament.field }) + phaseSuffix
    }
    return t('resume.cashLabel', { stack: heroS.toLocaleString(), hand: handNum }) + phaseSuffix
  }

  function persistLiveNow(): void {
    if (!sessionFormat || !owner || simModeRef.current || savedSessionRef.current) return
    const boundary = lastBoundaryRef.current
    if (!boundary) return
    const cur = gsRef.current
    const baseCfg = { ...cfg } as Record<string, unknown>
    delete baseCfg.resume
    if (cur.phase === 'showdown') {
      // Prevent F5/Quit rollback during the 3.8s showdown display: persist the POST-showdown stacks
      // as a clean boundary (live cleared) so the finished hand can never be undone.
      const nextSeats = cur.seats.map(s => ({
        ...s, holeCards: [null, null] as [Card | null, Card | null], cardsFaceUp: false,
        bet: 0, totalBet: 0, actedLevel: -1, isFolded: s.isSittingOut || s.isEliminated || s.stack <= 0,
        isAllIn: false, isActive: false, lastAction: null, isWinner: undefined, handStrength: undefined, handScore: undefined, fire: undefined,
      }))
      const label = buildResumeLabel(nextSeats, (cur.handNum || boundary.prevHandNum) + 1)
      saveResumable(sessionFormat, {
        cfg: baseCfg, seats: nextSeats, dealerIdx: cur.dealerIdx, prevHandNum: cur.handNum || boundary.prevHandNum,
        tour: tournament ? { ref: { ...tourRef.current } } : undefined, label, savedAt: Date.now(),
      }, owner)
      return
    }
    const isMidHand =
      cur.phase === 'preflop' || cur.phase === 'flop' || cur.phase === 'turn' || cur.phase === 'river'
    // Never write to localStorage on every card dealt during 'dealing' (avoids 10-18 sync JSON stalls/hand)
    // and never overwrite the clean pre-deal boundary with a half-dealt hand.
    if (!isMidHand) return
    const seatsForLabel = isMidHand && cur.seats.length ? cur.seats : boundary.seats
    const label = buildResumeLabel(seatsForLabel, cur.handNum || boundary.prevHandNum + 1, isMidHand ? cur.phase : undefined)
    saveResumable(sessionFormat, {
      cfg: baseCfg,
      seats: boundary.seats.map(s => ({ ...s })),
      dealerIdx: boundary.dealerIdx,
      prevHandNum: boundary.prevHandNum,
      live: isMidHand ? {
        gs: cur as unknown as Record<string, unknown>,
        handStartStacks: { ...handStartStacksRef.current },
        handActions: [...currentHandActionsRef.current],
        ranges: Object.fromEntries(Object.entries(rangeRef.current).map(([k, v]) => [k, { ...v }])),
      } : undefined,
      tour: tournament ? { ref: { ...tourRef.current } } : undefined,
      label,
      savedAt: Date.now(),
    }, owner)
  }

  function checkpointSession(prevSeats: Seat[], dealerIdx: number, prevHandNum: number): void {
    if (!sessionFormat || !owner) return
    setActiveFormat(sessionFormat, owner)   // a hand is starting
    lastBoundaryRef.current = { seats: prevSeats.map(s => ({ ...s })), dealerIdx, prevHandNum }
    const baseCfg = { ...cfg } as Record<string, unknown>
    delete baseCfg.resume
    const label = buildResumeLabel(prevSeats, prevHandNum + 1)
    saveResumable(sessionFormat, {
      cfg: baseCfg,
      seats: prevSeats.map(s => ({ ...s })),
      dealerIdx, prevHandNum,
      tour: tournament ? { ref: { ...tourRef.current } } : undefined,
      label, savedAt: Date.now(),
    }, owner)
    // Point the current history entry to the resumable session so F5 / reload
    // drops the player back into this exact hand instead of starting a new table.
    try {
      const st = (window.history.state && typeof window.history.state === 'object') ? window.history.state : {}
      window.history.replaceState({ ...st, usr: resumeGame(sessionFormat) }, '')
    } catch { /* ignore */ }
  }

  function startHand(prevSeats: Seat[], dealerIdx: number, prevHandNum: number) {
    if (!life.live()) return   // table closed or account changed: no hand, no credit, no checkpoint
    const handNum = prevHandNum + 1
    // A tapped/hovered range or coach panel must NOT linger into the next hand: on touch
    // there's no mouse-leave to close it, and on DESKTOP a stationary cursor resting on
    // your cards keeps the coach panel open ON TOP of the freshly dealt hand (it read as
    // "cards invisible / can't act" until you moved the mouse). Reset it on every hand.
    cancelOppGrace()
    setHoverSeat(null); setOppPanelHover(false); oppPanelHoverRef.current = false
    setFilmPinned(false); setHeroPanelHover(false); heroPanelHoverRef.current = false
    // ── Signed-in live tables are gated by bankroll chips (no daily hand cap).
    //    Tournament buy-in is debited once on first hand registration. ──
    if (sessionFormat && !simModeRef.current && owner) {
      if (tournament && !tourRegisteredRef.current) {
        if (!useWallet.getState().debitBuyIn(tournament.buyIn)) {
          if (nextHandTimeoutRef.current) { clearTimeout(nextHandTimeoutRef.current); nextHandTimeoutRef.current = null }
          const idle: GState = { ...gsRef.current, phase: 'idle', seats: prevSeats.map(s => ({ ...s, holeCards: [null, null], bet: 0, totalBet: 0 })),
            dealerIdx, handNum: prevHandNum, community: [null, null, null, null, null], pot: 0, actQueue: [], winners: [] }
          setGs(idle); gsRef.current = idle
          return
        }
        tourRegisteredRef.current = true
      }
    }
    // ── Checkpoint a resumable cash/tournament session at this clean hand boundary
    //    (prevSeats hold start-of-hand stacks, before any blinds/antes are posted). ──
    if (sessionFormat && !simModeRef.current) checkpointSession(prevSeats, dealerIdx, prevHandNum)
    const deck = shuffle(mkDeck())
    const seats = updateSeatsForHand(prevSeats, dealerIdx)

    // Save start stacks
    seats.forEach(s => { handStartStacksRef.current[s.idx] = s.stack })
    currentHandActionsRef.current = []
    // Fresh estimated ranges for everyone (full range, narrowed by their actions).
    rangeRef.current = {}; rangeMetaRef.current = {}; rangeHistoryRef.current = {}
    hudLinesRef.current = {}; setHudPop({})
    seats.forEach(s => { if (!s.isSittingOut) rangeRef.current[s.idx] = initRange() })

    // Current blinds — escalate each level in a tournament, fixed in cash.
    const { sb: sbA, bb: bbA, ante: anteA } = tourBlinds()
    const { sbIdx, bbIdx } = findBlinds(seats, dealerIdx)
    const sbSeat = seats[sbIdx]
    const bbSeat = seats[bbIdx]

    // Antes go straight into the pot: tournament = a single BIG-BLIND ANTE (paid by
    // the BB), cash = the legacy per-seat ante.
    // Post blinds FIRST (TDA Rule 25), then BB ante from remaining stack so a short-stacked
    // BB always posts a blind (totalBet > 0) and stays eligible for the main pot even with the nuts.
    let pot = 0
    const sbPost = Math.min(sbA, sbSeat.stack)
    sbSeat.stack -= sbPost; sbSeat.bet = sbPost; sbSeat.totalBet += sbPost
    if (sbSeat.stack <= 0) sbSeat.isAllIn = true // posted the blind all-in
    pot += sbPost

    const bbPost = Math.min(bbA, bbSeat.stack)
    bbSeat.stack -= bbPost; bbSeat.bet = bbPost; bbSeat.totalBet += bbPost
    if (bbSeat.stack <= 0) bbSeat.isAllIn = true
    pot += bbPost

    if (anteA > 0) {
      if (tournament) {
        // BB ante is DEAD money (not the BB's contested wager): kept out of totalBet so
        // computeSidePots never carves a phantom single-eligible side pot for the BB.
        const a = Math.min(anteA, bbSeat.stack); bbSeat.stack -= a; pot += a
      } else {
        seats.forEach(s => {
          if (s.isSittingOut || s.isEliminated || s.stack <= 0) return
          const ante = Math.min(anteA, s.stack)
          s.stack -= ante; s.totalBet += ante; pot += ante
          if (s.stack <= 0) s.isAllIn = true
        })
      }
    }

    // Record blind actions
    recordAction({ phase: 'preflop', seatIdx: sbIdx, name: sbSeat.name, isHero: sbSeat.isHero, actionType: 'SB', amount: sbPost }, pot)
    recordAction({ phase: 'preflop', seatIdx: bbIdx, name: bbSeat.name, isHero: bbSeat.isHero, actionType: 'BB', amount: bbPost }, pot)

    const newState: GState = {
      phase: 'dealing',
      deck, seats, community: [null,null,null,null,null],
      pot, currentBet: bbA, minRaise: bbA, raiseLevel: 0, lastFullBet: bbA,
      actQueue: [], dealerIdx, handNum,
      log: [`=== Main #${handNum} ===`, `Dealer: ${seats[dealerIdx]?.name}`, `SB: ${sbSeat.name} (${sbPost})`, `BB: ${bbSeat.name} (${bbPost})`],
      winners: [], paused: false, autoRunning: true,
    }
    setGs(newState)
    gsRef.current = newState

    // Deal hole cards after a short delay (blinds settle first)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    const t = life.later(() => startHandContinue(newState), 450)
    dealTimeoutsRef.current.push(t)
  }

  // Start a hand directly from a custom SCENARIO state (chosen street, fixed hero
  // cards + board, set pot). Opponents get random cards (Phase 1); the existing
  // street/betting machinery takes over from there.
  function startScenario(sc: ScenarioCfg, live: boolean) {
    // "Jouer en live" off ⇒ manual authoring: you drive every action by clicking.
    manualModeRef.current = !live
    setManualMode(!live)
    setManualPanel(null)
    manualUndoRef.current = []; setManualUndoDepth(0)
    const n = sc.numPlayers
    const positions = POS[n] ?? POS[6]
    const posIdx = Math.max(0, positions.indexOf(sc.heroPos))
    const dealerIdx = ((0 - posIdx) % n + n) % n   // hero (seat 0) gets heroPos

    // Opponent forced hole cards (seat i ↔ sc.opponents[i-1], hero = seat 0). Both
    // cards must be set to count as "imposed", otherwise the seat draws randomly.
    const oppCardsFor = (seatIdx: number): [Card | null, Card | null] | null => {
      const o = sc.opponents[seatIdx - 1]
      return o?.cards && o.cards[0] && o.cards[1] ? [o.cards[0], o.cards[1]] : null
    }

    const known = new Set<string>()
    sc.heroCards.forEach(c => c && known.add(c.rank + c.suit))
    sc.board.forEach(c => c && known.add(c.rank + c.suit))
    // Block every forced opponent card too, so the random draw never duplicates it.
    for (let i = 1; i < n; i++) oppCardsFor(i)?.forEach(c => c && known.add(c.rank + c.suit))
    const deck = shuffle(mkDeck().filter(c => !known.has(c.rank + c.suit)))

    const boardCount = sc.startStreet === 'preflop' ? 0 : sc.startStreet === 'flop' ? 3 : sc.startStreet === 'turn' ? 4 : 5
    const community: (Card | null)[] = [null, null, null, null, null]
    for (let i = 0; i < boardCount; i++) community[i] = sc.board[i] as Card

    let seats = createSeats().map((s, i) => ({
      ...s,
      isDealer: i === dealerIdx,
      position: positions[((i - dealerIdx) % n + n) % n] ?? `S${i + 1}`,
      holeCards: (s.isHero ? [sc.heroCards[0], sc.heroCards[1]] : (oppCardsFor(i) ?? [deck.pop() ?? null, deck.pop() ?? null])) as [Card | null, Card | null],
      cardsFaceUp: s.isHero,
      isFolded: false, isAllIn: false, bet: 0, totalBet: 0, isSittingOut: false, isActive: false, lastAction: null,
    }))
    const { sbIdx, bbIdx } = findBlinds(seats, dealerIdx)
    seats = seats.map((s, i) => ({ ...s, isSB: i === sbIdx, isBB: i === bbIdx }))

    currentHandActionsRef.current = []
    rangeRef.current = {}; rangeMetaRef.current = {}; moodRef.current = {}; rangeHistoryRef.current = {}
    handStartStacksRef.current = {}
    seats.forEach(s => { rangeRef.current[s.idx] = initRange(community.filter(Boolean) as Card[]) })

    if (sc.startStreet === 'preflop') {
      let pot = 0
      const sbPost = Math.min(sbAmt, seats[sbIdx].stack)
      seats[sbIdx] = { ...seats[sbIdx], stack: seats[sbIdx].stack - sbPost, bet: sbPost, totalBet: sbPost }
      pot += sbPost
      const bbPost = Math.min(bbAmt, seats[bbIdx].stack)
      seats[bbIdx] = { ...seats[bbIdx], stack: seats[bbIdx].stack - bbPost, bet: bbPost, totalBet: bbPost }
      pot += bbPost
      seats.forEach(s => { handStartStacksRef.current[s.idx] = s.stack + s.bet })
      recordAction({ phase: 'preflop', seatIdx: sbIdx, name: seats[sbIdx].name, isHero: seats[sbIdx].isHero, actionType: 'SB', amount: sbPost }, pot)
      recordAction({ phase: 'preflop', seatIdx: bbIdx, name: seats[bbIdx].name, isHero: seats[bbIdx].isHero, actionType: 'BB', amount: bbPost }, pot)
      const state: GState = { phase: 'preflop', deck, seats, community: [null, null, null, null, null], pot, currentBet: bbAmt, minRaise: bbAmt, actQueue: [], dealerIdx, handNum: 1, log: [i18n.t('xtra.scenarioLog', { street: i18n.t('phase.preflop') }) as string], winners: [], paused: false, autoRunning: live }
      setGs(state); gsRef.current = state
      const firstToAct = (bbIdx + 1) % n
      life.later(() => startStreet(gsRef.current, firstToAct), 420)
    } else {
      const potChips = Math.max(0, Math.round(sc.potBB * bbAmt))
      const rawShare = n > 0 ? Math.round(potChips / n) : 0
      let actualPot = 0
      seats = seats.map(s => {
        const take = Math.min(s.stack, rawShare)
        actualPot += take
        return { ...s, stack: s.stack - take, totalBet: take, isAllIn: s.stack - take === 0 }
      })
      const pot = actualPot
      seats.forEach(s => { handStartStacksRef.current[s.idx] = s.stack + s.totalBet })
      // Street markers so the coach / history see the right board context.
      recordAction({ phase: 'preflop', seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL.preflop, amount: 0 }, pot)
      if (boardCount >= 3) recordAction({ phase: 'flop', seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL.flop, amount: 0 }, pot)
      if (boardCount >= 4) recordAction({ phase: 'turn', seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL.turn, amount: 0 }, pot)
      if (boardCount >= 5) recordAction({ phase: 'river', seatIdx: -1, name: '', isHero: false, actionType: PHASE_LABEL.river, amount: 0 }, pot)
      const state: GState = { phase: sc.startStreet, deck, seats, community, pot, currentBet: 0, minRaise: bbAmt, actQueue: [], dealerIdx, handNum: 1, log: [i18n.t('xtra.scenarioLog', { street: i18n.t('phase.' + sc.startStreet) }) as string], winners: [], paused: false, autoRunning: live }
      setGs(state); gsRef.current = state
      const first = firstActivePostflop(seats, dealerIdx)
      life.later(() => startStreet(gsRef.current, first), 450)
    }
  }

  // ─── "Revive situation" — re-create a historical spot as a playable sandbox ──
  // Rebuilds the EXACT state at `stepIdx` of `record` (board, pot, stacks, live
  // bets, who folded) and re-draws every still-in opponent's hole cards FROM THE
  // RANGE their betting line implies at that step (reconstructRanges). The hero
  // keeps their real cards; the board replays identically. Then play continues.
  function reviveSituation(record: HandHistoryRecord, stepIdx: number) {
    // Invalidate any deferred street-transition timer from the current context.
    flowGenRef.current++; cineRef.current = null; setCine(null)
    // Stop any pending real-game timers so they don't fire under the sim.
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []

    // Snapshot the real game ONCE (first entry), to restore it on quit.
    if (!simModeRef.current) {
      savedRealRef.current = {
        gs: gsRef.current,
        actions: [...currentHandActionsRef.current],
        handStartStacks: { ...handStartStacksRef.current },
        ranges: JSON.parse(JSON.stringify(rangeRef.current)),
        rangeMeta: JSON.parse(JSON.stringify(rangeMetaRef.current)),
        mood: { ...moodRef.current },
      }
    }
    simSeedRef.current = { record, stepIdx }
    simModeRef.current = true; setSimMode(true); setSimResult(null); setHistoryOpen(false); pausedByHistoryRef.current = false

    const step = computeStepState(record, stepIdx)
    const ranges = reconstructRanges(record, stepIdx)
    const phase: Phase = step.currentPhase === 'showdown' ? 'river' : step.currentPhase
    const boardCount = phase === 'preflop' ? 0 : phase === 'flop' ? 3 : phase === 'turn' ? 4 : 5
    const dealerIdx = record.players.find(p => p.position === 'BTN' || p.position === 'BTN/SB')?.idx ?? 0
    const heroP = record.players.find(p => p.isHero)

    // Card removal: hero cards + the WHOLE original board (so a re-drawn hand can
    // never collide with a future community card we'll deal later).
    const used = new Set<string>()
    record.board.forEach(c => c && used.add(c.rank + c.suit))
    heroP?.holeCards.forEach(c => c && used.add(c.rank + c.suit))

    const community: (Card | null)[] = [null, null, null, null, null]
    for (let i = 0; i < boardCount; i++) community[i] = record.board[i] as Card
    const boardCards = community.filter(Boolean) as Card[]

    let seats: Seat[] = record.players.map(p => {
      const ss = step.players.find(x => x.idx === p.idx)!
      const folded = ss.isFolded
      let hole: [Card | null, Card | null]
      if (p.isHero) hole = [p.holeCards[0], p.holeCards[1]]
      else if (folded) hole = [null, null]
      else {
        const combo = sampleHandFromRange(ranges[p.idx] ?? initRange(boardCards), used)
        if (combo) { used.add(combo[0].rank + combo[0].suit); used.add(combo[1].rank + combo[1].suit); hole = [combo[0], combo[1]] }
        else hole = [null, null]
      }
      const streetBet = step.streetBets[p.idx] ?? 0
      const stack = ss.stack
      const committed = (p.startStack ?? stack) - stack
      return {
        idx: p.idx, name: p.name, isHero: p.isHero, stack,
        holeCards: hole, cardsFaceUp: p.isHero,
        bet: streetBet, totalBet: committed,
        isFolded: folded, isAllIn: stack <= 0 && !folded && committed > 0,
        isActive: false, lastAction: null, level: p.level,
        position: p.position, isDealer: p.idx === dealerIdx, isSB: false, isBB: false,
        isEliminated: false, isSittingOut: false, seatType: p.seatType,
      }
    })
    const { sbIdx, bbIdx } = findBlinds(seats, dealerIdx)
    seats = seats.map((s, i) => ({ ...s, isSB: i === sbIdx, isBB: i === bbIdx }))

    // Seed the deck so future community cards replay IDENTICALLY to the original.
    const remaining = (record.board.filter(Boolean) as Card[]).slice(boardCount)
    const blocked = new Set(used); remaining.forEach(c => blocked.add(c.rank + c.suit))
    const others = shuffle(mkDeck().filter(c => !blocked.has(c.rank + c.suit)))
    const deck = [...others, ...[...remaining].reverse()]

    const currentBet = seats.reduce((m, s) => Math.max(m, s.bet), 0)

    // Reconstruct the incomplete-raise bookkeeping for THIS street so the revived sandbox
    // enforces re-opening exactly like live play: a prior under-raise all-in must not let
    // anyone re-raise. Replay the street's "bet-to" amounts to count FULL raises and tag
    // the raise level at which each seat last acted.
    const recBB = record.bb || bbAmt
    const reopenActs = record.actions.slice(0, stepIdx + 1)
      .filter(a => a.seatIdx >= 0 && a.phase === phase && a.actionType !== 'SB' && a.actionType !== 'BB')
    let rlCur = phase === 'preflop' ? recBB : 0   // running current bet
    let rlMin = recBB                              // running min-raise increment
    let raiseLevel = 0
    const actedLevelByIdx: Record<number, number> = {}
    for (const a of reopenActs) {
      const amt = a.amount ?? 0
      if ((a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN') && amt > rlCur) {
        const raisedBy = amt - rlCur
        if (raisedBy >= rlMin) raiseLevel += 1   // a FULL raise re-opens; an under-raise all-in doesn't
        if (raisedBy > rlMin) rlMin = raisedBy
        rlCur = amt
      }
      actedLevelByIdx[a.seatIdx] = raiseLevel
    }
    seats = seats.map(s => ({ ...s, actedLevel: actedLevelByIdx[s.idx] ?? -1 }))

    // Continue the SAME hand's bookkeeping → live coach (aggression/barrels/
    // priorRaises) stays coherent with what built the spot.
    currentHandActionsRef.current = record.actions.slice(0, stepIdx + 1).map(a => ({ ...a }))
    rangeRef.current = ranges; rangeMetaRef.current = {}; moodRef.current = {}; rangeHistoryRef.current = {}
    handStartStacksRef.current = {}
    record.players.forEach(p => { handStartStacksRef.current[p.idx] = p.startStack })

    const state: GState = {
      phase, deck, seats, community, pot: step.pot, currentBet, minRaise: Math.max(recBB, rlMin), raiseLevel,
      actQueue: [], dealerIdx, handNum: record.handNum,
      log: [i18n.t('xtra.simLog', { phase: i18n.t('phase.' + phase) }) as string], winners: [],
      paused: false, autoRunning: true,
    }
    setGs(state); gsRef.current = state

    // Resume betting where the hand was: fresh street if nobody has acted on it
    // yet, else only re-prompt the players who still owe action.
    const phaseActs = record.actions.slice(0, stepIdx + 1)
      .filter(a => a.seatIdx >= 0 && a.phase === phase && a.actionType !== 'SB' && a.actionType !== 'BB')
    const actedThisStreet = new Set(phaseActs.map(a => a.seatIdx))
    life.later(() => resumeReviveBetting(gsRef.current, dealerIdx, bbIdx, step.lastActorIdx, currentBet, actedThisStreet), 480)
  }

  function resumeReviveBetting(state: GState, dealerIdx: number, bbIdx: number, lastActorIdx: number, currentBet: number, actedThisStreet: Set<number>) {
    const n = state.seats.length
    const canAct = (idx: number) => {
      const s = state.seats[idx]
      return !!s && !s.isFolded && !s.isAllIn && !s.isEliminated && s.stack > 0
    }
    if (actedThisStreet.size === 0) {
      // Fresh street — open the round normally (engine builds the full queue).
      const first = state.phase === 'preflop'
        ? (n === 2 ? dealerIdx : (bbIdx + 1) % n)   // HU: dealer/SB acts first pre-flop
        : firstActivePostflop(state.seats, dealerIdx)
      startStreet(state, first)
      return
    }
    // Mid-street — queue only those who still owe action, clockwise from the
    // last actor. A later raise re-opens the round via nextQueueAfter as usual.
    const first = (Math.max(0, lastActorIdx) + 1) % n
    const queue: number[] = []
    for (let i = 0; i < n; i++) {
      const idx = (first + i) % n
      if (!canAct(idx)) continue
      if (state.seats[idx].bet < currentBet || !actedThisStreet.has(idx)) queue.push(idx)
    }
    if (queue.length === 0) { endStreet(state); return }
    const ns = { ...state, actQueue: queue }
    setGs(ns); gsRef.current = ns
    scheduleAutoNext(ns, 420)
  }

  // Restart / replay the sandbox: re-draw opponents (hero keeps their cards).
  function restartSim() {
    const seed = simSeedRef.current
    if (seed) reviveSituation(seed.record, seed.stepIdx)
  }

  // Leave the sandbox: restore the real game exactly as it was, reopen history.
  function exitSim() {
    flowGenRef.current++; cineRef.current = null; setCine(null)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    const saved = savedRealRef.current
    simModeRef.current = false; setSimMode(false); setSimResult(null); simSeedRef.current = null
    if (saved) {
      currentHandActionsRef.current = saved.actions
      handStartStacksRef.current = saved.handStartStacks
      rangeRef.current = saved.ranges; rangeHistoryRef.current = {}
      rangeMetaRef.current = saved.rangeMeta
      moodRef.current = saved.mood
      // Restore the real hand HALTED — the player resumes it with "Reprendre"
      // (matches "la partie en pause reprend"). Idle/showdown stay as they were.
      const resumePaused = saved.gs.phase !== 'idle' && saved.gs.phase !== 'showdown'
      const restored = resumePaused ? { ...saved.gs, paused: true } : saved.gs
      setGs(restored); gsRef.current = restored
      savedRealRef.current = null
      // Re-entering history over the restored (paused) tournament hand → closing it resumes.
      if (tournament && resumePaused) pausedByHistoryRef.current = true
    }
    setHistoryOpen(true)
    useOnboarding.getState().markPassport('history')
  }

  function startHandContinue(state: GState) {
    const deck = [...state.deck]
    const numSeats = state.seats.length

    // Build the deal order: one card at a time, going clockwise from the SB
    // (dealer+1), two rounds — exactly how a live dealer pitches the cards.
    const order: number[] = []
    for (let i = 1; i <= numSeats; i++) {
      const idx = (state.dealerIdx + i) % numSeats
      if (!state.seats[idx].isSittingOut) order.push(idx)
    }
    const assigns: { seatIdx: number; cardIdx: 0 | 1; card: Card }[] = []
    for (let round = 0; round < 2; round++) {
      for (const idx of order) {
        const c = deck.pop()
        if (c) assigns.push({ seatIdx: idx, cardIdx: round as 0 | 1, card: c })
      }
    }

    // Start from an empty (no hole cards) dealing state; deck already holds the
    // remainder for the board.
    const dealingSeats = state.seats.map(s => ({ ...s, holeCards: [null, null] as [Card|null, Card|null] }))
    const dealingState: GState = { ...state, deck, seats: dealingSeats, phase: 'dealing' }
    setGs(dealingState)
    gsRef.current = dealingState

    // Clear any leftover deal timers AND any pending bot-action timer — when
    // fast-forwarding, hands chain so fast that a stale action timer could fire
    // mid-deal and rebuild `seats` from a half-dealt snapshot, losing cards.
    dealTimeoutsRef.current.forEach(t => clearTimeout(t))
    dealTimeoutsRef.current = []
    if (timeoutRef.current) clearTimeout(timeoutRef.current)

    // Once every card is dealt, open the pre-flop betting round.
    // GUARANTEE: atomically stamp EVERY assigned card onto cur.seats so no player (especially BTN/hero)
    // can EVER enter preflop with a missing card even after tab throttling, lag, or pause.
    const applyAllAssigned = (seats: Seat[]): Seat[] => seats.map(s => {
      const mine = assigns.filter(a => a.seatIdx === s.idx)
      if (!mine.length) return s
      const hc = [...s.holeCards] as [Card | null, Card | null]
      mine.forEach(a => { hc[a.cardIdx] = a.card })
      return { ...s, holeCards: hc }
    })

    const openPreflop = () => {
      const cur = gsRef.current
      const completeSeats = applyAllAssigned(cur.seats)
      setHoleFlights([])
      const { bbIdx } = findBlinds(completeSeats, cur.dealerIdx)
      const aliveCount = completeSeats.filter(s => !s.isSittingOut && !s.isEliminated).length
      const firstToAct = aliveCount === 2 ? cur.dealerIdx : (bbIdx + 1) % numSeats
      const queue = buildActQueue(completeSeats, firstToAct)

      recordAction({ phase: 'preflop', seatIdx: -1, name: '', isHero: false, actionType: 'PREFLOP', amount: 0 }, cur.pot)

      const newState: GState = { ...cur, seats: completeSeats, phase: 'preflop', actQueue: queue }
      setGs(newState); gsRef.current = newState
      scheduleAutoNext(newState, 220)
    }

    // Fast-forward: deal EVERY card in a single atomic update. Pitching one card at
    // a time via a shared ref races badly when the step is tiny (cards get lost), so
    // in fast mode we skip the animation and set all hole cards at once.
    if (fastFwdRef.current) {
      const dealt = applyAllAssigned(dealingSeats)
      const ds: GState = { ...dealingState, seats: dealt }
      setGs(ds); gsRef.current = ds
      playSound('deal')
      const finishT = life.later(openPreflop, 40)
      dealTimeoutsRef.current.push(finishT)
      return
    }

    // Normal mode: V2 adds a crisp riffle shuffle, then the dealer turns toward EACH seat
    // and visibly pitches 2 rounds of face-down cards clockwise from the shoe.
    const v2Timing = getDealTiming(dealerSpeedRef.current)
    const doShuffle = casinoV2 && v2Timing.shuffleMs > 0
    const STEP = casinoV2 ? (v2Timing.holeStepMs > 0 ? Math.max(70, v2Timing.holeStepMs) : 0) : 65
    const pitchDurMs = casinoV2 && STEP > 0 ? Math.max(150, Math.round(v2Timing.holeFlightMs * 0.72)) : 0
    const startDeal = () => {
      if (STEP === 0) {
        playSound('deal')
        const dealt = applyAllAssigned(dealingSeats)
        const ds: GState = { ...dealingState, seats: dealt }
        setGs(ds); gsRef.current = ds
        const finishT = life.later(openPreflop, 60)
        dealTimeoutsRef.current.push(finishT)
        return
      }
      if (!casinoV2) playDeal(assigns.length, STEP / 1000)
      else triggerDealer('dealHole', 0.16)

      const shoe = getShoePosPct(portraitTable, !portraitTable && numSeats % 2 === 0)
      assigns.forEach((a, i) => {
        const launchAt = i * STEP
        const landDelay = casinoV2 ? Math.round(pitchDurMs * 0.72) : 0
        // Schedule flight launch AND card landing as independent sibling timers from t=0
        // (never nested!) so timer jitter can never push a landing past openPreflop().
        const t = life.later(() => {
          if (casinoV2) {
            playSound('deal')
            const seatPos = getSeatPosPct(a.seatIdx, numSeats)
            const toX = parseFloat(seatPos.left) + (a.cardIdx === 0 ? -1.4 : 1.4)
            const toY = parseFloat(seatPos.top) - (a.seatIdx === selectedSeat ? 10 : 5)
            const aimX = Math.max(-1, Math.min(1, (toX - shoe.x) / 38))
            setDealerAim(prev => ({ x: aimX, nonce: prev.nonce + 1 }))
            const fid = ++holeFlightIdRef.current
            const flight: HoleCardFlightV2 = {
              id: fid,
              fromX: shoe.x,
              fromY: shoe.y,
              toX,
              toY,
              durationSec: pitchDurMs / 1000,
              tilt: a.cardIdx === 0 ? -5 : 5,
            }
            setHoleFlights(f => [...f, flight])
            const remT = life.later(() => setHoleFlights(f => f.filter(c => c.id !== fid)), pitchDurMs + 20)
            dealTimeoutsRef.current.push(remT)
          }
        }, launchAt)
        dealTimeoutsRef.current.push(t)

        const landT = life.later(() => {
          const cur = gsRef.current
          if (cur.handNum !== dealingState.handNum) return
          const seats = cur.seats.map(s => {
            if (s.idx !== a.seatIdx) return s
            const hc = [...s.holeCards] as [Card | null, Card | null]
            hc[a.cardIdx] = a.card
            return { ...s, holeCards: hc }
          })
          const ns = { ...cur, seats }
          setGs(ns); gsRef.current = ns
        }, launchAt + landDelay)
        dealTimeoutsRef.current.push(landT)
      })
      if (casinoV2) {
        const settleT = life.later(() => {
          setDealerAim(prev => ({ x: 0, nonce: prev.nonce }))
          triggerDealer('idle', 0.4)
        }, assigns.length * STEP + pitchDurMs)
        dealTimeoutsRef.current.push(settleT)
      }
      const finishT = life.later(openPreflop, Math.max(0, assigns.length - 1) * STEP + (casinoV2 ? pitchDurMs + 90 : 120))
      dealTimeoutsRef.current.push(finishT)
    }

    if (doShuffle) {
      setShuffleNonce(n => n + 1)
      triggerDealer('shuffle', v2Timing.shuffleMs / 1000)
      playSound('shuffle')
      const shT = life.later(startDeal, v2Timing.shuffleMs)
      dealTimeoutsRef.current.push(shT)
    } else {
      startDeal()
    }
  }

  function stopGame() {
    flowGenRef.current++; cineRef.current = null; setCine(null)
    manualModeRef.current = false; setManualMode(false); setManualPanel(null)
    manualUndoRef.current = []; setManualUndoDepth(0)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    setGs(prev => ({ ...prev, phase: 'idle', autoRunning: false, actQueue: [] }))
  }

  // Sit out / sit in always takes effect on the NEXT hand — you can't leave in
  // the middle of a hand. The flag just controls whether the hero is dealt in.
  function toggleSitOut() {
    const nv = !sitOutRef.current
    sitOutRef.current = nv
    setSitOut(nv)
  }

  function rebuyPlayer(seatIdx: number) {
    const apply = (st: GState): GState => ({
      ...st,
      seats: st.seats.map((s, i) => i === seatIdx
        ? { ...s, stack: stackBB * bbAmt, isEliminated: false, isSittingOut: false }
        : s),
    })
    gsRef.current = apply(gsRef.current)
    setGs(apply)
    maybeResumeCash()
  }

  // Sandbox top-up: drop +50 BB onto ANY seat (incl. the hero) so you can build a deep
  // table and play whoever you want. Cash/sandbox only — it would break a tournament.
  function addChips(seatIdx: number) {
    const inc = Math.max(1, Math.round(bbAmt)) * 50
    const apply = (st: GState): GState => ({ ...st, seats: st.seats.map((s, i) => i === seatIdx ? { ...s, stack: s.stack + inc, isEliminated: false } : s) })
    gsRef.current = apply(gsRef.current)
    setGs(apply)
    maybeResumeCash()
  }

  // Hero rebuy with a chosen amount: refund the stack and resume the flow.
  function rebuyHero(amount: number) {
    const amt = Math.max(bbAmt, Math.round(amount))
    setGs(prev => {
      const seats = prev.seats.map(s => s.isHero
        ? { ...s, stack: amt, isEliminated: false, isSittingOut: false }
        : s)
      const ns = { ...prev, seats }
      gsRef.current = ns
      return ns
    })
    // Deal a fresh hand now that the hero is funded again.
    life.later(() => advanceToNextHand(), 250)
  }

  // Tournament re-entry: a fresh starting stack, field grows back by one, resume.
  // Never allowed once the final table is reached.
  function reEnterTournament() {
    if (!tournament || tourRef.current.finalTable) return
    if (owner && !useWallet.getState().debitBuyIn(tournament.buyIn)) return
    tourRef.current.busted = false
    tourRef.current.playersLeft += 1
    savedSessionRef.current = false   // allow the FINAL bullet's result to be recorded (was one-shot)
    tourBuyInsRef.current += 1         // another buy-in paid → net accounts for it at the end
    ;(tourRef.current as any).buyIns = tourBuyInsRef.current
    setTourResult(null)
    rebuyHero(tournament.startBB * tourLevels[0].bb)
  }

  // Replay a brand-new tournament with the SAME config — reset the clock / field /
  // result and deal a fresh hand 1, without going back through the setup page.
  function restartTournament() {
    if (!tournament) return
    tourRegisteredRef.current = false   // a brand-new event → a new registration
    flowGenRef.current++; cineRef.current = null; setCine(null)
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    tourRef.current = { levelIdx: 0, secondsLeft: tournament.levelMinutes * 60, playersLeft: tournament.field, finalTable: false, busted: false, place: 0 }
    savedSessionRef.current = false; tourBuyInsRef.current = 1; prevTourSessionIdRef.current = null   // fresh event → new bullet chain
    setTourLevelIdx(0)
    setTourHud({ playersLeft: tournament.field, secondsLeft: tournament.levelMinutes * 60 })
    setTourResult(null)
    sitOutRef.current = false; setSitOut(false)
    // createSeats() sizes stacks as stackBB × bbAmt, but bbAmt is still the END level's
    // (huge) blind here (the level-0 re-render hasn't happened yet) → wrong stacks. Force
    // the configured tournament starting stack (= startBB × level-0 BB, like a re-entry).
    const freshStack = tournament.startBB * tourLevels[0].bb
    startHand(createSeats().map(s => ({ ...s, stack: freshStack })), randomDealer(), 0)
  }

  function setPaused(paused: boolean) {
    const cur = gsRef.current
    if (cur.paused === paused) return
    // Update the ref synchronously so the (un)paused state is visible to any
    // timer we schedule right now — relying on gsRef after setGs would read the
    // stale (still-paused) value and silently skip resuming.
    const ns = { ...cur, paused }
    setGs(ns)
    gsRef.current = ns

    if (paused) {
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
      // Don't kill the deal animation mid-flight: it's brief and non-interactive, and
      // openPreflop preserves `paused` + routes the first action through scheduleAutoNext
      // (which honours pause). Clearing it here + the resume branch skipping 'dealing' used
      // to soft-lock the hand forever. Between-street transitions now poll via scheduleFlow.
      if (cur.phase !== 'dealing') { dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = [] }
    } else {
      // Resume: at showdown restart the next-hand countdown, otherwise the action loop —
      // but ONLY when an action is actually pending. Mid-transition (empty queue) the
      // scheduleFlow timer resumes the board/showdown itself; kicking scheduleAutoNext here
      // would hit processNextAction with an empty queue → a second endStreet (skipped street).
      if (ns.phase === 'showdown') {
        if (!heroIsBusted(ns)) scheduleNextHand()
      } else if (ns.phase !== 'idle' && ns.phase !== 'dealing' && ns.actQueue.length > 0) {
        scheduleAutoNext(ns, 300)
      }
    }
  }
  function togglePause() { setPaused(!gsRef.current.paused) }
  function applySpeed(nf: boolean, nt: boolean) {
    fastFwdRef.current = nf; setFastFwd(nf); turboRef.current = nt; setTurbo(nt)
    const cur = gsRef.current
    // Only kick the loop when an action is actually queued. Firing mid-transition
    // (empty queue, board dealing) would re-enter endStreet → skip a betting round.
    if (nf) useOnboarding.getState().markPassport('speed')
    if (nf && !cur.paused && !manualModeRef.current && cur.actQueue.length > 0 && cur.phase !== 'idle' && cur.phase !== 'showdown') scheduleAutoNext(cur, 20)
  }
  function cycleSpeed() {
    // Cycle: Normal → Accéléré → Turbo → Normal.
    if (!fastFwdRef.current) applySpeed(true, false)
    else if (!turboRef.current && !noHelp) applySpeed(true, true)  // no coach-peek turbo in a serious session
    else applySpeed(false, false)
  }
  function toggleFastSpeed() {
    // W: Rapide ⇄ Normal (also switches straight from Turbo → Rapide).
    if (fastFwdRef.current && !turboRef.current) applySpeed(false, false)
    else applySpeed(true, false)
  }
  function toggleTurboSpeed() {
    // X: Turbo ⇄ Normal (disabled in serious `noHelp` sessions).
    if (noHelp) return
    if (turboRef.current) applySpeed(false, false)
    else applySpeed(true, true)
  }

  // Tournament: opening the hand history pauses the game (and the blind clock, which
  // freezes while gs.paused); closing it resumes — but only if WE auto-paused, so a
  // manual pause before opening history is left paused on close.
  function openHistory() {
    perfReturnRef.current = false   // opened directly (not from the perf report)
    if (tournament && !gsRef.current.paused && gsRef.current.phase !== 'idle') {
      pausedByHistoryRef.current = true
      setPaused(true)
    }
    setHistoryOpen(true)
    useOnboarding.getState().markPassport('history')
  }
  function closeHistory() {
    setHistoryOpen(false)
    setHistoryReview(null)
    if (pausedByHistoryRef.current) { pausedByHistoryRef.current = false; setPaused(false) }
    // If we came here from a flagged spot in the perf report, go BACK to the report
    // (not to the end-of-tournament panel underneath it).
    if (perfReturnRef.current) { perfReturnRef.current = false; setPerfOpen(true) }
  }
  // Run (or re-open) the session perf report. The coach critique sweeps every hero
  // decision at the full coach budget, so it runs hand by hand, yielding to the browser
  // (the spinner paints and the page stays responsive).
  function openPerf() {
    if (perfEval) { setPerfOpen(true); return }
    setPerfLoading(true)
    void evaluateSessionAsync(handHistoryRef.current).then(ev => {
      if (!owner) { setPerfEval(ev); setPerfLoading(false); setPerfOpen(true); return }
      const kind: SessionKind = tournament ? 'tournament' : 'cash'
      const prev = recentPerfs(kind, owner)      // the progression window: the newest 60 (all are kept)
      const avg = prev.length ? Math.round(prev.reduce((s, p) => s + p.score, 0) / prev.length) : null
      savePerf(kind, { date: new Date().toISOString(), score: ev.score, grade: ev.grade, decisions: ev.decisions }, owner)
      setPerfTrend({ avg, prevCount: prev.length })
      setPerfEval(ev); setPerfLoading(false); setPerfOpen(true)
    })
  }
  // Jump from a flagged spot in the report straight into that hand's replay. Mark that
  // we should return to the report (not the result panel) when the replay is closed.
  function reviewPerfHand(handId: number, actionIdx: number) {
    perfReturnRef.current = true
    setPerfOpen(false)
    setHistoryReview({ id: handId, step: actionIdx })
    setHistoryOpen(true)
    useOnboarding.getState().markPassport('history')
  }

  // ─── Angry Coach helpers ───────────────────────────────────────────────────
  function applyAngerLevel(n: number) { angerLevelRef.current = n; setAngerLevel(n) }
  function toggleAngryMode() {
    const nv = !angryModeRef.current
    angryModeRef.current = nv; setAngryMode(nv)
    goodStreakRef.current = 0; applyAngerLevel(0)
    if (!nv && angryActiveRef.current) finishAngry()   // turning it off mid-scold resolves it
  }
  // A disagreement: escalate the level, freeze the action, run alarm → message.
  function triggerAngry(pAction: string, pAmount: number) {
    if (angryTimerRef.current) clearTimeout(angryTimerRef.current)
    const lvl = Math.min(3, angerLevelRef.current + 1)
    applyAngerLevel(lvl)
    goodStreakRef.current = 0
    pendingHeroActionRef.current = { action: pAction, amount: pAmount }
    angryActiveRef.current = true
    angryWaitingRef.current = false
    setAngry({ level: lvl, phase: 'alarm' })
    playSiren(lvl)
    try { if (navigator.vibrate) navigator.vibrate(lvl === 1 ? [130] : lvl === 2 ? [110, 60, 110] : [90, 50, 90, 50, 160]) } catch { /* ignore */ }
    angryTimerRef.current = life.later(() => {
      setAngry({ level: lvl, phase: 'message' })          // image → coach message
      angryTimerRef.current = life.later(() => endAngry(), 3000)
    }, 1000)
  }
  // 3s elapsed (or off-toggle): finish — but if the mouse is INSIDE the message,
  // wait until it leaves (handled by the heroPanelHover effect).
  function endAngry() {
    if (heroPanelHoverRef.current) { angryWaitingRef.current = true; return }
    finishAngry()
  }
  function finishAngry() {
    if (angryTimerRef.current) { clearTimeout(angryTimerRef.current); angryTimerRef.current = null }
    angryWaitingRef.current = false
    angryActiveRef.current = false
    setAngry(null)
    const pa = pendingHeroActionRef.current
    pendingHeroActionRef.current = null
    if (pa) heroAction(pa.action, pa.amount, true)        // now actually play the move
  }
  // An aligned decision counts toward calming down (3 in a row → back to 0).
  function registerGoodDecision() {
    if (angerLevelRef.current === 0) return
    const g = goodStreakRef.current + 1
    if (g >= 3) { goodStreakRef.current = 0; applyAngerLevel(0) }
    else goodStreakRef.current = g
  }

  // ─── Hero actions ────────────────────────────────────────────────────────
  function heroAction(action: string, amount = 0, bypassAngry = false) {
    if (angryActiveRef.current && !bypassAngry) return    // a scold is in progress — clicks locked
    const cur = gsRef.current
    const hero = cur.seats.find(s => s.isHero)
    if (!hero || !hero.isActive) return
    // Angry Coach: intercept a real decision, judge it against the coach's move.
    if (!bypassAngry && angryModeRef.current && !manualModeRef.current) {
      const rec = computeCoachMove()
      if (rec) {
        if (heroActClass(action) !== heroActClass(rec.action)) { triggerAngry(action, amount); return }
        registerGoodDecision()
      }
    }
    if (manualModeRef.current) pushManualUndo()

    let newState = executeAction(hero.idx, action, amount, cur)
    newState = { ...newState, actQueue: nextQueueAfter(newState, hero.idx, cur) }

    // Check fold win
    const stillIn = newState.seats.filter(s => !s.isFolded && !s.isEliminated)
    if (stillIn.length === 1) {
      const winner = foldWin(stillIn[0].idx, newState)
      setGs(winner); gsRef.current = winner
      saveCurrentHand(winner)
      return
    }

    if (manualModeRef.current) { advanceManual(newState); return }
    setGs(newState); gsRef.current = newState
    scheduleAutoNext(newState, 400)
  }

  // ── Manual authoring (scenario): apply one player's action, then light up the
  // next player to act — never auto-running bots. The coach updates because
  // executeAction feeds currentHandActionsRef + trackRange like any real action.
  function advanceManual(ns: GState) {
    if (ns.actQueue.length === 0) {
      // Street complete → collect + deal the next street; startStreet re-lights the
      // first actor (manual branch) once the board lands.
      setGs(ns); gsRef.current = ns
      endStreet(ns)
      return
    }
    const nextIdx = ns.actQueue[0]
    const s2 = { ...ns, seats: ns.seats.map((s, i) => ({ ...s, isActive: i === nextIdx })) }
    setGs(s2); gsRef.current = s2
  }

  // Snapshot the live state before a manual action so it can be undone.
  function pushManualUndo() {
    manualUndoRef.current.push({
      gs: gsRef.current,
      actions: [...currentHandActionsRef.current],
      ranges: JSON.parse(JSON.stringify(rangeRef.current)),
      rangeMeta: JSON.parse(JSON.stringify(rangeMetaRef.current)),
    })
    setManualUndoDepth(manualUndoRef.current.length)
  }
  // Step back one manual action — restores pot, bets, board, ranges and the
  // on-turn player. Multiple undos walk back across street boundaries too.
  function undoManual() {
    const snap = manualUndoRef.current.pop()
    setManualUndoDepth(manualUndoRef.current.length)
    if (!snap) return
    flowGenRef.current++; cineRef.current = null; setCine(null)  // cancel any pending street-transition timer
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    setManualPanel(null); setManualBet('')
    currentHandActionsRef.current = snap.actions
    rangeRef.current = snap.ranges; rangeHistoryRef.current = {}
    rangeMetaRef.current = snap.rangeMeta
    setGs(snap.gs); gsRef.current = snap.gs
  }

  function manualAct(seatIdx: number, action: string, rawAmount = 0) {
    const cur = gsRef.current
    if (!manualModeRef.current) return
    if (cur.actQueue[0] !== seatIdx) return           // turn-order guard: only the on-turn seat
    pushManualUndo()
    setManualPanel(null); setManualBet('')
    let ns = executeAction(seatIdx, action, rawAmount, cur)
    ns = { ...ns, actQueue: nextQueueAfter(ns, seatIdx, cur) }
    const stillIn = ns.seats.filter(s => !s.isFolded && !s.isEliminated)
    if (stillIn.length === 1) {
      const winner = foldWin(stillIn[0].idx, ns)
      setGs(winner); gsRef.current = winner
      saveCurrentHand(winner)
      return
    }
    advanceManual(ns)
  }

  // ─── Bot style label ─────────────────────────────────────────────────────
  // ─── Derived state ───────────────────────────────────────────────────────
  const hero = gs.seats.find(s => s.isHero)
  const isHeroTurn = hero?.isActive ?? false
  const isScenario = !!cfg.scenario
  const roomVariant: RoomVariant = simMode ? 'sim' : isScenario ? 'scenario' : 'default'
  // Hero is all-in inside a still-running hand (chips committed, board to come).
  const heroAllInLive = !!hero && hero.stack <= 0 && hero.isAllIn && !hero.isFolded
    && (hero.holeCards[0] !== null || hero.holeCards[1] !== null)
    && (gs.phase === 'preflop' || gs.phase === 'flop' || gs.phase === 'turn' || gs.phase === 'river')
  // Busted = no chips AND not in a live all-in (→ show the rebuy prompt).
  const heroBusted = !!hero && hero.stack <= 0 && !heroAllInLive
  const heroOut = !!hero && hero.isSittingOut          // actually dealt out this hand
  const sitOutPending = sitOut && !heroOut             // queued for the next hand
  const isShowdown = gs.phase === 'showdown'
  // The coach cards sit under the top bar — and under the tournament HUD (its "« collapse"
  // pill used to cover the level timer).
  const coachTop = compactTable ? (tournament ? 66 : 44) : (tournament ? 116 : 60)
  // All-in cinematic: cash games + tournaments only (not scenarios / the Revive sandbox).
  const cineOn = allInCinematic && !isScenario && !simMode
  cineAllowedRef.current = cineOn
  // Hero is live in the current hand (has cards, not folded/out) — used to show
  // the pre-action check boxes while waiting for other players.
  const heroInHand = !!hero && !hero.isFolded && !hero.isSittingOut && !heroBusted && !hero.isAllIn
    && (hero.holeCards[0] !== null || hero.holeCards[1] !== null)
    && gs.phase !== 'idle' && gs.phase !== 'dealing' && gs.phase !== 'showdown'
  // Coach hover-card is open when hovering the hero's own profile (or the panel) —
  // and forced open during an Angry-Coach scold (freezes the clock + shows the panel).
  const coachOpen = !noHelp && ((!!hero && heroInHand && (hoverSeat === hero.idx || heroPanelHover)) || (angry !== null && !!hero))
  coachOpenRef.current = coachOpen
  // Angry scold held open because the mouse was inside the message → finish (and
  // replay the move) the moment the mouse leaves.
  useEffect(() => {
    if (!heroPanelHover && angryWaitingRef.current) finishAngry()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heroPanelHover])
  // The opponent range "film" is open while hovering an in-hand opponent (or its
  // popup). Like the coach card, it FREEZES the clock — the point is to LEARN how
  // the range evolved, not to be rushed.
  const rangeFilmOpen = !noHelp && ((hoverSeat !== null && hoverSeat !== hero?.idx) || oppPanelHover || filmPinned)
  rangeFilmRef.current = rangeFilmOpen
  // Each time the hovered seat changes (incl. closing), start the new film unpinned.
  useEffect(() => { setFilmPinned(false) }, [hoverSeat])
  // Fresh-read mirror of filmPinned for the grace timer (which fires async).
  const filmPinnedRef = useRef(false)
  useEffect(() => { filmPinnedRef.current = filmPinned }, [filmPinned])
  // Grace timer: leaving an opponent's cards/panel (or the popup) does NOT close the
  // film instantly — a 1s window lets the cursor travel between the cards and the
  // range popup. If it lands on neither (e.g. you moved off the table), it closes.
  const oppGraceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancelOppGrace = (): void => { if (oppGraceRef.current) { clearTimeout(oppGraceRef.current); oppGraceRef.current = null } }
  useEffect(() => cancelOppGrace, [])
  // Preload all 52 card PNGs once on mount so flop/turn/river never stall on image fetch/decode.
  useEffect(() => { preloadCardImages() }, [])

  // Hero's represented (perceived) range — memoized so unrelated renders don't recompute it.
  const boardCountNow = gs.community.filter(Boolean).length
  const actionCountNow = currentHandActionsRef.current.length
  const heroSeatIdx = hero?.idx ?? -1
  const heroRepView = useMemo(
    () => (coachOpen && heroSeatIdx >= 0 && boardCountNow >= 3 && rangeRef.current[heroSeatIdx])
      ? rangeView(rangeRef.current[heroSeatIdx]) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [coachOpen, heroSeatIdx, gs.handNum, boardCountNow, actionCountNow, gs.currentBet],
  )
  const heroRepMeta = hero ? (rangeMetaRef.current[hero.idx] ?? { move: '—', effect: t('xtra.startRange') }) : null
  const preCanCheck = !!hero && gs.currentBet <= hero.bet          // no bet to call → check
  const preCallAmt = hero ? Math.min(gs.currentBet - hero.bet, hero.stack) : 0

  // Tournament ICM pressure (0..1): peaks on the bubble, lingers ITM from pay
  // jumps. Tightens the coach's gambling ranges (push/fold, call-offs, flats).
  const icmPressure = tournament ? (() => {
    const placesP = placesPaid(tournament.field, tournament.paidPct)
    const left = tourHud.playersLeft
    if (left <= 1) return 0
    const toBubble = left - placesP
    if (toBubble <= 0) return 0.22 // already in the money — mild pay-jump pressure
    return Math.max(0, Math.min(1, 1 - toBubble / (tournament.field * 0.12 + 6)))
  })() : 0
  // ICM factor FROZEN for the hand: the field keeps busting while you play, but a decision
  // (and its replay verdict, which reads it back from the record) must be judged with the
  // pressure the hand was dealt under.
  const handIcmRef = useRef({ hand: -1, icm: 1 })
  if (handIcmRef.current.hand !== gs.handNum) handIcmRef.current = { hand: gs.handNum, icm: 1 - icmPressure * 0.45 }
  const icmTighten = handIcmRef.current.icm

  // ── The hero's spot, derived ONCE (lib/spotContext) — the coach panel, the "Suivre le
  // coach" auto-play and the replay verdict ("Juge mon coup", session report) all read
  // the same object, so they can't disagree on position, ICM, players behind, reads…
  const spotFor = (st: GState) => buildSpotContext(liveSnapshot({
    seats: st.seats, dealerIdx: st.dealerIdx, phase: st.phase, community: st.community,
    pot: st.pot, currentBet: st.currentBet, bb: bbAmt, actions: currentHandActionsRef.current, icmTighten,
    hiddenProfiles: !!cfg.hideProfiles, live: cfg.tableStyle === 'live', readLevels: tagLevels(playerTags),
    frequentLimpers: handFreqLimpersRef.current,
    exploit: coachMode === 'exploit' && !noHelp ? exploitReads(st.seats) : undefined,
  }))
  const spot = hero ? spotFor(gs) : null
  const seatReads = coachMode === 'exploit' && !noHelp ? exploitReads(gs.seats) : null
  const canCheck = isHeroTurn && gs.currentBet === (hero?.bet ?? 0)
  const callAmt = isHeroTurn ? Math.min((gs.currentBet - (hero?.bet ?? 0)), hero?.stack ?? 0) : 0
  // Raise sizing (all "raise to" totals): minimum legal raise, all-in cap, and
  // whether the hero has enough chips behind the call to raise at all.
  const heroBet = hero?.bet ?? 0
  const heroStack = hero?.stack ?? 0
  const minRaiseTo = gs.currentBet + gs.minRaise
  const heroMaxTo = heroBet + heroStack
  const isOpenBet = gs.currentBet === 0
  // INCOMPLETE-RAISE RULE: when the hero faces a bet, the raise/all-in buttons are only
  // live if the action has been re-opened — i.e. a FULL raise happened since the hero last
  // acted (raiseLevel > the hero's actedLevel). An opponent's all-in for less than a full
  // raise does NOT reopen it: the hero may only call or fold.
  const heroReopened = isOpenBet || gs.currentBet <= heroBet || (gs.raiseLevel ?? 0) > (hero?.actedLevel ?? -1)
  const canRaise = isHeroTurn && heroStack > callAmt && heroReopened
  const clampRaise = (v: number) => Math.max(Math.min(minRaiseTo, heroMaxTo), Math.min(v, heroMaxTo))
  // Preflop quick sizes: pot fractions mean nothing before the flop → 2.2 / 2.5 / 3 / 4 BB
  // to open (or over limpers), 2.2× … 4× the raise when facing one.
  const preflopPresets = gs.phase === 'preflop'
    ? [2.2, 2.5, 3, 4].map(x => {
        const unopened = gs.currentBet <= bbAmt
        return { label: unopened ? `${x} BB` : `${x}x`, amt: clampRaise(Math.round((unopened ? bbAmt : gs.currentBet) * x)) }
      })
    : null
  // Pot shown in the center = everything committed minus the live bets that are
  // still sitting in front of players (those are drawn as separate stacks).
  const collectedPot = gs.pot - gs.seats.reduce((a, s) => a + s.bet, 0)
  // Dynamic chip denominations & live side-pot piles for Casino Table V2.
  const maxRefStack = gs.seats.reduce((m, s) => Math.max(m, s.stack + s.bet), gs.pot)
  const tableDenoms = useMemo(() => getTableDenominations(bbAmt, maxRefStack), [bbAmt, maxRefStack])
  const v2TimingNow = useMemo(() => getDealTiming(dealerSpeed), [dealerSpeed])
  // Only display distinct side pots when a live (non-folded) player is actually ALL-IN
  // AND there are multiple pots — never split ordinary SB/BB or open-street bets into fake side pots.
  const visualPots: VisualPot[] = useMemo(() => {
    if (!casinoV2 || gs.pot <= 0) return []
    const hasLiveAllIn = gs.seats.some(s => !s.isFolded && !s.isEliminated && s.isAllIn)
    if (!hasLiveAllIn) {
      return collectedPot > 0 ? [{ label: 'Pot', amount: collectedPot }] : []
    }
    // Check if the betting round is effectively capped by all-in stacks (not just live mid-street raises)
    const activeNonAllIn = gs.seats.filter(s => !s.isFolded && !s.isEliminated && !s.isAllIn)
    const allInResolved = activeNonAllIn.every(s => s.bet === 0) || activeNonAllIn.length <= 1
    if (!allInResolved) {
      return collectedPot > 0 ? [{ label: 'Pot', amount: collectedPot }] : []
    }
    const sp = computeSidePots(gs.seats)
    if (sp.length <= 1) return collectedPot > 0 ? [{ label: 'Pot', amount: collectedPot }] : []
    const deadMoney = Math.max(0, gs.pot - gs.seats.reduce((a, s) => a + (s.totalBet || 0), 0))
    return sp.map((p, i) => ({ label: i === 0 ? 'Main' : `Side ${i}`, amount: i === 0 ? p.amount + deadMoney : p.amount }))
  }, [casinoV2, gs.pot, gs.seats, collectedPot])

  // Reset the raise amount to a sensible default each time it becomes the hero's turn.
  useEffect(() => {
    if (!isHeroTurn) return
    const def = isOpenBet
      ? Math.max(bbAmt, Math.round(gs.pot * 0.5 / bbAmt) * bbAmt)
      : gs.currentBet + Math.round((gs.pot) * 0.5 / bbAmt) * bbAmt
    const baseAmt = Math.max(Math.min(minRaiseTo, heroMaxTo), Math.min(def, heroMaxTo))
    setHeroBetAmt(baseAmt)
    // Assists on: prefill the coach's exact recommended size on the next frame so the
    // Monte Carlo postflop equity calculation never freezes the card-deal animation.
    if (noHelp) return
    let inner: ReturnType<typeof setTimeout> | null = null
    const raf = requestAnimationFrame(() => {
      inner = setTimeout(() => {
        const mv = computeCoachMove()
        if (mv && (mv.action === 'RAISE' || mv.action === 'BET' || mv.action === 'ALL-IN')) {
          setHeroBetAmt(Math.min(heroMaxTo, mv.amount))
        }
      }, 0)
    })
    return () => { cancelAnimationFrame(raf); if (inner !== null) clearTimeout(inner) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHeroTurn, gs.handNum, gs.currentBet])

  // ── "Follow the coach" auto-play: execute EXACTLY the coach's recommended move
  // for the hero's current decision (precise fold/check/call/bet/raise/all-in size).
  // Uses the same engine + inputs as the live coach panel, so the action matches.
  // Compute the coach's recommended move for the hero's CURRENT decision WITHOUT playing
  // it (so Turbo can peek: auto-play folds/checks, stop for real decisions).
  function computeCoachMove(): { action: string; amount: number } | null {
    const cur = gsRef.current
    const h = cur.seats.find(s => s.isHero)
    if (!h || !h.isActive || manualModeRef.current || cur.paused) return null
    const c1 = h.holeCards[0], c2 = h.holeCards[1]
    if (!c1 || !c2) return null
    const sp = spotFor(cur)
    if (!sp) return null
    const toCall = Math.max(0, cur.currentBet - h.bet)
    const allInTo = h.bet + h.stack
    // Same exact size the coach panel shows (squeeze = 3× + 1× per caller, all-in past
    // half the effective stack…) — lib/spotContext.
    const size = cur.phase === 'preflop'
      ? coachPreflopSize(sp, coachPreflopMap(sp).get(handKeyFromCards(c1, c2)) ?? 'fold')
      : coachPostflopSize(sp, coachPostflopAdvice(sp, [c1, c2]))
    return size.move === 'fold' ? { action: toCall === 0 ? 'CHECK' : 'FOLD', amount: 0 }
      : size.move === 'check' ? { action: 'CHECK', amount: 0 }
      : size.move === 'call' ? { action: 'CALL', amount: toCall }
      : size.move === 'allin' ? { action: 'ALL-IN', amount: allInTo }
      : { action: size.move === 'bet' ? 'BET' : 'RAISE', amount: size.to }
  }
  function executeCoachMove() { const mv = computeCoachMove(); if (mv) heroAction(mv.action, mv.amount, true) }
  coachMoveRef.current = executeCoachMove

  // TURBO: when it's the hero's turn, peek the coach's move — auto-play (skip) ONLY a
  // FOLD (you're out of the hand → nothing to see). Everything else, incl. a CHECK,
  // STOPS for you (you're in the hand). Each skipped fold charges its virtual think-time
  // to the level clock (like the bots) so the blinds keep rising at a logical pace.
  useEffect(() => {
    if (!isHeroTurn || gs.paused || manualMode || !turboRef.current) return
    const mv = computeCoachMove()
    if (!mv || mv.action !== 'FOLD') return // only a FOLD is skipped; anything else → wait for you
    const id = setTimeout(() => {
      const h = gsRef.current.seats.find(s => s.isHero)
      if (!gsRef.current.paused && h?.isActive && turboRef.current) {
        if (fastFwdRef.current) consumeTourTime(1.5) // charge the skipped action's virtual time
        heroAction(mv.action, mv.amount, true)
      }
    }, 0)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHeroTurn, gs.handNum, gs.currentBet, gs.phase, turbo])


  // ── Keyboard shortcuts — only on the hero's turn, ignored while typing ──
  //   f = fold · c = check/call · &(1) = ⅓ · é(2) = ⅔ · "(3) = ½ pot · p = pot · a = all-in
  //   r = bet/raise at slider · ↑/↓ = ±1 BB (Shift = ±5 BB) · s = follow coach
  useEffect(() => {
    if (!isHeroTurn || gs.paused || manualMode) return  // manual mode has its own panel shortcuts
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      const k = e.key.toLowerCase()
      const sizeTo = (frac: number) => clampRaise(gs.currentBet + Math.round((gs.pot + callAmt) * frac / bbAmt) * bbAmt)
      const aggro = (amt: number) => { if (canRaise) heroAction(isOpenBet ? 'BET' : 'RAISE', amt) }
      if (k === 's') { if (noHelp) return; e.preventDefault(); useOnboarding.getState().markPassport('coach'); coachMoveRef.current() } // suivre le conseil du coach
      else if (k === 'f') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); heroAction('FOLD') }
      else if (k === 'c') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); if (canCheck) heroAction('CHECK'); else heroAction('CALL', callAmt) }
      else if (k === '&' || k === '1') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); aggro(sizeTo(1 / 3)) }
      else if (k === 'é' || k === '2') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); aggro(sizeTo(2 / 3)) }
      else if (k === '"' || k === '3') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); aggro(sizeTo(0.5)) }
      else if (k === 'p') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); aggro(sizeTo(1)) }
      else if (k === 'r') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); aggro(clampRaise(heroBetAmt)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (canRaise) setHeroBetAmt(v => clampRaise(v + (e.shiftKey ? 5 : 1) * bbAmt)) }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (canRaise) setHeroBetAmt(v => clampRaise(v - (e.shiftKey ? 5 : 1) * bbAmt)) }
      else if (k === 'a') { e.preventDefault(); useOnboarding.getState().markPassport('shortcut'); if (canRaise) heroAction('ALL-IN', heroMaxTo) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHeroTurn, gs.paused, gs.currentBet, gs.pot, callAmt, canCheck, canRaise, isOpenBet, heroMaxTo, bbAmt, manualMode, heroBetAmt])

  // ── Range/coach view is CLICK-driven now: Space toggles YOUR own coach card,
  //    Esc closes any open range/coach panel. (Hover no longer opens anything.) ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (historyOpen) return                 // the history modal owns Space/Esc while open
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      if (e.key === '?' || (e.shiftKey && e.key === '/')) {
        e.preventDefault()
        setShowShortcuts(s => !s)
      } else if (e.key === ' ' || e.code === 'Space') {
        if (!hero || noHelp) return   // serious session — coach card disabled
        e.preventDefault()
        cancelOppGrace(); setFilmPinned(false)
        useOnboarding.getState().markPassport('coach')
        setHoverSeat(s => (s === hero.idx ? null : hero.idx))
      } else if (e.key.toLowerCase() === 'd') {
        // D opens the coach card if closed, or toggles its detailed breakdown.
        if (!hero || noHelp) return
        e.preventDefault()
        cancelOppGrace(); setFilmPinned(false)
        useOnboarding.getState().markPassport('coach')
        if (hoverSeat !== hero.idx) { setCoachMinimized(false); setCoachDetails(true); setHoverSeat(hero.idx) }
        else setCoachDetails(v => !v)
      } else if (e.key.toLowerCase() === 'w') {
        // W toggles Rapide ⇄ Normal.
        e.preventDefault()
        toggleFastSpeed()
      } else if (e.key.toLowerCase() === 'x') {
        // X toggles Turbo ⇄ Normal.
        e.preventDefault()
        toggleTurboSpeed()
      } else if (e.key.toLowerCase() === 'v') {
        // V toggles Range Vision HUD.
        if (noHelp) return
        e.preventDefault()
        toggleRangeHud()
      } else if (e.key.toLowerCase() === 'g') {
        // G toggles GTO ⇄ PRO EXPLOIT.
        if (noHelp) return
        e.preventDefault()
        toggleCoachMode()
      } else if (e.key.toLowerCase() === 'q' || e.key === 'Pause') {
        // Q / Pause toggles game pause.
        e.preventDefault()
        togglePause()
      } else if (e.key === 'Escape') {
        // Esc closes shortcuts / range / coach panel first; otherwise saves silently & returns to lobby.
        if (showShortcuts) {
          e.preventDefault()
          setShowShortcuts(false)
        } else if (hoverSeat !== null) {
          e.preventDefault()
          setHoverSeat(null); setFilmPinned(false)
          heroPanelHoverRef.current = false; setHeroPanelHover(false)
          oppPanelHoverRef.current = false; setOppPanelHover(false)
        } else if (!e.defaultPrevented && !document.querySelector('[role="dialog"], [role="tooltip"]')) {
          e.preventDefault()
          if (simModeRef.current) exitSim()
          else { persistLiveNow(); navigate(guestMode ? '/welcome' : '/lobby') }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hero?.idx, hoverSeat, historyOpen, coachDetails, showShortcuts])
  // The coach closed (any way) → the next W starts again from the advice.
  useEffect(() => { if (!coachOpen) setCoachDetails(false) }, [coachOpen])

  // ── "H" — toggle the hand history, any time (cash OR tournament), as long as
  // there are saved hands. Not while typing or in the simulation sandbox. ──
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key.toLowerCase() !== 'h') return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      if (simMode) return // the sim sandbox replaces the history button
      e.preventDefault()
      if (historyOpen) closeHistory()
      else if (handHistory.length > 0) openHistory()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyOpen, handHistory.length, simMode])

  // Manual-mode shortcuts — active while the bet panel is open, for ANY on-turn
  // player: f = fold · c = check/call · a = all-in · Enter = send typed amount ·
  // Esc = close the panel. Work even with the number input focused (letters don't
  // type into it), and the digits still go to the input normally.
  useEffect(() => {
    if (!manualMode || manualPanel === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const idx = manualPanel
      const cur = gsRef.current
      const s = cur.seats[idx]
      if (!s) return
      const toCall = Math.max(0, cur.currentBet - s.bet)
      const maxTo = s.bet + s.stack
      const canCheckP = toCall === 0
      const k = e.key.toLowerCase()
      if (k === 'escape') { e.preventDefault(); setManualPanel(null); setManualBet('') }
      else if (k === 'f') { e.preventDefault(); manualAct(idx, 'FOLD', 0) }
      else if (k === 'c') { e.preventDefault(); manualAct(idx, canCheckP ? 'CHECK' : 'CALL', toCall) }
      else if (k === 'a') { e.preventDefault(); manualAct(idx, canCheckP ? 'BET' : 'RAISE', maxTo) }
      else if (k === 'enter') {
        const minTo = Math.min(maxTo, cur.currentBet + cur.minRaise)
        const typedTo = Math.round((parseFloat(manualBet) || 0) * bbAmt)
        if (typedTo >= (canCheckP ? bbAmt : minTo)) { e.preventDefault(); manualAct(idx, canCheckP ? 'BET' : 'RAISE', typedTo) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualMode, manualPanel, manualBet, bbAmt])

  // Backspace (the "Retour" key) undoes the last manual action — except while
  // editing the bet field, where it deletes a digit as usual.
  useEffect(() => {
    if (!manualMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Backspace') return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      e.preventDefault()
      undoManual()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manualMode])

  // Decision clock — ONLY in a SERIOUS session (noHelp). When the hero's time runs out,
  // auto-check if it's free, otherwise auto-fold (no sit-out — you keep playing). In a
  // NORMAL session there is NO clock at all: the hero takes all the time they want.
  useEffect(() => {
    // (In a serious session the coach/range panels are disabled, so no freeze needed.)
    if (!noHelp || !isHeroTurn || gs.paused || manualMode) return
    const t = setTimeout(() => {
      const cur = gsRef.current
      const h = cur.seats.find(s => s.isHero)
      if (!h || !h.isActive || cur.paused) return
      const toCall = cur.currentBet - h.bet
      heroAction(toCall <= 0 ? 'CHECK' : 'FOLD', 0, true)
    }, decisionTimer * 1000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noHelp, isHeroTurn, gs.paused, gs.handNum, gs.currentBet, manualMode])

  // If the live bet changes after queuing Check or Call $X (e.g. someone bets, raises or shoves),
  // clear the pre-action immediately so the player is NEVER forced into an unintended auto-call.
  useEffect(() => {
    const pa = preActionRef.current
    if ((pa === 'check' || pa === 'call') && preBetRef.current !== null && gs.currentBet !== preBetRef.current) {
      setPreAction('none')
    }
  }, [gs.currentBet])

  // Apply a queued pre-action ("check box") the instant it's the hero's turn.
  useEffect(() => {
    if (!isHeroTurn || preActionRef.current === 'none') return
    const pa = preActionRef.current
    const lockedBet = preBetRef.current
    setPreAction('none')
    const cur = gsRef.current
    const h = cur.seats.find(s => s.isHero)
    if (!h) return
    const toCall = cur.currentBet - h.bet
    if (pa === 'fold') heroAction('FOLD')
    else if (pa === 'checkfold') heroAction(toCall <= 0 ? 'CHECK' : 'FOLD')
    else if (pa === 'check') { if (toCall <= 0) heroAction('CHECK') }
    else if (pa === 'call') { if (lockedBet !== null && cur.currentBet === lockedBet && toCall > 0) heroAction('CALL', Math.min(toCall, h.stack)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHeroTurn])

  // A new hand clears any queued pre-action.
  useEffect(() => { setPreAction('none') }, [gs.handNum])
  // The portrait sizing panel closes as soon as the hero's turn ends.
  useEffect(() => { if (!isHeroTurn) setRaiseOpen(false) }, [isHeroTurn])

  // ─── All-in fire: impact (table shake) on the first all-in, an energy arc to each
  // player who pays it, and an arcade "ignite" sound — once per newly lit seat.
  const [tableShake, setTableShake] = useState(false)
  const [fireArcs, setFireArcs] = useState<{ id: string; from: number; to: number }[]>([])
  const fireSeenRef = useRef<Record<number, string>>({})
  const fireSig = gs.seats.map(s => (!s.isFolded && s.fire ? `${s.idx}${s.fire}` : '')).join(',')
  useEffect(() => {
    const seen = fireSeenRef.current
    const cur: Record<number, string> = {}
    gs.seats.forEach(s => { if (!s.isFolded && s.fire) cur[s.idx] = s.fire })
    fireSeenRef.current = cur
    if (!cineOn) return
    const fresh = Object.keys(cur).map(Number).filter(i => !seen[i])
    if (!fresh.length) return
    playSound('ignite')
    if (fresh.some(i => cur[i] === 'agg')) { setTableShake(true); setTimeout(() => setTableShake(false), 260) }
    const agg = Object.keys(cur).map(Number).find(i => cur[i] === 'agg')
    if (agg === undefined) return
    const arcs = fresh.filter(i => cur[i] === 'call').map(i => ({ id: `${gs.handNum}-${agg}-${i}`, from: agg, to: i }))
    if (!arcs.length) return
    setFireArcs(a => [...a, ...arcs])
    setTimeout(() => setFireArcs(a => a.filter(x => !arcs.some(y => y.id === x.id))), 420)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fireSig])

  // ─── Flow watchdog ─────────────────────────────────────────────────────────
  // The hand flow is driven by setTimeout chains. A BACKGROUNDED TAB throttles and can
  // drop them, so a hand could finish with the next one never dealt — the player had to
  // toggle a speed mode to un-stick it. This re-kicks the showdown→next-hand transition
  // when the tab regains focus and on a slow safety poll. `nextHandTimeoutRef` is nulled
  // when its timer fires, so a lingering 'showdown' with no pending timer means a stall.
  useEffect(() => {
    function kick() {
      const cur = gsRef.current
      if (simModeRef.current || manualModeRef.current) return
      if (cur.paused || heroIsBusted(cur) || tourRef.current.busted) return  // busted/won → tournament over
      if (cur.phase === 'showdown' && nextHandTimeoutRef.current == null) scheduleNextHand()
    }
    const onVis = () => { if (document.visibilityState === 'visible') kick() }
    document.addEventListener('visibilitychange', onVis)
    const id = setInterval(kick, 6000)
    return () => { document.removeEventListener('visibilitychange', onVis); clearInterval(id) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Just-in-time onboarding micro-tips (1 at a time, never blocking, retired once mastered).
  useEffect(() => {
    if (simModeRef.current || manualMode) return
    const onb = useOnboarding.getState()
    if (isHeroTurn && gs.handNum === 1) onb.maybeShowTip('actions')
    else if (gs.handNum === 2 && gs.phase === 'preflop' && !isHeroTurn) onb.maybeShowTip('speed')
    else if (gs.handNum === 2 && gs.phase === 'flop' && !noHelp) onb.maybeShowTip('coach')
    else if (gs.handNum === 3 && gs.phase === 'flop' && !noHelp) onb.maybeShowTip('vision')
    else if (gs.phase === 'showdown' && gs.handNum >= 1) onb.maybeShowTip('history')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHeroTurn, gs.handNum, gs.phase])

  // Continuously persist mid-hand state so F5, tab close, or leaving restores the exact situation.
  useEffect(() => {
    persistLiveNow()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gs])

  useEffect(() => {
    const flush = () => persistLiveNow()
    window.addEventListener('beforeunload', flush)
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('pagehide', flush)
      flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ─── Cleanup on unmount ──────────────────────────────────────────────────
  useEffect(() => {
    life.open()
    return () => {
      life.close(); flowGenRef.current++; cineRef.current = null   // the flow stops for good, transitions included
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
      if (nextHandTimeoutRef.current) clearTimeout(nextHandTimeoutRef.current)
      dealTimeoutsRef.current.forEach(t => clearTimeout(t)); dealTimeoutsRef.current = []
    }
  }, [life])

  // ─── JSX ─────────────────────────────────────────────────────────────────
  return (
    <div className="relative flex flex-col h-full overflow-hidden select-none" style={{background:'#0c0907'}}>

      {/* Keyboard shortcuts cheatsheet overlay (toggle with ?) */}
      {showShortcuts && (
        <div className="fixed inset-0 z-[220] flex items-center justify-center p-4"
          style={{ background: 'rgba(3,5,10,0.72)', backdropFilter: 'blur(4px)' }}
          onClick={() => setShowShortcuts(false)}>
          <div role="dialog" aria-modal="true" aria-label="Raccourcis clavier"
            className="w-full max-w-lg rounded-2xl border border-[#c9a227]/35 bg-[#0b1020] p-5 text-white shadow-2xl"
            onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-black uppercase tracking-widest text-[#f0d060]">Raccourcis clavier</h3>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => { useOnboarding.getState().resetOnboarding(); setShowShortcuts(false) }}
                  className="text-[#00d4ff]/80 hover:text-[#00d4ff] text-[11px] font-bold px-2 py-1 rounded-lg hover:bg-white/10">
                  {t('onb.resetBtn')}
                </button>
                <button type="button" onClick={() => setShowShortcuts(false)} className="text-white/40 hover:text-white text-xs font-bold px-2 py-1 rounded-lg hover:bg-white/10">Échap</button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-[12px]">
              {([
                ['F', 'Fold'],
                ['C', 'Check / Call'],
                ['R', 'Bet / Raise (slider)'],
                ['↑ / ↓', 'Sizing ±1 BB (Shift ±5 BB)'],
                ['1 / &', 'Sizing ⅓ pot'],
                ['3 / "', 'Sizing ½ pot'],
                ['2 / é', 'Sizing ⅔ pot'],
                ['P', 'Sizing Pot'],
                ['A', 'All-in'],
                ['S', 'Suivre le coach'],
                ['W', 'Rapide ⇄ Normal'],
                ['X', 'Turbo ⇄ Normal'],
                ['Espace', 'Ouvrir / fermer le Coach'],
                ['D', 'Détails du Coach'],
                ['V', 'Range Vision HUD'],
                ['G', 'GTO ⇄ PRO Exploit'],
                ['Q / Pause', 'Pause / Reprendre'],
                ['H', 'Historique des mains'],
                ['M', 'Son on / off (global)'],
                ['?', 'Aide raccourcis'],
                ['Échap', 'Fermer overlay / Lobby'],
              ] as const).map(([key, label]) => (
                <div key={key} className="flex items-center justify-between gap-2 py-1 border-b border-white/5">
                  <span className="text-white/70">{label}</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-white/10 border border-white/15 font-mono text-[10.5px] font-bold text-[#f0d060] whitespace-nowrap">{key}</kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── HEADER (draggable title bar) ── */}
      <header className={`app-drag flex items-center border-b border-white/8 flex-shrink-0 relative z-30 ${compactTable ? 'gap-1 px-2 py-0' : 'gap-3 px-4 py-2'}`}
        style={{background:'rgba(5,8,16,0.97)'}}>
        <button onClick={() => {
            if (simMode) { exitSim(); return }
            // Save the exact live state silently and return straight to the lobby — zero confirmation popup.
            persistLiveNow()
            navigate(guestMode ? '/welcome' : '/lobby')
          }}
          className="app-drag-none flex items-center gap-1.5 text-white/40 hover:text-white/70 transition-colors">
          <ArrowLeft size={15}/>
          <span className="text-[10px] uppercase tracking-widest whitespace-nowrap font-bold">{simMode ? t('game.quitSim') : t('game.quit')}</span>
        </button>
        <div className="h-4 w-px bg-white/10"/>
        {guestMode && (
          <div className="app-drag-none flex items-center gap-2 px-2.5 py-1 rounded-lg border border-emerald-400/40 bg-emerald-500/12 text-[10px] font-bold whitespace-nowrap">
            <span className="text-emerald-200">{t('guest.badge', { n: Math.min(GUEST_MAX_HANDS, guestState.handsPlayed), max: GUEST_MAX_HANDS })}</span>
            {guestState.pendingDelta > 0 && (
              <span className="inline-flex items-center gap-1 text-[#f0d060] font-black font-mono">
                <Wallet size={11} /> {t('guest.escrow', { amt: guestState.pendingDelta.toLocaleString() })}
              </span>
            )}
            <button
              type="button"
              onClick={() => navigate('/auth?mode=signup')}
              className="px-2 py-0.5 rounded bg-[#f0d060] text-[#0a0a0a] font-black uppercase tracking-wider hover:brightness-110 transition-all">
              {t('guest.saveCta')}
            </button>
          </div>
        )}
        {simMode && (
          <span className={`app-drag-none flex items-center gap-1.5 px-2.5 py-1 ${hdrTap} rounded-lg border text-[10px] font-black uppercase tracking-[0.18em] whitespace-nowrap`}
            style={{ borderColor: 'rgba(167,139,255,0.5)', background: 'rgba(120,90,230,0.18)', color: '#c8b6ff' }}>
            ⚡ Simulation · partie réelle en pause
          </span>
        )}
        {!simMode && isScenario && (
          <span className={`app-drag-none flex items-center gap-1.5 px-2.5 py-1 ${hdrTap} rounded-lg border text-[10px] font-black uppercase tracking-[0.18em] whitespace-nowrap`}
            style={{ borderColor: 'rgba(240,192,96,0.5)', background: 'rgba(200,120,50,0.16)', color: '#f0c878' }}>
            ✦ Setup Position{manualMode ? ' · mode manuel' : ''}
          </span>
        )}
        {manualMode && (
          <button onClick={undoManual} disabled={manualUndoDepth === 0}
            title={t('sess.undoTip')}
            className={`app-drag-none flex items-center gap-1.5 px-2.5 py-1 ${hdrTap} rounded-lg border text-[10px] font-bold uppercase tracking-widest whitespace-nowrap transition-all disabled:opacity-30 enabled:hover:bg-white/10`}
            style={{ borderColor: 'rgba(240,192,96,0.4)', background: 'rgba(255,255,255,0.05)', color: '#f0c878' }}>
            <ArrowLeft size={11}/> {t('sess.undoBtn')}{manualUndoDepth > 0 ? ` (${manualUndoDepth})` : ''} <span className="opacity-50">⌫</span>
          </button>
        )}
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-bold text-white/50 uppercase tracking-widest whitespace-nowrap">{t('sess.handLabel')}</span>
          <span className="text-[10px] font-bold text-[#c9a227]">#{gs.handNum}</span>
          {!portraitTable && <span className="text-[10px] px-2 py-0.5 rounded border border-white/10 text-white/40 font-bold uppercase tracking-widest whitespace-nowrap">
            {t('phase.' + gs.phase)}
          </span>}
        </div>
        {!portraitTable && <div className="h-4 w-px bg-white/10"/>}
        <div className={`${portraitTable ? 'hidden' : 'flex'} items-center gap-1.5`}>
          <span className="text-[10px] text-white/45 uppercase tracking-wide">Pot</span>
          <span className="text-[11px] font-bold text-[#c9a227] font-mono whitespace-nowrap">
            {money(gs.pot)}{showBB && gs.pot > 0 && !compactTable && <span className="text-white/50 font-semibold"> · {bbLabel(gs.pot, bbAmt)}</span>}
          </span>
        </div>
        <div className="flex-1"/>

        {/* Tools live in the side docks; the bar keeps only the table's state. */}
        {gs.phase === 'idle' && (
          <button onClick={() => startHand(gs.seats.length > 0 ? gs.seats : createSeats(), gs.seats.length > 0 ? gs.dealerIdx : randomDealer(), gs.handNum)}
            className={`app-drag-none flex items-center gap-1.5 px-3 py-1.5 ${hdrTap} rounded-lg text-[10px] font-bold uppercase tracking-widest whitespace-nowrap transition-all`}
            style={{background:'linear-gradient(135deg,#c9a227,#8B6810)',color:'#0a0a0a'}}>
            <Play size={12}/> {t('game.startShort')}
          </button>
        )}

        {/* Coach strategy switch — GTO baseline / EXPLOIT (deviates vs each profiled opponent) */}
        {!noHelp && gs.phase !== 'idle' && (
          <button onClick={toggleCoachMode} title={t('exploit.switchTip')} aria-label={t('exploit.switchTip')}
            className={`app-drag-none flex items-center rounded-full border p-0.5 text-[10px] font-black tracking-widest transition-colors ${portraitTable || compactTable ? 'min-h-[36px]' : ''} ${coachMode === 'exploit' ? 'border-amber-400/50 bg-amber-950/40' : 'border-white/12 bg-black/40'}`}>
            <span className={`px-2 py-1 rounded-full transition-colors ${coachMode === 'gto' ? 'bg-[#a78bff]/30 text-[#e4dcff]' : 'text-white/40'}`}>GTO</span>
            <span className={`px-2 py-1 rounded-full transition-colors ${coachMode === 'exploit' ? 'bg-amber-500/30 text-amber-200' : 'text-white/40'}`}>{t('exploit.exploit')}</span>
          </button>
        )}
        {/* Phones: "Follow the coach" stays one tap away (its dock is folded in the popover). */}
        {popDock && tournament && isHeroTurn && !manualMode && !heroBusted && !noHelp && (
          <button onClick={() => coachMoveRef.current()} aria-label={`${t('game.followCoach')} (S)`}
            className="app-drag-none w-10 h-10 rounded-xl border flex items-center justify-center"
            style={{ borderColor: 'rgba(167,139,255,0.8)', background: 'linear-gradient(135deg, rgba(124,92,240,0.55), rgba(78,56,168,0.55))', color: '#efe8ff' }}>
            <Sparkles size={17}/>
          </button>
        )}
        {/* Phones: every table tool sits in one popover under the bar (no side docks). */}
        {popDock && (
          <button onClick={() => setToolsOpen(v => !v)} aria-label={t('game.dockTools')}
            className={`app-drag-none w-10 h-10 rounded-xl border flex items-center justify-center transition-colors ${toolsOpen ? 'border-[#00d4ff]/60 bg-[#00d4ff]/15 text-[#67e8f9]' : 'border-white/10 bg-white/5 text-white/65'}`}>
            {toolsOpen ? <X size={18}/> : <MoreVertical size={18}/>}
          </button>
        )}

        {/* Dealer speed & burn controls (Casino Table V2) */}
        {casinoV2 && !portraitTable && (
          <div className="app-drag-none flex items-center gap-1">
            <button onClick={cycleDealerSpeed}
              title="Vitesse de distribution (Normale / Rapide / Instantanée)"
              className="px-2 py-1 rounded-lg border border-[#d4af37]/30 bg-[#0b1220]/80 text-[10px] font-bold uppercase tracking-wider text-[#f5e19a] hover:border-[#d4af37]/60 transition-colors whitespace-nowrap">
              {dealerSpeed === 'normal' ? '1×' : dealerSpeed === 'fast' ? '2×' : '⚡'}
            </button>
            <button onClick={toggleBurn}
              title={burnEnabled ? 'Burn card : ON' : 'Burn card : OFF'}
              className={`px-2 py-1 rounded-lg border text-[10px] font-bold uppercase tracking-wider transition-colors whitespace-nowrap ${burnEnabled ? 'border-[#d4af37]/45 bg-[#d4af37]/15 text-[#f5e19a]' : 'border-white/10 bg-white/5 text-white/40'}`}>
              Burn
            </button>
          </div>
        )}

        {/* Discreet desktop shortcuts help trigger */}
        {!isTouch && (
          <button type="button" onClick={() => setShowShortcuts(s => !s)}
            title="Raccourcis clavier (?)"
            aria-label="Raccourcis clavier"
            className="app-drag-none w-7 h-7 rounded-lg border border-white/12 bg-white/5 text-[11px] font-black text-[#f0d060]/85 hover:text-[#f0d060] hover:border-[#d4af37]/50 hover:bg-[#d4af37]/10 transition-colors">
            ?
          </button>
        )}

        {/* Language + sound */}
        <LanguageSwitcher className="app-drag-none" />
        <SoundToggle className="app-drag-none" />

        {/* Window controls — desktop only (hidden on web) */}
        {isElectron && (
          <div className="app-drag-none flex items-center gap-2 pl-1">
            <button onClick={() => window.api?.minimizeWindow()} title={t('sess.minimize')}
              className="w-3.5 h-3.5 rounded-full bg-yellow-400/70 hover:bg-yellow-400 transition-colors"/>
            <button onClick={() => window.api?.maximizeWindow()} title={t('sess.maximize')}
              className="w-3.5 h-3.5 rounded-full bg-green-400/70 hover:bg-green-400 transition-colors"/>
            <button onClick={() => window.api?.closeWindow()} title={t('sess.closeWin')}
              className="w-3.5 h-3.5 rounded-full bg-red-400/70 hover:bg-red-400 transition-colors"/>
          </div>
        )}
      </header>

      {/* ── TABLE AREA ── */}
      <div className="flex-1 relative overflow-hidden min-h-0"
        onClick={isTouch ? () => { setHoverSeat(null); cancelOppGrace(); setToolsOpen(false) } : undefined}>
        {casinoV2 ? <RoomV2 variant={roomVariant}/> : <Room variant={roomVariant}/>}

        {/* Non-blocking just-in-time onboarding tip */}
        <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-3 z-[65]">
          <DealerCoachTip />
        </div>

        {/* ── SIDE DOCKS ── the table's tools, on the outer edges (clear of the seats and
            of the coach cards): coach & reading tools on the left, flow controls on the
            right. Desktop: the left dock leaves the menu's hover strip free; touch: the
            dock's first button opens the menu (it replaces the old edge tab). */}
        <div className={popDock ? `${PORTRAIT_DOCK} ${toolsOpen ? 'flex' : 'hidden'}` : `absolute z-40 flex flex-col ${crowdedDock ? 'top-1.5' : 'top-1/2 -translate-y-1/2'} ${isTouch ? 'gap-1' : 'gap-1.5 p-1 rounded-2xl border border-white/5 bg-black/30'}`}
          style={popDock ? { top: 6, left: 8, right: 8, width: 'fit-content', marginInline: 'auto' } : { left: isTouch ? 'max(4px, env(safe-area-inset-left))' : 24 }}
          onClick={e => e.stopPropagation()}>
          {isTouch && (
            <DockButton side="left" icon={<Menu size={18}/>} label={t('game.dockMenu')}
              onClick={() => window.dispatchEvent(new Event('yp:open-menu'))}/>
          )}
          {crowdedDock && (
            <DockButton side="left" icon={dockOpen ? <X size={18}/> : <MoreVertical size={18}/>} label={t('game.dockTools')}
              active={dockOpen} tone={{ border: 'rgba(0,212,255,0.55)', bg: 'rgba(0,212,255,0.16)', fg: '#67e8f9' }}
              onClick={() => setDockOpen(v => !v)}/>
          )}
          {(!crowdedDock || dockOpen) && <>
          {hero && !noHelp && gs.phase !== 'idle' && (
            <DockButton side="left" icon={<Brain size={18}/>}
              label={coachOpen && !coachMin ? t('coach.collapse') : `${t('game.dockCoach')} (W)`}
              active={coachOpen && !coachMin} tone={{ border: 'rgba(167,139,255,0.7)', bg: 'rgba(110,80,220,0.3)', fg: '#d8ccff' }}
              disabled={!heroInHand}
              onClick={() => {
                if (coachOpen && !coachMin) { setCoachMinimized(true); return }
                setCoachMinimized(false); cancelOppGrace(); setFilmPinned(false); setHoverSeat(hero.idx)
              }}/>
          )}
          {!simMode && handHistory.length > 0 && (
            <DockButton side="left" icon={<History size={18}/>} label={`${t('game.dockHistory')} (H)`} onClick={openHistory}
              badge={<span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#c9a227] text-[#0a0a0a] text-[10px] font-black leading-4 text-center">{handHistory.length}</span>}/>
          )}
          {gs.phase !== 'idle' && !noHelp && (
            <DockButton side="left" icon={<Eye size={18}/>} label={isTouch ? t('game.tapPlayer') : t('game.hoverPlayer')}
              active tipOpen={lookTip} tone={{ border: 'rgba(201,162,39,0.45)', bg: 'rgba(201,162,39,0.12)', fg: '#e8c547' }}
              onClick={() => setLookTip(v => !v)}/>
          )}
          {sessionFormat && gs.phase !== 'idle' && !noHelp && (
            <DockButton side="left" icon={<Siren size={18}/>} label={t('game.angryCoach')} onClick={toggleAngryMode}
              active={angryMode} tone={{ border: 'rgba(239,68,68,0.65)', bg: 'rgba(220,38,38,0.25)', fg: '#fca5a5' }}
              badge={angryMode ? (
                <span className="absolute bottom-1 left-1/2 -translate-x-1/2 flex gap-0.5">
                  {[1, 2, 3].map(n => <span key={n} className="w-1 h-1 rounded-full" style={{ background: n <= angerLevel ? '#ef4444' : 'rgba(255,255,255,0.25)' }}/>)}
                </span>
              ) : undefined}/>
          )}
          </>}
          {/* "Follow the coach" — tournament auto-pilot: one click plays EXACTLY the
              coach's recommended move (precise size). Shortcut: S. Lives in the dock so
              it never sits on the Fold button. */}
          {tournament && isHeroTurn && !manualMode && !heroBusted && !noHelp && !popDock && (
            <motion.div initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }}>
              <DockButton side="left" icon={<Sparkles size={18}/>} label={`${t('game.followCoach')} (S)`}
                active tone={{ border: 'rgba(167,139,255,0.8)', bg: 'linear-gradient(135deg, rgba(124,92,240,0.55), rgba(78,56,168,0.55))', fg: '#efe8ff' }}
                onClick={() => coachMoveRef.current()}/>
            </motion.div>
          )}
        </div>

        {gs.phase !== 'idle' && (!crowdedDock || dockOpen) && (
          <div className={popDock ? `${PORTRAIT_DOCK} ${toolsOpen ? 'flex' : 'hidden'}` : `absolute z-40 flex flex-col ${crowdedDock ? 'top-1.5' : 'top-1/2 -translate-y-1/2'} ${isTouch ? 'gap-1' : 'gap-1.5 p-1 rounded-2xl border border-white/5 bg-black/30'}`}
            style={popDock ? { top: 62, left: 8, right: 8, width: 'fit-content', marginInline: 'auto' } : { right: isTouch ? 'max(4px, env(safe-area-inset-right))' : 16 }}
            onClick={e => e.stopPropagation()}>
            {sessionFormat && !simMode && (
              <DockButton side="right" icon={<FastForward size={18}/>}
                label={turbo ? t('xtra.turbo') : fastFwd ? t('xtra.fast') : t('xtra.accel')}
                active={fastFwd}
                tone={turbo
                  ? { border: 'rgba(168,139,255,0.75)', bg: 'rgba(124,78,214,0.28)', fg: '#c9b8ff' }
                  : { border: 'rgba(201,162,39,0.7)', bg: 'rgba(201,162,39,0.22)', fg: '#f2d375' }}
                onClick={cycleSpeed}/>
            )}
            {!simMode && !noHelp && (
              <DockButton side="right" icon={<Target size={18}/>} label={t('hud.toggle', { state: rangeHud ? 'ON' : 'OFF' })} hint={t('hud.help')}
                active={rangeHud} tone={{ border: 'rgba(52,211,153,0.7)', bg: 'rgba(16,185,129,0.22)', fg: '#6ee7b7' }}
                onClick={toggleRangeHud}/>
            )}
            {simMode && (
              <DockButton side="right" icon={<RefreshCw size={18}/>} label="Restart" onClick={restartSim}
                active tone={{ border: 'rgba(167,139,255,0.5)', bg: 'rgba(120,90,230,0.18)', fg: '#c8b6ff' }}/>
            )}
            {!simMode && !isScenario && (
              <DockButton side="right" icon={<Flame size={18}/>}
                label={t('allin.toggle', { state: allInCinematic ? 'ON' : 'OFF' })}
                active={allInCinematic} tone={{ border: 'rgba(251,146,60,0.7)', bg: 'rgba(234,88,12,0.22)', fg: '#fdba74' }}
                onClick={toggleAllInCinematic}/>
            )}
            <DockButton side="right" icon={<Coffee size={18}/>} label={sitOut ? 'Sit In' : 'Sit Out'} onClick={toggleSitOut}
              active={sitOut} tone={{ border: 'rgba(16,185,129,0.55)', bg: 'rgba(16,185,129,0.2)', fg: '#6ee7b7' }}/>
            <DockButton side="right" icon={gs.paused ? <Play size={18}/> : <Pause size={18}/>}
              label={gs.paused ? t('game.resume') : t('game.pause')} onClick={togglePause}
              active={gs.paused} tone={{ border: 'rgba(0,212,255,0.55)', bg: 'rgba(0,212,255,0.16)', fg: '#67e8f9' }}/>
            <DockButton side="right" icon={<Square size={16}/>} label="Stop" onClick={stopGame}
              active tone={{ border: 'rgba(185,28,28,0.45)', bg: 'rgba(127,29,29,0.25)', fg: 'rgba(248,113,113,0.85)' }}/>
          </div>
        )}

        {/* ── Soft animated tournament-hall backdrop (tournament only) ──
            Layered just above the Room base but BELOW the felt/seats/cards
            (which come later in the DOM), so the hall is only ever visible
            AROUND the table, never under it. Slow Ken-Burns breathing. */}
        {tournament && (
          <div className="absolute inset-0 pointer-events-none overflow-hidden">
            <motion.div className="absolute inset-0"
              initial={{ scale: 1.05 }}
              animate={reduceFx ? { scale: 1.08 } : { scale: [1.05, 1.14, 1.05], x: ['0%', '-1.6%', '0%'], y: ['0%', '-1.2%', '0%'] }}
              transition={reduceFx ? { duration: 0.4 } : { duration: 50, repeat: Infinity, ease: 'easeInOut' }}
              style={{ backgroundImage: 'url(/assets/tournament-bg.webp)', backgroundSize: 'cover', backgroundPosition: 'center', opacity: 0.6, filter: 'saturate(0.98) brightness(0.92)' }} />
            {/* Gentle wash so it stays soft and never fights the felt or text */}
            <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(8,7,5,0.34) 0%, rgba(8,7,5,0.46) 45%, rgba(5,4,3,0.66) 100%)' }} />
            {/* Centre vignette — focuses the eye on the table */}
            <div className="absolute inset-0" style={{ background: 'radial-gradient(60% 56% at 50% 48%, rgba(0,0,0,0.5) 0%, transparent 72%)' }} />
          </div>
        )}

        {/* ── Soft animated cash-game backdrop (cash games only) ── */}
        {!tournament && !isScenario && !simMode && (
          <div className="absolute inset-0 pointer-events-none overflow-hidden">
            <motion.div className="absolute inset-0"
              initial={{ scale: 1.05 }}
              animate={reduceFx ? { scale: 1.08 } : { scale: [1.05, 1.14, 1.05], x: ['0%', '-1.6%', '0%'], y: ['0%', '-1.2%', '0%'] }}
              transition={reduceFx ? { duration: 0.4 } : { duration: 50, repeat: Infinity, ease: 'easeInOut' }}
              style={{ backgroundImage: 'url(/assets/cashgame-bg.webp)', backgroundSize: 'cover', backgroundPosition: 'center', opacity: 0.6, filter: 'saturate(0.98) brightness(0.92)' }} />
            <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(6,9,16,0.36) 0%, rgba(5,8,14,0.48) 45%, rgba(4,6,12,0.66) 100%)' }} />
            <div className="absolute inset-0" style={{ background: 'radial-gradient(60% 56% at 50% 48%, rgba(0,0,0,0.5) 0%, transparent 72%)' }} />
          </div>
        )}

        {/* ── TOURNAMENT HUD ── */}
        {tournament && gs.phase !== 'idle' && curLevel && (() => {
          const startChips = tournament.startBB * tourLevels[0].bb
          const totalChips = tournament.field * startChips
          const playersLeft = tourHud.playersLeft
          const avgStack = totalChips / Math.max(1, playersLeft)
          const heroStack = hero?.stack ?? 0
          const rank = estimateRank(heroStack, avgStack, playersLeft)
          const places = placesPaid(tournament.field, tournament.paidPct)
          // ITM is LOCKED only when the remaining field ≤ paid spots (everyone left cashes),
          // not merely when the hero PROJECTS to cash — otherwise a slightly-above-average
          // stack shows a green "ITM +$X" from hand 1 with 800 players still to bust.
          const itm = playersLeft <= places
          const toBubble = playersLeft - places
          const Cell = ({ label, value, accent }: { label: string; value: string; accent?: boolean }) => (
            <div className="flex flex-col items-center px-3">
              <span className="text-[10px] uppercase tracking-widest text-white/35 font-bold">{label}</span>
              <span className={`text-[12px] font-black font-mono ${accent ? 'text-[#f0c060]' : 'text-white/85'}`}>{value}</span>
            </div>
          )
          const timer = coachOpen ? t('game.hudPause') : `${Math.floor(tourHud.secondsLeft / 60)}:${String(tourHud.secondsLeft % 60).padStart(2, '0')}`
          // Phone: a slim full-width strip pinned ABOVE the seats so it never covers a
          // player. Desktop keeps the rich floating pill.
          if (compactTable || portraitTable) {
            const Mini = ({ l, v, accent }: { l: string; v: string; accent?: boolean }) => (
              <span className="flex items-baseline gap-0.5 whitespace-nowrap">
                <span className="text-[6px] uppercase tracking-wider text-white/35 font-bold">{l}</span>
                <span className={`text-[10px] font-black font-mono ${accent ? 'text-[#f0c060]' : 'text-white/85'}`}>{v}</span>
              </span>
            )
            const status = (
              <span className={`text-[10px] font-black ${itm ? 'text-emerald-400' : toBubble <= 5 ? 'text-amber-400' : 'text-white/55'}`}>
                {itm ? t('game.hudItm', { prize: prizeForPlace(rank, tourPayouts()).toLocaleString() }) : toBubble <= 5 ? t('game.hudBubble', { n: toBubble }) : t('game.hudPaid', { n: places })}
              </span>
            )
            // Grouped: Level/Blinds/Next on the left, Players centred, Stack/Place/ITM
            // on the right — so the strip reads as 3 · players · 3.
            return (
              <div className={`absolute top-0 left-0 right-0 z-30 flex items-center justify-between border-b border-[#f0c060]/15 ${portraitTable ? 'flex-wrap gap-x-3 gap-y-0.5 px-2 py-1' : 'px-3 py-0.5'}`}
                style={{ background: 'rgba(14,10,3,0.97)', minHeight: HUD_STRIP_H }}>
                <div className="flex items-center gap-2.5">
                  <Mini l={t('game.hudLevel')} v={`${Math.min(tourLevelIdx + 1, tourLevels.length)}`} accent />
                  <Mini l={t('game.hudBlinds')} v={`${curLevel.sb.toLocaleString()}/${curLevel.bb.toLocaleString()}`} />
                  <Mini l={t('game.hudNextLevel')} v={timer} />
                </div>
                <Mini l={t('game.hudPlayers')} v={`${playersLeft.toLocaleString()}/${tournament.field.toLocaleString()}`} accent />
                <div className="flex items-center gap-2.5">
                  <Mini l={t('game.hudYourStack')} v={`${Math.round(heroStack / curLevel.bb)}bb`} accent />
                  <Mini l={t('game.hudPlace')} v={t('tour.placeN', { n: rank.toLocaleString() })} />
                  {status}
                </div>
              </div>
            )
          }
          // Split into TWO pills — tournament STRUCTURE on the left, YOUR STANDING on the
          // right — so the centre top stays clear and the back players are fully visible.
          const pillCls = 'absolute top-2 z-30 flex items-center rounded-xl border px-1 py-1.5 backdrop-blur-md divide-x divide-white/10'
          const pillStyle = { background: 'rgba(20,14,4,0.92)', borderColor: 'rgba(240,192,96,0.35)' } as const
          return (
            <>
              <div className={`${pillCls} left-2`} style={pillStyle}>
                <Cell label={t('game.hudLevel')} value={`${Math.min(tourLevelIdx + 1, tourLevels.length)}`} accent />
                <Cell label={t('game.hudBlinds')} value={`${curLevel.sb.toLocaleString()}/${curLevel.bb.toLocaleString()}${curLevel.ante ? ` (a${curLevel.ante.toLocaleString()})` : ''}`} />
                <Cell label={t('game.hudNextLevel')} value={timer} />
                <Cell label={t('game.hudPlayers')} value={`${playersLeft.toLocaleString()}/${tournament.field.toLocaleString()}`} accent />
              </div>
              <div className={`${pillCls} right-2`} style={pillStyle}>
                <Cell label={t('game.hudAvgStack')} value={`${Math.round(avgStack / curLevel.bb)} BB`} />
                <Cell label={t('game.hudYourStack')} value={`${Math.round(heroStack / curLevel.bb)} BB`} accent />
                <Cell label={t('game.hudPlace')} value={t('tour.placeN', { n: rank.toLocaleString() })} />
                <div className="flex flex-col items-center px-3">
                  <span className="text-[10px] uppercase tracking-widest text-white/35 font-bold">{t('game.hudStatus')}</span>
                  <span className={`text-[11px] font-black ${itm ? 'text-emerald-400' : toBubble <= 5 ? 'text-amber-400' : 'text-white/60'}`}>
                    {itm ? t('game.hudItm', { prize: prizeForPlace(rank, tourPayouts()).toLocaleString() }) : toBubble <= 5 ? t('game.hudBubble', { n: toBubble }) : t('game.hudPaid', { n: places })}
                  </span>
                </div>
              </div>
            </>
          )
        })()}

        {/* Idle overlay */}
        <AnimatePresence>
          {gs.phase === 'idle' && (
            <motion.div initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}
              className="absolute inset-0 z-20 flex items-center justify-center"
              style={{background:'rgba(0,0,0,0.7)'}}>
              <motion.div initial={{scale:0.9,y:20}} animate={{scale:1,y:0}}
                className="text-center flex flex-col items-center gap-4">
                <BrandLogo kind="stacked" className="w-[150px] h-auto" />
                <p className="text-white/40 text-sm">{t('game.idleStart')}</p>
                <button
                  onClick={() => startHand(gs.seats.length > 0 ? gs.seats : createSeats(), gs.seats.length > 0 ? gs.dealerIdx : randomDealer(), 0)}
                  className="mt-2 px-8 py-3 rounded-xl font-bold text-sm tracking-widest uppercase transition-all"
                  style={{background:'linear-gradient(135deg,#f0d060,#c9a227,#8B6810)',color:'#0a0a0a',boxShadow:'0 0 30px rgba(201,162,39,0.4)'}}>
                  {t('game.startGame')}
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Table container — note: leaving it must NOT close the opponent range film
            (the film is a fixed popup rendered OUTSIDE this container, so the cursor
            crosses this boundary to reach it). The film closes via its own zone-leave,
            the ✕, or Échap. Only clear a non-film hover (hero coach handles itself). */}
        <div ref={tableRef} className="absolute inset-0 flex items-center justify-center p-2"
          style={portraitTable ? { paddingBottom: 'calc(84px + env(safe-area-inset-bottom))', paddingTop: tournament ? HUD_STRIP_H * 2 + 4 : 4 }
            : { paddingBottom: compactTable ? 58 : padBotPx, paddingTop: compactTable && tournament ? HUD_STRIP_H + 2 : padTopPx }}
          onClick={() => {
            // Click on the felt (not a seat's cards — those stopPropagation) closes any
            // open range / coach card. Explicit dismiss; nothing auto-closes on hover now.
            if (hoverSeat === null) return
            setHoverSeat(null); setFilmPinned(false)
            heroPanelHoverRef.current = false; setHeroPanelHover(false)
            oppPanelHoverRef.current = false; setOppPanelHover(false)
          }}>
          <div ref={innerTableRef} className={`relative ${useScaledCanvas ? 'shrink-0' : 'w-full h-full'} ${tableShake ? 'table-shake' : ''}`}
            style={useScaledCanvas
              ? { width: DESKTOP_W, height: DESKTOP_H, transform: `scale(${tableScale})`, transformOrigin: 'center center', zIndex: 2 }
              : { maxWidth: DESKTOP_W, maxHeight: DESKTOP_H, zIndex: 2 }}>

            {/* Table SVG (zIndex: 2 so the dealer bust rests cleanly behind the upper rail) */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none"
              style={{ zIndex: 2, ...(portraitTable ? {} : { padding: '18px 28px' }) }}>
              <div style={portraitTable
                // Portrait: the same oval stood on its end — its width is the box's HEIGHT.
                ? { width: 'min(calc((100dvh - 150px) * 0.94), 158vw)', flexShrink: 0, transform: 'rotate(90deg)' }
                : {width:'100%',maxWidth:1120}}>
                {casinoV2 ? <TableSVGV2 variant={roomVariant}/> : <TableSVG variant={roomVariant}/>}
              </div>
            </div>

            {/* Complete Dealer (full tuxedo bust + gloved hands + shoe + burn pile) moving TOGETHER on 6-max & 9-max */}
            {casinoV2 && gs.phase !== 'idle' && (
              <>
                <DealerBustV2
                  visible={!compactTable && !portraitTable}
                  topSeatCentered={!portraitTable && gs.seats.length % 2 === 0}
                  aimX={dealerAim.x}
                />
                <DealerFigureV2
                  gesture={dealerGesture.kind}
                  gestureNonce={dealerGesture.nonce}
                  gestureSec={dealerGesture.sec}
                  compact={compactTable}
                  portrait={portraitTable}
                  topSeatCentered={!portraitTable && gs.seats.length % 2 === 0}
                  aimX={dealerAim.x}
                  pitchNonce={dealerAim.nonce}
                />
                <DealerShoe
                  shuffleNonce={shuffleNonce}
                  shuffleSec={v2TimingNow.shuffleMs / 1000}
                  burnCount={burnCountForBoard(boardCountNow, burnEnabled)}
                  compact={compactTable}
                  portrait={portraitTable}
                  topSeatCentered={!portraitTable && gs.seats.length % 2 === 0}
                />
              </>
            )}

            {/* Community cards — zIndex: 6 so cards sit cleanly ABOVE TableSVGV2 (zIndex: 2).
                V2 slides cards from the dealer shoe and performs a crisp two-sided 3D Y-flip. */}
            {gs.phase !== 'idle' && gs.phase !== 'dealing' && (
              <div className="absolute left-1/2 -translate-x-1/2" style={{top: portraitTable ? '41%' : '34%',transform:'translate(-50%,-50%)', zIndex: 6}}>
                <div className={`flex items-end ${compactTable || portraitTable ? 'gap-1' : 'gap-2'}`}>
                  {gs.community.map((card, i) => (
                    <div key={i} className="relative shrink-0" style={{ width: boardW, height: boardH }}>
                      {card ? (
                        casinoV2 ? (
                          <BoardCardV2
                            key={`${gs.handNum}-${i}-${card.rank}${card.suit}`}
                            rank={card.rank}
                            suit={card.suit}
                            slotIndex={i}
                            handNum={gs.handNum}
                            w={boardW}
                            h={boardH}
                            slotGap={compactTable || portraitTable ? 4 : 8}
                            tableWidth={logicalTableW}
                            tableHeight={logicalTableH}
                            portrait={portraitTable}
                            topSeatCentered={!portraitTable && gs.seats.length % 2 === 0}
                            delaySec={burnEnabled && v2TimingNow.burnMs > 0 ? (v2TimingNow.burnMs * 0.72) / 1000 : 0}
                            slideSec={fastFwdRef.current ? 0 : v2TimingNow.boardSlideMs / 1000}
                            flipSec={fastFwdRef.current ? 0 : v2TimingNow.boardFlipMs / 1000}
                            onFlip={() => { if (!fastFwdRef.current) playSound('flip') }}
                          />
                        ) : (
                          <motion.div key={`${gs.handNum}-${i}-${card.rank}${card.suit}`}
                            initial={{ y: -28, opacity: 0, scale: 0.72, rotateY: 75 }}
                            animate={{ y: 0, opacity: 1, scale: 1, rotateY: 0 }}
                            transition={{ type: 'spring', stiffness: 320, damping: 26, delay: i < 3 ? i * 0.13 : 0 }}>
                            <PlayingCard rank={card.rank} suit={card.suit} w={boardW} h={boardH}/>
                          </motion.div>
                        )
                      ) : (
                        <EmptySlot w={boardW} h={boardH}/>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Pot display — zIndex: 7 so pot & side pots sit cleanly ABOVE TableSVGV2 (zIndex: 2). */}
            {gs.phase !== 'idle' && gs.pot > 0 && (
              <div className="absolute left-1/2 -translate-x-1/2" style={{top:`${potPos.y}%`,transform:'translate(-50%,-50%)', zIndex: 7}}>
                {casinoV2 ? (
                  <PotClusterV2
                    totalPot={gs.pot}
                    pots={visualPots}
                    bbAmt={bbAmt}
                    showBB={showBB}
                    denominations={tableDenoms}
                    compact={compactTable}
                    portrait={portraitTable}
                  />
                ) : (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/70 border border-[#c9a227]/30 backdrop-blur-sm"
                    style={compactTable ? { transform: 'scale(0.56)' } : portraitTable ? { transform: 'scale(0.78)' } : undefined}>
                    {collectedPot > 0 && <ChipStack amount={collectedPot} sz={compactTable?10:20} maxVisible={6}/>}
                    <div className="flex flex-col leading-none">
                      <span className="text-[10px] text-white/45 uppercase tracking-widest">Pot total</span>
                      <span className="text-[13px] font-bold text-[#c9a227] font-mono whitespace-nowrap">
                        {money(gs.pot)}{showBB && <span className="text-[11px] font-semibold text-white/55"> · {bbLabel(gs.pot, bbAmt)}</span>}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Seats */}
            {gs.seats.map((seat) => {
              const pos = getSeatPosPct(seat.idx, gs.seats.length)
              const isWinner = gs.winners.includes(seat.idx)
              return (
                <SeatPanel
                  key={seat.idx}
                  seat={seat}
                  compact={compactTable || (portraitTable && !seat.isHero)}
                  bbUnit={showBB ? bbAmt : 0}
                  hideLevel={!!cfg.hideProfiles}
                  tagColor={playerTags[seat.idx] ? TAG_COLOR[playerTags[seat.idx]] : undefined}
                  tagTitle={`${t('game.tagHint')} · ${t(TAG_LABEL_KEY[playerTags[seat.idx] ?? 'none'])}`}
                  onTag={cfg.hideProfiles && !seat.isHero ? () => cycleTag(seat.idx) : undefined}
                  fire={cineOn && !seat.isFolded ? seat.fire : undefined}
                  profile={seatReads?.[seat.idx]}
                  hud={hudBubble(seat.idx, pos, compactTable ? 0.66 : portraitTable ? (seat.isHero ? 0.94 : 0.6) : 1)}
                  onEnter={rangeHud && !noHelp ? () => { if (hudPop[seat.idx] && !hudPop[seat.idx].out) return; const st = hudHoverStyle(hudLinesRef.current[seat.idx], seat.isFolded); if (st) popHud(seat.idx, st) } : undefined}
                  stackSide={parseFloat(pos.left) > 55 || seat.isHero ? 'left' : 'right'}
                  stackChips={casinoV2 && !compactTable && !portraitTable && gs.phase !== 'idle' && !seat.isEliminated && seat.stack > 0
                    ? <ChipStackV2 amount={seat.stack} denominations={tableDenoms} sz={18} maxCols={3} maxPerCol={8} colGap={1} />
                    : undefined}
                  avatarSize={compactTable ? (seat.isHero ? 56 : 46) : portraitTable && !seat.isHero ? 46 : 42}
                  style={{ left: pos.left, top: pos.top, transform: compactTable ? `${pos.transform} scale(0.66)`
                    : portraitTable ? `${pos.transform} scale(${seat.isHero ? 0.94 : 0.6})` : pos.transform }}
                  isWinner={isWinner}
                  isShowdown={isShowdown}
                  turnSeconds={decisionTimer}
                  turnNonce={`${gs.handNum}:${gs.currentBet}`}
                  turnPaused={gs.paused || coachOpen || manualMode || rangeFilmOpen}
                  hideTimer={manualMode || (seat.isHero && !noHelp)}
                  onRebuy={!tournament && seat.isEliminated ? () => rebuyPlayer(seat.idx) : undefined}
                  onAddChips={!tournament && !seat.isEliminated && !(portraitTable && !seat.isHero) ? () => addChips(seat.idx) : undefined}
                  onHoverCards={manualMode ? (entering) => {
                    // Manual authoring only: hovering the cards hides the bet panel
                    // (cards = range view). In normal play, ranges open on CLICK.
                    if (entering && manualModeRef.current && gsRef.current.actQueue[0] === seat.idx) setManualPanel(null)
                  } : undefined}
                  onHover={manualMode ? (entering) => {
                    // Manual authoring only: hovering the NAME/STACK of the on-turn seat
                    // reveals its BET panel. (Ranges are click-driven, not hover.)
                    const onTurnManual = manualModeRef.current && gsRef.current.actQueue[0] === seat.idx && !seat.isFolded
                      && gsRef.current.phase !== 'showdown' && gsRef.current.phase !== 'idle'
                    if (onTurnManual && entering) { setHoverSeat(s => (s === seat.idx ? null : s)); if (manualPanel !== seat.idx) { setManualBet(''); setManualPanel(seat.idx) } }
                  } : undefined}
                  onTapCards={(e) => {
                    // CLICK the cards to TOGGLE the range (opponents) / coach (hero) — on
                    // every device (hover no longer opens it). Click the same seat again,
                    // click the felt, or press Esc to close; Space toggles your own card.
                    e.stopPropagation()
                    if (noHelp) return   // serious session — no coach/range reveal
                    cancelOppGrace()
                    const opening = hoverSeat !== seat.idx
                    setHoverSeat(opening ? seat.idx : null)
                    setFilmPinned(opening && !seat.isHero)   // keep an opponent film open until dismissed
                    setHoverPos({ x: e.clientX, y: e.clientY })
                  }}
                />
              )
            })}

            {/* All-in energy arcs: a 400ms lightning bolt from the first all-in to each caller. */}
            {fireArcs.length > 0 && (
              <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ zIndex: 25 }}>
                {fireArcs.map(a => {
                  const p = getSeatPosPct(a.from, gs.seats.length), q = getSeatPosPct(a.to, gs.seats.length)
                  const pts = boltPoints(parseFloat(p.left), parseFloat(p.top), parseFloat(q.left), parseFloat(q.top))
                  return (
                    <g key={a.id} className="fire-arc">
                      <polyline points={pts} fill="none" stroke="#60a5fa" strokeWidth={6} strokeLinejoin="round" vectorEffect="non-scaling-stroke" opacity={0.45} />
                      <polyline points={pts} fill="none" stroke="#e0f2ff" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                    </g>
                  )
                })}
              </svg>
            )}

            {/* Manual authoring: a stylish arrow marks whose turn it is. Hovering the
                seat (like for the range) reveals the action panel — no click needed. */}
            {manualMode && gs.phase !== 'idle' && gs.phase !== 'dealing' && gs.phase !== 'showdown' && (() => {
              const idx = gs.actQueue[0]
              if (idx === undefined) return null
              const seat = gs.seats[idx]
              if (!seat || seat.isFolded) return null
              const pos = getSeatPosPct(idx, gs.seats.length)
              return (
                <div className="absolute z-20 pointer-events-none flex flex-col items-center"
                  style={{ left: pos.left, top: `calc(${pos.top} - 7.5%)`, transform: 'translate(-50%,-50%)' }}>
                  <span className="text-[8px] font-black uppercase tracking-[0.2em] text-[#f0c878] mb-0.5 animate-pulse"
                    style={{ textShadow: '0 0 8px rgba(240,192,96,0.7)' }}>{t('sess.toAct')}</span>
                  <svg width="26" height="16" viewBox="0 0 26 16" className="animate-bounce" style={{ filter: 'drop-shadow(0 2px 4px rgba(240,180,70,0.6))' }}>
                    <path d="M13 16 L2 3 Q13 8 24 3 Z" fill="#f0c060" stroke="#fff3c0" strokeWidth="0.8"/>
                  </svg>
                </div>
              )
            })()}

            {/* Dealer button — GLIDES to the next seat between hands (real-client feel)
                instead of teleporting. Kept mounted across hands so the position tweens. */}
            {gs.phase !== 'idle' && gs.seats.length > 0 && gs.seats[gs.dealerIdx] && (() => {
              const pos = getSeatPosPct(gs.dealerIdx, gs.seats.length)
              const leftPct = parseFloat(pos.left)
              const topPct = parseFloat(pos.top)
              // Offset dealer button slightly toward center (portrait: clear of the narrow seat
              // cards and of the hero's hole cards)
              const [offX, offY] = portraitTable ? portraitDealerOffset(leftPct, topPct)
                : [leftPct < 50 ? 8 : -8, topPct < 50 ? 6 : -6]
              return (
                <motion.div className="absolute pointer-events-none"
                  initial={false}
                  animate={{ left: `${leftPct + offX}%`, top: `${topPct + offY}%` }}
                  transition={{ type: 'spring', stiffness: 120, damping: 18, mass: 0.7 }}
                  style={{ transform: 'translate(-50%,-50%)', zIndex: 15 }}>
                  <DealerButtonToken size={compactTable?17:portraitTable?22:34}/>
                </motion.div>
              )
            })()}

            {/* Live bet stacks — one in front of every player who has committed chips */}
            {gs.phase !== 'idle' && gs.seats.map(seat => {
              if (seat.bet <= 0 || seat.isFolded) return null
              const pos = getSeatPosPct(seat.idx, gs.seats.length)
              const off = chipOffset(parseFloat(pos.left), parseFloat(pos.top))
              return (
                // The outer box centres the stack on its spot; framer animates an INNER box —
                // on the same element its scale/y wiped the translate(-50%,-50%) and every bet
                // stack sat half its size off to the right and down.
                <div key={`bet-${seat.idx}`} className="absolute pointer-events-none"
                  style={{
                    left: `calc(${pos.left} + ${off.x}%)`,
                    top: `calc(${pos.top} + ${off.y}% + ${off.py ?? 0}px)`,
                    transform: 'translate(-50%,-50%)',
                    // Above the seat panel (active hero = z20) so the bet is never hidden
                    // behind the hole cards; the hero's own bet sits highest.
                    zIndex: seat.isHero ? 26 : 22,
                  }}>
                <motion.div className="flex flex-col items-center gap-1"
                  initial={{ opacity: 0, scale: 0.78, y: 4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  transition={casinoV2 && !fastFwdRef.current
                    ? { type: 'spring', stiffness: 360, damping: 24, delay: 0.24 }
                    : { type: 'spring', stiffness: 340, damping: 22 }}>
                  {casinoV2
                    ? <ChipStackV2 amount={seat.bet} denominations={tableDenoms} sz={compactTable?12:22} maxCols={3} maxPerCol={compactTable?6:9} colGap={1} showDenom={!compactTable}/>
                    : <ChipStack amount={seat.bet} sz={compactTable?9:17} maxVisible={5}/>}
                  {/* Champagne-gold pill — dark text pops on the midnight felt and reads at a glance */}
                  <span className={`font-mono font-black tracking-tight text-[#1a1206] rounded-full whitespace-nowrap ${compactTable?'text-[8px] px-1.5 py-px':'text-[11px] px-2 py-0.5'}`}
                    style={{ background:'linear-gradient(135deg,#f7e58a 0%,#e8c84a 45%,#c9a227 100%)', border:'1px solid rgba(255,244,190,0.7)', boxShadow:'0 2px 9px rgba(0,0,0,0.6), 0 0 14px rgba(201,162,39,0.45)' }}>
                    {money(seat.bet)}
                  </span>
                </motion.div>
                </div>
              )
            })}

            {/* Hole-card pitch flights (2 clockwise rounds from dealer shoe to each seat) */}
            {casinoV2 && (
              <HoleCardFlightLayerV2
                flights={holeFlights}
                tableWidth={logicalTableW}
                tableHeight={logicalTableH}
                compact={compactTable}
                portrait={portraitTable}
              />
            )}

            {/* Chip flights — V2 uses pure GPU translate3d layer; V1 keeps legacy FlyingStack */}
            {casinoV2 ? (
              <ChipFlightLayerV2
                flights={chipFlights}
                tableWidth={logicalTableW}
                tableHeight={logicalTableH}
                denominations={tableDenoms}
                compact={compactTable}
              />
            ) : chipFlights.map(flight => (
              <motion.div key={flight.id}
                className="absolute pointer-events-none"
                style={{zIndex:50}}
                initial={{ left:`${flight.fromX}%`, top:`${flight.fromY}%`, x:'-50%', y:'-50%', opacity:0.95, scale:0.95 }}
                animate={{ left:`${flight.toX}%`, top:`${flight.toY}%`, x:'-50%', y:'-50%', opacity:flight.kind==='payout'?1:0.9, scale:1 }}
                transition={{ duration: flight.kind==='payout'?0.7:0.6, ease:'easeInOut' }}>
                <FlyingStack amount={flight.amount} sz={compactTable?9:17}/>
              </motion.div>
            ))}

          </div>
        </div>
      </div>

      {/* ── HERO CONTROLS ── floats over the bottom of the felt (no solid bar) so the
          table gets the full height and the back players stay visible. ── */}
      {gs.phase !== 'idle' && (
        <div className="absolute bottom-0 left-0 right-0 z-20 pointer-events-none safe-pb"
          style={{
            background: 'linear-gradient(to top, rgba(3,6,13,0.92) 45%, rgba(3,6,13,0.4) 78%, rgba(3,6,13,0))',
            paddingTop: compactTable ? 18 : 30
          }}>

          {/* Sit-out notice (cards/name/stack are already shown on the table seat) */}
          {hero && sitOutPending && (
            <div className="flex items-center px-4 py-1.5 border-b border-white/5">
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 font-bold uppercase tracking-wide">
                Sit out à la prochaine main
              </span>
            </div>
          )}

          {/* Action buttons — compact & centred (not full-width) so the felt shows through.
              `relative` anchors the floating raise-preset column; pointer-events re-enabled
              here (the gradient wrapper is click-through). */}
          <div className={`relative pointer-events-auto flex items-center justify-center max-w-full ${portraitTable ? 'px-3 gap-2 pt-1 pb-2' : compactTable ? 'flex-wrap px-2 gap-1.5 py-1' : 'flex-wrap px-3 gap-1.5 sm:gap-2.5 py-2'}`}>
            {heroAllInLive ? (
              <div className="flex-1 flex items-center justify-center gap-2">
                <div className="w-2 h-2 rounded-full bg-purple-400 animate-pulse"/>
                <p className="text-[10px] text-purple-300/90 uppercase tracking-widest font-bold">All-in — en attente du tableau…</p>
              </div>
            ) : heroBusted ? (
              <div className="flex-1 flex items-center justify-center gap-4">
                <div className="text-center">
                  <p className="text-[10px] text-red-400/80 uppercase tracking-widest font-bold">{t('sess.outOfChips')}</p>
                  <p className="text-[9px] text-white/40">{t('game.rechargeTapis')}</p>
                </div>
                <div className="flex items-center rounded-lg border border-[#c9a227]/40 bg-black/45 overflow-hidden">
                  <span className="pl-2.5 text-[12px] text-white/40 font-mono">{curSymbol()}</span>
                  <input
                    type="number"
                    value={rebuyAmt}
                    min={bbAmt}
                    step={bbAmt}
                    onChange={e => {
                      const n = parseInt(e.target.value, 10)
                      setRebuyAmt(Number.isNaN(n) ? 0 : Math.max(0, n))
                    }}
                    onKeyDown={e => { if (e.key === 'Enter' && rebuyAmt >= bbAmt) rebuyHero(rebuyAmt) }}
                    className="w-24 min-h-[44px] bg-transparent text-[14px] font-bold text-[#c9a227] font-mono px-1.5 py-2.5 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                </div>
                <div className="flex gap-1">
                  {[50, 100, 200].map(bb => (
                    <button key={bb} onClick={() => setRebuyAmt(bb * bbAmt)}
                      className="min-h-[44px] px-2.5 py-1 rounded text-[10px] font-bold bg-white/5 border border-white/10 text-white/55 hover:text-[#c9a227] hover:border-[#c9a227]/30 transition-all">
                      {bb}BB
                    </button>
                  ))}
                </div>
                <motion.button whileTap={{scale:0.95}}
                  onClick={() => rebuyAmt >= bbAmt && rebuyHero(rebuyAmt)}
                  className="min-h-[44px] px-6 py-2.5 rounded-xl font-bold text-sm tracking-widest uppercase transition-all"
                  style={{background:'linear-gradient(135deg,#22aa44,#145c22)',color:'white'}}>
                  Rebuy
                </motion.button>
              </div>
            ) : isHeroTurn && portraitTable ? (
              /* ── One-hand thumb bar: three full-width buttons; RAISE unfolds the sizing panel ── */
              <div className="flex-1 flex flex-col gap-2 min-w-0">
                {raiseOpen && canRaise && (() => {
                  const sizeTo = (frac: number) => clampRaise(gs.currentBet + Math.round((gs.pot + callAmt) * frac / bbAmt) * bbAmt)
                  const minTo = Math.min(minRaiseTo, heroMaxTo)
                  const amt = clampRaise(heroBetAmt)
                  const presets = [
                    ...(preflopPresets ?? [
                      { label: isOpenBet ? 'Min' : '2x', amt: isOpenBet ? minTo : clampRaise(gs.currentBet * 2) },
                      { label: '½ Pot', amt: sizeTo(1 / 2) },
                      { label: '¾ Pot', amt: sizeTo(3 / 4) },
                      { label: 'Pot', amt: sizeTo(1) },
                    ]),
                    { label: 'All-in', amt: heroMaxTo },
                  ]
                  return (
                    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
                      className="rounded-2xl border border-[#c9a227]/40 p-2.5 flex flex-col gap-2.5 shadow-2xl shadow-black/70"
                      style={{ background: 'rgba(14,11,5,0.97)' }}>
                      <div className="grid grid-cols-5 gap-1.5">
                        {presets.map(p => {
                          const on = amt === Math.min(p.amt, heroMaxTo)
                          return (
                            <button key={p.label} onClick={() => setHeroBetAmt(Math.min(p.amt, heroMaxTo))}
                              className={`min-h-[44px] rounded-lg border flex flex-col items-center justify-center leading-tight transition-colors ${on ? 'border-[#f5c542] bg-[#c9a227]/30 text-[#fff1c2]' : p.label === 'All-in' ? 'border-purple-500/50 bg-purple-950/50 text-purple-100' : 'border-[#c9a227]/35 bg-[#1a1408] text-[#f6dd85]'}`}>
                              <span className="text-[11px] font-black whitespace-nowrap">{p.label}</span>
                              <span className="text-[10px] font-mono opacity-75 whitespace-nowrap">{bbLabel(Math.min(p.amt, heroMaxTo), bbAmt)}</span>
                            </button>
                          )
                        })}
                      </div>
                      <div className="flex items-center gap-3">
                        <input type="range" min={minTo} max={heroMaxTo} step={bbAmt} value={amt}
                          onChange={e => setHeroBetAmt(Number(e.target.value))}
                          className="flex-1 h-9 accent-[#c9a227]" aria-label={t('game.betSize')} />
                        <div className="text-right leading-tight shrink-0">
                          <p className="text-[15px] font-black font-mono text-[#f5c542]">{money(amt)}</p>
                          <p className="text-[10px] font-mono text-white/50">{bbLabel(amt, bbAmt)}</p>
                        </div>
                      </div>
                      <motion.button whileTap={{ scale: 0.97 }}
                        onClick={() => { setRaiseOpen(false); heroAction(isOpenBet ? 'BET' : 'RAISE', amt) }}
                        className="min-h-[50px] w-full rounded-xl font-black uppercase tracking-widest text-[15px]"
                        style={{ background: 'linear-gradient(135deg,#f5d76e,#c9a227)', color: '#1a1206' }}>
                        {amt >= heroMaxTo ? 'All-in' : isOpenBet ? 'Bet' : 'Raise'} {money(amt)}
                      </motion.button>
                    </motion.div>
                  )
                })()}
                <div className="grid grid-cols-3 gap-2">
                  <motion.button whileTap={{ scale: 0.95 }} onClick={() => heroAction('FOLD')}
                    className="min-h-[54px] rounded-xl border border-red-600/50 bg-red-900/40 text-red-200 font-black uppercase tracking-widest text-[15px]">
                    Fold
                  </motion.button>
                  {canCheck ? (
                    <motion.button whileTap={{ scale: 0.95 }} onClick={() => heroAction('CHECK')}
                      className="min-h-[54px] rounded-xl border border-sky-500/50 bg-sky-900/40 text-sky-100 font-black uppercase tracking-widest text-[15px]">
                      Check
                    </motion.button>
                  ) : (
                    <motion.button whileTap={{ scale: 0.95 }} onClick={() => heroAction('CALL', callAmt)}
                      className="min-h-[54px] rounded-xl border border-emerald-500/50 bg-emerald-900/40 text-emerald-100 font-black uppercase leading-tight flex flex-col items-center justify-center">
                      <span className="text-[15px] tracking-widest">Call</span>
                      <span className="text-[11px] font-mono font-bold opacity-85">{money(callAmt)}</span>
                    </motion.button>
                  )}
                  <motion.button whileTap={{ scale: 0.95 }} disabled={!canRaise}
                    onClick={() => { if (!raiseOpen) setHeroBetAmt(v => clampRaise(v)); setRaiseOpen(v => !v) }}
                    className={`min-h-[54px] rounded-xl border font-black uppercase tracking-widest text-[15px] disabled:opacity-30 ${raiseOpen ? 'border-[#f5c542] bg-[#c9a227]/35 text-[#fff1c2]' : 'border-[#c9a227]/55 bg-[#3a2c08]/70 text-[#f5c542]'}`}>
                    {isOpenBet ? 'Bet' : 'Raise'}
                  </motion.button>
                </div>
              </div>
            ) : isHeroTurn ? (
              <>
                {/* ── Raise presets — chips in the action row, right of Raise-To (order-last),
                    so they never cover the hero's cards or the buttons. Each shows its pot
                    fraction, its size in BB and the $ amount; a tap raises that size. ── */}
                {canRaise && !(compactTable && showBetInput) && (() => {
                  const sizeTo = (frac: number) => clampRaise(gs.currentBet + Math.round((gs.pot + callAmt) * frac / bbAmt) * bbAmt)
                  const fmtBB = (amt: number) => { const b = amt / bbAmt; return b >= 10 ? `${Math.round(b)}` : `${Math.round(b * 10) / 10}` }
                  const seen = new Set<number>()
                  const presets = (preflopPresets ?? [
                    { label: '⅓', amt: sizeTo(1 / 3) },
                    { label: '½', amt: sizeTo(1 / 2) },
                    { label: '¾', amt: sizeTo(3 / 4) },
                    { label: 'Pot', amt: sizeTo(1) },
                  ]).filter(p => { if (p.amt >= heroMaxTo || seen.has(p.amt)) return false; seen.add(p.amt); return true })
                  return (
                    <div className={`order-last flex flex-row ${compactTable ? 'gap-1' : 'gap-1.5'}`}>
                      {/* All-in sits on top */}
                      <motion.button whileTap={{ scale: 0.96 }} onClick={() => heroAction('ALL-IN', heroMaxTo)}
                        className={`order-last min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-lg border border-purple-500/55 bg-[#1a1030] whitespace-nowrap hover:bg-purple-900/60 transition-all shadow-lg shadow-black/50 ${compactTable ? 'min-w-[42px] px-1.5 py-1' : 'px-3 py-1.5'}`}>
                        <span className="text-[10px] font-black text-purple-100 uppercase leading-none">{compactTable ? 'Max' : 'Max all-in'} <kbd className="ml-0.5 px-1 rounded bg-black/30 text-[8.5px] font-mono opacity-75 [@media(pointer:coarse)]:hidden">A</kbd></span>
                        <span className={`${compactTable ? 'text-[9px]' : 'text-[11px]'} font-black font-mono text-purple-100 leading-none`}>{compactTable ? bbLabel(heroMaxTo, bbAmt) : money(heroMaxTo)}</span>
                      </motion.button>
                      {presets.map(p => (
                        <motion.button key={p.label} whileTap={{ scale: 0.96 }} onClick={() => heroAction(isOpenBet ? 'BET' : 'RAISE', p.amt)}
                          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-lg border border-[#c9a227]/50 bg-[#1a1408] whitespace-nowrap hover:bg-[#c9a227]/25 transition-all shadow-lg shadow-black/50 ${compactTable ? 'min-w-[42px] px-1.5 py-1' : 'min-w-[48px] px-3 py-1.5'}`}>
                          {compactTable ? <>
                            <span className="text-[12px] font-black text-[#f6dd85] leading-none">{p.label}</span>
                            <span className="text-[9px] font-black font-mono text-[#f6dd85]/80 leading-none">{preflopPresets ? money(p.amt) : `${fmtBB(p.amt)}BB`}</span>
                          </> : <>
                            <span className="text-[10px] font-black text-[#f6dd85] leading-none">{preflopPresets && p.label.endsWith('BB') ? p.label : `${p.label} · ${fmtBB(p.amt)}BB`}</span>
                            <span className="text-[11px] font-black font-mono text-[#f6dd85] leading-none">{money(p.amt)}</span>
                          </>}
                        </motion.button>
                      ))}
                    </div>
                  )
                })()}

                {/* Fold */}
                <motion.button whileTap={{scale:0.95}}
                  onClick={() => heroAction('FOLD')}
                  className={`min-h-[44px] ${compactTable ? 'px-3 text-[13px]' : 'px-9 text-sm'} py-2.5 rounded-xl border border-red-700/40 bg-red-900/20 text-red-400 font-bold uppercase tracking-widest hover:bg-red-900/35 transition-all`}>
                  Fold <kbd className="ml-1 px-1 rounded bg-black/30 text-[9px] font-mono opacity-70 align-middle [@media(pointer:coarse)]:hidden">F</kbd>
                </motion.button>

                {/* Check / Call */}
                {canCheck ? (
                  <motion.button whileTap={{scale:0.95}}
                    onClick={() => heroAction('CHECK')}
                    className={`min-h-[44px] ${compactTable ? 'px-4 text-[13px]' : 'px-9 text-sm'} py-2.5 rounded-xl border border-sky-700/40 bg-sky-900/20 text-sky-400 font-bold uppercase tracking-widest hover:bg-sky-900/35 transition-all`}>
                    Check <kbd className="ml-1 px-1 rounded bg-black/30 text-[9px] font-mono opacity-70 align-middle [@media(pointer:coarse)]:hidden">C</kbd>
                  </motion.button>
                ) : (
                  <motion.button whileTap={{scale:0.95}}
                    onClick={() => heroAction('CALL', callAmt)}
                    className={`min-h-[44px] ${compactTable ? 'px-3 text-[13px]' : 'px-8 text-sm'} py-2.5 rounded-xl border border-emerald-700/40 bg-emerald-900/20 text-emerald-400 font-bold uppercase tracking-widest hover:bg-emerald-900/35 transition-all whitespace-nowrap`}>
                    Call {money(callAmt)} <kbd className="ml-1 px-1 rounded bg-black/30 text-[9px] font-mono opacity-70 align-middle [@media(pointer:coarse)]:hidden">C</kbd>
                  </motion.button>
                )}

                {/* Raise-To — confirms the current amount; the ⌨ toggles a custom input.
                    The presets above cover the standard sizes. */}
                {canRaise && (
                  <div className="flex items-center gap-1">
                    <button onClick={() => setShowBetInput(v => !v)} title="Custom amount"
                      className={`shrink-0 ${compactTable ? 'w-11 h-11' : 'w-9 h-9'} rounded-lg border flex items-center justify-center transition-all ${showBetInput ? 'border-[#c9a227]/50 bg-[#c9a227]/15 text-[#c9a227]' : 'border-white/10 bg-black/40 text-white/45 hover:text-[#c9a227] hover:border-[#c9a227]/30'}`}>
                      <Keyboard size={14}/>
                    </button>
                    {showBetInput && (
                      <div className="flex items-center rounded-lg border border-[#c9a227]/30 bg-black/45 overflow-hidden shrink-0">
                        <span className="pl-2.5 pr-0.5 text-[11px] text-white/35 font-mono">{curSymbol()}</span>
                        <input
                          type="number"
                          value={heroBetAmt}
                          min={Math.min(minRaiseTo, heroMaxTo)}
                          max={heroMaxTo}
                          step={bbAmt}
                          onChange={e => { const n = parseInt(e.target.value, 10); setHeroBetAmt(Number.isNaN(n) ? 0 : Math.min(Math.max(0, n), heroMaxTo)) }}
                          onBlur={() => setHeroBetAmt(v => clampRaise(v))}
                          onKeyDown={e => { if (e.key === 'Enter') heroAction(isOpenBet ? 'BET' : 'RAISE', clampRaise(heroBetAmt)) }}
                          className="w-[78px] min-h-[44px] bg-transparent text-[13px] font-bold text-[#c9a227] font-mono pl-1.5 pr-2.5 py-2 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                      </div>
                    )}
                    <motion.button whileTap={{scale:0.95}}
                      onClick={() => heroAction(isOpenBet ? 'BET' : 'RAISE', clampRaise(heroBetAmt))}
                      className={`min-h-[44px] ${compactTable ? 'px-3 text-[13px]' : 'px-6 text-sm'} py-2.5 rounded-xl border border-[#c9a227]/40 bg-[#c9a227]/15 text-[#c9a227] font-bold uppercase tracking-widest hover:bg-[#c9a227]/25 transition-all whitespace-nowrap`}>
                      {clampRaise(heroBetAmt) >= heroMaxTo ? 'All-in' : isOpenBet ? `Bet ${money(heroBetAmt)}` : `Raise ${money(heroBetAmt)}`} <kbd className="ml-1 px-1 rounded bg-black/30 text-[9px] font-mono opacity-70 align-middle [@media(pointer:coarse)]:hidden">R</kbd>
                    </motion.button>
                  </div>
                )}
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center gap-3">
                {heroOut ? (
                  <div className="flex items-center gap-3">
                    <div className="flex items-center gap-2">
                      <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse"/>
                      <p className="text-[10px] text-amber-300/80 uppercase tracking-widest">
                        {sitOut ? t('xtra.sitOutMsg') : t('xtra.sitInMsg')}
                      </p>
                    </div>
                    <button onClick={toggleSitOut}
                      className="min-h-[44px] px-4 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-widest transition-all"
                      style={{background:sitOut?'linear-gradient(135deg,#22aa44,#145c22)':'linear-gradient(135deg,#c9a227,#8B6810)',color:sitOut?'white':'#0a0a0a'}}>
                      {sitOut ? 'Sit In' : 'Sit Out'}
                    </button>
                  </div>
                ) : heroInHand && portraitTable ? (
                  <div className="grid grid-cols-3 gap-2 w-full">
                    {([
                      ['fold', 'Auto-Fold', 'border-red-500 bg-red-600/30 text-red-100', 'border-red-700/45 bg-red-900/20 text-red-300/90'],
                      ['checkfold', 'Check/Fold', 'border-amber-400 bg-amber-600/30 text-amber-100', 'border-amber-700/45 bg-amber-900/20 text-amber-300/90'],
                      [preCanCheck ? 'check' : 'call', preCanCheck ? 'Check' : `Call ${money(preCallAmt)}`, 'border-emerald-400 bg-emerald-600/30 text-emerald-100', 'border-emerald-700/45 bg-emerald-900/20 text-emerald-300/90'],
                    ] as const).map(([v, label, on, off]) => (
                      <button key={v} onClick={() => togglePreAction(v)}
                        className={`min-h-[48px] flex items-center justify-center gap-1.5 px-1 rounded-xl border text-[12px] font-bold uppercase tracking-wide whitespace-nowrap transition-all ${preAction === v ? on : off}`}>
                        <span className={`w-4 h-4 shrink-0 rounded border flex items-center justify-center text-[10px] ${preAction === v ? 'bg-white/25 border-white/60' : 'border-current opacity-60'}`}>{preAction === v ? '✓' : ''}</span>
                        <span className="truncate">{label}</span>
                      </button>
                    ))}
                  </div>
                ) : heroInHand ? (
                  /* Pre-action check boxes — compact (same footprint as the turn buttons),
                     clickable while it's not yet our turn. */
                  <div className="flex items-center justify-center gap-2">
                    <div className="hidden sm:flex items-center gap-1.5 mr-1">
                      <div className="w-2 h-2 rounded-full bg-[#00d4ff] animate-ping opacity-60"/>
                      <p className="text-[9px] text-white/35 uppercase tracking-widest whitespace-nowrap">{t('sess.waitingPreselect')}</p>
                    </div>
                    <button onClick={() => togglePreAction('fold')}
                      className={`min-h-[44px] flex items-center justify-center gap-1.5 ${compactTable ? 'px-4 text-[13px]' : 'px-6 text-sm'} py-2.5 rounded-xl border font-bold uppercase tracking-widest transition-all
                        ${preAction==='fold' ? 'border-red-500 bg-red-600/30 text-red-200 shadow-[0_0_16px_rgba(220,40,40,0.35)]' : 'border-red-700/40 bg-red-900/15 text-red-400/80 hover:bg-red-900/30'}`}>
                      <span className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] ${preAction==='fold'?'bg-red-500 border-red-400 text-white':'border-red-500/50'}`}>{preAction==='fold'?'✓':''}</span>
                      Fold
                    </button>
                    <button onClick={() => togglePreAction(preCanCheck ? 'check' : 'call')}
                      className={`min-h-[44px] flex items-center justify-center gap-1.5 ${compactTable ? 'px-4 text-[13px]' : 'px-6 text-sm'} py-2.5 rounded-xl border font-bold uppercase tracking-widest transition-all
                        ${preAction === (preCanCheck ? 'check' : 'call')
                          ? (preCanCheck ? 'border-sky-400 bg-sky-600/30 text-sky-100 shadow-[0_0_16px_rgba(40,140,220,0.35)]' : 'border-emerald-400 bg-emerald-600/30 text-emerald-100 shadow-[0_0_16px_rgba(40,200,120,0.35)]')
                          : (preCanCheck ? 'border-sky-700/40 bg-sky-900/15 text-sky-400/80 hover:bg-sky-900/30' : 'border-emerald-700/40 bg-emerald-900/15 text-emerald-400/80 hover:bg-emerald-900/30')}`}>
                      <span className={`w-4 h-4 rounded border flex items-center justify-center text-[10px] ${preAction === (preCanCheck ? 'check' : 'call')?(preCanCheck?'bg-sky-400 border-sky-300 text-white':'bg-emerald-400 border-emerald-300 text-white'):(preCanCheck?'border-sky-500/50':'border-emerald-500/50')}`}>{preAction === (preCanCheck ? 'check' : 'call')?'✓':''}</span>
                      {preCanCheck ? 'Check' : `Call ${money(preCallAmt)}`}
                    </button>
                  </div>
                ) : gs.phase === 'showdown' ? (
                  <div className="flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-[#c9a227] animate-pulse"/>
                    <p className="text-[10px] uppercase tracking-widest" style={{ color: cashCleared ? 'rgba(232,197,71,0.9)' : 'rgba(255,255,255,0.4)' }}>
                      {cashCleared ? t('game.tableCleared') : gs.paused ? t('game.paused') : t('game.handDonePrev')}
                    </p>
                  </div>
                ) : gs.phase === 'dealing' ? (
                  <p className="text-[10px] text-white/30 uppercase tracking-widest animate-pulse">{t('game.distributing')}</p>
                ) : (
                  <div className="flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-[#00d4ff] animate-ping opacity-60"/>
                    <p className="text-[10px] text-white/40 uppercase tracking-widest">{t('game.waiting')}</p>
                  </div>
                )}
              </div>
            )}
          </div>

        </div>
      )}

      {/* ── MANUAL action panel (scenario authoring) ── */}
      <AnimatePresence>
        {manualMode && manualPanel !== null && (() => {
          const seat = gs.seats[manualPanel]
          if (!seat) return null
          const toCall = Math.max(0, gs.currentBet - seat.bet)
          const maxTo = seat.bet + seat.stack
          const minTo = Math.min(maxTo, gs.currentBet + gs.minRaise)
          const canCheck = toCall === 0
          const potNow = gs.pot
          // "raise to" total for a fraction of the pot (bet vs raise math).
          const sizeTo = (frac: number) => Math.min(maxTo, canCheck
            ? Math.max(bbAmt, Math.round(potNow * frac))
            : Math.max(minTo, gs.currentBet + Math.round((potNow + toCall) * frac)))
          const typedTo = Math.round((parseFloat(manualBet) || 0) * bbAmt)
          const sendBet = (to: number) => manualAct(manualPanel, canCheck ? 'BET' : 'RAISE', to)
          return (
            <div className="fixed inset-x-0 bottom-24 z-[85] flex justify-center pointer-events-none">
              <motion.div initial={{ y: 20, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 16, opacity: 0 }}
                className="rounded-2xl border p-4 w-[440px] pointer-events-auto" style={{ background: '#180c08', borderColor: 'rgba(240,192,96,0.45)', boxShadow: '0 0 50px rgba(200,120,40,0.3)' }}>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-[12px] font-black uppercase tracking-widest text-[#f0c878]">
                    {seat.isHero ? 'Toi' : seat.name} <span className="text-[#c9a227]/70">{seat.position}</span> — action
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-white/45">{toCall > 0 ? t('xtra.toPay', { n: money(toCall) }) : t('xtra.noBet')} · pot {money(potNow)}</span>
                    <button onClick={() => { setManualPanel(null); setManualBet('') }} className="w-5 h-5 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-white/50 hover:text-white text-xs">✕</button>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => manualAct(manualPanel, 'FOLD', 0)}
                    className="flex-1 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-widest border border-red-700/40 bg-red-900/25 text-red-300 hover:bg-red-900/40">Fold</button>
                  <button onClick={() => manualAct(manualPanel, canCheck ? 'CHECK' : 'CALL', toCall)}
                    className="flex-1 py-2.5 rounded-xl text-[11px] font-black uppercase tracking-widest border border-emerald-600/40 bg-emerald-900/25 text-emerald-300 hover:bg-emerald-900/40">
                    {canCheck ? 'Check' : `Call ${money(toCall)}`}</button>
                </div>
                <div className="mt-2.5 rounded-xl border border-white/10 bg-black/30 p-2.5">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-[9px] uppercase tracking-widest text-white/40 font-bold">{canCheck ? 'Bet' : 'Raise'} to (BB)</span>
                    <input autoFocus type="number" value={manualBet} onChange={e => setManualBet(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter' && typedTo >= (canCheck ? bbAmt : minTo)) { e.preventDefault(); sendBet(typedTo) } }}
                      placeholder={(() => { const v = minTo / bbAmt; return v % 1 === 0 ? String(v) : v.toFixed(1) })()}
                      className="w-20 bg-black/50 border border-white/15 rounded px-2 py-1 text-[13px] text-white text-center outline-none focus:border-[#c9a227]/60" />
                    <button disabled={typedTo < (canCheck ? bbAmt : minTo)} onClick={() => sendBet(typedTo)}
                      className="ml-auto px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-widest disabled:opacity-30"
                      style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#1a0e02' }}>
                      {canCheck ? 'Bet' : 'Raise'} ${typedTo || 0}
                    </button>
                  </div>
                  <div className="flex gap-1.5">
                    {([['½ pot', 0.5], ['¾ pot', 0.75], ['pot', 1]] as const).map(([lbl, f]) => (
                      <button key={lbl} onClick={() => sendBet(sizeTo(f))}
                        className="flex-1 py-1 rounded-lg text-[9px] font-bold uppercase tracking-widest border border-white/10 bg-white/5 text-white/60 hover:bg-white/10">
                        {lbl} <span className="text-white/35">${sizeTo(f)}</span></button>
                    ))}
                    <button onClick={() => sendBet(maxTo)}
                      className="flex-1 py-1 rounded-lg text-[9px] font-bold uppercase tracking-widest border border-[#c9a227]/30 bg-[#c9a227]/10 text-[#c9a227] hover:bg-[#c9a227]/20">All-in ${maxTo}</button>
                  </div>
                </div>
              </motion.div>
            </div>
          )
        })()}
      </AnimatePresence>

      {/* ── TOURNAMENT result (hero busted) ── */}
      <AnimatePresence>
        {tournament && tourResult && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[95] flex items-center justify-center" style={{ background: 'rgba(8,5,2,0.82)' }}>
            <motion.div initial={{ scale: 0.92, y: 18 }} animate={{ scale: 1, y: 0 }}
              className="rounded-2xl border p-8 text-center max-w-md"
              style={{ background: '#160f04', borderColor: 'rgba(240,192,96,0.4)', boxShadow: '0 0 60px rgba(200,140,40,0.35)' }}>
              <div className="text-5xl mb-2">{tourResult.prize > 0 ? '🏅' : '☠️'}</div>
              <h2 className="text-lg font-black uppercase tracking-[0.18em] text-[#f0c060]">{t('game.tourFinished')}</h2>
              <p className="text-[15px] text-white/80 mt-2">{t('game.youFinish', { place: tourResult.place.toLocaleString(), field: tournament.field.toLocaleString() })}</p>
              <p className={`text-[13px] mt-1 font-bold ${tourResult.prize > 0 ? 'text-emerald-400' : 'text-white/40'}`}>
                {tourResult.prize > 0 ? t('game.prize', { amount: tourResult.prize.toLocaleString() }) : t('game.noPrize')}
              </p>
              {handHistory.length > 0 && (
                <button onClick={openPerf}
                  className="w-full flex items-center justify-center gap-2.5 mt-5 px-5 py-3 rounded-xl font-black uppercase tracking-[0.18em] text-[13px] transition-all hover:scale-[1.02]"
                  style={{ background: 'linear-gradient(135deg,#7c3aed,#c026d3)', color: '#fff', boxShadow: '0 0 28px rgba(168,85,247,0.4)' }}>
                  <Target size={16}/> {t('game.evaluatePerf')}
                </button>
              )}
              <div className="flex items-center justify-center gap-3 mt-4">
                {tournament.reentry && (
                  <button onClick={reEnterTournament}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-black uppercase tracking-[0.16em] text-[12px] transition-all hover:scale-[1.03]"
                    style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#1a0e02' }}>
                    <RefreshCw size={14}/> Re-entry
                  </button>
                )}
                <button onClick={restartTournament} title={t('game.restartTitle')}
                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-black uppercase tracking-[0.16em] text-[12px] transition-all hover:scale-[1.03]"
                  style={{ background: 'linear-gradient(135deg,#5ad19a,#2e9e6b)', color: '#04140c' }}>
                  <RefreshCw size={14}/> {t('game.rejouer')}
                </button>
                {handHistory.length > 0 && (
                  <button onClick={openHistory} title={t('game.viewHistory')}
                    className="flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold uppercase tracking-[0.16em] text-[12px] border border-[#c9a227]/40 bg-[#c9a227]/10 text-[#f0c060] hover:bg-[#c9a227]/20 transition-all">
                    <Eye size={14}/> {t('game.viewHistory')}
                  </button>
                )}
                <button onClick={() => navigate('/tournament')}
                  className="px-5 py-2.5 rounded-xl font-bold uppercase tracking-[0.16em] text-[12px] border border-white/15 bg-white/5 text-white/60 hover:bg-white/10 transition-all">
                  {t('game.quit')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── HAND HISTORY MODAL ── */}
      <AnimatePresence>
        {historyOpen && handHistory.length > 0 && (
          <HandHistoryModal key={historyReview ? `rev-${historyReview.id}-${historyReview.step}` : 'hist'}
            records={handHistory} onClose={closeHistory} onRevive={reviveSituation}
            initialId={historyReview?.id} initialStep={historyReview?.step}/>
        )}
      </AnimatePresence>

      {/* ── SESSION PERF REPORT ("Évaluer ma perf") ── */}
      <AnimatePresence>
        {perfLoading && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-[120] flex flex-col items-center justify-center gap-4" style={{ background: 'rgba(4,3,8,0.9)' }}>
            <Target size={40} className="text-[#c026d3] animate-pulse"/>
            <p className="text-[13px] text-white/70 uppercase tracking-[0.2em] font-bold">{t('perf.analyzing')}</p>
          </motion.div>
        )}
        {perfOpen && perfEval && (
          <PerfReportModal ev={perfEval} trend={perfTrend} onClose={() => setPerfOpen(false)} onReviewHand={reviewPerfHand}/>
        )}
      </AnimatePresence>

      {/* ── All-in showdown cinematic ── */}
      <AnimatePresence>
        {cine && (
          <AllInShowdownOverlay key={`cine-${cine.gen}-${gs.handNum}`} players={cine.players} board={cine.community}
            known={cine.known} compact={compactTable || isPhone || portraitTable} portrait={portraitTable} onDone={finishCinematic}/>
        )}
      </AnimatePresence>

      {/* ── Revive sandbox: end-of-hand prompt (replay re-draws opponents) ── */}
      <AnimatePresence>
        {simMode && simResult && (
          // Non-blocking dock: the table, the revealed cards and the range popups stay
          // fully visible/interactive so the player can analyse the hand at their own
          // pace, then calmly choose to replay or quit.
          <motion.div initial={{opacity:0, y:-16}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-16}}
            className="fixed top-[64px] left-1/2 -translate-x-1/2 z-[80] pointer-events-none">
            <div className="pointer-events-auto rounded-2xl border px-5 py-3 flex items-center gap-5 backdrop-blur-md"
              style={{ background:'rgba(14,12,34,0.92)', borderColor:'rgba(167,139,255,0.45)', boxShadow:'0 10px 50px rgba(120,90,230,0.4)' }}>
              <div className="text-left">
                <div className="flex items-center gap-2">
                  <span className="text-lg">⚡</span>
                  <h2 className="text-[12px] font-black uppercase tracking-[0.16em] text-[#c8b6ff]">{t('game.handDone')}</h2>
                </div>
                <p className="text-[11px] text-white/55 mt-0.5">
                  {simResult.winners.map(wi => simResult.seats.find(s => s.idx === wi)?.name ?? '?').join(', ') || '—'} {t('lb.winVerb')}
                  {(() => { const h = simResult.seats.find(s => s.isHero); return h && simResult.winners.includes(h.idx) ? t('game.youWin') : '' })()}
                </p>
                <p className="text-[9.5px] text-white/35 mt-0.5">Analyse le coup — survole les cartes pour voir les ranges. Prends ton temps.</p>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button onClick={restartSim}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl font-black uppercase tracking-[0.14em] text-[11px] transition-all hover:scale-[1.04]"
                  style={{ background:'linear-gradient(135deg,#a78bff,#6d4ed6)', color:'#0a0716' }}>
                  <RefreshCw size={13}/> Rejouer
                </button>
                <button onClick={exitSim}
                  className="px-4 py-2 rounded-xl font-bold uppercase tracking-[0.14em] text-[11px] border border-white/15 bg-white/5 text-white/60 hover:bg-white/10 transition-all">
                  Quitter
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── OPPONENT range "film" popup. Hovering an in-hand opponent freezes the
            clock and replays how their range narrowed across the hand, action by
            action (cells fade to grey, surviving value hands light up). Interactive
            (pointer-events-auto) so the scrubber works; a grace timer on the seat
            lets the cursor reach it. ── */}
      {hoverSeat !== null && hoverSeat !== hero?.idx && hoverPos && (() => {
        const seat = gs.seats.find(s => s.idx === hoverSeat)
        if (!seat || seat.isFolded || seat.isSittingOut || seat.isEliminated || !rangeRef.current[hoverSeat]) return null
        // Prefer the recorded film; fall back to a single static frame (revive/restore).
        const history: RangeStep[] = rangeHistoryRef.current[hoverSeat]?.length
          ? rangeHistoryRef.current[hoverSeat]
          : [{ view: rangeView(rangeRef.current[hoverSeat]), ...(rangeMetaRef.current[hoverSeat] ?? { move: '—', effect: t('rev.noActionYet') }), caption: t('rev.currentRange') }]
        const W = 482, H = 660
        let x = hoverPos.x + 22, y = hoverPos.y - H / 2
        if (x + W > window.innerWidth - 8) x = hoverPos.x - W - 22
        if (x < 8) x = 8
        if (y + H > window.innerHeight - 8) y = window.innerHeight - H - 8
        if (y < 8) y = 8
        const closeFilm = () => { oppPanelHoverRef.current = false; setOppPanelHover(false); setFilmPinned(false); setHoverSeat(null) }
        // Pop the per-hand explanation toward the screen centre (room there).
        const explainSide: 'left' | 'right' = x > window.innerWidth / 2 ? 'left' : 'right'
        const heroDead = (hero?.holeCards.filter(Boolean) ?? []) as Card[]
        return (
          <div className="fixed z-[80] pointer-events-auto"
            style={compactTable
              ? { left: '50%', top: '50%', transform: 'translate(-50%,-50%) scale(0.48)', transformOrigin: 'center' }
              : { left: x, top: y }}
            onMouseEnter={() => { cancelOppGrace(); oppPanelHoverRef.current = true; setOppPanelHover(true) }}
            onMouseLeave={() => { oppPanelHoverRef.current = false; setOppPanelHover(false) }}
            onMouseDown={() => setFilmPinned(true)}>
            <RangeEvolution key={hoverSeat} history={history} name={seat.name} width={462}
              pinned={filmPinned} onClose={closeFilm} side={explainSide} deadCards={heroDead} />
          </div>
        )
      })()}

      {/* ── HERO coach hover-card: range représentée + conseil complet (no click) ── */}
      <AnimatePresence>
        {coachOpen && hero && coachMin && (
          <motion.button key="coach-pill" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}
            onClick={() => setCoachMinimized(false)}
            className={`absolute z-[70] flex items-center gap-1.5 px-3 min-h-[36px] rounded-full ${compactTable ? 'left-[54px]' : 'left-[80px]'} border border-[#a78bfa]/50 bg-[#1a1240]/90 text-[#d8ccff] text-[11px] font-bold uppercase tracking-widest shadow-lg shadow-black/50 hover:bg-[#241a5a]`} style={{ top: coachTop + 2 }}>
            🧠 {t('coach.expand')} <ChevronRight size={13}/>
          </motion.button>
        )}
        {coachOpen && hero && spot && !coachMin && (
          // Anchored inside the table view (absolute, not fixed) so it never covers the sidebar.
          // Click-through row under the top bar: the coach sits on the left edge and the
          // range card on the right edge, clear of the board, the pot and the header.
          <div key="coach-cards" className={`absolute inset-x-0 z-[70] pointer-events-none ${compactTable ? 'px-[54px]' : 'px-[80px]'}`} style={{ top: coachTop }}
            onMouseEnter={() => { if (coachTimerRef.current) clearTimeout(coachTimerRef.current); heroPanelHoverRef.current = true; setHeroPanelHover(true) }}
            onMouseLeave={() => { heroPanelHoverRef.current = false; setHeroPanelHover(false) }}>
              <RangeAssistant
                spot={spot}
                embedded
                fitScale={compactTable ? 0.5 : 1}
                onCollapse={() => setCoachMinimized(true)}
                details={coachDetails}
                onDetailsChange={setCoachDetails}
                representedView={heroRepView}
                representedMeta={heroRepMeta}
                card1={hero.holeCards[0]}
                card2={hero.holeCards[1]}
                icmPressure={icmPressure}
                actionRecap={gs.log.slice(-10)}
                onClose={() => { heroPanelHoverRef.current = false; setHeroPanelHover(false); setHoverSeat(null) }}
              />
          </div>
        )}
      </AnimatePresence>

      {/* ── ANGRY COACH — escalating scold ── */}
      <AnimatePresence>
        {angry && angry.phase === 'alarm' && (
          <motion.div key="angry-alarm" className="fixed inset-0 z-[200] flex items-center justify-center overflow-hidden"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            style={{ background: 'rgba(8,2,2,0.86)' }}>
            {/* police lights — red + blue, counter-pulsing. Always on (incl. mobile):
                it's a deliberate 1s alarm, not an ambient loop, so not gated on reduceFx. */}
            <motion.div className="absolute inset-0 pointer-events-none"
              animate={{ opacity: [0.25, 0.75, 0.25] }} transition={{ duration: 0.5, repeat: Infinity }}
              style={{ background: 'radial-gradient(55% 75% at 0% 0%, rgba(220,30,30,0.55), transparent 60%), radial-gradient(55% 75% at 100% 100%, rgba(220,30,30,0.55), transparent 60%)' }} />
            <motion.div className="absolute inset-0 pointer-events-none"
              animate={{ opacity: [0.7, 0.2, 0.7] }} transition={{ duration: 0.5, repeat: Infinity }}
              style={{ background: 'radial-gradient(55% 75% at 100% 0%, rgba(40,90,255,0.45), transparent 60%), radial-gradient(55% 75% at 0% 100%, rgba(40,90,255,0.45), transparent 60%)' }} />
            {/* the angry coach, shaking — on every device (the shake IS the point) */}
            <motion.div className="relative flex flex-col items-center gap-3"
              animate={{ x: [-7, 7, -6, 6, -4, 4, 0], rotate: [-2.2, 2.2, -1.6, 1.6, 0] }}
              transition={{ duration: 0.45, repeat: Infinity }}>
              <img src={`/assets/cards/enervement${angry.level}.png`} alt="" draggable={false}
                className="rounded-2xl border-2 border-red-500/70 shadow-[0_0_60px_rgba(220,30,30,0.65)]"
                style={{ width: 'min(72vw, 440px)' }} />
              <div className="px-4 py-1.5 rounded-full bg-red-600/30 border border-red-500/60 text-red-100 text-sm font-black uppercase tracking-[0.22em]">
                {t('game.angryVerdict')} · {angry.level}/3
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      {/* message phase: red frame cue behind the coach panel (panel itself = the message) */}
      {angry && angry.phase === 'message' && (
        <div className="fixed inset-0 z-[60] pointer-events-none"
          style={{ boxShadow: 'inset 0 0 0 3px rgba(220,38,38,0.55), inset 0 0 90px rgba(220,38,38,0.22)' }} />
      )}

      {/* ── GUEST MODE: Hand #5 soft signup nudge ── */}
      <AnimatePresence>
        {guestMode && !guestDone && !guestNudgeDismissed && guestState.handsPlayed >= 5 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            className="fixed bottom-24 right-4 z-[90] w-[300px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[#f0d060]/45 bg-[#0b1222]/95 backdrop-blur-md p-3.5 shadow-[0_20px_50px_rgba(0,0,0,0.75)]">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-[#f0d060] font-black text-[12px]">
                <Gift size={15} /> {t('guest.nudge5Title')}
              </div>
              <button type="button" onClick={() => setGuestNudgeDismissed(true)} className="text-white/40 hover:text-white">
                <X size={14} />
              </button>
            </div>
            <p className="text-[11px] text-white/70 mt-1.5 leading-snug">
              {guestState.pendingDelta > 0
                ? t('guest.nudge5Gain', { amt: guestState.pendingDelta.toLocaleString() })
                : t('guest.nudge5Body')}
            </p>
            <button
              type="button"
              onClick={() => navigate('/auth?mode=signup')}
              className="mt-2.5 w-full py-2 rounded-xl text-[11px] font-black uppercase tracking-wider text-[#0a0a0a] hover:brightness-110 transition-all"
              style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)' }}>
              {t('guest.wallCta')}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ── GUEST MODE: Hand #20 soft trial-complete wall ── */}
      <AnimatePresence>
        {guestMode && guestDone && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[180] flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              className="w-full max-w-md rounded-3xl border border-[#f0d060]/45 bg-[#0a1020] p-6 text-center shadow-[0_30px_90px_rgba(0,0,0,0.85)]">
              <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-[#f0d060]/15 border border-[#f0d060]/40 flex items-center justify-center text-[#f0d060]">
                <Gift size={24} />
              </div>
              <h2 className="text-xl font-black text-white">{t('guest.wallTitle')}</h2>
              <p className="text-[13px] text-white/75 mt-2 leading-relaxed">
                {guestState.pendingDelta > 0
                  ? t('guest.wallGainBody', { amt: guestState.pendingDelta.toLocaleString() })
                  : t('guest.wallBody')}
              </p>
              <button
                type="button"
                onClick={() => navigate('/auth?mode=signup')}
                className="mt-5 w-full py-3 rounded-xl text-[13px] font-black uppercase tracking-wider text-[#0a0a0a] hover:brightness-110 transition-all shadow-[0_10px_28px_rgba(240,208,96,0.3)]"
                style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)' }}>
                {t('guest.wallCta')}
              </button>
              <button
                type="button"
                onClick={() => navigate('/welcome')}
                className="mt-2.5 w-full py-2 text-[12px] font-semibold text-white/50 hover:text-white transition-colors">
                {t('guest.wallBack')}
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  )
}
