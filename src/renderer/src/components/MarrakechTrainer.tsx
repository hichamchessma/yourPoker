import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { ChevronLeft, Play, ArrowRight, Trophy } from 'lucide-react'
import { PlayingCard, FaceDown, EmptySlot } from './tableVisuals'
import { useFxStore } from '../store/fxStore'
import { classifyTurn, type TurnWhy } from '../lib/turnProjection'
import {
  generateMarrakechScenario, startHand, handKey, heroOptions, optAmount, play, handGrade, boardAt, sprOf, preCtx, SEATS,
  type MScenario, type MState, type MOpt, type MMode, type MStreet, type MEvent, type MTag, type MStep, type MyRanges, type PreCtx, type GridAct,
} from '../lib/marrakechSim'

// "MARRAKECH TURBO SIM" — a whole Turbo-MTT hand, preflop → river, with branches, heads-up or
// multiway: every choice is judged (GTO · 🔥 PRO EXPLOIT · 👤 MY RANGES) and each villain answers
// with his real cards according to his profile, so the hand goes on differently. Then a scored
// debrief with the preflop 13×13 chart that judged the spot.
const ACCENT = '#f97316'
const MY_RANGES_KEY = 'yourpoker_handtrainer_ranges'   // the Hand Trainer "Customise My Ranges" editor
const OPT_KEY: Record<MOpt, string> = {
  fold: 'mk.o_fold', check: 'mk.o_check', call: 'mk.o_call', limp: 'mk.o_limp', open: 'mk.o_open', iso: 'mk.o_iso',
  threeBet: 'mk.o_threeBet', shove: 'mk.o_shove', bet33: 'mk.o_bet33', bet66: 'mk.o_bet66', bet80: 'mk.o_bet80', raise: 'mk.o_raise',
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }
const STREET_BADGE: Record<MStreet, string> = { pre: 'PRE', flop: 'FLOP', turn: 'TURN', river: 'RIVER' }
const STEP_KEY: Record<MStreet, string> = { pre: 'mk.stPre', flop: 'mk.stFlop', turn: 'mk.stTurn', river: 'mk.stRiver' }
const TAG_KEY: Record<MTag, string> = { station: 'exploit.tag_station', nit: 'exploit.tag_nit', reg: 'exploit.tag_reg', maniac: 'exploit.tag_maniac' }
const TAG_COLOR: Record<MTag, string> = { station: '#38bdf8', nit: '#a3a3a3', reg: '#4ade80', maniac: '#f87171' }
const ARCH_KEY: Record<number, string> = {
  1: 'mk.a1', 2: 'mk.a2', 3: 'mk.a3', 4: 'mk.a4', 5: 'mk.a5', 6: 'mk.a6', 7: 'mk.a7', 8: 'mk.a8', 9: 'mk.a9', 10: 'mk.a10',
  11: 'mk.a11', 12: 'mk.a12', 13: 'mk.a13', 14: 'mk.a14', 15: 'mk.a15', 16: 'mk.a16',
}
const PHASE_KEY: Record<1 | 2 | 3, string> = { 1: 'mk.ph1', 2: 'mk.ph2', 3: 'mk.ph3' }
const WHY_KEY: Record<TurnWhy, string> = {
  overcard: 'tp.whyOvercard', pairedTop: 'tp.whyPairedTop', pairedMid: 'tp.whyPairedMid', pairedLow: 'tp.whyPairedLow',
  draw: 'tp.whyDraw', improve: 'tp.whyImprove', completes: 'tp.whyCompletes', brick: 'tp.whyBrick',
}
// villains (with a position) / the hero (2nd person — "You call", not "You calls")
const EV_KEY: Record<string, string> = {
  limp: 'mk.e_limp', raiseTo: 'mk.e_raiseTo', foldsTo: 'mk.e_foldsTo', fold: 'mk.e_fold', check: 'mk.e_check', call: 'mk.e_call',
  callAllin: 'mk.e_callAllin', bet: 'mk.e_bet', allin: 'mk.e_allin',
}
const HERO_EV_KEY: Record<string, string> = {
  raiseTo: 'mk.h_raiseTo', fold: 'mk.h_fold', check: 'mk.h_check', call: 'mk.h_call', callAllin: 'mk.h_callAllin', bet: 'mk.h_bet', allin: 'mk.h_allin',
}
const RESULT_KEY = { heroFold: 'mk.rHeroFold', villFold: 'mk.rVillFold', win: 'mk.rWin', lose: 'mk.rLose', split: 'mk.rSplit' } as const
const RAISE_LABEL: Record<PreCtx, string> = { rfi: 'mk.gOpen', iso: 'mk.gIso', vsopen: 'mk.g3bet', squeeze: 'mk.gSqueeze', vs3bet: 'mk.g4bet', vsallin: 'mk.g4bet' }
const GRID_COLOR: Record<GridAct, string> = { raise: '#dc2626', call: '#16a34a', fold: '#1f2937' }
const GRADE_COLOR: Record<string, string> = { S: '#f5c542', A: '#4ade80', B: '#38bdf8', C: '#fb923c', D: '#f87171' }
const MODE_LABEL: Record<MMode, string> = { gto: 'GTO', pro: '🔥 PRO EXPLOIT', mine: '👤 MY RANGES' }
const MODE_COLOR: Record<MMode, string> = { gto: '#00d4ff', pro: '#f97316', mine: '#c9a227' }
const R = 'AKQJT98765432'
const gkey = (i: number, j: number) => i === j ? R[i] + R[j] : i < j ? R[i] + R[j] + 's' : R[j] + R[i] + 'o'
const verdictOf = (score: number) => score >= 90 ? '✅' : score >= 40 ? '⚠️' : '❌'
const fmt = (x: number) => `${Math.round(x * 10) / 10}`
function loadMyRanges(): MyRanges | null {
  try { return JSON.parse(localStorage.getItem(MY_RANGES_KEY) || 'null') } catch { return null }
}

export default function MarrakechTrainer({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const coachMode = useFxStore(s => s.coachMode)
  const [mode, setMode] = useState<MMode>(coachMode === 'exploit' ? 'pro' : 'gto')
  const [myRanges, setMyRanges] = useState<MyRanges | null>(loadMyRanges)
  const [scn, setScn] = useState<MScenario | null>(null)
  const [st, setSt] = useState<MState | null>(null)
  const [sess, setSess] = useState({ hands: 0, sum: 0, streak: 0, net: 0 })

  const deal = () => {
    const s = generateMarrakechScenario({ avoidArch: scn?.arch })
    setMyRanges(loadMyRanges())
    setScn(s); setSt(startHand(s))
  }
  const choose = (o: MOpt) => {
    if (!scn || !st || st.over) return
    const next = play(scn, st, o, mode, { myRanges })
    setSt(next)
    if (next.over) {
      const g = handGrade(next)
      setSess(x => ({ hands: x.hands + 1, sum: x.sum + g.score, streak: g.score >= 75 ? x.streak + 1 : 0, net: Math.round((x.net + next.over!.net) * 10) / 10 }))
    }
  }
  // Enter / Space → next hand from the debrief
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!st?.over) return
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); deal() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const modeSwitch = (
    <div className="flex rounded-lg overflow-hidden border border-white/10 text-[10px] font-black">
      {(['gto', 'pro', 'mine'] as MMode[]).map(m => (
        <button key={m} onClick={() => setMode(m)} className="px-2 py-1.5 transition-colors whitespace-nowrap"
          style={mode === m ? { background: MODE_COLOR[m], color: '#0b0716' } : { color: 'rgba(255,255,255,0.55)' }}>
          {MODE_LABEL[m]}
        </button>
      ))}
    </div>
  )

  if (!scn || !st) {
    return (
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md mt-4 rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-md p-6">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest mb-3"><ChevronLeft size={13} /> {t('mk.quit')}</button>
        <h2 className="font-black uppercase tracking-widest text-sm mb-1" style={{ color: ACCENT }}>{t('mk.title')}</h2>
        <p className="text-[11px] text-white/55 mb-4 leading-relaxed">{t('mk.intro')}</p>
        <ul className="text-[10.5px] text-white/45 mb-5 space-y-1">
          <li>• {t('mk.ph1')} — 50–100 BB</li><li>• {t('mk.ph2')} — 22–40 BB</li><li>• {t('mk.ph3')} — 12–22 BB</li><li>• {t('mk.mwShare')}</li>
        </ul>
        <div className="flex flex-col gap-2 mb-5"><span className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.judgedBy')}</span>{modeSwitch}</div>
        {mode === 'mine' && !myRanges && <p className="text-[10.5px] text-[#c9a227] mb-4">{t('mk.mineNone')}</p>}
        <button onClick={deal} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.2em] text-sm"
          style={{ background: `linear-gradient(135deg,${ACCENT},#c2410c)`, color: '#1a0a02' }}><Play size={16} /> {t('mk.start')}</button>
      </motion.div>
    )
  }

  const board = boardAt(scn, st.street)
  const opts = heroOptions(scn, st)
  const spr = sprOf(st)
  const heroP = st.ps.find(p => p.hero)!
  const heroChips = Math.round((heroP.stack + heroP.bet) * scn.bb)
  const avg = sess.hands ? Math.round(sess.sum / sess.hands) : 0
  const last = st.steps[st.steps.length - 1]
  const heroKey = handKey(scn.hole[0], scn.hole[1])
  const ctxNow = st.street === 'pre' && !st.over ? preCtx(st) : undefined
  const optLabel = (o: MOpt, bb: number, ctx?: PreCtx) => o === 'threeBet' && ctx === 'squeeze' ? t('mk.o_squeeze', { bb: fmt(bb) }) : t(OPT_KEY[o], { bb: fmt(bb) })

  const evText = (e: MEvent) => {
    if (e.act === 'showdown') return t('mk.e_showdown', { who: e.pos, cards: (e.cards ?? []).map(c => c.rank + c.suit).join(' ') })
    if (e.act === 'limp' && e.hero) return t('mk.h_call', { bb: fmt(e.bb ?? 1) })
    const k = e.hero ? HERO_EV_KEY[e.act] : EV_KEY[e.act]
    return k ? t(k, { who: e.pos, bb: fmt(e.bb ?? 0) }) : e.act
  }

  // ── the mini table: 8 seats around an oval, the hero at the bottom ──
  const heroSeatIdx = SEATS.indexOf(scn.heroPos)
  const table = (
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

  // ── the hand log, one badge per street ──
  const streets: MStreet[] = ['pre', 'flop', 'turn', 'river']
  const log = (
    <div className="space-y-1.5">
      {streets.filter(s => st.events.some(e => e.street === s)).map(s => {
        const evs = st.events.filter(e => e.street === s)
        const dealt = evs.find(e => e.act === 'deal')
        return (
          <div key={s} className="flex gap-2 items-start">
            <span className="shrink-0 w-12 text-center text-[9px] font-black rounded px-1 py-0.5 mt-0.5" style={{ background: ACCENT + '25', color: ACCENT }}>{STREET_BADGE[s]}</span>
            <div className="flex-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10.5px]">
              {dealt && <span className="font-mono font-bold text-white/80">{dealt.cards?.map(c => c.rank + c.suit).join(' ')}</span>}
              {evs.filter(e => e.act !== 'deal').map((e, i) => <span key={i} className={e.hero ? 'text-orange-200 font-semibold' : 'text-white/60'}>{evText(e)}</span>)}
            </div>
          </div>
        )
      })}
    </div>
  )

  // ── the preflop chart of a step (debrief) ──
  const grid = (s: MStep) => s.grid && (
    <div className="mt-2">
      <div className="grid gap-px" style={{ gridTemplateColumns: 'repeat(13, minmax(0, 1fr))', maxWidth: 300 }}>
        {Array.from({ length: 169 }, (_, n) => {
          const i = Math.floor(n / 13), j = n % 13, k = gkey(i, j)
          const hl = k === heroKey
          return <span key={k} className={`text-[6.5px] leading-[13px] text-center font-bold rounded-[2px] ${hl ? 'ring-2 ring-white z-10' : ''}`}
            style={{ background: GRID_COLOR[s.grid![k]], color: s.grid![k] === 'fold' ? '#6b7280' : '#fff' }}>{k}</span>
        })}
      </div>
      <div className="flex flex-wrap gap-3 mt-1.5 text-[9.5px]">
        {(['raise', 'call', 'fold'] as GridAct[]).map(a => (
          <span key={a} className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: GRID_COLOR[a] }} />
            <span className="text-white/60">{a === 'raise' ? t(RAISE_LABEL[s.ctx ?? 'rfi']) : a === 'call' ? t('mk.gCall') : t('mk.gFold')}</span></span>
        ))}
        <span className="text-white/40">· {MODE_LABEL[s.mode]}</span>
      </div>
      {s.fallback && <p className="text-[10px] text-[#c9a227] mt-1">{t('mk.mineFallback')}</p>}
    </div>
  )

  // ── the decision panel / the debrief ──
  let panel: JSX.Element
  if (!st.over) {
    const turnInfo = st.street === 'turn' ? classifyTurn(scn.hole, board.slice(0, 3), board[3]) : null
    const toCall = Math.max(0, Math.max(...st.ps.map(p => p.bet)) - heroP.bet)
    const opps = st.ps.filter(p => !p.folded && !p.hero).length
    panel = (
      <div className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <p className="text-[10px] uppercase tracking-widest font-bold mb-1" style={{ color: ACCENT }}>{t(STEP_KEY[st.street])}</p>
        <p className="text-[12.5px] text-white/85 font-semibold mb-1">
          {toCall > 0 ? t('mk.qFacing', { bb: fmt(toCall), pot: fmt(st.pot) }) : t('mk.qFree', { pot: fmt(st.pot) })}
        </p>
        <p className="text-[10.5px] text-white/45 mb-3">{opps >= 2 ? t('mk.multiway', { n: opps + 1 }) : t('mk.headsUp')}{st.street !== 'pre' ? ` · SPR ${fmt(spr)}` : ''}</p>
        {turnInfo && (
          <div className="rounded-lg border px-3 py-2 mb-3 text-[11px] leading-relaxed"
            style={{ borderColor: turnInfo.cat === 'aggro' ? '#22c55e55' : turnInfo.cat === 'stop' ? '#ef444455' : '#eab30855', background: 'rgba(0,0,0,0.25)' }}>
            <b className="text-white/80">{t('mk.turnImpact', { card: board[3].rank + board[3].suit })}</b> <span className="text-white/65">{t(WHY_KEY[turnInfo.why])}</span>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {opts.map(o => (
            <button key={o} onClick={() => choose(o)}
              className={`py-2.5 px-2 rounded-xl text-[11.5px] font-black uppercase tracking-wide border transition-all hover:scale-[1.02] ${o === 'fold' ? 'border-red-500/30 text-red-300 bg-red-500/10' : o === 'check' || o === 'call' || o === 'limp' ? 'border-white/15 text-white/85 bg-white/5' : 'border-orange-400/40 text-orange-200 bg-orange-500/10'}`}>
              {optLabel(o, optAmount(scn, st, o), ctxNow)}
            </button>
          ))}
        </div>
        {last && <p className="mt-3 text-[10.5px] text-white/45">{t('mk.lastChoice')} {verdictOf(last.score)} {optLabel(last.choice, last.amts[last.choice] ?? 0, last.ctx)}</p>}
        <div className="mt-4 border-t border-white/10 pt-3">{log}</div>
      </div>
    )
  } else {
    const g = handGrade(st)
    const o = st.over
    const resKey = o.how === 'showdown' ? RESULT_KEY[o.result] : RESULT_KEY[o.how]
    panel = (
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <div className="flex items-center gap-4 mb-3">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-3xl font-black border-2"
            style={{ color: GRADE_COLOR[g.grade], borderColor: GRADE_COLOR[g.grade], background: GRADE_COLOR[g.grade] + '18' }}>{g.grade}</div>
          <div className="flex-1">
            <p className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.score')}</p>
            <p className="text-2xl font-black text-white">{g.score}<span className="text-white/40 text-base">/100</span></p>
            <p className="text-[11px] text-white/60">{t(resKey)} · <b style={{ color: o.net >= 0 ? '#4ade80' : '#f87171' }}>{o.net >= 0 ? '+' : ''}{fmt(o.net)} BB</b> <span className="text-white/35">({o.net >= 0 ? '+' : ''}{Math.round(o.net * scn.bb).toLocaleString()})</span></p>
          </div>
        </div>
        {/* street by street */}
        <div className="space-y-2">
          {st.steps.map((s, i) => (
            <div key={i} className="rounded-xl border border-white/10 bg-black/25 p-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                <span className="text-base leading-none">{verdictOf(s.score)}</span>
                <b className="uppercase tracking-wider text-white/70">{t(STREET_KEY[s.street])}</b>
                <span className="text-white/35">{s.street !== 'pre' ? `SPR ${fmt(s.spr)} · ` : ''}{t('mk.pot')} {fmt(s.pot)} BB · {s.opps >= 2 ? t('mk.multiway', { n: s.opps + 1 }) : t('mk.headsUp')}</span>
                <span className="ml-auto text-white/40">{s.score}/100</span>
              </div>
              <p className="text-[11px] mt-1"><span className="text-white/45">{t('mk.yourChoice')}</span> <b className="text-white/85">{optLabel(s.choice, s.amts[s.choice] ?? 0, s.ctx)}</b>
                {s.choice !== s.best && <> · <span className="text-white/45">{t('mk.bestChoice', { mode: MODE_LABEL[s.street === 'pre' ? s.mode : s.mode === 'mine' ? 'gto' : s.mode] })}</span> <b className="text-[#4ade80]">{optLabel(s.best, s.amts[s.best] ?? 0, s.ctx)}</b></>}</p>
              <p className="text-[11px] text-white/65 mt-1 leading-relaxed">{t(s.why.key, s.why.p)}</p>
              {s.why.extra?.map((x, j) => <p key={j} className="text-[10.5px] text-orange-200/70 mt-0.5 leading-relaxed">🔥 {x}</p>)}
              {grid(s)}
            </div>
          ))}
        </div>
        <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-2.5">
          <p className="text-[9px] uppercase tracking-[0.2em] font-black text-white/45 mb-1.5">{t('mk.handLog')}</p>
          {log}
        </div>
        <button onClick={deal} className="w-full mt-3 flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.18em] text-[12px]"
          style={{ background: `linear-gradient(135deg,${ACCENT},#c2410c)`, color: '#1a0a02' }}>
          {t('mk.next')} <ArrowRight size={14} />
        </button>
        <p className="text-center text-[9.5px] text-white/30 mt-1.5">{t('mk.nextHint')}</p>
      </motion.div>
    )
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full max-w-5xl mt-2">
      {/* tournament header */}
      <div className="rounded-2xl border border-white/10 bg-black/40 px-3 py-2 mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest"><ChevronLeft size={13} /> {t('mk.quit')}</button>
        <span className="font-black" style={{ color: ACCENT }}>{t('mk.lvl', { n: scn.level })} · {scn.sb.toLocaleString()}/{scn.bb.toLocaleString()} ({scn.bb.toLocaleString()})</span>
        <span className="text-white/70"><span className="text-white/40">{t('mk.stack')}</span> <b className="font-mono">{heroChips.toLocaleString()}</b> · {fmt(heroP.stack + heroP.bet)} BB</span>
        <span className="text-white/70"><Trophy size={11} className="inline -mt-0.5 mr-1 text-[#f5c542]" />{t('mk.players', { left: scn.playersLeft, itm: scn.itm })}</span>
        <span className="text-white/70">SPR <b className="font-mono">{st.street === 'pre' ? '—' : fmt(spr)}</b></span>
        <span className="ml-auto">{modeSwitch}</span>
        <span className="w-full sm:w-auto text-white/45 text-[10.5px]">{t('mk.sess', { n: sess.hands, avg, streak: sess.streak })} · <b style={{ color: sess.net >= 0 ? '#4ade80' : '#f87171' }}>{sess.net >= 0 ? '+' : ''}{fmt(sess.net)} BB</b></span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(300px,460px)_1fr] gap-4 items-start">
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
          <p className="text-[10px] uppercase tracking-widest text-white/45">{t(PHASE_KEY[scn.phase])}</p>
          <p className="text-[12px] font-bold text-white/85 mb-1">{t(ARCH_KEY[scn.arch])}{scn.multiway && <span className="ml-2 text-[9px] font-black px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">MULTIWAY</span>}</p>
          {table}
        </div>
        {panel}
      </div>
    </motion.div>
  )
}
