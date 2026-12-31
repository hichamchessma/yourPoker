// ─────────────────────────────────────────────────────────────────────────────
// Tournament (MTT) maths — blind structures, payout tables, ICM, and the field
// model (how the rest of the field busts while you play your own table). Pure &
// testable; the engine + HUD consume these.
// ─────────────────────────────────────────────────────────────────────────────

export type Speed = 'regular' | 'turbo' | 'hyper'
export interface Level { sb: number; bb: number; ante: number }
export interface PayoutSpot { place: number; amount: number }

export const SPEED_LABEL: Record<Speed, string> = { regular: 'Régulier', turbo: 'Turbo', hyper: 'Hyper-Turbo' }
// Level duration is a real CLOCK (minutes), chosen by the player.
export const LEVEL_MINUTES_OPTIONS = [2, 3, 5, 10]

// Round a blind up to a "poker-nice" number (50, 75, 100, 125, 150, 200, 250…).
function niceRound(x: number): number {
  const mag = Math.pow(10, Math.floor(Math.log10(x)))
  const f = x / mag
  const nice = f < 1.25 ? 1 : f < 1.75 ? 1.5 : f < 2.25 ? 2 : f < 2.75 ? 2.5 : f < 3.5 ? 3 : f < 4.5 ? 4 : f < 5.5 ? 5 : f < 7 ? 6 : f < 9 ? 8 : 10
  return Math.round(nice * mag)
}
// Generate the escalating blind ladder. `speed` sets HOW STEEPLY the blinds climb
// each level (Regular ~1.4×, Turbo ~1.6×, Hyper ~1.85×) — a DIFFERENT axis from the
// level DURATION (the clock). With `antes` on, a big-blind ante (= 1 BB, posted by
// the BB) kicks in at level 3.
export function blindStructure(speed: Speed, antes = true): Level[] {
  const ramp = speed === 'hyper' ? 1.85 : speed === 'turbo' ? 1.6 : 1.4
  const out: Level[] = []
  let bb = 100
  for (let i = 0; i < 26; i++) {
    const v = niceRound(bb)
    out.push({ sb: Math.max(1, Math.round(v / 2)), bb: v, ante: antes && i >= 2 ? v : 0 })
    bb *= ramp
  }
  return out
}

// Places paid = round(field × pct), clamped to [1, field].
export function placesPaid(field: number, paidPct: number): number {
  return Math.max(1, Math.min(field, Math.round(field * paidPct / 100)))
}

// Payout table over `places` spots, summing to the prize pool. Realistic MTT shape:
// every paid place is FLOORED at a min-cash (~1.5× buy-in), then a geometric bonus
// (tuned by the curve) stacks the rest onto the top finishes.
//
// A pure geometric decay (the old model) starved the min-cashes: e.g. 19th of 180 in
// a $3600 pool paid ~$3 instead of ~1.5× the $20 buy-in. The min-cash as a FRACTION
// of the pool is 1.5/field (buy-in = pool/field), so we only need `field` to floor it.
export function payoutTable(
  prizePool: number, places: number, curve: 'standard' | 'topheavy' | 'flat', field = places,
): PayoutSpot[] {
  places = Math.max(1, Math.min(places, Math.max(1, field)))
  if (places === 1) return [{ place: 1, amount: Math.round(prizePool) }]
  const buyIn = prizePool / Math.max(1, field)
  // Floor at 1.5× buy-in, but never let the floors eat more than 65% of the pool
  // (so there's still a real top-heavy bonus even at very wide payout %).
  const minCash = Math.max(1, Math.min(1.5 * buyIn, (prizePool * 0.65) / places))
  const bonusPool = Math.max(0, prizePool - minCash * places)
  const decay = curve === 'topheavy' ? 0.55 : curve === 'flat' ? 0.86 : 0.72
  const weights: number[] = []
  for (let i = 0; i < places; i++) weights.push(Math.pow(decay, i))
  const wsum = weights.reduce((a, b) => a + b, 0)
  // min-cash floor + geometric bonus; fix the rounding remainder onto 1st place.
  const raw = weights.map(w => minCash + (w / wsum) * bonusPool)
  const rounded = raw.map(a => Math.max(0, Math.round(a)))
  const diff = Math.round(prizePool) - rounded.reduce((a, b) => a + b, 0)
  if (diff >= 0) {
    rounded[0] += diff
  } else {
    // Shave rounding excess from the bottom paid places first so 1st place never drops below 2nd.
    let rem = -diff
    for (let i = rounded.length - 1; i >= 0 && rem > 0; i--) {
      const take = Math.min(rem, Math.max(0, rounded[i] - (i === 0 ? 1 : 0)))
      rounded[i] -= take
      rem -= take
    }
  }
  return rounded.map((amount, i) => ({ place: i + 1, amount }))
}

// What a given finishing place wins (0 if out of the money).
export function prizeForPlace(place: number, table: PayoutSpot[]): number {
  return table.find(p => p.place === place)?.amount ?? 0
}

// ── Field model — how many players remain at a given level progress (level index
//    + fraction through it). The field shrinks faster as blinds rise; tuned so a
//    typical field reaches the final table over ~15-18 levels.
export function fieldRemaining(field: number, levelFloat: number): number {
  const frac = Math.pow(0.74, levelFloat * 0.55)
  return Math.max(1, Math.round(field * frac))
}

// Rough live rank from your stack vs the average (you're "ahead of" the players
// with smaller stacks). Heuristic — good enough for a HUD estimate.
export function estimateRank(myStack: number, avgStack: number, playersLeft: number): number {
  if (playersLeft <= 1) return 1
  const ratio = myStack / Math.max(1, avgStack)
  // ratio 1 → middle; >1 → better than average → lower (better) rank.
  const pctile = Math.max(0.01, Math.min(0.99, 0.5 / Math.max(0.2, ratio)))
  return Math.max(1, Math.min(playersLeft, Math.round(pctile * playersLeft)))
}
