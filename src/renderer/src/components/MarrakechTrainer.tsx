import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { ChevronLeft, Play, ArrowRight, Trophy } from 'lucide-react'
import { MiniTable, HandLog, SeverityBadge, DebriefSummary, whyText } from './PokerMiniTable'
import { debriefHand } from '../lib/handDebrief'
import { MobileTrainerShell } from './MobileTrainerShell'
import { useDevice } from '../lib/useDevice'
import { useIsPro } from '../lib/entitlements'
import { useUsage } from '../store/usageStore'
import { useUpgrade } from '../store/upgradeStore'
import { canUseMode } from '../lib/freemium'
import { currentUid, readUser } from '../lib/userStorage'
import { useFxStore } from '../store/fxStore'
import { classifyTurn, turnBoxImpact, type TurnWhy } from '../lib/turnProjection'
import {
  generateMarrakechScenario, startHand, handKey, heroOptions, optAmount, play, judge, handGrade, boardAt, sprOf, preCtx,
  type MScenario, type MState, type MOpt, type MMode, type MStreet, type MStep, type MyRanges, type PreCtx, type GridAct,
} from '../lib/marrakechSim'

// "MARRAKECH TURBO SIM" — a whole Turbo-MTT hand, preflop → river, with branches, heads-up or
// multiway: every choice is judged (GTO · 🔥 PRO EXPLOIT · 👤 MY RANGES) and each villain answers
// with his real cards according to his profile, so the hand goes on differently. Then a scored
// debrief with the preflop 13×13 chart that judged the spot.
const ACCENT = '#f97316'
const MY_RANGES_KEY = 'ranges'   // per account: the Hand Trainer "Customise My Ranges" editor
const OPT_KEY: Record<MOpt, string> = {
  fold: 'mk.o_fold', check: 'mk.o_check', call: 'mk.o_call', limp: 'mk.o_limp', open: 'mk.o_open', iso: 'mk.o_iso',
  threeBet: 'mk.o_threeBet', shove: 'mk.o_shove', bet33: 'mk.o_bet33', bet66: 'mk.o_bet66', bet80: 'mk.o_bet80', bet100: 'mk.o_bet100', raise: 'mk.o_raise',
}
const STREET_KEY: Record<MStreet, string> = { pre: 'crit.phasePreflop', flop: 'crit.phaseFlop', turn: 'crit.phaseTurn', river: 'crit.phaseRiver' }
const STEP_KEY: Record<MStreet, string> = { pre: 'mk.stPre', flop: 'mk.stFlop', turn: 'mk.stTurn', river: 'mk.stRiver' }
const ARCH_KEY: Record<number, string> = {
  1: 'mk.a1', 2: 'mk.a2', 3: 'mk.a3', 4: 'mk.a4', 5: 'mk.a5', 6: 'mk.a6', 7: 'mk.a7', 8: 'mk.a8', 9: 'mk.a9', 10: 'mk.a10',
  11: 'mk.a11', 12: 'mk.a12', 13: 'mk.a13', 14: 'mk.a14', 15: 'mk.a15', 16: 'mk.a16',
}
const PHASE_KEY: Record<1 | 2 | 3, string> = { 1: 'mk.ph1', 2: 'mk.ph2', 3: 'mk.ph3' }
const WHY_KEY: Record<TurnWhy, string> = {
  overcard: 'tp.whyOvercard', pairedTop: 'tp.whyPairedTop', pairedMid: 'tp.whyPairedMid', pairedLow: 'tp.whyPairedLow',
  draw: 'tp.whyDraw', improve: 'tp.whyImprove', completes: 'tp.whyCompletes', brick: 'tp.whyBrick',
}
const RESULT_KEY = { heroFold: 'mk.rHeroFold', villFold: 'mk.rVillFold', win: 'mk.rWin', lose: 'mk.rLose', split: 'mk.rSplit' } as const
const RAISE_LABEL: Record<PreCtx, string> = { rfi: 'mk.gOpen', iso: 'mk.gIso', vsopen: 'mk.g3bet', squeeze: 'mk.gSqueeze', vs3bet: 'mk.g4bet', vsallin: 'mk.g4bet' }
const GRID_COLOR: Record<GridAct, string> = { raise: '#dc2626', call: '#16a34a', fold: '#1f2937' }
const GRADE_COLOR: Record<string, string> = { S: '#f5c542', A: '#4ade80', B: '#38bdf8', C: '#fb923c', D: '#f87171' }
const MODE_LABEL: Record<MMode, string> = { gto: 'GTO', pro: '🔥 PRO EXPLOIT', mine: '👤 MY RANGES' }
const MODE_SHORT: Record<MMode, string> = { gto: 'GTO', pro: '🔥 PRO', mine: '👤 MINE' }
const MODE_COLOR: Record<MMode, string> = { gto: '#00d4ff', pro: '#f97316', mine: '#c9a227' }
const R = 'AKQJT98765432'
const gkey = (i: number, j: number) => i === j ? R[i] + R[j] : i < j ? R[i] + R[j] + 's' : R[j] + R[i] + 'o'
const verdictOf = (score: number) => score >= 90 ? '✅' : score >= 40 ? '⚠️' : '❌'
const fmt = (x: number) => `${Math.round(x * 10) / 10}`
function loadMyRanges(): MyRanges | null {
  return readUser<MyRanges>(currentUid(), MY_RANGES_KEY)
}

export default function MarrakechTrainer({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const coachMode = useFxStore(s => s.coachMode)
  const isPro = useIsPro()
  const [mode, setMode] = useState<MMode>(coachMode === 'exploit' && isPro ? 'pro' : 'gto')
  const [hist, setHist] = useState<MState[]>([])            // the state before each decision (PRO replay)
  const [myRanges, setMyRanges] = useState<MyRanges | null>(loadMyRanges)
  const [scn, setScn] = useState<MScenario | null>(null)
  const [st, setSt] = useState<MState | null>(null)
  const [sess, setSess] = useState({ hands: 0, sum: 0, streak: 0, net: 0 })
  const phone = useDevice().width < 768

  const deal = () => {
    if (!useUsage.getState().tryStartHand('marrakech')) return    // daily quota / premium trials
    const s = generateMarrakechScenario({ avoidArch: scn?.arch })
    setMyRanges(loadMyRanges())
    setScn(s); setSt(startHand(s)); setHist([])
  }
  const choose = (o: MOpt) => {
    if (!scn || !st || st.over) return
    const next = play(scn, st, o, mode, { myRanges })
    setHist(h => [...h, st])
    setSt(next)
    if (next.over) {
      if (phone) window.scrollTo({ top: 0 })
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

  const switchOf = (compact: boolean) => (
    <div className="flex rounded-lg overflow-hidden border border-white/10 text-[10px] font-black">
      {(['gto', 'pro', 'mine'] as MMode[]).map(m => (
        <button key={m} onClick={() => pickMode(m)} className={`${compact ? 'px-1.5 py-1' : 'px-2 py-1.5'} transition-colors whitespace-nowrap`}
          style={mode === m ? { background: MODE_COLOR[m], color: '#0b0716' } : { color: 'rgba(255,255,255,0.55)' }}>
          {compact ? MODE_SHORT[m] : MODE_LABEL[m]}
        </button>
      ))}
    </div>
  )
  const modeSwitch = switchOf(false)
  // 🔥 PRO EXPLOIT is PRO: a free player sees what it would play on THIS spot, then the upgrade
  function pickMode(m: MMode) {
    if (canUseMode(isPro, m)) { setMode(m); return }
    const v = scn && st && !st.over ? judge(scn, st, 'pro') : null
    useUpgrade.getState().open({ reason: 'proMode', detail: v && scn && st ? (
      <p className="text-[12px] text-white/85 leading-relaxed"><b className="text-orange-200">{t(OPT_KEY[v.best], { bb: fmt(optAmount(scn, st, v.best)) })}</b> — {whyText(t, v.why)}</p>
    ) : undefined })
  }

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

  const table = <MiniTable scn={scn} st={st} />
  const log = <HandLog st={st} accent={ACCENT} />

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
    // the turn box reads the card IN CONTEXT of the coach's advice (never "aggression" next to a check)
    const turnInfo = st.street === 'turn' ? { ...classifyTurn(scn.hole, board.slice(0, 3), board[3]), impact: turnBoxImpact(scn.hole, board.slice(0, 3), board[3], judge(scn, st, mode, { myRanges }).best) } : null
    const toCall = Math.max(0, Math.max(...st.ps.map(p => p.bet)) - heroP.bet)
    const opps = st.ps.filter(p => !p.folded && !p.hero).length
    // phone: the whole hand on one screen, zero scroll (the debrief goes back to the scrolling page)
    if (phone) {
      return (
        <MobileTrainerShell
          status={<>
            <button onClick={onBack} className="flex items-center text-[10px] uppercase tracking-wider text-white/50 active:scale-95"><ChevronLeft size={15} /><span className="max-[380px]:hidden">{t('mk.quit')}</span></button>
            <span className="font-black truncate min-w-0" style={{ color: ACCENT }}>{t('mk.lvl', { n: scn.level })} · {fmt(heroP.stack + heroP.bet)} BB</span>
            <span className="ml-auto shrink-0">{switchOf(true)}</span>
            <span className="shrink-0 text-[10px] text-white/50">{sess.hands} · {avg} · 🔥{sess.streak}</span>
          </>}
          pill={[opps >= 2 ? `${opps + 1}-Way` : 'Heads-up', `${t('mk.pot')} ${fmt(st.pot)} BB`, st.street !== 'pre' ? `SPR ${fmt(spr)}` : ''].filter(Boolean).join(' · ')}
          table={<MiniTable scn={scn} st={st} compact />}
          info={turnInfo && (
            <p className="text-[10px] leading-snug text-white/70 mb-1.5 line-clamp-3 border-l-2 pl-2"
              style={{ borderColor: turnInfo.impact === 'aggro' ? '#22c55e' : turnInfo.impact === 'stop' ? '#ef4444' : turnInfo.impact === 'blocked' ? '#f59e0b' : '#eab308' }}>
              <b className="text-white/85">{t('mk.turnImpact', { card: board[3].rank + board[3].suit })}</b> {turnInfo.impact === 'blocked' ? t('mk.impactBlocked') : t(WHY_KEY[turnInfo.why])}
            </p>
          )}
          prompt={[t(STREET_KEY[st.street]).toUpperCase(), st.street !== 'pre' ? `SPR ${fmt(spr)}` : '', `${t('mk.pot')} ${fmt(st.pot)} BB`].filter(Boolean).join(' · ') + ` — ${toCall > 0 ? t('mob.toCall', { bb: fmt(toCall) }) : t('mob.yourAction')}`}
          options={opts.map(o => ({ o, label: optLabel(o, optAmount(scn, st, o), ctxNow) }))}
          onChoose={choose}
          log={log}
        />
      )
    }
    panel = (
      <div className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <p className="text-[10px] uppercase tracking-widest font-bold mb-1" style={{ color: ACCENT }}>{t(STEP_KEY[st.street])}</p>
        <p className="text-[12.5px] text-white/85 font-semibold mb-1">
          {toCall > 0 ? t('mk.qFacing', { bb: fmt(toCall), pot: fmt(st.pot) }) : t('mk.qFree', { pot: fmt(st.pot) })}
        </p>
        <p className="text-[10.5px] text-white/45 mb-3">{opps >= 2 ? t('mk.multiway', { n: opps + 1 }) : t('mk.headsUp')}{st.street !== 'pre' ? ` · SPR ${fmt(spr)}` : ''}</p>
        {turnInfo && (
          <div className="rounded-lg border px-3 py-2 mb-3 text-[11px] leading-relaxed"
            style={{ borderColor: turnInfo.impact === 'aggro' ? '#22c55e55' : turnInfo.impact === 'stop' ? '#ef444455' : turnInfo.impact === 'blocked' ? '#f59e0b88' : '#eab30855', background: 'rgba(0,0,0,0.25)' }}>
            <b className="text-white/80">{t('mk.turnImpact', { card: board[3].rank + board[3].suit })}</b> <span className="text-white/65">{t(WHY_KEY[turnInfo.why])}</span>{turnInfo.impact === 'blocked' && <span className="block mt-1 text-amber-300/90 font-semibold">🟡 {t('mk.impactBlocked')}</span>}
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {opts.map(o => (
            <button key={o} onClick={() => choose(o)}
              className={`py-2.5 px-2 rounded-xl text-[11.5px] font-black uppercase tracking-wide border transition-all hover:scale-[1.02] active:scale-95 ${o === 'fold' ? 'border-red-500/30 text-red-300 bg-red-500/10' : o === 'check' || o === 'call' || o === 'limp' ? 'border-white/15 text-white/85 bg-white/5' : 'border-orange-400/40 text-orange-200 bg-orange-500/10'}`}>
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
    const dbf = debriefHand(st.steps)
    panel = (
      <motion.div initial={{ opacity: 0, x: 48 }} animate={{ opacity: 1, x: 0 }} transition={{ type: 'spring', damping: 26, stiffness: 220 }} className="order-first lg:order-none rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
        <div className="flex items-center gap-4 mb-3">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center text-3xl font-black border-2"
            style={{ color: GRADE_COLOR[g.grade], borderColor: GRADE_COLOR[g.grade], background: GRADE_COLOR[g.grade] + '18' }}>{g.grade}</div>
          <div className="flex-1">
            <p className="text-[10px] uppercase tracking-widest text-white/40">{t('mk.score')}</p>
            <p className="text-2xl font-black text-white">{g.score}<span className="text-white/40 text-base">/100</span></p>
            <p className="text-[11px] text-white/60">{t(resKey)} · <b style={{ color: o.net >= 0 ? '#4ade80' : '#f87171' }}>{o.net >= 0 ? '+' : ''}{fmt(o.net)} BB</b> <span className="text-white/35">({o.net >= 0 ? '+' : ''}{Math.round(o.net * scn.bb).toLocaleString()})</span></p>
          </div>
        </div>
        <DebriefSummary steps={st.steps} modeLabel={MODE_LABEL[mode]} label={(s, x) => optLabel(x, s.amts[x] ?? 0, s.ctx)} />
        {/* free player who missed a spot: what 🔥 PRO EXPLOIT would have played, decision by decision */}
        {!isPro && st.steps.some(s => s.score < 100) && (
          <button onClick={() => useUpgrade.getState().open({ reason: 'proMode', detail: (
            <div className="space-y-1.5">
              {st.steps.map((s, i) => { const h = hist[i]; if (!h) return null; const v = judge(scn, h, 'pro'); return (
                <p key={i} className="text-[11.5px] leading-relaxed text-white/80"><b className="text-white/60 uppercase">{t(STREET_KEY[s.street])}</b> → <b className="text-orange-200">{optLabel(v.best, optAmount(scn, h, v.best), s.ctx)}</b> — {whyText(t, v.why)}</p>
              ) })}
            </div>
          ) })} className="w-full mb-3 rounded-xl border border-orange-400/40 bg-orange-500/10 hover:bg-orange-500/15 px-3 py-2 text-[11.5px] font-black text-orange-200 transition-colors">
            🔥 {t('upg.seePro')}
          </button>
        )}
        {/* street by street */}
        <div className="space-y-2">
          {st.steps.map((s, i) => (
            <div key={i} className="rounded-xl border border-white/10 bg-black/25 p-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                <b className="uppercase tracking-wider text-white/70">{t(STREET_KEY[s.street])}</b>
                <SeverityBadge d={dbf.steps[i]} />
                <span className="text-white/35">{s.street !== 'pre' ? `SPR ${fmt(s.spr)} · ` : ''}{t('mk.pot')} {fmt(s.pot)} BB · {s.opps >= 2 ? t('mk.multiway', { n: s.opps + 1 }) : t('mk.headsUp')}</span>
                <span className="ml-auto text-white/40">{s.score}/100</span>
              </div>
              <p className="text-[11px] mt-1"><span className="text-white/45">{t('mk.yourChoice')}</span> <b className="text-white/85">{optLabel(s.choice, s.amts[s.choice] ?? 0, s.ctx)}</b>
                {s.choice !== s.best && <> · <span className="text-white/45">{t('mk.bestChoice', { mode: MODE_LABEL[s.street === 'pre' ? s.mode : s.mode === 'mine' ? 'gto' : s.mode] })}</span> <b className="text-[#4ade80]">{optLabel(s.best, s.amts[s.best] ?? 0, s.ctx)}</b></>}</p>
              <p className="text-[11px] text-white/65 mt-1 leading-relaxed">{whyText(t, s.why)}</p>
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
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full max-w-[1500px] mt-2">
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

      <div className="grid grid-cols-1 lg:grid-cols-[62fr_38fr] gap-4 items-start">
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
