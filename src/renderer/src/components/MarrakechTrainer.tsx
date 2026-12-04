import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import { ChevronLeft, Play, ArrowRight, Trophy } from 'lucide-react'
import { PlayingCard, FaceDown, EmptySlot } from './tableVisuals'
import { useFxStore } from '../store/fxStore'
import { classifyTurn, type TurnWhy } from '../lib/turnProjection'
import {
  generateMarrakechScenario, startHand, heroOptions, optAmount, play, handGrade, boardAt, sprOf,
  type MScenario, type MState, type MOpt, type MMode, type MStreet, type MEvent, type MTag,
} from '../lib/marrakechSim'

// "MARRAKECH TURBO SIM" — a whole Turbo-MTT hand, preflop → river, with branches: every
// choice is judged (GTO or 🔥 PRO EXPLOIT) and the villain answers with his real cards
// according to his profile, so the hand goes on differently. Then a scored debrief.
const ACCENT = '#f97316'
const OPT_KEY: Record<MOpt, string> = {
  fold: 'mk.o_fold', check: 'mk.o_check', call: 'mk.o_call', limp: 'mk.o_limp', open: 'mk.o_open', iso: 'mk.o_iso',
  threeBet: 'mk.o_threeBet', shove: 'mk.o_shove', bet33: 'mk.o_bet33', bet66: 'mk.o_bet66', bet80: 'mk.o_bet80', raise: 'mk.o_raise',
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }
const STEP_KEY: Record<MStreet, string> = { pre: 'mk.stPre', flop: 'mk.stFlop', turn: 'mk.stTurn', river: 'mk.stRiver' }
const TAG_KEY: Record<MTag, string> = { station: 'exploit.tag_station', nit: 'exploit.tag_nit', reg: 'exploit.tag_reg', maniac: 'exploit.tag_maniac' }
const TAG_COLOR: Record<MTag, string> = { station: '#38bdf8', nit: '#a3a3a3', reg: '#4ade80', maniac: '#f87171' }
const ARCH_KEY: Record<number, string> = {
  1: 'mk.a1', 2: 'mk.a2', 3: 'mk.a3', 4: 'mk.a4', 5: 'mk.a5', 6: 'mk.a6', 7: 'mk.a7', 8: 'mk.a8', 9: 'mk.a9', 10: 'mk.a10', 11: 'mk.a11', 12: 'mk.a12',
}
const PHASE_KEY: Record<1 | 2 | 3, string> = { 1: 'mk.ph1', 2: 'mk.ph2', 3: 'mk.ph3' }
const WHY_KEY: Record<TurnWhy, string> = {
  overcard: 'tp.whyOvercard', pairedTop: 'tp.whyPairedTop', pairedMid: 'tp.whyPairedMid', pairedLow: 'tp.whyPairedLow',
  draw: 'tp.whyDraw', improve: 'tp.whyImprove', completes: 'tp.whyCompletes', brick: 'tp.whyBrick',
}
const EV_KEY: Record<string, string> = {
  limp: 'mk.e_limp', open: 'mk.e_raiseTo', iso: 'mk.e_raiseTo', threeBet: 'mk.e_raiseTo', foldsTo: 'mk.e_foldsTo', fold: 'mk.e_fold',
  check: 'mk.e_check', call: 'mk.e_call', callAllin: 'mk.e_callAllin', bet: 'mk.e_bet', bet33: 'mk.e_bet', bet66: 'mk.e_bet', bet80: 'mk.e_bet',
  raise: 'mk.e_raiseTo', allin: 'mk.e_allin',
}
const RESULT_KEY = { heroFold: 'mk.rHeroFold', villFold: 'mk.rVillFold', win: 'mk.rWin', lose: 'mk.rLose', split: 'mk.rSplit' } as const
const GRADE_COLOR: Record<string, string> = { S: '#f5c542', A: '#4ade80', B: '#38bdf8', C: '#fb923c', D: '#f87171' }
const verdictOf = (score: number) => score >= 90 ? '✅' : score >= 40 ? '⚠️' : '❌'
const fmt = (x: number) => `${Math.round(x * 10) / 10}`

export default function MarrakechTrainer({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const coachMode = useFxStore(s => s.coachMode)
  const [mode, setMode] = useState<MMode>(coachMode === 'exploit' ? 'pro' : 'gto')
  const [scn, setScn] = useState<MScenario | null>(null)
  const [st, setSt] = useState<MState | null>(null)
  const [sess, setSess] = useState({ hands: 0, sum: 0, streak: 0, net: 0 })

  const deal = () => {
    const s = generateMarrakechScenario({ mode, avoidArch: scn?.arch })
    setScn(s); setSt(startHand(s))
  }
  const choose = (o: MOpt) => {
    if (!scn || !st || st.over) return
    const next = play(scn, st, o, mode)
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
      {(['gto', 'pro'] as MMode[]).map(m => (
        <button key={m} onClick={() => setMode(m)} className="px-2.5 py-1.5 transition-colors"
          style={mode === m ? { background: m === 'pro' ? '#f97316' : '#00d4ff', color: '#0b0716' } : { color: 'rgba(255,255,255,0.55)' }}>
          {m === 'gto' ? 'GTO' : '🔥 PRO EXPLOIT'}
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
          <li>• {t('mk.ph1')} — 50–100 BB</li><li>• {t('mk.ph2')} — 22–40 BB</li><li>• {t('mk.ph3')} — 12–22 BB</li>
        </ul>
        <div className="flex items-center justify-between mb-5"><span className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.judgedBy')}</span>{modeSwitch}</div>
        <button onClick={deal} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.2em] text-sm"
          style={{ background: `linear-gradient(135deg,${ACCENT},#c2410c)`, color: '#1a0a02' }}><Play size={16} /> {t('mk.start')}</button>
      </motion.div>
    )
  }

  const board = boardAt(scn, st.street)
  const opts = heroOptions(scn, st)
  const spr = sprOf(st)
  const heroChips = Math.round((st.hero + st.heroBet) * scn.bb)
  const avg = sess.hands ? Math.round(sess.sum / sess.hands) : 0
  const who = (e: MEvent) => e.who === 'hero' ? t('mk.you') : e.who === 'vill' ? scn.villPos : t('mk.other')
  const last = st.steps[st.steps.length - 1]

  const evText = (e: MEvent) => {
    if (e.act === 'deal') return null
    if (e.act === 'showdown') return t('mk.e_showdown', { who: scn.villPos, cards: (e.cards ?? []).map(c => c.rank + c.suit).join(' ') })
    const k = EV_KEY[e.act]
    return k ? t(k, { who: who(e), bb: fmt(e.bb ?? 0) }) : e.act
  }

  // ── the decision panel ──
  let panel: JSX.Element
  if (!st.over) {
    const turnInfo = st.street === 'turn' ? classifyTurn(scn.hole, board.slice(0, 3), board[3]) : null
    const toCall = Math.max(0, st.villBet - st.heroBet)
    panel = (
      <div className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <p className="text-[10px] uppercase tracking-widest font-bold mb-1" style={{ color: ACCENT }}>{t(STEP_KEY[st.street])}</p>
        <p className="text-[12.5px] text-white/85 font-semibold mb-3">
          {toCall > 0 ? t('mk.qFacing', { who: scn.villPos, bb: fmt(toCall), pot: fmt(st.pot) }) : t('mk.qFree', { pot: fmt(st.pot) })}
        </p>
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
              {t(OPT_KEY[o], { bb: fmt(optAmount(scn, st, o)) })}
            </button>
          ))}
        </div>
        {last && (
          <p className="mt-3 text-[10.5px] text-white/45">{t('mk.lastChoice')} {verdictOf(last.score)} {t(OPT_KEY[last.choice], { bb: fmt(last.amts[last.choice] ?? 0) })}</p>
        )}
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
                <span className="text-white/35">SPR {fmt(s.spr)} · {t('mk.pot')} {fmt(s.pot)} BB</span>
                <span className="ml-auto text-white/40">{s.score}/100</span>
              </div>
              <p className="text-[11px] mt-1"><span className="text-white/45">{t('mk.yourChoice')}</span> <b className="text-white/85">{t(OPT_KEY[s.choice], { bb: fmt(s.amts[s.choice] ?? 0) })}</b>
                {s.choice !== s.best && <> · <span className="text-white/45">{t('mk.bestChoice', { mode: s.mode === 'pro' ? 'PRO EXPLOIT' : 'GTO' })}</span> <b className="text-[#4ade80]">{t(OPT_KEY[s.best], { bb: fmt(s.amts[s.best] ?? 0) })}</b></>}</p>
              <p className="text-[11px] text-white/65 mt-1 leading-relaxed">{t(s.why.key, s.why.p)}</p>
              {s.why.extra?.map((x, j) => <p key={j} className="text-[10.5px] text-orange-200/70 mt-0.5 leading-relaxed">🔥 {x}</p>)}
            </div>
          ))}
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
        <span className="text-white/70"><span className="text-white/40">{t('mk.stack')}</span> <b className="font-mono">{heroChips.toLocaleString()}</b> · {fmt(st.hero + st.heroBet)} BB</span>
        <span className="text-white/70"><Trophy size={11} className="inline -mt-0.5 mr-1 text-[#f5c542]" />{t('mk.players', { left: scn.playersLeft, itm: scn.itm })}</span>
        <span className="text-white/70">SPR <b className="font-mono">{st.street === 'pre' ? '—' : fmt(spr)}</b></span>
        <span className="ml-auto">{modeSwitch}</span>
        <span className="w-full sm:w-auto text-white/45 text-[10.5px]">{t('mk.sess', { n: sess.hands, avg, streak: sess.streak })} · <b style={{ color: sess.net >= 0 ? '#4ade80' : '#f87171' }}>{sess.net >= 0 ? '+' : ''}{fmt(sess.net)} BB</b></span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(280px,360px)_1fr] gap-4 items-start">
        {/* the table */}
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-[10px] uppercase tracking-widest text-white/45">{t(PHASE_KEY[scn.phase])}</p>
          <p className="text-[12px] font-bold text-white/85 mb-3">{t(ARCH_KEY[scn.arch])}</p>
          {/* villain */}
          <div className="flex items-center justify-center gap-2 mb-2">
            <span className="text-[10px] font-black px-2 py-0.5 rounded" style={{ background: TAG_COLOR[scn.villTag] + '25', color: TAG_COLOR[scn.villTag] }}>{scn.villPos} · {t(TAG_KEY[scn.villTag])}</span>
            <span className="text-[10px] text-white/45 font-mono">{fmt(st.vill + st.villBet)} BB</span>
          </div>
          <div className="flex justify-center gap-1 mb-3">
            {st.over ? scn.vill.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={38} h={54} />) : <><FaceDown w={38} h={54} /><FaceDown w={38} h={54} /></>}
          </div>
          {/* board */}
          <div className="flex gap-1.5 justify-center mb-2">
            {[0, 1, 2, 3, 4].map(i => (
              <AnimatePresence key={i}>
                {board[i]
                  ? <motion.div initial={{ rotateY: 90, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }} transition={{ delay: i < 3 ? i * 0.08 : 0 }}><PlayingCard rank={board[i].rank} suit={board[i].suit} w={46} h={65} /></motion.div>
                  : <EmptySlot w={46} h={65} />}
              </AnimatePresence>
            ))}
          </div>
          <p className="text-center text-[12px] mb-3"><span className="text-white/40">{t('mk.pot')}</span> <b className="text-[#f5c542] font-mono">{fmt(st.pot)} BB</b></p>
          {/* hero */}
          <div className="flex items-center justify-center gap-2 mb-3">
            <span className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.you')} · {scn.heroPos}</span>
            {scn.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={46} h={65} />)}
          </div>
          {/* the other players' profiles */}
          <div className="flex flex-wrap gap-1 justify-center mb-3">
            {scn.others.map(o => <span key={o.pos} className="text-[9px] px-1.5 py-0.5 rounded font-bold" style={{ background: TAG_COLOR[o.tag] + '18', color: TAG_COLOR[o.tag] + 'cc' }}>{o.pos} {t(TAG_KEY[o.tag])}</span>)}
          </div>
          {/* the action so far */}
          <div className="rounded-lg bg-black/30 p-2 max-h-40 overflow-y-auto text-[10.5px] space-y-0.5">
            {st.events.map((e, i) => e.act === 'deal'
              ? <p key={i} className="text-white/50 font-bold pt-1">{t(STREET_KEY[e.street])} · {e.cards?.map(c => c.rank + c.suit).join(' ')}</p>
              : <p key={i} className={e.who === 'hero' ? 'text-orange-200' : 'text-white/65'}>{evText(e)}</p>)}
          </div>
        </div>

        {panel}
      </div>
    </motion.div>
  )
}
