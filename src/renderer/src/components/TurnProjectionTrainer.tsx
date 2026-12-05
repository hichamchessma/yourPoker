import { useState } from 'react'
import { useUsage } from '../store/usageStore'
import { useTranslation } from 'react-i18next'
import { motion } from 'framer-motion'
import { ChevronLeft, Play, ArrowRight } from 'lucide-react'
import { PlayingCard } from './tableVisuals'
import DecisionMap from './DecisionMap'
import type { Card } from '../lib/postflopAdvisor'
import { generateTurnSpot, deckCategories, classifyTurn, sprBucket, turnImpact, type TPSpot, type SpotKind, type SprBucket, type TPAction, type TurnCat, type TurnWhy } from '../lib/turnProjection'

// "TURN PROJECTION & SPR" — plan the hand beyond the flop: read the SPR and the street plan,
// spot the turn cards that keep the aggression going and the ones that must stop the
// bluff, then play the real turn given the SPR left and the villain's profile.
const ACCENT = '#a78bfa'
const SPR_KEY: Record<SprBucket, string> = { short: 'tp.sprShort', mid: 'tp.sprMid', deep: 'tp.sprDeep' }
const ACT_KEY: Record<TPAction, string> = { barrel: 'tp.actBarrel', shove: 'tp.actShove', control: 'tp.actControl', checkfold: 'tp.actCheckFold' }
const WHY_KEY: Record<TurnWhy, string> = { overcard: 'tp.whyOvercard', pairedTop: 'tp.whyPairedTop', pairedMid: 'tp.whyPairedMid', pairedLow: 'tp.whyPairedLow', draw: 'tp.whyDraw', improve: 'tp.whyImprove', completes: 'tp.whyCompletes', brick: 'tp.whyBrick' }
const CAT_COLOR: Record<TurnCat, string> = { aggro: '#22c55e', neutral: '#eab308', stop: '#ef4444' }
const CAT_KEY: Record<TurnCat, string> = { aggro: 'tp.catAggro', neutral: 'tp.catNeutral', stop: 'tp.catStop' }
const IMPACT_KEY = { aggro: 'tp.catAggro', blocked: 'tp.impactBlocked', semi: 'tp.impactSemi', neutral: 'tp.catNeutral', stop: 'tp.catStop' } as const
const STORY_KEY: Record<SpotKind, string> = { srp: 'tp.story_srp', iso: 'tp.story_iso', '3bp': 'tp.story_3bp', '4bp': 'tp.story_4bp', xr: 'tp.story_xr' }
const TAG_KEY = { nit: 'exploit.tag_nit', reg: 'exploit.tag_reg', station: 'exploit.tag_station' } as const
const STEP_KEY: Record<number, string> = { 1: 'tp.stepTitle1', 2: 'tp.stepTitle2', 3: 'tp.stepTitle3', 4: 'tp.stepTitle4' }
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit

export default function TurnProjectionTrainer({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation()
  const [format, setFormat] = useState<'cash' | 'mtt'>('cash')
  const [spot, setSpot] = useState<TPSpot | null>(null)
  const [step, setStep] = useState(1)
  const [ans, setAns] = useState<Record<number, string>>({})
  const [score, setScore] = useState({ ok: 0, total: 0, spots: 0 })
  const [recent, setRecent] = useState<TPSpot[]>([])   // feeds the SPR / structure rotation

  const start = () => {
    if (!useUsage.getState().tryStartHand('turnproj')) return      // daily free quota
    const sp = generateTurnSpot(format, Math.random, recent)
    setRecent(r => [...r.slice(-4), sp]); setSpot(sp); setStep(1); setAns({})
  }
  if (!spot) {
    return (
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md mt-4 rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-md p-6">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest mb-3"><ChevronLeft size={13} /> {t('tp.quit')}</button>
        <h2 className="font-black uppercase tracking-widest text-sm mb-1" style={{ color: ACCENT }}>{t('tp.title')}</h2>
        <p className="text-[11px] text-white/50 mb-5 leading-relaxed">{t('tp.intro')}</p>
        <div className="flex gap-1.5 mb-6">
          {(['cash', 'mtt'] as const).map(f => (
            <button key={f} onClick={() => setFormat(f)} className="flex-1 py-2.5 rounded-lg text-[11px] font-bold border transition-all"
              style={format === f ? { background: ACCENT, color: '#140c2e', borderColor: ACCENT } : { background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)', borderColor: 'rgba(255,255,255,0.1)' }}>
              {f === 'cash' ? t('tp.cash') : t('tp.mtt')}
            </button>
          ))}
        </div>
        <button onClick={start} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl font-black uppercase tracking-[0.2em] text-sm"
          style={{ background: `linear-gradient(135deg,${ACCENT},#6d4ed6)`, color: '#0f0820' }}><Play size={16} /> {t('tp.start')}</button>
      </motion.div>
    )
  }

  const s = spot
  const bucket = sprBucket(s.spr)
  const q2Answer = s.q2.findIndex(c => classifyTurn(s.hole, s.flop, c).cat === 'aggro')
  const q3Answer = s.q3.findIndex(c => classifyTurn(s.hole, s.flop, c).cat === 'stop')
  const correct: Record<number, string> = { 1: bucket, 2: String(q2Answer), 3: String(q3Answer), 4: s.answer }
  const answered = ans[step] !== undefined
  const pickAns = (v: string) => {
    if (answered) return
    setAns(a => ({ ...a, [step]: v }))
    setScore(sc => ({ ...sc, ok: sc.ok + (v === correct[step] ? 1 : 0), total: sc.total + 1 }))
  }
  const nextStep = () => { if (step < 4) setStep(step + 1); else { setScore(sc => ({ ...sc, spots: sc.spots + 1 })); start() } }
  const showTurn = step === 4
  const afterCbet = step >= 2          // from step 2 on, the flop bet has been called
  const pot = afterCbet ? s.potTurnBB : s.planPotBB
  const stack = afterCbet ? s.stackTurnBB : s.planStackBB
  const fmt = (x: number) => `${Math.round(x * 10) / 10}`
  const tagTxt = t(TAG_KEY[s.tag])
  const ok = answered && ans[step] === correct[step]

  const cardBtn = (c: Card, i: number) => {
    const isAns = String(i) === correct[step], isPicked = ans[step] === String(i)
    const ring = answered ? (isAns ? '#22c55e' : isPicked ? '#ef4444' : 'transparent') : 'transparent'
    return (
      <button key={i} disabled={answered} onClick={() => pickAns(String(i))}
        className="rounded-lg p-1 border-2 transition-all enabled:hover:scale-105" style={{ borderColor: ring, background: 'rgba(255,255,255,0.03)' }}>
        <PlayingCard rank={c.rank} suit={c.suit} w={58} h={82} />
      </button>
    )
  }

  // Question text + options per step
  let body: JSX.Element
  if (step === 1) {
    body = (
      <>
        <p className="text-[13px] text-white/85 font-semibold mb-3">{t('tp.q1')}</p>
        <div className="grid gap-2">
          {(['short', 'mid', 'deep'] as SprBucket[]).map(b => {
            const isAns = b === correct[1], isPicked = ans[1] === b
            return (
              <button key={b} disabled={answered} onClick={() => pickAns(b)}
                className="text-left px-4 py-2.5 rounded-xl text-[12.5px] font-bold border transition-all enabled:hover:border-white/25"
                style={answered && isAns ? { borderColor: '#16a34a', background: 'rgba(22,163,74,0.2)', color: '#86efac' }
                  : answered && isPicked ? { borderColor: '#dc2626', background: 'rgba(220,38,38,0.18)', color: '#fca5a5' }
                  : { borderColor: 'rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.8)' }}>
                {t(SPR_KEY[b])}
              </button>
            )
          })}
        </div>
        {answered && <p className="mt-3 text-[12px] text-white/80 leading-relaxed">{t('tp.a1', { stack: fmt(s.planStackBB), pot: fmt(s.planPotBB), spr: fmt(s.spr), plan: t(SPR_KEY[bucket]) })}</p>}
      </>
    )
  } else if (step === 2 || step === 3) {
    const cards = step === 2 ? s.q2 : s.q3
    const right = cards[Number(correct[step])]
    const why = classifyTurn(s.hole, s.flop, right).why
    body = (
      <>
        <p className="text-[13px] text-white/85 font-semibold mb-3">{t(step === 2 ? 'tp.q2' : 'tp.q3', { cbet: fmt(s.cbetBB) })}</p>
        <div className="flex gap-3 justify-center">{cards.map(cardBtn)}</div>
        {answered && <p className="mt-3 text-[12px] text-white/80 leading-relaxed"><b style={{ color: step === 2 ? '#4ade80' : '#f87171' }}>{right.rank}{right.suit}</b> — {t(WHY_KEY[why])}</p>}
      </>
    )
  } else {
    const sizeTxt = s.answer === 'barrel' ? t('tp.sizeBarrel', { bb: fmt(s.potTurnBB * 0.7) })
      : s.answer === 'shove' ? t('tp.sizeShove', { bb: fmt(s.stackTurnBB) }) : t('tp.sizeCheck')
    const deck = deckCategories(s.hole, s.flop)
    const impact = turnImpact(s)
    const outsTxt = s.outs > 0 ? ' ' + t('tp.outsNote', { outs: s.outs, eq: Math.round(s.outs / 46 * 100) }) : ''
    body = (
      <>
        <p className="text-[13px] text-white/85 font-semibold mb-3">{t('tp.q4', { card: s.turn.rank + s.turn.suit, spr: fmt(s.sprTurn), tag: tagTxt })}</p>
        <div className="grid grid-cols-2 gap-2">
          {(['barrel', 'shove', 'control', 'checkfold'] as TPAction[]).map(a => {
            const isAns = a === correct[4], isPicked = ans[4] === a
            return (
              <button key={a} disabled={answered} onClick={() => pickAns(a)}
                className="py-3 rounded-xl text-[12px] font-black uppercase tracking-widest border transition-all enabled:hover:scale-[1.02]"
                style={answered && isAns ? { borderColor: '#16a34a', background: 'rgba(22,163,74,0.22)', color: '#86efac' }
                  : answered && isPicked ? { borderColor: '#dc2626', background: 'rgba(220,38,38,0.2)', color: '#fca5a5' }
                  : { borderColor: 'rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.85)' }}>
                {t(ACT_KEY[a])}
              </button>
            )
          })}
        </div>
        {answered && (
          <>
            <p className="mt-3 text-[12px] text-white/80 leading-relaxed">{t('tp.a4', { card: s.turn.rank + s.turn.suit, why: t(WHY_KEY[s.turnWhy]), tag: tagTxt, act: t(ACT_KEY[s.answer]) })}{outsTxt}</p>
            <DecisionMap accent={ACCENT} nodes={[
              { title: t('tp.mapSpr'), value: t('tp.mapSprV', { spr: fmt(s.spr), stack: fmt(s.stackBB) }), tone: 'neutral' },
              { title: t('tp.mapPlan'), value: t(SPR_KEY[bucket]), tone: 'gold' },
              { title: t('tp.mapTurn'), value: `${s.turn.rank}${s.turn.suit} · ${t(IMPACT_KEY[impact], { tag: tagTxt, outs: s.outs })}`, tone: impact === 'aggro' || impact === 'semi' ? 'good' : impact === 'neutral' ? 'warn' : 'bad' },
              { title: t('tp.mapSize'), value: `${t(ACT_KEY[s.answer])} — ${sizeTxt}`, tone: s.answer === 'checkfold' ? 'bad' : s.answer === 'control' ? 'warn' : 'good' },
            ]} />
            {/* Every live turn card for this spot: 🟢 aggression · 🟡 brick · 🔴 stop */}
            <div className="mt-3 rounded-xl border border-white/10 bg-black/30 p-3">
              <p className="text-[9px] uppercase tracking-[0.2em] font-black text-white/50 mb-2">{t('tp.deckTitle')}</p>
              {/* one row per suit, A → 2; cards already out stay as empty slots */}
              <div className="grid gap-[3px]" style={{ gridTemplateColumns: 'repeat(13, minmax(0, 1fr))' }}>
                {['♠', '♥', '♦', '♣'].flatMap(su => 'AKQJT98765432'.split('').map(r => {
                  const e = deck.find(d => d.card.rank === r && d.card.suit === su)
                  if (!e) return <span key={r + su} className="rounded py-0.5 border border-white/5" />
                  return (
                    <span key={r + su} title={t(CAT_KEY[e.cat])}
                      className={`text-center rounded text-[9px] font-black py-0.5 ${same(e.card, s.turn) ? 'ring-2 ring-white' : ''}`}
                      style={{ background: CAT_COLOR[e.cat] + '33', color: CAT_COLOR[e.cat], border: `1px solid ${CAT_COLOR[e.cat]}66` }}>
                      {r}{su}
                    </span>
                  )
                }))}
              </div>
              <div className="flex flex-wrap gap-3 mt-2 text-[10px]">
                {(['aggro', 'neutral', 'stop'] as TurnCat[]).map(c => (
                  <span key={c} className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: CAT_COLOR[c] }} /><span className="text-white/60">{t(CAT_KEY[c])} ({deck.filter(d => d.cat === c).length})</span></span>
                ))}
              </div>
            </div>
          </>
        )}
      </>
    )
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="w-full max-w-4xl mt-3">
      <div className="flex items-center justify-between mb-3">
        <button onClick={onBack} className="flex items-center gap-1 text-[10px] text-white/40 hover:text-white/70 uppercase tracking-widest"><ChevronLeft size={13} /> {t('tp.quit')}</button>
        <div className="flex items-center gap-3">
          <span className="text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wide" style={{ background: ACCENT + '22', color: ACCENT }}>{s.format === 'cash' ? t('tp.cash') : t('tp.mtt')}</span>
          <span className="text-[11px] text-white/45 font-bold uppercase tracking-widest">{t('tp.step', { n: step })}</span>
          <span className="text-[11px] font-bold"><span style={{ color: ACCENT }}>{score.ok}</span><span className="text-white/30">/{score.total}</span></span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(260px,330px)_1fr] gap-4 items-start">
        {/* the spot */}
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-[10px] uppercase tracking-widest text-white/45 mb-2">{t(STORY_KEY[s.kind], { r1: fmt(s.raiseBB[0]), r2: fmt(s.raiseBB[1] ?? 0), r3: fmt(s.raiseBB[2] ?? 0), cbet: fmt(s.cbetBB), bet: fmt(s.cbetBB / 3.4) })}</p>
          <div className="flex gap-1.5 justify-center mb-3">
            {s.flop.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={48} h={68} />)}
            {showTurn
              ? <motion.div initial={{ rotateY: 90, opacity: 0 }} animate={{ rotateY: 0, opacity: 1 }}><PlayingCard rank={s.turn.rank} suit={s.turn.suit} w={48} h={68} /></motion.div>
              : <div className="w-[48px] h-[68px] rounded-md border border-dashed border-white/20 flex items-center justify-center text-white/25 text-[10px]">?</div>}
          </div>
          <div className="flex items-center justify-center gap-2 mb-3">
            <span className="text-[10px] uppercase tracking-widest text-white/40">{t('tp.you')} · {s.heroPos}</span>
            {s.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={42} h={60} />)}
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div className="rounded-lg bg-black/30 px-2 py-1.5"><span className="text-white/40">{t('tp.pot')}</span> <b className="text-[#f5c542] font-mono">{fmt(pot)} BB</b></div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5"><span className="text-white/40">{t('tp.stack')}</span> <b className="text-white font-mono">{fmt(stack)} BB</b></div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5"><span className="text-white/40">SPR</span> <b className="text-white font-mono">{step === 1 && !answered ? '?' : fmt(afterCbet ? s.sprTurn : s.spr)}</b></div>
            <div className="rounded-lg bg-black/30 px-2 py-1.5"><span className="text-white/40">{s.villainPos}</span> <b className="text-white">{tagTxt}</b></div>
          </div>
        </div>

        {/* the question */}
        <div className="rounded-2xl border border-white/10 bg-white/[0.05] backdrop-blur-md p-4">
          <p className="text-[10px] uppercase tracking-widest font-bold mb-2" style={{ color: ACCENT }}>{t(STEP_KEY[step])}</p>
          {body}
          {answered && (
            <button onClick={nextStep} className="w-full mt-3 flex items-center justify-center gap-2 py-2.5 rounded-xl font-black uppercase tracking-[0.18em] text-[12px]"
              style={{ background: ok ? 'linear-gradient(135deg,#22c55e,#15803d)' : `linear-gradient(135deg,${ACCENT},#6d4ed6)`, color: '#0b0716' }}>
              {step < 4 ? t('tp.next') : t('tp.nextSpot')} <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </motion.div>
  )
}
