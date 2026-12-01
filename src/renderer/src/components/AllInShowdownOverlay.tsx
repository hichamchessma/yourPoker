// ─── All-in showdown cinematic ─────────────────────────────────────────────
// Once the betting is closed with an all-in, the runout is played here instead of
// coldly on the felt: every live hand face up with its LIVE equity, then the dealer
// runs the board — flop cascade, turn "BOM", river "BOOOM" — and the winner lights up.
// Purely presentational: GamePage pre-draws the board from the real deck and resolves
// the hand (showdown + chip transfer) exactly once, in `onDone` (end OR "Skip").
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { SkipForward } from 'lucide-react'
import { PlayingCard, FaceDown } from './tableVisuals'
import PlayerAvatar, { type AvatarSpec } from './PlayerAvatar'
import type { Card } from '../lib/postflopAdvisor'
import { allInEquity, best7 } from '../lib/allInEquity'
import { bestHandScore } from '../lib/pokerEngine'
import { handCatLabel } from '../lib/postflopAdvisor'
import { playSound } from '../lib/sound'

export interface CinePlayer {
  idx: number; name: string; position: string; isHero: boolean
  hole: [Card, Card]
  /** 'agg' = first all-in (orange fire), 'call' = who paid / covered it (electric blue). */
  fire: 'agg' | 'call'
  avatar: AvatarSpec; photo?: string
}

// Runout timeline (ms), a progressive build-up: hands flip face up, 1.5s to read them
// before the first street, 2.5s after the flop before the turn "BOM", 4s after the turn
// before the river "BOOOM" (0.4s when someone is already drawing dead), then the result
// is held long enough to read it: 3s heads-up, 4.5s multiway (more hands to read).
// The river "peel" glow runs during the last PEEL ms before it slams.
const REVEAL = 120, BEFORE_FIRST = 1500, FLOP_STAGGER = 160, FLOP_TO_TURN = 2500
const TURN_TO_RIVER = 4000, TURN_TO_RIVER_DEAD = 400, PEEL = 320, HOLD_HU = 3000, HOLD_MULTI = 4500

const RV: Record<string, number> = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const RANK_WORD: Record<number, string> = { 14: 'hand.rankA', 13: 'hand.rankK', 12: 'hand.rankQ', 11: 'hand.rankJ', 10: 'hand.rankT' }
const RANK_PLURAL: Record<number, string> = { 14: 'allin.rk_A', 13: 'allin.rk_K', 12: 'allin.rk_Q', 11: 'allin.rk_J' }
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit

export default function AllInShowdownOverlay({ players, board, known, compact, portrait = false, onDone }: {
  players: CinePlayer[]
  /** The full 5-card board (pre-drawn from the real deck). */
  board: Card[]
  /** How many board cards were already out when the betting closed (0, 3 or 4). */
  known: number
  compact: boolean
  /** Phone held upright: heads-up stacks opponent / VS + board / hero; multiway is a 2-column grid. */
  portrait?: boolean
  /** Called ONCE — at the end of the cinematic or on "Skip". */
  onDone: () => void
}) {
  const { t } = useTranslation()
  const [shown, setShown] = useState(known)
  const [fx, setFx] = useState<'flop' | 'turn' | 'peel' | 'river' | null>(null)
  const [opened, setOpened] = useState(false)
  const doneRef = useRef(false)
  const finish = () => { if (doneRef.current) return; doneRef.current = true; onDone() }

  const holes = players.map(p => p.hole)
  // Equity at every stage of the runout, computed once (exact flop/turn, ~6ms preflop).
  const eqAt = useMemo(() => {
    const m: Record<number, number[]> = {}
    for (const k of [known, 3, 4, 5]) if (k >= known && !m[k]) m[k] = allInEquity(holes, board.slice(0, k))
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const eq = eqAt[shown] ?? eqAt[known]
  const final = shown === 5

  // The timeline. Every timer is cleared on unmount (Skip / hand superseded).
  useEffect(() => {
    const ids: ReturnType<typeof setTimeout>[] = []
    const at = (ms: number, f: () => void) => ids.push(setTimeout(f, ms))
    at(REVEAL, () => { setOpened(true); playSound('flip') })
    const first = REVEAL + BEFORE_FIRST
    // The turn: 2.5s after the last flop card, or first street if the flop was already out.
    let turnAt = -1
    if (known < 3) {
      at(first, () => { setShown(3); setFx('flop') })
      for (let i = 0; i < 3; i++) at(first + i * FLOP_STAGGER, () => playSound('slap'))
      turnAt = first + 2 * FLOP_STAGGER + FLOP_TO_TURN
    } else if (known < 4) turnAt = first
    if (turnAt >= 0) at(turnAt, () => { setShown(4); setFx('turn'); playSound('bom') })
    const dead = (eqAt[4] ?? []).some(e => e <= 0)
    // The river: 4s after the turn (0.4s if someone is drawing dead). All-in on the turn →
    // the turn was on screen from the reveal: 4s from there, never under the 1.5s read.
    const riverAt = turnAt >= 0
      ? turnAt + (dead ? TURN_TO_RIVER_DEAD : TURN_TO_RIVER)
      : Math.max(first, REVEAL + (dead ? TURN_TO_RIVER_DEAD : TURN_TO_RIVER))
    at(riverAt - PEEL, () => setFx('peel'))
    const tm = riverAt
    at(tm, () => { setShown(5); setFx('river'); playSound('booom') })
    at(tm + 650, () => playSound('win'))
    at(tm + (players.length > 2 ? HOLD_MULTI : HOLD_HU), finish)
    return () => ids.forEach(clearTimeout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Hand-strength label of a hole on the board shown so far ("Paire de 8", "As-Roi"…).
  const rankWord = (v: number) => RANK_WORD[v] ? t(RANK_WORD[v]) : String(v)
  const plural = (v: number) => RANK_PLURAL[v] ? t(RANK_PLURAL[v]) : t('allin.rk_num', { n: v === 10 ? '10' : String(v) })
  const label = (hole: [Card, Card]): string => {
    const b = board.slice(0, shown)
    if (b.length === 0) {
      const [a, c] = [RV[hole[0].rank], RV[hole[1].rank]].sort((x, y) => y - x)
      if (a === c) return t('allin.pair', { r: plural(a) })
      return `${rankWord(a)}-${rankWord(c)}${hole[0].suit === hole[1].suit ? t('allin.suited') : ''}`
    }
    const { score, cat } = bestHandScore([...hole, ...b])
    const r = Math.floor(score / 15 ** 4) % 15
    return cat === 1 ? t('allin.pair', { r: plural(r) })
      : cat === 3 ? t('allin.trips', { r: plural(r) })
      : cat === 7 ? t('allin.quads', { r: plural(r) })
      : handCatLabel(cat)
  }

  // Final result: who takes (part of) the pot, and the 5 cards that make each winner's hand.
  const winners = final ? players.filter((_, i) => eq[i] > 0).map(p => p.idx) : []
  const winFive = useMemo(() => final
    ? players.filter(p => winners.includes(p.idx)).flatMap(p => best7([...p.hole, ...board]).five)
    : [],
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [final])
  const inWin = (c: Card) => winFive.some(w => same(w, c))
  const leader = Math.max(...eq)

  const hu = players.length === 2
  const n = players.length
  // Card sizes: big face-to-face heads-up, smaller as the multiway strip fills up.
  const hole = portrait ? (hu ? [54, 76] : n <= 4 ? [38, 53] : [30, 42])
    : hu ? (compact ? [46, 64] : [86, 120]) : n <= 4 ? (compact ? [38, 53] : [62, 87]) : n <= 6 ? (compact ? [31, 43] : [50, 70]) : (compact ? [26, 36] : [42, 59])
  const bc = compact ? [44, 62] : [74, 104]
  const av = hu ? (compact ? 34 : 56) : n <= 4 ? (compact ? 28 : 44) : (compact ? 22 : 34)

  const block = (p: CinePlayer, i: number) => {
    const isWin = winners.includes(p.idx)
    const lost = final && !isWin
    const pct = Math.round(eq[i] * 100)
    const lead = !final && eq[i] === leader && leader > 0
    return (
      <motion.div key={p.idx}
        initial={{ opacity: 0, y: hu ? 0 : -14, x: hu ? (i === 0 ? -40 : 40) : 0 }}
        animate={{ opacity: lost ? 0.45 : 1, y: 0, x: 0 }}
        transition={{ duration: 0.35, delay: 0.05 * i }}
        className={`relative flex flex-col items-center rounded-2xl border ${portrait && !hu ? 'w-full' : ''} ${compact ? 'px-1.5 py-1 gap-0.5' : 'px-3 py-2.5 gap-1.5'} ${isWin ? 'cine-winner' : ''}`}
        style={{ background: 'rgba(6,10,22,0.82)', borderColor: isWin ? '#f5c542' : p.fire === 'agg' ? 'rgba(255,140,40,0.55)' : 'rgba(80,170,255,0.5)', minWidth: hu ? (portrait ? 220 : compact ? 150 : 250) : undefined }}>
        {isWin && <Sparks />}
        <div className={`flex items-center ${compact ? 'gap-1' : 'gap-2'}`}>
          <div className={`rounded-full shrink-0 ${p.fire === 'agg' ? 'fire-agg' : 'fire-call'}`}>
            <PlayerAvatar spec={p.avatar} size={av} photo={p.photo} />
          </div>
          <div className="min-w-0 leading-tight">
            <p className={`${compact ? 'text-[10px] max-w-[70px]' : 'text-[13px] max-w-[120px]'} font-black text-white truncate`}>{p.isHero ? t('allin.you') : p.name}</p>
            <p className={`${compact ? 'text-[9px]' : 'text-[10px]'} font-bold uppercase tracking-widest text-white/45`}>{p.position}</p>
          </div>
        </div>
        <div className="flex" style={{ gap: compact ? 2 : 5, perspective: 700 }}>
          {p.hole.map((c, k) => (
            <div key={k} className={`rounded-[7px] ${final && isWin && inWin(c) ? 'cine-win-card' : ''}`}
              style={{ opacity: final && isWin && !inWin(c) ? 0.55 : 1 }}>
              {opened
                ? <div className="cine-flip" style={{ animationDelay: `${(i * 2 + k) * 90}ms` }}><PlayingCard rank={c.rank} suit={c.suit} w={hole[0]} h={hole[1]} /></div>
                : <FaceDown w={hole[0]} h={hole[1]} />}
            </div>
          ))}
        </div>
        <p className={`${compact ? 'text-[9px] max-w-[110px]' : 'text-[12px] max-w-[220px]'} font-bold text-center truncate ${isWin ? 'text-[#f5c542]' : 'text-white/80'}`}>{label(p.hole)}</p>
        <div className={`flex items-center ${compact ? 'gap-1' : 'gap-2'} w-full`}>
          <div className={`flex-1 ${compact ? 'h-1' : 'h-1.5'} rounded-full bg-white/10 overflow-hidden`}>
            <div className="h-full rounded-full transition-[width] duration-500"
              style={{ width: `${pct}%`, background: isWin ? '#f5c542' : lead ? '#22c55e' : p.fire === 'agg' ? '#fb923c' : '#60a5fa' }} />
          </div>
          <span key={`${shown}-${pct}`} className={`cine-eq font-mono font-black ${compact ? 'text-[11px]' : 'text-[15px]'}`}
            style={{ color: isWin ? '#f5c542' : lead ? '#4ade80' : lost ? 'rgba(255,255,255,0.5)' : '#fff' }}>
            {pct}%
          </span>
        </div>
      </motion.div>
    )
  }

  const boardRow = (
    <div className="relative flex flex-col items-center">
      {fx === 'flop' && <div key="beam" className="cine-beam" />}
      {(fx === 'turn' || fx === 'river') && <div key={fx + 'flash'} className="cine-flash" />}
      {fx === 'river' && <div key="shock" className="cine-shock" />}
      <div className="relative flex items-end" style={{ gap: compact ? 4 : 8, perspective: 800 }}>
        {board.map((c, i) => {
          const out = i < shown
          const fresh = out && i >= known
          const anim = !fresh ? '' : i < 3 ? 'cine-flip' : i === 3 ? 'cine-boom' : 'cine-booom'
          return (
            <div key={i} className={`rounded-[8px] ${final && inWin(c) ? 'cine-win-card' : ''}`}
              style={{ opacity: final && winFive.length && !inWin(c) ? 0.5 : 1, transition: 'opacity .4s' }}>
              {out
                ? <div className={anim} style={i < 3 && fresh ? { animationDelay: `${i * FLOP_STAGGER}ms` } : undefined}>
                    <PlayingCard rank={c.rank} suit={c.suit} w={bc[0]} h={bc[1]} />
                  </div>
                : <div className={i === 4 && fx === 'peel' ? 'cine-peel' : ''} style={{ opacity: i === 4 && fx === 'peel' ? 1 : 0.35 }}>
                    <FaceDown w={bc[0]} h={bc[1]} />
                  </div>}
            </div>
          )
        })}
      </div>
      {final && winners.length > 0 && (
        <motion.p initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 }}
          className={`mt-2 font-black uppercase tracking-widest text-[#f5c542] ${compact ? 'text-[11px]' : 'text-[15px]'}`}
          style={{ textShadow: '0 0 14px rgba(245,197,66,0.6)' }}>
          {winners.length > 1 ? t('allin.split')
            : t('allin.wins', { name: (() => { const w = players.find(p => p.idx === winners[0])!; return w.isHero ? t('allin.you') : w.name })(), hand: label(players.find(p => p.idx === winners[0])!.hole) })}
        </motion.p>
      )}
    </div>
  )

  return (
    <motion.div className="fixed inset-0 z-[80] flex items-center justify-center cine-backdrop safe-px"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }}
      onClick={e => e.stopPropagation()}>
      <div className={`w-full h-full flex flex-col items-center justify-center ${compact ? 'gap-2 px-2' : 'gap-6 px-6'} ${fx === 'turn' || fx === 'river' ? 'cine-shake' : ''}`}>
        <p className={`font-black uppercase tracking-[0.3em] text-white/60 ${compact ? 'text-[9px]' : 'text-[11px]'}`}>{t('allin.title')}</p>
        {portrait && hu ? (() => {
          // Opponent on top, VS + board in the middle, the hero (players[0] when in) at the bottom.
          const [low, top] = players[1].isHero ? [1, 0] : [0, 1]
          return (
            <div className="flex flex-col items-center gap-2">
              {block(players[top], top)}
              <span className="cine-vs font-black italic text-[24px] leading-none">VS</span>
              {boardRow}
              {block(players[low], low)}
            </div>
          )
        })() : portrait ? (
          <div className="grid grid-cols-2 gap-1.5 w-full max-w-[400px]">
            {players.map(block)}
          </div>
        ) : hu ? (
          <div className={`flex items-center ${compact ? 'gap-3' : 'gap-8'}`}>
            {block(players[0], 0)}
            <span className={`cine-vs font-black italic ${compact ? 'text-[22px]' : 'text-[46px]'}`}>VS</span>
            {block(players[1], 1)}
          </div>
        ) : (
          <div className={`flex flex-wrap justify-center max-w-full ${compact ? 'gap-1' : 'gap-2.5'}`}>
            {players.map(block)}
          </div>
        )}
        {!(portrait && hu) && boardRow}
      </div>
      <button onClick={finish}
        className="absolute top-2 right-2 min-h-[44px] px-3 rounded-xl border border-white/15 bg-black/55 text-white/75 hover:text-white hover:border-white/35 text-[12px] font-bold flex items-center gap-1.5 transition-colors"
        style={{ marginTop: 'env(safe-area-inset-top)' }}>
        {t('allin.skip')} <SkipForward size={14} />
      </button>
    </motion.div>
  )
}

// A burst of CSS sparks around the winning block (8 particles, transform/opacity only).
function Sparks() {
  return (
    <div className="pointer-events-none absolute inset-0">
      {Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2
        return <span key={i} className="cine-spark" style={{ ['--dx' as string]: `${Math.cos(a) * 90}px`, ['--dy' as string]: `${Math.sin(a) * 60}px`, animationDelay: `${(i % 3) * 70}ms` }} />
      })}
    </div>
  )
}
