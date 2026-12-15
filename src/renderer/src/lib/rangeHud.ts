// Live Range HUD — the PURE half: a compact range notation ("77+, ATs+, KJs+, AQo+"), the label
// of each voluntary action ("Open", "Call 3B", "Flop Bet"…) and the bubble rules (what is shown,
// when, and in which style). No React / i18n → pinned by the coach bench (section AB).
// The ranges themselves come from the ONE estimator (rangeEstimator.applyAction, fed by
// GamePage.trackRange): the HUD only writes them down line by line.
import { RANKS, handCombos, type RangeWeights } from './rangeEstimator'
import { bestHandScore } from './pokerEngine'
import type { Card } from './handTypes'

/** Postflop: what the range HOLDS on this board, by family (share of the range's combos).
 *  strong = straight or better made with the hole cards · set = trips / set · two = two pair ·
 *  over = overpair · top = top pair (r = board rank) · mid / low = middle / small pair ·
 *  fd = flush draw (r = suit) · sd = straight draw · air = nothing. */
export type HudCatKey = 'strong' | 'set' | 'two' | 'over' | 'top' | 'mid' | 'low' | 'fd' | 'sd' | 'air'
export interface HudCat { k: HudCatKey; r?: string; p: number }
export interface HudLine { label: string; text: string; pct: number; fold?: boolean; all?: boolean; cats?: HudCat[] }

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

/** BROADWAY compression of a range: one hierarchical string for the A-K-Q-J-T block.
 *  - the letters ("AKQJT") = the broadway ranks whose SUITED combos are ALL played
 *    (AKQJT → AKs…ATs, KQs…KTs, QJs, QTs, JTs);
 *  - a marker after a letter = how many of the cards ABOVE it (from the ace) it is also played
 *    OFFSUIT with: "T(o)" → ATo, "T(2o)" → ATo + KTo, "Q(2o)" → AQo + KQo, "K(o)" → AKo.
 *  Markers are always in parentheses so they never read as an offsuit hand ("KJo").
 *  Returns the string and the hand classes it covers; null when the range has no AKs + AQs block. */
export function broadwayBlock(hands: Set<string>): { s: string; covered: Set<string> } | null {
  const B = 'AKQJT'
  let n = 0
  for (let k = 5; k >= 3 && !n; k--) {
    const R = B.slice(0, k)
    let ok = true
    for (let i = 0; i < k && ok; i++) for (let j = i + 1; j < k && ok; j++) if (!hands.has(R[i] + R[j] + 's')) ok = false
    if (ok) n = k
  }
  if (!n) return null
  const R = B.slice(0, n), covered = new Set<string>()
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) covered.add(R[i] + R[j] + 's')
  let s = 'A'
  for (let p = 1; p < n; p++) {
    let off = 0
    while (off < p && hands.has(R[off] + R[p] + 'o')) { covered.add(R[off] + R[p] + 'o'); off++ }
    s += R[p] + (off === 0 ? '' : off === 1 ? '(o)' : `(${off}o)`)
  }
  return { s, covered }
}

/** Classic notation of a set of hand classes, CONCISE:
 *  - pairs: "77+", "55-99", "22";
 *  - the broadway block compressed: "AKQ(2o)J(o)T" (see broadwayBlock);
 *  - suited with an A / K / Q high card beyond it: by row ("A8s+", "A5s-A2s", "K9s+");
 *  - suited J-high and below: by DIAGONAL — connectors "JTs-65s", one-gappers "J9s-86s"…;
 *  - offsuit beyond the block: by row ("A9o+", "K9o+").
 *  A "+" means "up to the best kicker" over the WHOLE range (block included): "A8s+" = A8s…AKs.
 *  `bridge` (optional) = near-range classes allowed to close a one-class hole in a run.
 *  At most `maxGroups` families within `maxChars`: the biggest pair group, the broadway block,
 *  the suited connectors and one-gappers are ALWAYS kept when the range has them, the rest by
 *  combos. Printed strongest first. Empty → "—". */
export function rangeNotation(hands: Set<string>, bridge: Set<string> = new Set(), maxGroups = 6, maxChars = 90): string {
  type G = { s: string; w: number; c: number; must?: boolean }
  const groups: G[] = []
  // pairs
  const pairs = bridged([...hands].filter(k => k.length === 2).map(k => R(k[0])), i => bridge.has(RANKS[i] + RANKS[i]))
  for (const run of runs(pairs)) {
    const hi = RANKS[run[0]], lo = RANKS[run[run.length - 1]]
    groups.push({ s: run[0] === 0 && run.length > 1 ? `${lo}${lo}+` : run.length === 1 ? `${hi}${hi}` : `${lo}${lo}-${hi}${hi}`, w: run[0], c: 6 * run.length })
  }
  // the broadway block
  const bw = broadwayBlock(hands)
  const covered = bw?.covered ?? new Set<string>()
  if (bw) groups.push({ s: bw.s, w: 12.5, c: [...covered].reduce((t, k) => t + handCombos(k), 0), must: true })
  const J = R('J')
  // rows: suited A / K / Q, offsuit every high card — what the block didn't already say
  for (const suf of ['s', 'o'] as const) {
    for (let h = 0; h < (suf === 's' ? J : 12); h++) {
      const hi = RANKS[h]
      const has = (i: number) => hands.has(`${hi}${RANKS[i]}${suf}`)
      const kick = bridged([...hands].filter(k => k.length === 3 && k[2] === suf && R(k[0]) === h && !covered.has(k)).map(k => R(k[1])),
        i => i < 13 && bridge.has(`${hi}${RANKS[i]}${suf}`))
      for (const run of runs(kick)) {
        const top = RANKS[run[0]], bot = RANKS[run[run.length - 1]]
        let upTo = true                                   // every better kicker played too → "A8s+"
        for (let i = h + 1; i < run[0]; i++) if (!has(i)) { upTo = false; break }
        const s = upTo && (run.length > 1 || run[0] > h + 1) ? `${hi}${bot}${suf}+`
          : run.length === 1 ? `${hi}${top}${suf}` : `${hi}${top}${suf}-${hi}${bot}${suf}`
        groups.push({ s, w: (suf === 's' ? 13 : 40) + h + run[0] / 13, c: (suf === 's' ? 4 : 12) * run.length })
      }
    }
  }
  // diagonals: suited J-high and below, by gap (0 = connectors, 1 = one-gappers…) — read on the
  // whole range so "JTs-76s" keeps its familiar top even when JTs sits in the broadway block
  for (let gap = 0; gap <= 10; gap++) {
    const key = (i: number) => `${RANKS[i]}${RANKS[i + gap + 1]}s`
    const tops: number[] = []
    for (let i = J; i + gap + 1 <= 12; i++) if (hands.has(key(i))) tops.push(i)
    for (const run of runs(bridged(tops, i => i + gap + 1 <= 12 && bridge.has(key(i))))) {
      if (run.every(i => covered.has(key(i)))) continue          // only JTs, already in the block
      const a = key(run[0]), z = key(run[run.length - 1])
      groups.push({ s: run.length === 1 ? a : `${a}-${z}`, w: 26 + gap + run[0] / 13, c: 4 * run.length, must: gap <= 1 && run.length >= 2 })
    }
  }
  if (!groups.length) return '—'
  const bigPair = groups.filter(g => g.w < 12.5).sort((a, b) => b.c - a.c)[0]
  if (bigPair) bigPair.must = true
  const must = groups.filter(g => g.must).sort((a, b) => b.c - a.c).slice(0, maxGroups)
  const rest = groups.filter(g => !must.includes(g)).sort((a, b) => b.c - a.c || a.w - b.w)
  const keep = [...must, ...rest.slice(0, Math.max(0, maxGroups - must.length))]
  keep.sort((a, b) => a.w - b.w)
  // ≤ maxChars, dropping the smallest non-"must" family first
  let out = keep.map(g => g.s)
  while (out.length > 1 && out.join(', ').length > maxChars) {
    const drop = keep.filter(g => out.includes(g.s) && !g.must).sort((a, b) => a.c - b.c)[0] ?? keep.filter(g => out.includes(g.s)).sort((a, b) => a.c - b.c)[0]
    out = out.filter(x => x !== drop.s)
  }
  return out.join(', ')
}

/** Split a notation into plain text and broadway OFFSUIT markers ("(2o)"), for styling. */
export function splitBroadwayMarkers(text: string): { t: string; mark: boolean }[] {
  return text.split(/(\(\d*o\))/).filter(Boolean).map(t => ({ t, mark: /^\(\d*o\)$/.test(t) }))
}

/** The category of ONE combo on the board (see HudCatKey). */
export function comboCat(hole: [Card, Card], board: Card[]): { k: HudCatKey; r?: string } {
  const V = (r: string) => 14 - R(r)                       // A = 14 … 2 = 2
  const all = [...hole, ...board]
  const cat = bestHandScore(all).cat
  const cnt: Record<string, number> = {}
  for (const c of board) cnt[c.rank] = (cnt[c.rank] ?? 0) + 1
  const mult = Object.values(cnt).sort((a, b) => b - a)
  const bcat = board.length >= 5 ? bestHandScore(board).cat : mult[0] >= 3 ? 3 : mult[0] === 2 ? (mult[1] === 2 ? 2 : 1) : 0
  if (cat >= 4 && cat > bcat) return { k: 'strong' }
  if (cat === 3 && bcat < 3) return { k: 'set' }
  if (cat === 2 && bcat < 2) return { k: 'two' }
  const bRanks = [...new Set(board.map(c => c.rank))].sort((a, b) => V(b) - V(a))
  const [a, b] = hole
  if (a.rank === b.rank) {
    if (V(a.rank) > V(bRanks[0])) return { k: 'over' }
    if (!cnt[a.rank]) return V(a.rank) > V(bRanks[Math.min(1, bRanks.length - 1)]) ? { k: 'mid' } : { k: 'low' }
  }
  const hit = [a, b].filter(c => cnt[c.rank]).map(c => bRanks.indexOf(c.rank)).sort((x, y) => x - y)[0]
  if (hit !== undefined) return hit === 0 ? { k: 'top', r: bRanks[0] } : hit === 1 ? { k: 'mid' } : { k: 'low' }
  if (board.length < 5) {
    for (const h of hole) {
      if (all.filter(c => c.suit === h.suit).length >= 4) return { k: 'fd', r: h.suit }
    }
    const vals = new Set(all.flatMap(c => (c.rank === 'A' ? [14, 1] : [V(c.rank)])))
    const holeV = new Set(hole.flatMap(c => (c.rank === 'A' ? [14, 1] : [V(c.rank)])))
    for (let lo = 1; lo <= 10; lo++) {
      const win = [0, 1, 2, 3, 4].map(d => lo + d)
      if (win.filter(v => vals.has(v)).length >= 4 && win.some(v => holeV.has(v))) return { k: 'sd' }
    }
  }
  return { k: 'air' }
}

const SUITS = ['♠', '♥', '♦', '♣'] as const
/** Postflop read of a weighted range on the board: share of each family over the LIVE combos
 *  (board cards removed), biggest first — families under `minShare` dropped, at most `max`. */
export function boardCats(range: RangeWeights, board: Card[], max = 4, minShare = 0.07): HudCat[] {
  const dead = new Set(board.map(c => c.rank + c.suit))
  const acc = new Map<string, { k: HudCatKey; r?: string; w: number }>()
  let tot = 0
  for (const [key, w] of Object.entries(range)) {
    if (!w || w <= 0) continue
    const per = w / handCombos(key)
    const r1 = key[0], r2 = key[1]
    for (const s1 of SUITS) for (const s2 of SUITS) {
      if (key.length === 2 ? s1 >= s2 : key[2] === 's' ? s1 !== s2 : s1 === s2) continue
      if (dead.has(r1 + s1) || dead.has(r2 + s2)) continue
      const c = comboCat([{ rank: r1, suit: s1 }, { rank: r2, suit: s2 }] as [Card, Card], board)
      const id = c.k + (c.r ?? '')
      const e = acc.get(id) ?? { k: c.k, r: c.r, w: 0 }
      e.w += per; acc.set(id, e); tot += per
    }
  }
  if (tot <= 0) return []
  return [...acc.values()].map(e => ({ k: e.k, ...(e.r ? { r: e.r } : {}), p: Math.round((e.w / tot) * 100) }))
    .filter(e => e.p >= minShare * 100).sort((a, b) => b.p - a.p).slice(0, max)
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
 *  - a fold as the first action (never invested anything voluntarily) → nothing.
 *  Postflop (`board` ≥ 3 cards) the line carries the range's FAMILIES on the board (`cats`). */
export function hudStep(prev: HudLine[] | undefined, action: HudAction, label: string, range: RangeWeights, board: Card[] = []):
  { line: HudLine; pop: boolean } | null {
  if (action === 'FOLD') return prev && prev.length ? { line: { label: 'Fold', text: '', pct: 0, fold: true }, pop: false } : null
  const pct = rangePct(range)
  if (board.length >= 3) return { line: { label, text: '', pct, cats: boardCats(range, board) }, pop: true }   // postflop: families, not combos
  if (pct >= HUD_ALL_PCT) return { line: { label, text: '', pct, all: true }, pop: true }
  return { line: { label, text: rangeNotation(inRange(range), nearRange(range)), pct }, pop: true }
}

/** The lines a bubble shows: at most `max` — the LAST detailed, the ones before it compacted. */
export function hudVisible(lines: HudLine[], max = 3): HudLine[] { return lines.slice(-max) }

/** Hover: which bubble (if any) a seat shows. Folded with a history → the greyed "folded" bubble;
 *  folded without one (never put money in voluntarily) → none. */
export function hudHoverStyle(lines: HudLine[] | undefined, folded: boolean): 'active' | 'folded' | null {
  if (!lines || !lines.length) return null
  return folded ? 'folded' : 'active'
}
