import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import { ArrowRight, RotateCcw, Sparkles } from 'lucide-react'
import { PlayingCard, FaceDown } from './tableVisuals'
import { TAG_KEY, TAG_COLOR } from './PokerMiniTable'
import { actionTone } from './MobileTrainerShell'
import { boardAt, optAmount, opponentsOf, playWith, type MScenario, type MState, type MOpt } from '../lib/marrakechSim'
import { generateBalancedSpot, startBarrel, barrelOptions, judgeBarrel, villainRead, signatureSpot } from '../lib/barrelMastery'
import { evLossOf } from '../lib/handDebrief'

// The landing page's live demo (no account): a REAL Barrel Mastery flop decision judged by the
// 🔥 PRO EXPLOIT coach — the same engine as the app. First the signature spot (A♦ J♣ missed,
// 3-way with a STATION in the pot), then 3 free hands, then the sign-up.
const FREE_HANDS = 3
const LS_USED = 'yourpoker_demo_used'
const MB_READ: Record<string, string> = { monster: 'mb.vMonster', strong: 'mb.vStrong', medium: 'mb.vMedium', draw: 'mb.vDraw', weak: 'mb.vWeak', air: 'mb.vAir' }
const fmt = (x: number) => `${Math.round(x * 10) / 10}`
const readUsed = () => { try { return Number(localStorage.getItem(LS_USED) ?? 0) } catch { return 0 } }

export default function LandingDemo({ onSignup }: { onSignup: () => void }) {
  const { t } = useTranslation()
  const [scn, setScn] = useState<MScenario>(signatureSpot)
  const [st, setSt] = useState<MState>(() => startBarrel(signatureSpot()))
  const [done, setDone] = useState<MState | null>(null)
  const [hand, setHand] = useState(0)              // 0 = the signature spot, 1..3 = the free hands
  const [used, setUsed] = useState(readUsed)

  const signature = hand === 0
  const opts: MOpt[] = signature ? ['check', 'bet33', 'shove'] : barrelOptions(scn, st)
  const choose = (o: MOpt) => {
    if (done) return
    setDone(playWith(scn, st, o, judgeBarrel(scn, st, 'pro'), 'pro', opts))
    if (!signature) { const n = used + 1; setUsed(n); try { localStorage.setItem(LS_USED, String(n)) } catch { /* private mode */ } }
  }
  const next = () => {
    if (used >= FREE_HANDS) { onSignup(); return }
    const { scn: s } = generateBalancedSpot({ mode: 'pro' })
    setScn(s); setSt(startBarrel(s)); setDone(null); setHand(h => h + 1)
  }

  const board = boardAt(scn, 'flop')
  const opps = opponentsOf(st)
  const step = done?.steps[0]
  const ok = step && step.score >= 100
  const label = (o: MOpt) => o === 'shove' ? t('demo.allin', { bb: fmt(optAmount(scn, st, o)) }) : t(`mk.o_${o}`, { bb: fmt(optAmount(scn, st, o)) })
  const left = Math.max(0, FREE_HANDS - used)

  return (
    <div className="rounded-3xl border border-orange-400/30 bg-[#0b0f1c]/90 backdrop-blur-md p-4 shadow-[0_20px_60px_rgba(0,0,0,0.5)] text-left">
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-orange-300">🔥 PRO EXPLOIT · Barrel Mastery</span>
        <span className="text-[10px] font-bold text-white/45">{signature ? t('demo.liveSpot') : t('demo.freeLeft', { n: left })}</span>
      </div>
      {/* the mini table */}
      <div className="relative rounded-[999px] border-[5px] border-[#5b3a1a] px-4 pt-3 pb-4" style={{ background: 'radial-gradient(ellipse at center, #1f6b45 0%, #0f3f28 80%)' }}>
        <div className="flex justify-center gap-3 mb-2">
          {opps.map(p => (
            <div key={p.pos} className="flex items-center gap-1.5 rounded-lg bg-black/70 border border-white/25 px-2 py-0.5">
              {done ? <span className="flex -space-x-2">{p.hole.map((c, i) => <PlayingCard key={i} rank={c.rank} suit={c.suit} w={18} h={25} />)}</span> : <span className="flex -space-x-2"><FaceDown w={14} h={20} /><FaceDown w={14} h={20} /></span>}
              <span className="text-[10px] font-black text-white">{p.pos}</span>
              <span className="text-[9px] font-bold" style={{ color: TAG_COLOR[p.tag] }}>{t(TAG_KEY[p.tag])}</span>
            </div>
          ))}
        </div>
        <div className="flex justify-center gap-1">
          {board.map((c, i) => (
            <motion.div key={scn.id + i} initial={{ opacity: 0, y: -10, scale: 0.8 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ delay: i * 0.08 }}>
              <PlayingCard rank={c.rank} suit={c.suit} w={40} h={56} />
            </motion.div>
          ))}
        </div>
        <p className="text-center text-[11px] font-black text-[#f5c542] mt-1.5">{t('mk.pot')} {fmt(st.pot)} BB</p>
        <div className="flex justify-center items-end gap-2 mt-1">
          <div className="flex -space-x-2.5">{scn.hole.map((c, i) => (
            <div key={i} className="drop-shadow-[0_6px_8px_rgba(0,0,0,0.6)]" style={{ transform: `rotate(${i ? 4 : -4}deg)` }}><PlayingCard rank={c.rank} suit={c.suit} w={46} h={64} /></div>
          ))}</div>
          <span className="mb-1 rounded-lg border border-orange-400/80 bg-orange-500/25 px-2 py-0.5 text-[10px] font-black text-white">{t('mk.you')} · {scn.heroPos}</span>
        </div>
      </div>
      <p className="text-[12px] font-bold text-white/85 mt-3 mb-2">{t(signature ? 'demo.qSignature' : 'demo.qFlop', { n: opps.length + 1 })}</p>
      <div className={`grid gap-1.5 ${opts.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {opts.map(o => (
          <button key={o} onClick={() => choose(o)} disabled={!!done}
            className={`h-11 px-1 rounded-xl border text-[11px] font-black uppercase leading-tight transition-all active:scale-95 disabled:opacity-60 ${actionTone(o)} ${done?.steps[0].choice === o ? 'ring-2 ring-white/70' : ''}`}>
            {label(o)}
          </button>
        ))}
      </div>
      <AnimatePresence>
        {step && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mt-3 rounded-2xl border p-3"
            style={{ borderColor: ok ? '#22c55e66' : '#ef444466', background: ok ? 'rgba(34,197,94,0.08)' : 'rgba(239,68,68,0.08)' }}>
            <div className="flex items-center justify-between gap-2">
              <b className="text-[13px]" style={{ color: ok ? '#4ade80' : '#f87171' }}>{ok ? t('demo.right') : t('demo.wrong')}</b>
              <span className="text-[11px] font-black text-white/70">{step.score}/100{evLossOf(step) > 0 && <span className="text-red-300"> · −{fmt(evLossOf(step))} BB</span>}</span>
            </div>
            <p className="text-[11px] text-white/60 mt-0.5">{t('demo.proSays')} <b className="text-[#4ade80]">{label(step.best)}</b></p>
            <p className="text-[11.5px] text-white/80 mt-1.5 leading-relaxed">{t(step.why.key, step.why.p)}</p>
            <p className="text-[10.5px] text-white/50 mt-1.5">{opps.map(p => t('mb.villHad', { pos: p.pos, cards: p.hole.map(c => c.rank + c.suit).join(' '), read: t(MB_READ[villainRead(scn, p.hole, 'flop')]) })).join(' · ')}</p>
            <button onClick={next} className="w-full mt-3 flex items-center justify-center gap-2 py-3 rounded-xl text-[12px] font-black uppercase tracking-wide transition-all hover:brightness-110 active:scale-95"
              style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)', color: '#0a0a0a' }}>
              {used >= FREE_HANDS ? <><Sparkles size={15} /> {t('demo.signup')}</> : <>{signature ? t('demo.continue', { n: left }) : t('demo.nextHand', { n: left })} <ArrowRight size={15} /></>}
            </button>
            {!signature && used < FREE_HANDS && <button onClick={onSignup} className="w-full mt-1.5 text-[10.5px] text-white/45 hover:text-white/70 flex items-center justify-center gap-1"><RotateCcw size={11} /> {t('demo.saveProgress')}</button>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
