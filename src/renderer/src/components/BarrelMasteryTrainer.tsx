import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { ChevronLeft, Play, ArrowRight, Route } from 'lucide-react'
import { MiniTable, HandLog, TAG_KEY, SeverityBadge, DebriefSummary, whyText } from './PokerMiniTable'
import { debriefHand } from '../lib/handDebrief'
import { MobileTrainerShell } from './MobileTrainerShell'
import { useDevice } from '../lib/useDevice'
import { useIsPro } from '../lib/entitlements'
import { useUsage } from '../store/usageStore'
import { useUpgrade } from '../store/upgradeStore'
import { canUseMode } from '../lib/freemium'
import { useFxStore } from '../store/fxStore'
import { classifyTurn, turnBoxImpact, type TurnWhy } from '../lib/turnProjection'
import { optAmount, handGrade, boardAt, sprOf, opponentsOf, type MScenario, type MState, type MOpt, type MStreet } from '../lib/marrakechSim'
import {
  generateBalancedSpot, startBarrel, barrelOptions, playBarrel, judgeBarrel, optimalPlan, villainRead,
  type BMFormat, type BMMode, type BMPlan, type VRead,
} from '../lib/barrelMastery'

// "BARREL MASTERY" — the missed premium: the hero raised preflop with AK / AQ / KQs / JJ…,
// one or two players called, the flop missed. Plan + exact sizing on every street (check /
// 33 / 66 / 100 % / all-in), the callers react to the size and the board with their real
// hands, then a debrief: optimal plan over the whole hand, street-by-street sizing analysis.
const ACCENT = '#a78bfa'
const OPT_KEY: Record<MOpt, string> = {
  fold: 'mk.o_fold', check: 'mk.o_check', call: 'mk.o_call', limp: 'mk.o_limp', open: 'mk.o_open', iso: 'mk.o_iso',
  threeBet: 'mk.o_threeBet', shove: 'mk.o_shove', bet33: 'mk.o_bet33', bet66: 'mk.o_bet66', bet80: 'mk.o_bet80', bet100: 'mk.o_bet100', raise: 'mk.o_raise',
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }
const STEP_KEY: Record<MStreet, string> = { pre: 'mb.stFlop', flop: 'mb.stFlop', turn: 'mb.stTurn', river: 'mb.stRiver' }
const WHY_KEY: Record<TurnWhy, string> = {
  overcard: 'tp.whyOvercard', pairedTop: 'tp.whyPairedTop', pairedMid: 'tp.whyPairedMid', pairedLow: 'tp.whyPairedLow',
  draw: 'tp.whyDraw', improve: 'tp.whyImprove', completes: 'tp.whyCompletes', brick: 'tp.whyBrick',
}
const READ_KEY: Record<VRead, string> = { monster: 'mb.vMonster', strong: 'mb.vStrong', medium: 'mb.vMedium', draw: 'mb.vDraw', weak: 'mb.vWeak', air: 'mb.vAir' }
const RESULT_KEY = { heroFold: 'mk.rHeroFold', villFold: 'mk.rVillFold', win: 'mk.rWin', lose: 'mk.rLose', split: 'mk.rSplit' } as const
const FORMAT_KEY: Record<BMFormat, string> = { mixed: 'mb.fmtMixed', mtt: 'mb.fmtMtt', cash: 'mb.fmtCash' }
const GRADE_COLOR: Record<string, string> = { S: '#f5c542', A: '#4ade80', B: '#38bdf8', C: '#fb923c', D: '#f87171' }
// sizing comparison (chosen vs optimal) → the "why this exact size" line
const SIZE_RANK: Partial<Record<MOpt, number>> = { check: 0, bet33: 1, bet66: 2, bet80: 2.5, bet100: 3, raise: 3, shove: 4 }
function cmpKey(choice: MOpt, best: MOpt): string | null {
  if (choice === best) return null
  if (best === 'fold') return 'mb.cmpShouldFold'
  if (choice === 'fold') return 'mb.cmpShouldContinue'
  if (choice === 'call' || best === 'call') return null
  const a = SIZE_RANK[choice], b = SIZE_RANK[best]
  if (a === undefined || b === undefined) return null
  if (b === 0) return 'mb.cmpShouldCheck'
  if (a === 0) return 'mb.cmpShouldBet'
  return a < b ? 'mb.cmpTooSmall' : 'mb.cmpTooBig'
}
const fmt = (x: number) => `${Math.round(x * 10) / 10}`

export default function BarrelMasteryTrainer({ onBack, onTurnDrill }: { onBack: () => void; onTurnDrill: () => void }) {
  const { t } = useTranslation()
  const coachMode = useFxStore(s => s.coachMode)
  const isPro = useIsPro()
  const [mode, setMode] = useState<BMMode>(coachMode === 'exploit' && isPro ? 'pro' : 'gto')
  const [hist, setHist] = useState<MState[]>([])            // the state before each decision (PRO replay)
  const [format, setFormat] = useState<BMFormat>('mixed')
  const [scn, setScn] = useState<MScenario | null>(null)
  const [st, setSt] = useState<MState | null>(null)
  const [flop0, setFlop0] = useState<MState | null>(null)
  const [plan, setPlan] = useState<BMPlan | null>(null)
  const [sess, setSess] = useState({ spots: 0, ok: 0, total: 0, fe: 0, streak: 0 })
  const phone = useDevice().width < 768

  const deal = () => {
    if (!useUsage.getState().tryStartHand('barrel')) return       // daily quota / premium trials
    const { scn: s } = generateBalancedSpot({ format, mode })
    const s0 = startBarrel(s)
    setScn(s); setSt(s0); setFlop0(s0); setPlan(null); setHist([])
  }
  const choose = (o: MOpt) => {
    if (!scn || !st || st.over) return
    const next = playBarrel(scn, st, o, mode)
    setHist(h => [...h, st])
    setSt(next)
    if (next.over) {
      if (phone) window.scrollTo({ top: 0 })
      setPlan(optimalPlan(scn, flop0!, mode).plan)
      const g = handGrade(next)
      const ok = next.steps.filter(x => x.score >= 90).length
      const fe = next.over.how === 'villFold' && next.over.net > 0 ? next.over.net : 0
      setSess(x => ({ spots: x.spots + 1, ok: x.ok + ok, total: x.total + next.steps.length, fe: Math.round((x.fe + fe) * 10) / 10, streak: g.score >= 75 ? x.streak + 1 : 0 }))
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!st?.over) return
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); deal() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const switchOf = (compact: boolean) => (
    <div className="flex rounded-lg overflow-hidden border border-white/10 text-[10px] font-black">
      {(['gto', 'pro'] as BMMode[]).map(m => (
        <button key={m} onClick={() => pickMode(m)} className={`${compact ? 'px-2 py-1' : 'px-2.5 py-1.5'} transition-colors whitespace-nowrap`}
          style={mode === m ? { background: m === 'pro' ? '#f97316' : '#00d4ff', color: '#0b0716' } : { color: 'rgba(255,255,255,0.55)' }}>
          {m === 'gto' ? 'GTO' : compact ? '🔥 PRO' : '🔥 PRO EXPLOIT'}
        </button>
      ))}
    </div>
  )
  const modeSwitch = switchOf(false)
  // 🔥 PRO EXPLOIT is PRO: a free player sees what it would play on THIS spot, then the upgrade
  function pickMode(m: BMMode) {
    if (canUseMode(isPro, m)) { setMode(m); return }
    const v = scn && st && !st.over ? judgeBarrel(scn, st, 'pro') : null
    useUpgrade.getState().open({ reason: 'proMode', detail: v && scn && st ? (
      <p className="text-[12px] text-white/85 leading-relaxed"><b className="text-orange-200">{t(OPT_KEY[v.best], { bb: fmt(optAmount(scn, st, v.best)) })}</b> — {whyText(t, v.why)}</p>
    ) : undefined })
  }

  if (!scn || !st) {
    return (
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md mt-4 rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-md p-6">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest mb-3"><ChevronLeft size={13} /> {t('mk.quit')}</button>
        <h2 className="font-black uppercase tracking-widest text-sm mb-1" style={{ color: ACCENT }}>{t('mb.title')}</h2>
        <p className="text-[11px] text-white/55 mb-5 leading-relaxed">{t('mb.intro')}</p>
        <div className="flex gap-1.5 mb-4">
          {(['mixed', 'mtt', 'cash'] as BMFormat[]).map(f => (
            <button key={f} onClick={() => setFormat(f)} className="flex-1 py-2.5 rounded-lg text-[11px] font-bold border transition-all"
              style={format === f ? { background: ACCENT, color: '#140c2e', borderColor: ACCENT } : { background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)', borderColor: 'rgba(255,255,255,0.1)' }}>
              {t(FORMAT_KEY[f])}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between mb-5"><span className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.judgedBy')}</span>{modeSwitch}</div>
        <button onClick={deal} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.2em] text-sm"
          style={{ background: `linear-gradient(135deg,${ACCENT},#6d4ed6)`, color: '#0f0820' }}><Play size={16} /> {t('mb.start')}</button>
        <button onClick={onTurnDrill} className="w-full mt-3 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/[0.07] px-4 py-3 text-left transition-colors">
          <p className="text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5" style={{ color: ACCENT }}><Route size={13} /> {t('mb.turnDrill')}</p>
          <p className="text-[10.5px] text-white/50 mt-0.5">{t('mb.turnDrillD')}</p>
        </button>
      </motion.div>
    )
  }

  const board = boardAt(scn, st.street)
  const opts = barrelOptions(scn, st)
  const heroP = st.ps.find(p => p.hero)!
  const callers = scn.seats.filter(s => s.role === 'vill').map(s => `${s.pos} (${t(TAG_KEY[s.tag])})`).join(' + ')
  const depth = scn.seats.find(s => s.role === 'hero')!.stack0
  const rate = sess.total ? Math.round(sess.ok / sess.total * 100) : 0
  const last = st.steps[st.steps.length - 1]
  const optLabel = (o: MOpt, bb: number) => t(OPT_KEY[o], { bb: fmt(bb) })

  let panel: JSX.Element
  if (!st.over) {
    // the turn box reads the card IN CONTEXT of the coach's advice (never "aggression" next to a check)
    const turnInfo = st.street === 'turn' ? { ...classifyTurn(scn.hole, board.slice(0, 3), board[3]), impact: turnBoxImpact(scn.hole, board.slice(0, 3), board[3], judgeBarrel(scn, st, mode).best) } : null
    const toCall = Math.max(0, Math.max(...st.ps.map(p => p.bet)) - heroP.bet)
    const opps = opponentsOf(st).length
    // phone: the whole hand on one screen, zero scroll (the debrief goes back to the scrolling page)
    if (phone) {
      const spr = sprOf(st)
      return (
        <MobileTrainerShell
          status={<>
            <button onClick={onBack} className="flex items-center text-[10px] uppercase tracking-wider text-white/50 active:scale-95"><ChevronLeft size={15} /><span className="max-[380px]:hidden">{t('mk.quit')}</span></button>
            <span className="font-black truncate min-w-0" style={{ color: ACCENT }}>{t('mb.title')} · {depth} BB</span>
            <span className="ml-auto shrink-0">{switchOf(true)}</span>
            <span className="shrink-0 text-[10px] text-white/50">{sess.spots} · {rate}% · 🔥{sess.streak}</span>
          </>}
          pill={[opps >= 2 ? `${opps + 1}-Way` : 'Heads-up', `${t('mk.pot')} ${fmt(st.pot)} BB`, `SPR ${fmt(spr)}`].join(' · ')}
          table={<MiniTable scn={scn} st={st} compact />}
          info={turnInfo && (
            <p className="text-[10px] leading-snug text-white/70 mb-1.5 line-clamp-3 border-l-2 pl-2"
              style={{ borderColor: turnInfo.impact === 'aggro' ? '#22c55e' : turnInfo.impact === 'stop' ? '#ef4444' : turnInfo.impact === 'blocked' ? '#f59e0b' : '#eab308' }}>
              <b className="text-white/85">{t('mk.turnImpact', { card: board[3].rank + board[3].suit })}</b> {turnInfo.impact === 'blocked' ? t('mk.impactBlocked') : t(WHY_KEY[turnInfo.why])}
            </p>
          )}
          prompt={`${t(STREET_KEY[st.street]).toUpperCase()} · SPR ${fmt(spr)} · ${t('mk.pot')} ${fmt(st.pot)} BB — ${toCall > 0 ? t('mob.toCall', { bb: fmt(toCall) }) : t('mob.yourAction')}`}
          options={opts.map(o => ({ o, label: optLabel(o, optAmount(scn, st, o)) }))}
          onChoose={choose}
          log={<HandLog st={st} accent={ACCENT} />}
        />
      )
    }
    panel = (
      <div className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <p className="text-[10px] uppercase tracking-widest font-bold mb-1" style={{ color: ACCENT }}>{t(STEP_KEY[st.street])}</p>
        <p className="text-[12.5px] text-white/85 font-semibold mb-1">
          {toCall > 0 ? t('mk.qFacing', { bb: fmt(toCall), pot: fmt(st.pot) }) : t('mk.qFree', { pot: fmt(st.pot) })}
        </p>
        <p className="text-[10.5px] text-white/45 mb-3">{opps >= 2 ? t('mk.multiway', { n: opps + 1 }) : t('mk.headsUp')} · SPR {fmt(sprOf(st))} · {t('mk.stack')} {fmt(heroP.stack)} BB</p>
        {turnInfo && (
          <div className="rounded-lg border px-3 py-2 mb-3 text-[11px] leading-relaxed"
            style={{ borderColor: turnInfo.impact === 'aggro' ? '#22c55e55' : turnInfo.impact === 'stop' ? '#ef444455' : turnInfo.impact === 'blocked' ? '#f59e0b88' : '#eab30855', background: 'rgba(0,0,0,0.25)' }}>
            <b className="text-white/80">{t('mk.turnImpact', { card: board[3].rank + board[3].suit })}</b> <span className="text-white/65">{t(WHY_KEY[turnInfo.why])}</span>{turnInfo.impact === 'blocked' && <span className="block mt-1 text-amber-300/90 font-semibold">🟡 {t('mk.impactBlocked')}</span>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {opts.map(o => (
            <button key={o} onClick={() => choose(o)}
              className={`py-2.5 px-2 rounded-xl text-[11.5px] font-black uppercase tracking-wide border transition-all hover:scale-[1.02] active:scale-95 ${o === 'fold' ? 'border-red-500/30 text-red-300 bg-red-500/10' : o === 'check' || o === 'call' ? 'border-white/15 text-white/85 bg-white/5' : 'border-violet-400/40 text-violet-200 bg-violet-500/10'}`}>
              {optLabel(o, optAmount(scn, st, o))}
            </button>
          ))}
        </div>
        {last && <p className="mt-3 text-[10.5px] text-white/45">{t('mk.lastChoice')} {last.score >= 100 ? '✅' : last.score >= 40 ? '⚠️' : '❌'} {optLabel(last.choice, last.amts[last.choice] ?? 0)}</p>}
        <div className="mt-4 border-t border-white/10 pt-3"><HandLog st={st} accent={ACCENT} /></div>
      </div>
    )
  } else {
    const g = handGrade(st)
    const o = st.over
    const resKey = o.how === 'showdown' ? RESULT_KEY[o.result] : RESULT_KEY[o.how]
    const dbf = debriefHand(st.steps)
    panel = (
      <motion.div initial={{ opacity: 0, x: 48 }} animate={{ opacity: 1, x: 0 }} transition={{ type: 'spring', damping: 26, stiffness: 220 }} className="order-first lg:order-none rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <div className="flex items-center gap-4 mb-3">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-3xl font-black border-2"
            style={{ color: GRADE_COLOR[g.grade], borderColor: GRADE_COLOR[g.grade], background: GRADE_COLOR[g.grade] + '18' }}>{g.grade}</div>
          <div className="flex-1">
            <p className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.score')}</p>
            <p className="text-2xl font-black text-white">{g.score}<span className="text-white/40 text-base">/100</span></p>
            <p className="text-[11px] text-white/60">{t(resKey)} · <b style={{ color: o.net >= 0 ? '#4ade80' : '#f87171' }}>{o.net >= 0 ? '+' : ''}{fmt(o.net)} BB</b></p>
          </div>
        </div>
        <DebriefSummary steps={st.steps} modeLabel={mode === 'pro' ? 'PRO EXPLOIT' : 'GTO'} label={(s, x) => optLabel(x, s.amts[x] ?? 0)} />
        {/* free player who missed a spot: what 🔥 PRO EXPLOIT would have played, decision by decision */}
        {!isPro && st.steps.some(s => s.score < 100) && (
          <button onClick={() => useUpgrade.getState().open({ reason: 'proMode', detail: (
            <div className="space-y-1.5">
              {st.steps.map((s, i) => { const h = hist[i]; if (!h) return null; const v = judgeBarrel(scn, h, 'pro'); return (
                <p key={i} className="text-[11.5px] leading-relaxed text-white/80"><b className="text-white/60 uppercase">{t(STREET_KEY[s.street])}</b> → <b className="text-orange-200">{t(OPT_KEY[v.best], { bb: fmt(optAmount(scn, h, v.best)) })}</b> — {whyText(t, v.why)}</p>
              ) })}
            </div>
          ) })} className="w-full mb-3 rounded-xl border border-orange-400/40 bg-orange-500/10 hover:bg-orange-500/15 px-3 py-2 text-[11.5px] font-black text-orange-200 transition-colors">
            🔥 {t('upg.seePro')}
          </button>
        )}
        {/* the villains' hands */}
        <div className="space-y-0.5 mb-3">
          {st.ps.filter(p => !p.hero).map(p => (
            <p key={p.pos} className="text-[11px] text-white/70">{t('mb.villHad', { pos: p.pos, cards: p.hole.map(c => c.rank + c.suit).join(' '), read: t(READ_KEY[villainRead(scn, p.hole, st.street)]) })}{p.folded ? ` · ${t('mb.folded')}` : ''}</p>
          ))}
        </div>
        {/* the optimal plan over the whole hand */}
        {plan && (
          <div className="rounded-xl border px-3 py-2 mb-3" style={{ borderColor: ACCENT + '66', background: ACCENT + '14' }}>
            <p className="text-[9px] uppercase tracking-[0.2em] font-black text-white/50">{t('mb.optimal', { mode: mode === 'pro' ? 'PRO EXPLOIT' : 'GTO' })}</p>
            <p className="text-[13px] font-black" style={{ color: ACCENT }}>{t(plan)}</p>
          </div>
        )}
        {/* street by street */}
        <div className="space-y-2">
          {st.steps.map((s, i) => {
            const cmp = cmpKey(s.choice, s.best)
            return (
              <div key={i} className="rounded-xl border border-white/10 bg-black/25 p-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                  <b className="uppercase tracking-wider text-white/70">{t(STREET_KEY[s.street])}</b>
                  <SeverityBadge d={dbf.steps[i]} />
                  <span className="text-white/35">SPR {fmt(s.spr)} · {t('mk.pot')} {fmt(s.pot)} BB · {s.opps >= 2 ? t('mk.multiway', { n: s.opps + 1 }) : t('mk.headsUp')}</span>
                  <span className="ml-auto text-white/40">{s.score}/100</span>
                </div>
                <p className="text-[11px] mt-1"><span className="text-white/45">{t('mk.yourChoice')}</span> <b className="text-white/85">{optLabel(s.choice, s.amts[s.choice] ?? 0)}</b>
                  {s.choice !== s.best && <> · <span className="text-white/45">{t('mk.bestChoice', { mode: mode === 'pro' ? 'PRO EXPLOIT' : 'GTO' })}</span> <b className="text-[#4ade80]">{optLabel(s.best, s.amts[s.best] ?? 0)}</b></>}</p>
                <p className="text-[11px] text-white/65 mt-1 leading-relaxed">{whyText(t, s.why)}</p>
                {cmp && <p className="text-[10.5px] text-violet-200/75 mt-1 leading-relaxed">📏 {t(cmp)}</p>}
              </div>
            )
          })}
        </div>
        <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-2.5">
          <p className="text-[9px] uppercase tracking-[0.2em] font-black text-white/45 mb-1.5">{t('mk.handLog')}</p>
          <HandLog st={st} accent={ACCENT} />
        </div>
        <button onClick={deal} className="w-full mt-3 flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.18em] text-[12px]"
          style={{ background: `linear-gradient(135deg,${ACCENT},#6d4ed6)`, color: '#0f0820' }}>
          {t('mb.next')} <ArrowRight size={14} />
        </button>
        <p className="text-center text-[9.5px] text-white/30 mt-1.5">{t('mk.nextHint')}</p>
      </motion.div>
    )
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full max-w-[1500px] mt-2">
      <div className="rounded-2xl border border-white/10 bg-black/40 px-3 py-2 mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest"><ChevronLeft size={13} /> {t('mk.quit')}</button>
        <span className="font-black" style={{ color: ACCENT }}>{t('mb.title')} · {scn.phase === 2 ? 'MTT' : 'CASH'} {depth} BB</span>
        <span className="ml-auto">{modeSwitch}</span>
        <span className="w-full sm:w-auto text-white/45 text-[10.5px]">{t('mb.sess', { n: sess.spots, rate, fe: fmt(sess.fe), streak: sess.streak })}</span>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-[62fr_38fr] gap-4 items-start">
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
          <p className="text-[11px] text-white/70 mb-1">{t('mb.recap', { count: scn.seats.filter(x => x.role === 'vill').length, pos: scn.heroPos, bb: fmt(scn.openBB), callers })}</p>
          {scn.multiway && <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">3-WAY</span>}
          <MiniTable scn={scn} st={st} />
        </div>
        {panel}
      </div>
    </motion.div>
  )
}
