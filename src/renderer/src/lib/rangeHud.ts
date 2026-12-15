// Live Range HUD — the PURE half: a compact range notation ("77+, ATs+, KJs+, AQo+"), the label
// of each voluntary action ("Open", "Call 3B", "Flop Bet"…) and the bubble rules (what is shown,
// when, and in which style). No React / i18n → pinned by the coach bench (section AB).
// The ranges themselves come from the ONE estimator (rangeEstimator.applyAction, fed by
// GamePage.trackRange): the HUD only writes them down line by line.
import { RANKS, handCombos, type RangeWeights } from './rangeEstimator'

export interface HudLine { label: string; text: string; pct: number; fold?: boolean; all?: boolean }

/** At or above this share of the combos a range is "any two cards": the bubble says so in one line
 *  instead of listing ~25 intervals. */
export const HUD_ALL_PCT = 95

const R = (r: string) => RANKS.indexOf(r)   // 0 = A … 12 = 2

/** Which hand classes are "in" the range: frequency (weight / combos) ≥ `cut` × the best one.
 *  Weights carry combos (pairs 6, suited 4, offsuit 12) — comparing raw weights would favour offsuit. */
export function inRange(range: RangeWeights, cut = 0.5): Set<string> {
  let best = 0
  const freq: Record<string, number> = {}
  for (const [k, w] of Object.entries(range)) { const f = (w ?? 0) / handCombos(k); freq[k] = f; if (f > best) best = f }
  const out = new Set<string>()
  if (best <= 0) return out
  for (const [k, f] of Object.entries(freq)) if (f >= best * cut) out.add(k)
  return out
}

/** Runs of consecutive ranks (indices ascending = strongest first). */
function runs(idx: number[]): number[][] {
  const s = [...idx].sort((a, b) => a - b), out: number[][] = []
  for (const i of s) { const last = out[out.length - 1]; if (last && i === last[last.length - 1] + 1) last.push(i); else out.push([i]) }
  return out
}

/** Hand classes that are NOT in the range but still played at a real frequency (≥ `cut` × the best):
 *  they may close a one-class hole inside a run ("K9s, K7s-K2s" → "K9s-K2s") so the bubble stays
 *  on 1-2 lines without inventing hands nobody plays. */
export function nearRange(range: RangeWeights, cut = 0.25): Set<string> { return inRange(range, cut) }

/** Fill single-class holes of one row (pairs, or one high card + suffix) with `bridge` members. */
function bridged(members: number[], bridgeable: (i: number) => boolean): number[] {
  const set = new Set(members)
  for (const i of members) if (!set.has(i + 1) && set.has(i + 2) && bridgeable(i + 1)) set.add(i + 1)
  return [...set]
}

/** Classic notation of a set of hand classes, COMPLETE (no "…"): pairs ("77+", "55-99", "22"), then
 *  suited and offsuit grouped by high card ("ATs+", "K9s-K2s", "AQo"), strongest groups first.
 *  `bridge` (optional) = near-range classes allowed to close a one-class hole in a run.
 *  Empty set → "—". */
export function rangeNotation(hands: Set<string>, bridge: Set<string> = new Set()): string {
  const groups: { s: string; w: number }[] = []
  // pairs
  const pairs = bridged([...hands].filter(k => k.length === 2).map(k => R(k[0])), i => bridge.has(RANKS[i] + RANKS[i]))
  for (const run of runs(pairs)) {
    const hi = RANKS[run[0]], lo = RANKS[run[run.length - 1]]
    groups.push({ s: run[0] === 0 && run.length > 1 ? `${lo}${lo}+` : run.length === 1 ? `${hi}${hi}` : `${lo}${lo}-${hi}${hi}`, w: run[0] })
  }
  // suited / offsuit, by high card
  for (const suf of ['s', 'o'] as const) {
    for (let h = 0; h < 12; h++) {
      const hi = RANKS[h]
      const kick = bridged([...hands].filter(k => k.length === 3 && k[2] === suf && R(k[0]) === h).map(k => R(k[1])),
        i => i < 13 && bridge.has(`${hi}${RANKS[i]}${suf}`))
      for (const run of runs(kick)) {
        const top = RANKS[run[0]], bot = RANKS[run[run.length - 1]]
        const s = run[0] === h + 1 && run.length > 1 ? `${hi}${bot}${suf}+`        // up to the best kicker → "ATs+"
          : run.length === 1 ? `${hi}${top}${suf}` : `${hi}${top}${suf}-${hi}${bot}${suf}`
        groups.push({ s, w: (suf === 's' ? 13 : 26) + h + run[0] / 13 })   // pairs < suited < offsuit, strongest first
      }
    }
  }
  if (!groups.length) return '—'
  groups.sort((a, b) => a.w - b.w)
  return groups.map(g => g.s).join(', ')
}

/** % of the 1326 starting combos still in the range (the "how wide" number next to the notation). */
export function rangePct(range: RangeWeights): number {
  let t = 0
  for (const w of Object.values(range)) t += w ?? 0
  return Math.round(Math.min(100, (t / 1326) * 100))
}

export type HudAction = 'CHECK' | 'CALL' | 'BET' | 'RAISE' | 'ALL-IN' | 'FOLD'
export type Street = 'preflop' | 'flop' | 'turn' | 'river'

/** The short label of a voluntary action. `raisesBefore` = bets/raises already made on this street
 *  before it (preflop: 0 → open / limp, 1 → 3-bet / call, 2 → 4-bet / call 3-bet…). */
export function hudLabel(action: HudAction, street: Street, raisesBefore: number, limpers = 0): string {
  if (action === 'FOLD') return 'Fold'
  if (action === 'ALL-IN') return street === 'preflop' ? 'All-in' : `${cap(street)} All-in`
  if (street === 'preflop') {
    if (action === 'CHECK') return 'Check'
    if (action === 'CALL') return raisesBefore <= 0 ? 'Limp' : raisesBefore === 1 ? 'Call' : raisesBefore === 2 ? 'Call 3B' : raisesBefore === 3 ? 'Call 4B' : 'Call 5B+'
    return raisesBefore <= 0 ? (limpers > 0 ? 'Iso' : 'Open') : raisesBefore === 1 ? '3-Bet' : raisesBefore === 2 ? '4-Bet' : '5-Bet+'
  }
  const verb = action === 'CHECK' ? 'Check' : action === 'CALL' ? 'Call' : action === 'BET' || raisesBefore <= 0 ? 'Bet' : 'Raise'
  return `${cap(street)} ${verb}`
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

/** A line for the HUD after an action, or null when it adds nothing.
 *  - any voluntary action (check / call / bet / raise / all-in) → a line, and the bubble pops;
 *  - a fold AFTER having acted → a silent "Fold" line (no bubble);
 *  - a fold as the first action (never invested anything voluntarily) → nothing. */
export function hudStep(prev: HudLine[] | undefined, action: HudAction, label: string, range: RangeWeights):
  { line: HudLine; pop: boolean } | null {
  if (action === 'FOLD') return prev && prev.length ? { line: { label: 'Fold', text: '', pct: 0, fold: true }, pop: false } : null
  const pct = rangePct(range)
  if (pct >= HUD_ALL_PCT) return { line: { label, text: '', pct, all: true }, pop: true }
  return { line: { label, text: rangeNotation(inRange(range), nearRange(range)), pct }, pop: true }
}

/** Hover: which bubble (if any) a seat shows. Folded with a history → the greyed "folded" bubble;
 *  folded without one (never put money in voluntarily) → none. */
export function hudHoverStyle(lines: HudLine[] | undefined, folded: boolean): 'active' | 'folded' | null {
  if (!lines || !lines.length) return null
  return folded ? 'folded' : 'active'
}
