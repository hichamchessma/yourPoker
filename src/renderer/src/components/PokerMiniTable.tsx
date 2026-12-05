import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { PlayingCard, FaceDown, EmptySlot } from './tableVisuals'
import { SEATS, boardAt, type MScenario, type MState, type MEvent, type MStreet, type MTag } from '../lib/marrakechSim'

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

/** 8 seats around an oval, the hero at the bottom: position, profile, exact stack, folded greyed. */
export function MiniTable({ scn, st }: { scn: MScenario; st: MState }) {
  const { t } = useTranslation()
  const board = boardAt(scn, st.street)
  const heroSeatIdx = SEATS.indexOf(scn.heroPos)
  return (
    <div className="relative w-full mx-auto" style={{ aspectRatio: '16 / 11', maxWidth: 460 }}>
      <div className="absolute inset-[13%_9%] rounded-[50%] border-[5px] border-[#5b3a1a]"
        style={{ background: 'radial-gradient(ellipse at center, #1f6b45 0%, #0f3f28 75%)', boxShadow: 'inset 0 0 24px rgba(0,0,0,0.6)' }} />
      {/* board + pot */}
      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1">
        <div className="flex gap-1">
          {[0, 1, 2, 3, 4].map(i => board[i]
            ? <motion.div key={i + board[i].rank + board[i].suit} initial={{ rotateY: 90, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }} transition={{ delay: i < 3 ? i * 0.08 : 0 }}><PlayingCard rank={board[i].rank} suit={board[i].suit} w={30} h={42} /></motion.div>
            : <EmptySlot key={i} w={30} h={42} />)}
        </div>
        <span className="text-[10px] font-black text-[#f5c542] bg-black/40 rounded px-1.5">{t('mk.pot')} {fmt(st.pot)} BB</span>
      </div>
      {scn.seats.map(seat => {
        const rel = (SEATS.indexOf(seat.pos) - heroSeatIdx + 8) % 8
        const ang = (90 + rel * 45) * Math.PI / 180
        const x = 50 + 42 * Math.cos(ang), y = 50 + 41 * Math.sin(ang)
        const p = st.ps.find(q => q.pos === seat.pos)
        const active = !!p && !p.folded
        const isHero = seat.role === 'hero'
        const stack = p ? p.stack : seat.stack0 - (seat.pos === 'SB' ? 0.5 : seat.pos === 'BB' ? 2 : 0)
        return (
          <div key={seat.pos} className="absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center" style={{ left: `${x}%`, top: `${y}%`, opacity: active ? 1 : 0.35 }}>
            {p && active && !isHero && (
              <div className="flex -space-x-2 mb-0.5">
                {st.over ? p.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={22} h={31} />) : <><FaceDown w={20} h={28} /><FaceDown w={20} h={28} /></>}
              </div>
            )}
            {isHero && <div className="flex -space-x-1 mb-0.5">{scn.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={30} h={42} />)}</div>}
            <div className={`rounded-lg px-1.5 py-0.5 text-center border ${isHero ? 'border-orange-400/70 bg-orange-500/20' : active ? 'border-white/25 bg-black/70' : 'border-white/10 bg-black/50'}`}>
              <p className="text-[9px] font-black leading-tight text-white/90 whitespace-nowrap">{isHero ? `${t('mk.you')} · ` : ''}{seat.pos} · {fmt(Math.max(0, stack))} BB</p>
              {!isHero && <p className="text-[8px] font-bold leading-tight whitespace-nowrap" style={{ color: TAG_COLOR[seat.tag] }}>{t(TAG_KEY[seat.tag])}</p>}
            </div>
            {p && p.bet > 0 && <span className="mt-0.5 text-[8.5px] font-black text-[#f5c542] bg-black/60 rounded px-1">{fmt(p.bet)}</span>}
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
