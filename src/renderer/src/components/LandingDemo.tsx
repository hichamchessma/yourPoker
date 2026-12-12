import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import { ArrowRight, Eye, Sparkles, X } from 'lucide-react'
import { MiniTable, TAG_KEY, TAG_COLOR, whyText } from './PokerMiniTable'
import { actionTone } from './MobileTrainerShell'
import { useDevice } from '../lib/useDevice'
import { boardAt, handGrade, optAmount, opponentsOf, playWith, sprOf, type MScenario, type MState, type MOpt, type MStreet, type MStep, type MTag } from '../lib/marrakechSim'
import { generateBalancedSpot, startBarrel, barrelOptions, judgeBarrel, villainRead, signatureSpot } from '../lib/barrelMastery'
import { evLossOf } from '../lib/handDebrief'
import { DEMO_HANDS, readDemo, saveDemo, type DemoHand } from '../lib/demoScore'
import { track } from '../lib/analytics'
import { applyAction, initRange, rangeView, HAND_KEYS, POS_BONUS, type ActCat, type RangeWeights } from '../lib/rangeEstimator'

// The landing page's FULL-SCREEN demo (no account): 3 complete Barrel Mastery hands (flop → river)
// judged by the 🔥 PRO EXPLOIT coach — the same engine and the same table as the app. Hand 1 is
// the signature spot (A♦ J♣ missed, 3-way with a STATION), then 2 random spots, then a report
// (score /100 + BB given away) and the sign-up. Played hands are remembered on this browser.
const ACCENT = '#f97316'
const OPT_KEY: Record<MOpt, string> = {
  fold: 'mk.o_fold', check: 'mk.o_check', call: 'mk.o_call', limp: 'mk.o_limp', open: 'mk.o_open', iso: 'mk.o_iso',
  threeBet: 'mk.o_threeBet', shove: 'mk.o_shove', bet33: 'mk.o_bet33', bet66: 'mk.o_bet66', bet80: 'mk.o_bet80', bet100: 'mk.o_bet100', raise: 'mk.o_raise',
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }
const READ_KEY: Record<string, string> = { monster: 'mb.vMonster', strong: 'mb.vStrong', medium: 'mb.vMedium', draw: 'mb.vDraw', weak: 'mb.vWeak', air: 'mb.vAir' }
const RESULT_KEY = { heroFold: 'mk.rHeroFold', villFold: 'mk.rVillFold', win: 'mk.rWin', lose: 'mk.rLose', split: 'mk.rSplit' } as const
const GRADE_COLOR: Record<string, string> = { S: '#f5c542', A: '#4ade80', B: '#38bdf8', C: '#fb923c', D: '#f87171' }
const fmt = (x: number) => `${Math.round(x * 10) / 10}`


// ── Range Vision: the app's range estimator, replayed on the villain's actions of this hand ──
const TIER_OF: Record<MTag, number> = { station: 1, maniac: 1, nit: 2, reg: 3 }
const CAT_OF: Record<string, ActCat> = { check: 'check', call: 'call', callAllin: 'call', bet: 'aggr', raiseTo: 'aggr', allin: 'aggr', fold: 'fold' }
interface RangeStep { street: MStreet; pct: number }
function rangeVision(scn: MScenario, st: MState, pos: string): { trail: RangeStep[]; range: RangeWeights } {
  const tag = scn.seats.find(s => s.pos === pos)!.tag
  const base = { posBonus: POS_BONUS[pos] ?? 0.8, tier: TIER_OF[tag], human: false, mood: 0, potOdds: 0.3 }
  // he CALLED the hero's open preflop
  let range = applyAction(initRange(), 'call', { ...base, preflop: true, board: [], toCall: scn.openBB, priorRaises: 1, priceBB: scn.openBB })
  const trail: RangeStep[] = [{ street: 'pre', pct: rangeView(range).pctOfHands }]
  for (const e of st.events) {
    const cat = CAT_OF[e.act]
    if (e.street === 'pre' || e.pos !== pos || !cat || cat === 'fold') continue
    range = applyAction(range, cat, { ...base, preflop: false, board: boardAt(scn, e.street), toCall: e.bb ?? 0, priorRaises: 0, betFrac: cat === 'aggr' ? 0.6 : undefined })
    const pct = rangeView(range).pctOfHands
    const last = trail[trail.length - 1]
    if (last.street === e.street) last.pct = pct; else trail.push({ street: e.street, pct })
  }
  return { trail, range }
}

function RangeVision({ scn, st, compact }: { scn: MScenario; st: MState; compact?: boolean }) {
  const { t } = useTranslation()
  const vills = st.ps.filter(p => !p.hero)
  const data = useMemo(() => vills.map(p => ({ p, ...rangeVision(scn, st, p.pos) })), [scn, st]) // eslint-disable-line react-hooks/exhaustive-deps
  const cell = compact ? 4 : 6
  return (
    <div className="rounded-2xl border border-violet-400/25 bg-violet-500/[0.06] p-3">
      <p className="text-[10px] font-black uppercase tracking-[0.18em] text-violet-300 flex items-center gap-1.5 mb-2 whitespace-nowrap"><Eye size={13} /> Range Vision {!compact && <span className="normal-case tracking-normal font-semibold text-white/40">· {t('demo.rangeHint')}</span>}</p>
      {compact && <p className="text-[10px] text-white/40 -mt-1 mb-2">{t('demo.rangeHint')}</p>}
      <div className={`grid gap-3 ${data.length > 1 && !compact ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {data.map(({ p, trail, range }) => {
          const cells = rangeView(range).cells
          return (
            <div key={p.pos} className={`flex gap-2.5 items-start min-w-0 ${p.folded ? 'opacity-40' : ''}`}>
              <div className="grid shrink-0 gap-px rounded-sm bg-black/40 p-px" style={{ gridTemplateColumns: `repeat(13, ${cell}px)` }}>
                {HAND_KEYS.map(k => <span key={k} style={{ width: cell, height: cell, background: `rgba(167,139,250,${(0.08 + 0.92 * (cells[k] ?? 0)).toFixed(2)})` }} />)}
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-black text-white truncate">{p.pos} <span style={{ color: TAG_COLOR[p.tag] }}>· {t(TAG_KEY[p.tag])}</span></p>
                <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 mt-1">
                  {trail.map((s, i) => (
                    <span key={s.street} className="text-[10px] font-bold whitespace-nowrap" style={{ color: i === trail.length - 1 ? '#ddd6fe' : 'rgba(255,255,255,0.4)' }}>
                      {i > 0 && <span className="text-white/25 mr-1">→</span>}{t(STREET_KEY[s.street])} {Math.round(s.pct)} %
                    </span>
                  ))}
                </div>
                {p.folded && <p className="text-[10px] text-white/50 mt-0.5">{t('mb.folded')}</p>}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The coach's verdict on ONE decision (shown right after it). */
function Feedback({ scn, st, step }: { scn: MScenario; st: MState; step: MStep }) {
  const { t } = useTranslation()
  const ok = step.score >= 100
  const loss = evLossOf(step)
  const lbl = (o: MOpt) => t(OPT_KEY[o], { bb: fmt(step.amts[o] ?? optAmount(scn, st, o)) })
  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl border p-3.5"
      style={{ borderColor: ok ? '#22c55e66' : '#ef444466', background: ok ? 'rgba(34,197,94,0.08)' : 'rgba(239,68,68,0.08)' }}>
      <div className="flex items-center justify-between gap-2">
        <b className="text-[14px]" style={{ color: ok ? '#4ade80' : '#f87171' }}>{ok ? t('demo.right') : t('demo.wrong')}</b>
        <span className="text-[11.5px] font-black text-white/75">{t(STREET_KEY[step.street])} · {step.score}/100{loss > 0 && <span className="text-red-300"> · −{fmt(loss)} BB</span>}</span>
      </div>
      <p className="text-[12px] text-white/65 mt-1">{t('mk.yourChoice')} <b className="text-white/90">{lbl(step.choice)}</b>{!ok && <> · {t('demo.proSays')} <b className="text-[#4ade80]">{lbl(step.best)}</b></>}</p>
      <p className="text-[12.5px] text-white/85 mt-2 leading-relaxed">{whyText(t, step.why)}</p>
    </motion.div>
  )
}

export default function LandingDemo({ onClose, onSignup }: { onClose: () => void; onSignup: () => void }) {
  const { t } = useTranslation()
  const phone = useDevice().width < 1024
  const [results, setResults] = useState<DemoHand[]>(readDemo)
  const [scn, setScn] = useState<MScenario>(() => results.length === 0 ? signatureSpot() : generateBalancedSpot({ mode: 'pro' }).scn)
  const [st, setSt] = useState<MState>(() => startBarrel(scn))
  const [pending, setPending] = useState<MStep | null>(null)   // the verdict waiting for "Continue"
  const finished = results.length >= DEMO_HANDS && !st.over && !pending
  const handNo = Math.min(DEMO_HANDS, results.length + (st.over ? 0 : 1))

  // a real modal: Esc closes, the landing behind doesn't scroll
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => { document.body.style.overflow = prev; window.removeEventListener('keydown', onKey) }
  }, [onClose])

  // funnel: the demo opened on a hand to play (a returning visitor straight to the report doesn't count)
  useEffect(() => {
    if (readDemo().length < DEMO_HANDS) track('demo_started', { hand: readDemo().length + 1 })
  }, [])

  const opts = st.over ? [] : barrelOptions(scn, st)
  const choose = (o: MOpt) => {
    if (st.over || pending) return
    const next = playWith(scn, st, o, judgeBarrel(scn, st, 'pro'), 'pro', opts)
    setSt(next)
    setPending(next.steps[next.steps.length - 1])
    if (next.over) {
      const r = [...results, { score: handGrade(next).score, loss: next.steps.reduce((s, x) => s + evLossOf(x), 0), net: next.over.net }].slice(0, DEMO_HANDS)
      setResults(r); saveDemo(r)
      if (r.length >= DEMO_HANDS) track('demo_completed', { score: Math.round(r.reduce((s, x) => s + x.score, 0) / r.length) })
    }
  }
  const nextHand = () => {
    const s = generateBalancedSpot({ mode: 'pro' }).scn
    setScn(s); setSt(startBarrel(s)); setPending(null)
  }
  const toReport = () => { setPending(null); setSt(startBarrel(scn)) }   // → `finished`

  const vills = scn.seats.filter(s => s.role === 'vill')
  const opps = opponentsOf(st).length
  const heroP = st.ps.find(p => p.hero)!
  const toCall = Math.max(0, Math.max(...st.ps.map(p => p.bet)) - heroP.bet)
  const lbl = (o: MOpt) => o === 'shove' ? t('demo.allin', { bb: fmt(optAmount(scn, st, o)) }) : t(OPT_KEY[o], { bb: fmt(optAmount(scn, st, o)) })

  // ── the report after the 3rd hand ──
  const report = () => {
    const avg = Math.round(results.reduce((s, r) => s + r.score, 0) / Math.max(1, results.length))
    const loss = results.reduce((s, r) => s + r.loss, 0)
    const color = avg >= 85 ? '#4ade80' : avg >= 60 ? '#fbbf24' : '#f87171'
    return (
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-lg mx-auto my-auto rounded-3xl border border-[#c9a227]/40 p-6 text-center"
        style={{ background: 'linear-gradient(170deg, rgba(201,162,39,0.12), rgba(11,15,28,0.9) 55%)' }}>
        <p className="text-[11px] font-black uppercase tracking-[0.2em] text-[#f0d060]">{t('demo.reportTitle')}</p>
        <p className="text-[56px] leading-none font-black mt-3" style={{ color }}>{avg}<span className="text-2xl text-white/40">/100</span></p>
        <p className="text-[13px] text-white/70 mt-2">{loss > 0.05 ? t('demo.reportLoss', { bb: fmt(loss) }) : t('demo.reportClean')}</p>
        <div className="grid grid-cols-3 gap-2 mt-5">
          {results.map((r, i) => (
            <div key={i} className="rounded-xl border border-white/10 bg-black/30 py-2">
              <p className="text-[10px] uppercase tracking-wider text-white/45">{t('demo.handN', { n: i + 1 })}</p>
              <p className="text-[17px] font-black text-white">{r.score}</p>
              <p className="text-[10.5px] font-bold" style={{ color: r.loss > 0.05 ? '#fca5a5' : '#86efac' }}>{r.loss > 0.05 ? `−${fmt(r.loss)} BB` : '0 BB'}</p>
            </div>
          ))}
        </div>
        <p className="text-[12.5px] text-white/60 mt-5 leading-relaxed">{t('demo.reportSub')}</p>
        <button onClick={onSignup} className="w-full mt-4 flex items-center justify-center gap-2 px-4 py-4 rounded-xl text-[13px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95"
          style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#0a0a0a' }}>
          <Sparkles size={16} /> {t('demo.unlock')}
        </button>
        <p className="text-[11px] text-white/40 mt-2">{t('demo.unlockNote')}</p>
        <button onClick={onClose} className="mt-3 text-[11.5px] text-white/45 hover:text-white/75">{t('demo.backLanding')}</button>
      </motion.div>
    )
  }

  // ── the coach panel: question + actions, or the verdict of the decision just taken ──
  const g = st.over ? handGrade(st) : null
  const panel = (
    <div className="flex flex-col gap-3">
      <AnimatePresence mode="wait">
        {pending ? (
          <motion.div key={'fb' + st.steps.length} className="flex flex-col gap-3">
            <Feedback scn={scn} st={st} step={pending} />
            {st.over && g && (
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl flex items-center justify-center text-2xl font-black border-2"
                    style={{ color: GRADE_COLOR[g.grade], borderColor: GRADE_COLOR[g.grade], background: GRADE_COLOR[g.grade] + '18' }}>{g.grade}</div>
                  <div>
                    <p className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.score')}</p>
                    <p className="text-xl font-black text-white">{g.score}<span className="text-white/40 text-sm">/100</span></p>
                    <p className="text-[11px] text-white/60">{t(st.over.how === 'showdown' ? RESULT_KEY[st.over.result] : RESULT_KEY[st.over.how])} · <b style={{ color: st.over.net >= 0 ? '#4ade80' : '#f87171' }}>{st.over.net >= 0 ? '+' : ''}{fmt(st.over.net)} BB</b></p>
                  </div>
                </div>
                <div className="mt-2.5 space-y-0.5">
                  {st.ps.filter(p => !p.hero).map(p => (
                    <p key={p.pos} className="text-[11px] text-white/65">{t('mb.villHad', { pos: p.pos, cards: p.hole.map(c => c.rank + c.suit).join(' '), read: t(READ_KEY[villainRead(scn, p.hole, st.street)]) })}</p>
                  ))}
                </div>
              </div>
            )}
            <button onClick={st.over ? (results.length >= DEMO_HANDS ? toReport : nextHand) : () => setPending(null)}
              className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl text-[12.5px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95"
              style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#0a0a0a' }}>
              {!st.over ? t('demo.continueHand') : results.length >= DEMO_HANDS ? t('demo.seeReport') : t('demo.nextHandOf', { n: results.length + 1, total: DEMO_HANDS })} <ArrowRight size={15} />
            </button>
          </motion.div>
        ) : (
          <motion.div key={'q' + st.steps.length} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="rounded-2xl border border-white/10 bg-white/[0.05] p-3.5">
            <p className="text-[10px] uppercase tracking-widest font-black mb-1" style={{ color: ACCENT }}>{t(STREET_KEY[st.street])} · SPR {fmt(sprOf(st))} · {t('mk.pot')} {fmt(st.pot)} BB</p>
            <p className="text-[13px] text-white/90 font-semibold leading-snug">
              {st.steps.length === 0 && results.length === 0 ? t('demo.qSignature', { n: opps + 1 }) : toCall > 0 ? t('mk.qFacing', { bb: fmt(toCall), pot: fmt(st.pot) }) : st.steps.length === 0 ? t('demo.qFlop', { n: opps + 1 }) : t('mk.qFree', { pot: fmt(st.pot) })}
            </p>
            <div className={`grid gap-2 mt-3 ${opts.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {opts.map(o => (
                <button key={o} onClick={() => choose(o)}
                  className={`min-h-[48px] px-1.5 rounded-xl border text-[11.5px] font-black uppercase leading-tight transition-all active:scale-95 hover:brightness-125 ${actionTone(o)}`}>
                  {lbl(o)}
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} role="dialog" aria-modal="true"
      className="fixed inset-0 z-50 flex flex-col text-white" style={{ background: 'radial-gradient(120% 90% at 50% 0%, #102341 0%, #0a1120 45%, #05070e 100%)' }}>
      {/* the thin top bar: progress · the spot's profiles · close */}
      <div className="shrink-0 flex items-center gap-2 sm:gap-3 px-3 sm:px-5 border-b border-white/10 bg-black/40" style={{ paddingTop: 'max(8px, env(safe-area-inset-top))', paddingBottom: 8 }}>
        <span className="text-[11px] sm:text-[12px] font-black text-[#f0d060] whitespace-nowrap">{finished ? t('demo.reportTitle') : t('demo.handOf', { n: handNo, total: DEMO_HANDS })}</span>
        <span className="flex gap-1">{Array.from({ length: DEMO_HANDS }, (_, i) => <span key={i} className="w-5 h-1.5 rounded-full" style={{ background: i < results.length ? '#c9a227' : i === results.length && !finished ? '#c9a22755' : 'rgba(255,255,255,0.12)' }} />)}</span>
        {!finished && (
          <span className="min-w-0 flex-1 flex items-center gap-1.5 overflow-hidden">
            {vills.map(v => (
              <span key={v.pos} className="shrink-0 rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-black whitespace-nowrap">
                {v.pos} <span className="max-[420px]:hidden" style={{ color: TAG_COLOR[v.tag] }}>{t(TAG_KEY[v.tag])}</span><span className="min-[421px]:hidden inline-block w-1.5 h-1.5 rounded-full align-middle ml-0.5" style={{ background: TAG_COLOR[v.tag] }} />
              </span>
            ))}
          </span>
        )}
        {finished && <span className="flex-1" />}
        <button onClick={onClose} className="shrink-0 flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1.5 text-[11px] font-bold text-white/75 hover:bg-white/10 active:scale-95">
          <X size={14} /> <span className="hidden sm:inline">{t('demo.close')}</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        {finished ? (
          <div className="min-h-full flex px-4 py-6">{report()}</div>
        ) : phone ? (
          <div className="flex flex-col gap-3 px-2 pt-2" style={{ paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}>
            <div className="relative h-[44vh] min-h-[280px] max-h-[440px]"><MiniTable scn={scn} st={st} compact /></div>
            <div className="px-1 flex flex-col gap-3">{panel}<RangeVision scn={scn} st={st} compact /></div>
          </div>
        ) : (
          <div className="max-w-[1400px] mx-auto grid grid-cols-[62fr_38fr] gap-5 px-5 py-4 items-start">
            <div className="flex flex-col gap-3">
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3"><MiniTable scn={scn} st={st} /></div>
            </div>
            <div className="flex flex-col gap-3 sticky top-4">{panel}<RangeVision scn={scn} st={st} /></div>
          </div>
        )}
      </div>
    </motion.div>
  )
}
