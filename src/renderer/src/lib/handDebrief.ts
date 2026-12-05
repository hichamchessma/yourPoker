// ─── Bilan quantifié d'une main jouée (Barrel Mastery / Marrakech Turbo Sim) ───────
// Chaque décision a un score /100 (le juge) ; on en tire une GRAVITÉ (écart à l'optimal), un
// COÛT estimé en BB, l'ALIGNEMENT moyen sur la stratégie qui juge, l'erreur clé (la plus
// coûteuse) et le réflexe à ancrer. Coût estimé = écart × max(½ pot, |mise jouée − mise
// optimale|) : une erreur sur un gros pot ou un gros sizing coûte plus qu'un détail. Pur.
import type { MStep, MOpt } from './marrakechSim'

export type Severity = 'optimal' | 'light' | 'moderate' | 'major'
export type Reflex = 'rxClean' | 'rxPre' | 'rxHeroCall' | 'rxOverfold' | 'rxMwBluff' | 'rxNoStory' | 'rxMissedBet' | 'rxSizing' | 'rxGeneric'

const AGGR: MOpt[] = ['open', 'iso', 'threeBet', 'shove', 'raise', 'bet33', 'bet66', 'bet80', 'bet100']
const r1 = (x: number) => Math.round(x * 10) / 10
const aggr = (o: MOpt) => AGGR.includes(o)

/** 100 → optimal · 70–99 → light · 40–69 → moderate · < 40 → major (spew). */
export const severityOf = (score: number): Severity => score >= 100 ? 'optimal' : score >= 70 ? 'light' : score >= 40 ? 'moderate' : 'major'
/** Two sizes of the same idea (33 % instead of 66 %) — the "imprecise sizing" deviation. */
export const sizingOnly = (s: MStep) => s.choice !== s.best && aggr(s.choice) && aggr(s.best)

export function evLossOf(s: MStep): number {
  const dev = (100 - s.score) / 100
  if (dev <= 0) return 0
  const delta = Math.abs((s.amts[s.choice] ?? 0) - (s.amts[s.best] ?? 0))
  return r1(dev * Math.max(s.pot * 0.5, delta))
}

/** The reflex to anchor, from the key mistake (what was played vs what was right). */
export function reflexOf(s: MStep | null): Reflex {
  if (!s) return 'rxClean'
  if (s.street === 'pre') return 'rxPre'
  if (s.best === 'fold' && s.choice !== 'fold') return 'rxHeroCall'
  if (s.choice === 'fold') return 'rxOverfold'
  if (sizingOnly(s)) return 'rxSizing'
  if (aggr(s.choice) && !aggr(s.best)) return s.opps >= 2 ? 'rxMwBluff' : 'rxNoStory'
  if (aggr(s.best) && !aggr(s.choice)) return 'rxMissedBet'
  return 'rxGeneric'
}

export interface StepDebrief { sev: Severity; dev: number; loss: number; sizing: boolean }
export interface HandDebrief { align: number; evLoss: number; worst: MStep | null; worstLoss: number; reflex: Reflex; steps: StepDebrief[] }

export function debriefHand(steps: MStep[]): HandDebrief {
  const per = steps.map(s => ({ sev: severityOf(s.score), dev: 100 - s.score, loss: evLossOf(s), sizing: sizingOnly(s) }))
  let worst: MStep | null = null, worstLoss = -1
  steps.forEach((s, i) => {
    if (s.score >= 100) return
    if (per[i].loss > worstLoss || (per[i].loss === worstLoss && worst && s.score < worst.score)) { worst = s; worstLoss = per[i].loss }
  })
  return {
    align: steps.length ? Math.round(steps.reduce((a, s) => a + s.score, 0) / steps.length) : 0,
    evLoss: r1(per.reduce((a, x) => a + x.loss, 0)),
    worst, worstLoss: Math.max(0, worstLoss), reflex: reflexOf(worst), steps: per,
  }
}
