import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import { ScrollText, X } from 'lucide-react'
import type { MOpt } from '../lib/marrakechSim'

// The phone layout (< 768 px) of the Barrel Mastery / Marrakech trainers WHILE a hand is played:
// the whole game fits one 100dvh screen, zero scroll — a one-line status bar, a pill (players ·
// pot · SPR) + a 📜 log drawer, the table filling the middle, and an action dock anchored at the
// bottom (one prompt line + compact buttons). The debrief goes back to the normal scrolling page.

/** Thin glowing border by action type: passive slate · 33 % cyan · 66 % violet · 100 % / all-in fire. */
export function actionTone(o: MOpt): string {
  if (o === 'bet33') return 'border-cyan-400/50 text-cyan-100 bg-cyan-500/10 shadow-[0_0_10px_rgba(34,211,238,0.15)]'
  if (o === 'bet66' || o === 'bet80' || o === 'open' || o === 'iso') return 'border-violet-400/50 text-violet-100 bg-violet-500/10 shadow-[0_0_10px_rgba(167,139,250,0.15)]'
  if (o === 'bet100' || o === 'shove' || o === 'raise' || o === 'threeBet') return 'border-orange-500/60 text-orange-100 bg-gradient-to-br from-orange-500/15 to-red-600/15 shadow-[0_0_12px_rgba(249,115,22,0.2)]'
  return 'border-slate-700 hover:border-slate-500 text-slate-100 bg-slate-800/60'
}

export interface ShellOption { o: MOpt; label: string }

export function MobileTrainerShell({ status, pill, table, info, prompt, options, onChoose, log }: {
  status: ReactNode; pill: string; table: ReactNode; info?: ReactNode; prompt: string
  options: ShellOption[]; onChoose: (o: MOpt) => void; log: ReactNode
}) {
  const { t } = useTranslation()
  const [logOpen, setLogOpen] = useState(false)
  // the page behind never scrolls while the hand is on
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-[#070512] text-white overflow-hidden" style={{ height: '100dvh' }}>
      <div className="shrink-0 flex items-center gap-2 px-3 h-10 border-b border-white/10 bg-black/50 text-[11px] whitespace-nowrap">{status}</div>
      <div className="shrink-0 flex items-center justify-between px-3 pt-1.5">
        <span className="text-[10.5px] font-bold text-white/75 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-0.5">{pill}</span>
        <button onClick={() => setLogOpen(true)} className="flex items-center gap-1 text-[10.5px] font-bold text-white/70 rounded-full border border-white/10 bg-white/[0.06] px-2.5 py-0.5 active:scale-95 transition-transform">
          <ScrollText size={12} /> {t('mob.log')}
        </button>
      </div>
      <div className="relative flex-1 min-h-0 px-1">
        {table}
        <AnimatePresence>
          {logOpen && (
            <motion.div initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              className="absolute inset-x-0 bottom-0 z-20 max-h-[75%] overflow-y-auto rounded-t-2xl border-t border-white/15 bg-slate-950/95 backdrop-blur-md p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] uppercase tracking-[0.2em] font-black text-white/50">{t('mk.handLog')}</span>
                <button onClick={() => setLogOpen(false)} className="p-1 text-white/60 active:scale-95"><X size={16} /></button>
              </div>
              {log}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <div data-dock className="shrink-0 bg-slate-950/90 backdrop-blur-md border-t border-white/10 px-3 pt-2" style={{ paddingBottom: 'max(10px, env(safe-area-inset-bottom))' }}>
        {info}
        <p className="text-[11px] font-bold text-white/85 mb-1.5 truncate">{prompt}</p>
        <div className={`grid gap-1.5 ${options.length <= 4 ? 'grid-cols-2' : 'grid-cols-3'}`}>
          {options.map(({ o, label }, i) => (
            <button key={o} onClick={() => onChoose(o)}
              className={`h-11 px-1.5 rounded-xl border text-[11px] font-black uppercase tracking-wide leading-tight transition-all active:scale-95 ${options.length === 3 && i === 2 ? 'col-span-2' : ''} ${actionTone(o)}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
