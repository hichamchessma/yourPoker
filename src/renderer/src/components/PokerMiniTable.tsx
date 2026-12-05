import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { motion } from 'framer-motion'
import { PlayingCard, FaceDown, EmptySlot } from './tableVisuals'
import { SEATS, boardAt, type MScenario, type MState, type MEvent, type MStreet, type MTag, type MStep, type MOpt, type MWhy } from '../lib/marrakechSim'
import { debriefHand, type Severity, type StepDebrief } from '../lib/handDebrief'

// The 8-max mini table + the street-by-street hand log, shared by the Marrakech Turbo Sim and
// Barrel Mastery (both run on the marrakechSim engine).
export const TAG_KEY: Record<MTag, string> = { station: 'exploit.tag_station', nit: 'exploit.tag_nit', reg: 'exploit.tag_reg', maniac: 'exploit.tag_maniac' }
export const TAG_COLOR: Record<MTag, string> = { station: '#38bdf8', nit: '#a3a3a3', reg: '#4ade80', maniac: '#f87171' }
const STREET_BADGE: Record<MStreet, string> = { pre: 'PRE', flop: 'FLOP', turn: 'TURN', river: 'RIVER' }
// villains (with a position) / the hero (2nd person — "You call", not "You calls")
const EV_KEY: Record<string, string> = {
  limp: 'mk.e_limp', raiseTo: 'mk.e_raiseTo', foldsTo: 'mk.e_foldsTo', fold: 'mk.e_fold', check: 'mk.e_check', call: 'mk.e_call',
  callAllin: 'mk.e_callAllin', bet: 'mk.e_bet', allin: 'mk.e_allin',
}
const HERO_EV_KEY: Record<string, string> = {
  raiseTo: 'mk.h_raiseTo', fold: 'mk.h_fold', check: 'mk.h_check', call: 'mk.h_call', callAllin: 'mk.h_callAllin', bet: 'mk.h_bet', allin: 'mk.h_allin',
}
const fmt = (x: number) => `${Math.round(x * 10) / 10}`

/** 8 seats around an oval, the hero at the bottom (his cards just under the felt): position, profile,
 *  exact stack; the players still in the hand glow, the folded ones fade (still readable). The felt
 *  leaves the board + pot an empty centre, so no seat ever overlaps them. */
export function MiniTable({ scn, st }: { scn: MScenario; st: MState }) {
  const { t } = useTranslation()
  const board = boardAt(scn, st.street)
  const heroSeatIdx = SEATS.indexOf(scn.heroPos)
  // felt: 14 % from the top, 24 % from the bottom (room for the hero's cards under it)
  const CX = 50, CY = 45, RX = 41, RY = 35
  // everything (cards, labels, chips) grows with the table's real width: 1 at 560 px
  const ref = useRef<HTMLDivElement>(null)
  const [k, setK] = useState(1)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setK(Math.min(1.7, Math.max(0.8, e.contentRect.width / 560))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const z = (n: number) => Math.round(n * k)
  const fs = (n: number) => ({ fontSize: `${(n * k).toFixed(1)}px` })
  return (
    <div ref={ref} className="relative w-full mx-auto min-h-[380px]" style={{ aspectRatio: '16 / 11', maxWidth: 1000 }}>
      <div className="absolute rounded-[50%] border-[6px] border-[#5b3a1a]"
        style={{ left: '9%', right: '9%', top: '14%', bottom: '24%', background: 'radial-gradient(ellipse at center, #1f6b45 0%, #0f3f28 78%)', boxShadow: 'inset 0 0 28px rgba(0,0,0,0.6), 0 10px 30px rgba(0,0,0,0.45)' }} />
      {/* board + pot, alone in the centre */}
      <div className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1.5" style={{ left: `${CX}%`, top: `${CY}%` }}>
        <div className="flex gap-1">
          {[0, 1, 2, 3, 4].map(i => board[i]
            ? <motion.div key={i + board[i].rank + board[i].suit} initial={{ rotateY: 90, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }} transition={{ delay: i < 3 ? i * 0.08 : 0 }}><PlayingCard rank={board[i].rank} suit={board[i].suit} w={z(34)} h={z(48)} /></motion.div>
            : <EmptySlot key={i} w={z(34)} h={z(48)} />)}
        </div>
        <span className="font-black text-[#f5c542] bg-black/50 rounded-full px-2.5 py-0.5" style={fs(12)}>{t('mk.pot')} {fmt(st.pot)} BB</span>
      </div>
      {scn.seats.map(seat => {
        const rel = (SEATS.indexOf(seat.pos) - heroSeatIdx + 8) % 8
        const ang = (90 + rel * 45) * Math.PI / 180
        const isHero = seat.role === 'hero'
        // the hero sits ON the bottom rail, his cards hang just under it
        const x = CX + RX * Math.cos(ang), y = isHero ? 77 : Math.max(9, CY + (RY + 4) * Math.sin(ang))
        const p = st.ps.find(q => q.pos === seat.pos)
        const active = !!p && !p.folded
        const stack = p ? p.stack : seat.stack0 - (seat.pos === 'SB' ? 0.5 : seat.pos === 'BB' ? 2 : 0)
        const label = <p className="font-black leading-tight whitespace-nowrap" style={fs(10.5)}>{isHero ? `${t('mk.you')} · ` : ''}{seat.pos} · {fmt(Math.max(0, stack))} BB</p>
        if (isHero) {
          return (
            <div key={seat.pos} className="absolute -translate-x-1/2 flex flex-col items-center gap-1" style={{ left: `${x}%`, top: `${y}%` }}>
              <div className="rounded-lg px-2 py-0.5 text-center border border-orange-400/80 bg-orange-500/25 text-white shadow-[0_0_12px_rgba(249,115,22,0.35)]">{label}</div>
              <div className="flex gap-1">{scn.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={z(42)} h={z(59)} />)}</div>
              {p && p.bet > 0 && <span className="font-black text-[#f5c542] bg-black/60 rounded px-1" style={fs(10)}>{fmt(p.bet)}</span>}
            </div>
          )
        }
        return (
          <div key={seat.pos} className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center" style={{ left: `${x}%`, top: `${y}%`, opacity: active ? 1 : 0.45 }}>
            {active && p && (
              <div className="flex -space-x-2 mb-0.5">
                {st.over ? p.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={z(26)} h={z(37)} />) : <><FaceDown w={z(24)} h={z(34)} /><FaceDown w={z(24)} h={z(34)} /></>}
              </div>
            )}
            <div className={`rounded-lg px-1.5 py-0.5 text-center border ${active ? 'border-white/40 bg-black/80 text-white shadow-[0_0_10px_rgba(56,189,248,0.35)]' : 'border-white/15 bg-black/60 text-slate-300'}`}>
              {label}
              <p className="font-bold leading-tight whitespace-nowrap" style={{ color: TAG_COLOR[seat.tag], ...fs(9) }}>{t(TAG_KEY[seat.tag])}</p>
            </div>
            {p && p.bet > 0 && <span className="mt-0.5 font-black text-[#f5c542] bg-black/60 rounded px-1" style={fs(10)}>{fmt(p.bet)}</span>}
          </div>
        )
      })}
    </div>
  )
}

/** The hand log, one badge per street (PRE / FLOP / TURN / RIVER), complete to the showdown. */
export function HandLog({ st, accent }: { st: MState; accent: string }) {
  const { t } = useTranslation()
  const evText = (e: MEvent) => {
    if (e.act === 'showdown') return t('mk.e_showdown', { who: e.pos, cards: (e.cards ?? []).map(c => c.rank + c.suit).join(' ') })
    if (e.act === 'limp' && e.hero) return t('mk.h_call', { bb: fmt(e.bb ?? 1) })
    const k = e.hero ? HERO_EV_KEY[e.act] : EV_KEY[e.act]
    return k ? t(k, { who: e.pos, bb: fmt(e.bb ?? 0) }) : e.act
  }
  const streets: MStreet[] = ['pre', 'flop', 'turn', 'river']
  return (
    <div className="space-y-1.5">
      {streets.filter(s => st.events.some(e => e.street === s)).map(s => {
        const evs = st.events.filter(e => e.street === s)
        const dealt = evs.find(e => e.act === 'deal')
        return (
          <div key={s} className="flex gap-2 items-start">
            <span className="shrink-0 w-12 text-center text-[9px] font-black rounded px-1 py-0.5 mt-0.5" style={{ background: accent + '25', color: accent }}>{STREET_BADGE[s]}</span>
            <div className="flex-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10.5px]">
              {dealt && <span className="font-mono font-bold text-white/80">{dealt.cards?.map(c => c.rank + c.suit).join(' ')}</span>}
              {evs.filter(e => e.act !== 'deal').map((e, i) => <span key={i} className={e.hero ? 'text-orange-200 font-semibold' : 'text-white/60'}>{evText(e)}</span>)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** The reason of a step — a reason already given on an earlier street is rewritten around the new card. */
export const whyText = (t: TFunction, w: MWhy): string =>
  w.again && w.key === w.base ? `${t('mk.againPrefix', { nc: w.p.nc })} ${t(w.key, w.p)}` : t(w.key, w.p)

const SEV: Record<Severity, { key: string; color: string }> = {
  optimal: { key: 'dbf.sevOptimal', color: '#4ade80' },
  light: { key: 'dbf.sevLight', color: '#facc15' },
  moderate: { key: 'dbf.sevModerate', color: '#fb923c' },
  major: { key: 'dbf.sevMajor', color: '#f87171' },
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }

/** Severity badge of one decision + its estimated cost. */
export function SeverityBadge({ d }: { d: StepDebrief }) {
  const { t } = useTranslation()
  const c = SEV[d.sev]
  return (
    <span className="inline-flex items-center gap-1.5 text-[9.5px] font-black rounded-md px-1.5 py-0.5 border" style={{ color: c.color, borderColor: c.color + '55', background: c.color + '14' }}>
      {t(d.sev === 'light' && d.sizing ? 'dbf.sevLightSize' : c.key, { dev: d.dev })}
      {d.loss > 0 && <span className="text-white/55 font-bold">· −{fmt(d.loss)} BB</span>}
    </span>
  )
}

/** Alignment gauge, EV gap, the key mistake and the reflex to anchor. */
export function DebriefSummary({ steps, modeLabel, label }: { steps: MStep[]; modeLabel: string; label: (s: MStep, o: MOpt) => string }) {
  const { t } = useTranslation()
  const d = debriefHand(steps)
  const col = d.align >= 90 ? '#4ade80' : d.align >= 70 ? '#facc15' : d.align >= 40 ? '#fb923c' : '#f87171'
  return (
    <div className="rounded-xl border border-white/10 bg-black/30 p-3 mb-3 space-y-2">
      <div>
        <div className="flex items-baseline justify-between text-[11px]">
          <span className="font-black text-white/80">{t('dbf.align', { mode: modeLabel, pct: d.align })}</span>
          <span className="font-black" style={{ color: d.evLoss > 0 ? '#f87171' : '#4ade80' }}>{t('dbf.evGap', { ev: d.evLoss > 0 ? `−${fmt(d.evLoss)}` : '0' })}</span>
        </div>
        <div className="mt-1 h-2 rounded-full bg-white/10 overflow-hidden"><div className="h-full rounded-full" style={{ width: `${d.align}%`, background: col }} /></div>
      </div>
      {d.worst ? (
        <p className="text-[11px] leading-relaxed"><b className="text-red-300">❌ {t('dbf.keyErrTitle')}</b> <span className="text-white/75">{t('dbf.keyError', {
          street: t(STREET_KEY[d.worst.street]), choice: label(d.worst, d.worst.choice), best: label(d.worst, d.worst.best), cost: fmt(d.worstLoss),
        })}</span></p>
      ) : <p className="text-[11px] text-emerald-300 font-bold">✅ {t('dbf.noError')}</p>}
      <p className="text-[11px] leading-relaxed"><b className="text-emerald-300">🎯 {t('dbf.reflexTitle')}</b> <span className="text-white/75">{t('dbf.' + d.reflex)}</span></p>
      <p className="text-[9px] text-white/30">{t('dbf.evNote')}</p>
    </div>
  )
}
