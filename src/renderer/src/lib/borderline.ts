// ─── Borderline hand picker (Hand Trainer) ─────────────────────────────────
// Uniform draws over the 169 hands are mostly obvious trash (75o UTG…). A "borderline"
// hand sits next to the range's FRONTIER: its Manhattan distance on the 13×13 grid to the
// nearest cell with a DIFFERENT action is 1 or 2 (just inside or just outside the
// open / call / 3-bet / fold boundary). 85% of the quiz comes from there, 15% from the
// classic traps (AJo / KQo facing an early open…). Pure (bench-testable).

/** Distance (Manhattan, on the 13×13 grid) from each cell to the nearest cell whose
 *  action differs; a single-action grid → Infinity everywhere. Grid keys: `cellKey(i, j)`. */
export function frontierDistance<A>(grid: A[][]): number[][] {
  const n = grid.length
  const d = grid.map(row => row.map(() => Infinity))
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    let best = Infinity
    for (let x = 0; x < n && best > 1; x++) for (let y = 0; y < n; y++) {
      if (grid[x][y] === grid[i][j]) continue
      const m = Math.abs(x - i) + Math.abs(y - j)
      if (m < best) best = m
    }
    d[i][j] = best
  }
  return d
}

/** Cells (i, j) at distance ≤ `maxDist` from the frontier. */
export function borderlineCells<A>(grid: A[][], maxDist = 2): [number, number][] {
  const d = frontierDistance(grid)
  const out: [number, number][] = []
  d.forEach((row, i) => row.forEach((v, j) => { if (v <= maxDist) out.push([i, j]) }))
  return out
}

/** Classic preflop traps (dominated offsuit broadways, weak aces). */
export const TRAP_HANDS = ['AJo', 'KQo', 'KJo', 'ATo', 'QJo', 'KTo', 'A9o']

/** Hand family → the short "why" explanation key (see the htr.why* i18n keys). */
export function whyFamily(key: string): 'smallPair' | 'bigPair' | 'axs' | 'broadwayOff' | 'suitedConn' | 'suitedBroadway' | 'other' {
  const R = 'AKQJT98765432'
  if (key.length === 2) return R.indexOf(key[0]) >= R.indexOf('6') ? 'smallPair' : 'bigPair'
  const suited = key.endsWith('s')
  const hi = R.indexOf(key[0]), lo = R.indexOf(key[1])
  const broad = (r: number) => r <= R.indexOf('T')
  if (suited && key[0] === 'A' && lo >= R.indexOf('9')) return 'axs'
  if (!suited && broad(hi) && broad(lo)) return 'broadwayOff'
  if (!suited && key[0] === 'A') return 'broadwayOff'
  if (suited && broad(hi) && broad(lo)) return 'suitedBroadway'
  if (suited && lo - hi <= 2) return 'suitedConn'
  return 'other'
}

/** Reference-chart action → the Hand Trainer's 4 answers. Facing an open, a short-stack chart
 *  (≤ ~25 BB) has no flat / 3-bet: it says 'raise' = the 3-bet SHOVE → that's the 3-BET answer
 *  (it used to fall through to FOLD — AKo "fold" vs a CO open at 22 BB). */
export function trainerAction(scenario: 'open' | 'vsopen', a: string | undefined): 'open' | 'call' | '3bet' | 'fold' {
  if (scenario === 'open') return a === 'raise' ? 'open' : 'fold'
  return a === '3bet' || a === '4bet' || a === 'raise' ? '3bet' : a === 'call' ? 'call' : 'fold'
}
