// ─────────────────────────────────────────────────────────────────────────────
// Preflop range model — built-in, "standard"-style ranges keyed by position and
// situation (RFI / vs open / vs 3-bet). It's a transparent percentage model: the
// 169 starting hands are scored for playability, then the top X% (weighted by
// combos) form each range. Approximation of common 6-max charts, not a solver.
// ─────────────────────────────────────────────────────────────────────────────

import { rfiRange, isoRange, vsOpenChart, squeezeChart, vs3betChart, pushBucket, pushFoldRange } from './preflopCharts'
import { preflopProbs, preflopStrength, POS_BONUS } from './rangeEstimator'
import { equityVsCombos, type Card } from './postflopAdvisor'

export type RangeAction = 'raise' | '3bet' | '4bet' | 'call' | 'fold'
export type Scenario = 'rfi' | 'iso' | 'vsopen' | 'squeeze' | 'vs3bet' | 'vs4bet'

export const GRID_RANKS = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2']
const RVAL: Record<string, number> = { A: 14, K: 13, Q: 12, J: 11, T: 10, '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2 }
const TOTAL_COMBOS = 1326

interface Hand { key: string; combos: number; score: number }

// Playability score (higher = better). Pairs ranked on top of their value band,
// suited / connected hands get bonuses, large gaps a penalty, aces a kicker bump.
function comboScore(hi: number, lo: number, suited: boolean, pair: boolean): number {
  if (pair) return 60 + hi * 4 // 22→68 … TT→100 … AA→116
  // Reward suitedness & connectedness more, and the dominance of offsuit high-card
  // hands less, so late-position ranges open suited connectors/gappers (54s, 75s,
  // 85s…) — which solvers favour — instead of offsuit junk (Q7o, J7o, T7o).
  let s = hi * 3 + lo * 2.5
  if (suited) s += 14
  const gap = hi - lo - 1
  // Ace/King-high offsuit hands are opened for HIGH-CARD DOMINANCE (they crush a
  // wide blind-defending range), not for straight potential — so the gap between
  // their cards matters far less. A flat 2.6/gap penalty buried Kxo/Axo (e.g. K5o
  // ranked ~60%, behind 64s/J7o) and made a normal SB-steal open read as "trop
  // large". Use a gentler gap slope for dominance hands.
  const gapPen = hi >= 13 ? 1.4 : 2.6
  s -= gap * gapPen
  if (gap === 0) s += 7          // connectors (straight potential)
  else if (gap === 1) s += 4     // one-gappers
  else if (gap === 2) s += 2     // two-gappers
  if (hi === 14) s += 8          // ace (nut potential)
  else if (hi === 13) s += 5     // king (dominance)
  return s
}

// All 169 hand types, sorted from strongest to weakest.
const RANKED: Hand[] = (() => {
  const hands: Hand[] = []
  for (let i = 0; i < 13; i++) {
    const ri = RVAL[GRID_RANKS[i]]
    hands.push({ key: GRID_RANKS[i] + GRID_RANKS[i], combos: 6, score: comboScore(ri, ri, false, true) })
    for (let j = i + 1; j < 13; j++) {
      const rj = RVAL[GRID_RANKS[j]]
      hands.push({ key: GRID_RANKS[i] + GRID_RANKS[j] + 's', combos: 4, score: comboScore(ri, rj, true, false) })
      hands.push({ key: GRID_RANKS[i] + GRID_RANKS[j] + 'o', combos: 12, score: comboScore(ri, rj, false, false) })
    }
  }
  return hands.sort((a, b) => b.score - a.score)
})()

// Keep only the strongest `keepFrac` of a hand set (by playability) — used to trim
// a chart's flat band when facing a bigger raise / lower SPR.
function trimWeakest(set: Set<string>, keepFrac: number): Set<string> {
  if (keepFrac >= 1) return set
  const ordered = RANKED.filter(h => set.has(h.key)).map(h => h.key) // strongest first
  return new Set(ordered.slice(0, Math.max(0, Math.round(ordered.length * keepFrac))))
}
// The top `pct`% of all hands by playability — used for price-based BB defense.
function topByPct(pct: number): Set<string> {
  const target = (Math.max(0, Math.min(100, pct)) / 100) * TOTAL_COMBOS
  const set = new Set<string>(); let acc = 0
  for (const h of RANKED) { if (acc >= target) break; set.add(h.key); acc += h.combos }
  return set
}

// ── Situation → range size (in % of all hands) ──────────────────────────────
// RFI open width as a function of how many players still act behind the hero
// (blinds included). Fewer players behind → open wider. This auto-adapts to ANY
// table size: heads-up, short-handed, 6-max or full-ring all fall out of it.
// NOTE the dip at 1 (SB) vs 2 (BTN): the SB is the only "1 behind" spot and it
// plays the whole hand OUT OF POSITION, so even though it steals wide it should
// be a touch TIGHTER than the in-position button (raise-only). That OOP penalty
// is why this isn't strictly monotonic in players-behind — position matters too.
const OPEN_BY_BEHIND: Record<number, number> = {
  0: 60, // BB option (everyone folded to BB) — wide "playable" set
  1: 49, // blind battle: SB folded-to (1 behind + dead money) but OOP → steal, ≤ BTN
  2: 52, // button: 2 blinds behind AND in position the whole hand → widest opener
  3: 31, // cutoff
  4: 24,
  5: 20,
  6: 16,
  7: 13,
  8: 11,
  9: 9,  // full-ring UTG
}
function openPctByBehind(behind: number): number {
  if (behind <= 0) return OPEN_BY_BEHIND[0]
  return OPEN_BY_BEHIND[Math.min(behind, 9)] ?? 11
}
// Fallback open % by label (used if the caller can't supply playersBehind).
const OPEN_PCT: Record<string, number> = {
  UTG: 15, 'UTG+1': 16, MP: 18, 'MP+1': 19, HJ: 22, CO: 28, BTN: 52, SB: 49, BB: 60, 'BTN/SB': 49,
}
export interface RangeOpts {
  effBB?: number        // effective stack in big blinds
  raiseToBB?: number    // size of the open we're facing (in BB)
  multiway?: boolean    // other players already in the pot
  vsOpenerPos?: string  // position of the player who opened into us (vs-open only)
  reRaiseRatio?: number // vs-3bet: 3-bet size ÷ the open size (3 ≈ standard)
  threeBettorIP?: boolean // vs-3bet: the 3-bettor acts AFTER us postflop (cold 3-bet) → flat tighter
  icmTighten?: number   // tournament ICM: <1 shrinks the gambling ranges near the bubble / pay jumps
  closingAction?: boolean // hero is LAST to act preflop (BB) → can defend by price
  potOdds?: number      // toCall / (pot + toCall) — drives the closing-action defense width
  numCallers?: number   // squeeze: cold-callers already in — each extra one tightens the re-jam
  heroIP?: boolean      // vs-4bet: hero acts AFTER the 4-bettor postflop (flats only make sense IP)
  raiserLevel?: number  // vs-4bet: bot level of the 4-bettor (1 Amateur → a 4-bet is pure value)
}

// Action map for every hand in the grid, for a given scenario + hero position.
// `playersBehind` (players still to act after the hero) adapts RFI width to the
// table size; `opts` tunes for stack depth, raise size and multiway.
export function buildRangeMap(scenario: Scenario, position: string, playersBehind?: number, opts: RangeOpts = {}): Map<string, RangeAction> {
  const map = new Map<string, RangeAction>()
  // Short-stack overlay: shallow effective stacks → SHOVE-or-fold (no postflop).
  // Applies to opening / iso / facing-an-open / squeeze; the 'raise' cell means
  // ALL-IN here. Facing an actual jam is handled separately (buildJamCallMap).
  const icm = opts.icmTighten ?? 1
  // Cold-callers already in the pot (squeeze): each one kills fold-equity and adds a
  // range that can call/dominate, so the re-jam tightens with the count. Default to the
  // multiway flag when the exact count isn't supplied (a squeeze always has ≥1 caller).
  const nc = Math.max(1, opts.numCallers ?? (opts.multiway ? 2 : 1))
  const pb = opts.effBB !== undefined ? pushBucket(opts.effBB) : null
  if (pb && (scenario === 'rfi' || scenario === 'iso' || scenario === 'vsopen' || scenario === 'squeeze')) {
    // Jamming OVER a raiser is much tighter than an open-jam steal: you get called by
    // a real raising range, not the blinds. A SQUEEZE jam over a raise + caller(s) is
    // tighter still — and over an open + 2 CALLERS there's almost no fold-equity (the
    // callers are often priced-in/committed) and your weak aces are dominated, so it
    // collapses toward the premiums (A9s is a FOLD there, not a "jam or you're leaking").
    const sqCtx = nc >= 3 ? 0.24 : nc === 2 ? 0.30 : 0.42
    const ctx = scenario === 'vsopen' ? 0.8 : scenario === 'squeeze' ? sqCtx : 1
    let shove = trimWeakest(pushFoldRange(opts.effBB!, playersBehind, position), icm * ctx) // tighter near the bubble + over a raiser
    // Micro-stack open-jam: pushBucket is flat below 8bb, but at 1–5bb you have NO fold
    // equity left and are committed, so the jam widens toward ANY TWO. Widen the open
    // (rfi/iso) shove to a stack-based width (ICM can't save a 1bb stack by folding).
    const eff = opts.effBB!
    if (eff <= 5 && (scenario === 'rfi' || scenario === 'iso')) {
      const widePct = eff <= 1.5 ? 100 : eff <= 2.5 ? 88 : eff <= 3.5 ? 72 : 56
      const target = (widePct / 100) * TOTAL_COMBOS
      let acc = 0; const wide = new Set(shove)
      wide.forEach(k => { acc += combosOfKey(k) })
      for (const h of RANKED) { if (acc >= target) break; if (!wide.has(h.key)) { wide.add(h.key); acc += h.combos } }
      shove = wide
    }
    for (const h of RANKED) map.set(h.key, shove.has(h.key) ? 'raise' : 'fold')
    return map
  }
  // ── RE-SHOVE (3-bet jam) zone — 14..25bb FACING AN OPEN/SQUEEZE. At these depths a
  // small 3-bet over-commits (you can't fold to a 4-bet jam) and flatting OOP plays a
  // low-SPR pot badly, so the standard MTT play is JAM-or-FOLD: the opener's dead money
  // + fold equity make a 3-bet shove +EV. Width tightens with depth & ICM, and widens
  // vs a late/wide opener (weaker calling range, more fold equity). 'raise' = ALL-IN.
  if (opts.effBB !== undefined && opts.effBB > 13 && opts.effBB <= 27 && (scenario === 'vsopen' || scenario === 'squeeze')) {
    const e = opts.effBB
    let pct = e <= 16 ? 20 : e <= 19 ? 16 : e <= 22 ? 12 : e <= 25 ? 9 : 7.5
    if (scenario === 'squeeze') pct *= nc >= 3 ? 0.45 : nc === 2 ? 0.55 : 0.72   // each extra caller → tighter
    const openerW = opts.vsOpenerPos ? openPctFor(opts.vsOpenerPos) : 25 // vs a wide late open → re-shove wider
    pct *= Math.max(0.75, Math.min(1.4, openerW / 25))
    pct *= icm                                                          // ICM: tighter near the bubble / pay jumps
    pct = Math.max(3, pct)
    const target = (pct / 100) * TOTAL_COMBOS
    const jam = new Set<string>(); let acc = 0
    for (const k of JAM_PRIORITY) { if (acc >= target) break; jam.add(k); acc += combosOfKey(k) }
    if (acc < target) for (const h of RANKED) { if (acc >= target) break; if (!jam.has(h.key)) { jam.add(h.key); acc += h.combos } }
    for (const h of RANKED) map.set(h.key, jam.has(h.key) ? 'raise' : 'fold') // 'raise' = re-shove ALL-IN
    return map
  }
  if (scenario === 'rfi') {
    // Reference RFI chart lookup (real ranges), not a heuristic top-% cut.
    const raise = rfiRange(playersBehind, position)
    for (const h of RANKED) map.set(h.key, raise.has(h.key) ? 'raise' : 'fold')
  } else if (scenario === 'iso') {
    // Limpers in front → iso-raise a value range (raise or fold, no light bluffs).
    const raise = isoRange(playersBehind, position)
    for (const h of RANKED) map.set(h.key, raise.has(h.key) ? 'raise' : 'fold')
  } else if (scenario === 'vsopen' || scenario === 'squeeze') {
    // vs-open: polarized 3-bet + flat band (sizing trims bluffs & flats vs a big
    // open). squeeze: open + caller(s) → polarized & multiway, tiny flat.
    const chart = scenario === 'squeeze' ? squeezeChart(position) : vsOpenChart(position, opts.vsOpenerPos)
    const openBB = opts.raiseToBB ?? 2.5
    // Stack depth gates the flat/set-mine band: deep (100bb) → flat ALL pairs &
    // suited speculatives for implied odds; shallow → no set-mining (tighter).
    const depthCall = opts.effBB === undefined ? 1 : opts.effBB >= 40 ? 1 : opts.effBB >= 30 ? 0.85 : opts.effBB >= 22 ? 0.6 : 0.4
    const bluffFrac = (scenario === 'squeeze' ? 1 : openBB <= 2.8 ? 1 : openBB <= 4 ? 0.6 : openBB <= 5.5 ? 0.3 : 0) * icm
    const callKeep = (scenario === 'squeeze' ? 1 : openBB <= 2.8 ? 1 : openBB <= 4 ? 0.85 : openBB <= 5.5 ? 0.7 : 0.5) * icm * depthCall
    const bluffs = new Set(chart.bluff.slice(0, Math.round(chart.bluff.length * bluffFrac)))
    let call = trimWeakest(chart.call, callKeep)
    // CLOSING THE ACTION (BB, no one behind) with a price → defend BY POT ODDS: the
    // cheaper the call, the wider you defend (you close so you can't get raised, and
    // the dead money in a multiway pot gives a huge price). Never tighter than chart.
    if (opts.closingAction && opts.potOdds !== undefined && opts.potOdds > 0) {
      const po = opts.potOdds
      // Defend the BB BY POT ODDS — the cheaper the call, the WIDER (you close the action so
      // you can't be raised, and the dead money in a multiway pot is a huge price). Solvers
      // defend the BB extremely wide vs a small open; at ~8:1 that's most hands.
      let pw = po <= 0.10 ? 82 : po <= 0.14 ? 72 : po <= 0.18 ? 58 : po <= 0.25 ? 44 : po <= 0.33 ? 32 : 22
      if (opts.multiway) pw *= 0.9  // dead money keeps it wide; only a small realization discount
      call = new Set([...call, ...topByPct(pw)])
      // Raw strength under-rates the PLAYABLE speculatives (implied odds / straights): at a
      // cheap close also defend EVERY suited hand, EVERY pair, and offsuit connectors/1-gappers
      // (65o, 76o, 97o…) — they flop straights & two pair and you're getting a great price.
      if (po <= 0.15) {
        for (const h of RANKED) {
          if (call.has(h.key)) continue
          const pair = h.key.length === 2
          const suited = h.key.endsWith('s')
          const conn = h.key.endsWith('o') && (RVAL[h.key[0]] - RVAL[h.key[1]]) <= 2
          if (pair || suited || conn) call.add(h.key)
        }
      }
    }
    for (const h of RANKED) {
      const a: RangeAction = chart.value.has(h.key) || bluffs.has(h.key) ? '3bet'
        : call.has(h.key) ? 'call' : 'fold'
      map.set(h.key, a)
    }
  } else if (scenario === 'vs4bet') {
    // Facing a 4-bet (after our 3-bet). The "4bet" cell here is a 5-BET ALL-IN. Depth
    // decides whether a flat even exists: shallow, a call commits you anyway → jam or
    // fold; deeper, only the very top jams and a few hands flat — and a flat needs
    // POSITION (OOP you play a bloated, low-SPR pot without the initiative).
    const eff = opts.effBB ?? 100
    const ip = opts.heroIP ?? ['BTN', 'BTN/SB', 'CO'].includes(position)
    const jam = new Set<string>(), call = new Set<string>()
    if (eff <= 40) {
      ;['AA', 'KK', 'QQ', 'AKs', 'AKo'].forEach(k => jam.add(k))
    } else if (eff <= 80) {
      ;['AA', 'KK', 'QQ', 'AKs'].forEach(k => jam.add(k))
      if (ip) call.add('AKo')
    } else {
      ;['AA', 'KK', 'AKs'].forEach(k => jam.add(k))
      call.add('QQ')                 // QQ continues either way (a tight call OOP)…
      if (ip) call.add('AKo')        // …AKo only with position
    }
    // An AMATEUR's 4-bet is pure value (the fish never 4-bets light: QQ+) → AK is
    // flipping at best against it — out of the jam and flat ranges.
    if (opts.raiserLevel === 1) { jam.delete('AKs'); jam.delete('AKo'); call.delete('AKo') }
    // ICM (bubble / pay jumps): the marginal jams and every flat go first.
    if (icm < 0.9) { jam.delete('AKo'); call.delete('AKo') }
    if (icm < 0.8) { jam.delete('QQ'); call.clear() }
    for (const h of RANKED) map.set(h.key, jam.has(h.key) ? '4bet' : call.has(h.key) ? 'call' : 'fold')
  } else {
    // Reference vs-3bet chart (4-bets + bluffs + flat band). The flat band shrinks
    // with the 3-bet RATIO (small 2× = great price → keep all; big 3.5×+ → trim),
    // with how much is committed (absolute size / SPR), stack depth, and whether
    // the 3-bettor is IN POSITION (cold 3-bet → we're OOP → flat tighter).
    const chart = vs3betChart(position)
    const ratio = opts.reRaiseRatio ?? 3
    const ratioFactor = ratio <= 2.2 ? 1.0 : ratio <= 2.6 ? 0.92 : ratio <= 3.2 ? 0.85 : ratio <= 4 ? 0.7 : 0.55
    const threebetBB = opts.raiseToBB ?? ratio * 2.5
    const commitFactor = threebetBB >= 25 ? 0.7 : threebetBB >= 15 ? 0.85 : 1
    const depthFactor = opts.effBB === undefined ? 1 : opts.effBB < 25 ? 0.5 : 1
    const ipFactor = opts.threeBettorIP ? 0.7 : 1
    const callKeep = Math.max(0.2, ratioFactor * commitFactor * depthFactor * ipFactor * icm * (opts.multiway ? 0.7 : 1))
    const call = trimWeakest(chart.call, callKeep)
    for (const h of RANKED) {
      const a: RangeAction = chart.value.has(h.key) || chart.bluff.includes(h.key) ? '4bet'
        : call.has(h.key) ? 'call' : 'fold'
      map.set(h.key, a)
    }
    // MULTIWAY 3-bet pot: a cold-caller put DEAD MONEY in and the pot is now 3-way, so
    // set-mining medium pairs is +EV AT DEPTH (you flop a set ~1/8 and the bloated pot pays
    // you off). The blanket multiway trim above wrongly drops exactly those pairs — add them
    // back as CALLS when deep AND there's no ICM pressure (near the bubble we keep folding,
    // and short stacks lack the implied odds to set-mine).
    if (opts.multiway && (opts.effBB ?? 100) >= 40 && icm >= 0.98) {
      for (const pk of ['99', '88', '77', '66']) if (map.get(pk) === 'fold') map.set(pk, 'call')
    }
  }
  return map
}

// Facing one or more ALL-IN jams pre-flop you can only CALL or FOLD — there is no
// flat-behind and no re-raise. The call-off range is a tight premium block: looser
// when short (you're getting a price) and MUCH tighter for each extra all-in (more
// ranges to beat, and you can't realise position). Replaces the misleading vs-3bet
// "flat band" (you'd never flat 55/KQs vs two 100bb jams).
// Call-off PRIORITY order (≈ equity vs a jamming range, strongest first). Unlike
// the open-playability score, AK/AQ rank ABOVE medium pairs here (a topByPct on
// comboScore would keep JJ but drop AKs, which is wrong vs a jam).
const JAM_PRIORITY = [
  'AA','KK','QQ','AKs','AKo','JJ','AQs','TT','AQo','AJs','KQs','99','AJo','ATs','KJs','KQo','88',
  'KTs','QJs','A9s','77','ATo','JTs','KJo','A8s','QTs','A5s','66','A7s','K9s','A4s','A6s','QJo',
  'A3s','KTo','A2s','55','T9s','JTo','Q9s','J9s','QTo','K8s','44','98s','A9o','K7s','33','T8s','22',
  '87s','A8o','Q8s','K9o','97s','J8s','76s','T7s','65s','A7o','Q9o','86s','54s','K6s','75s',
]
function combosOfKey(k: string): number { return k.length === 2 ? 6 : (k[2] === 's' ? 4 : 12) }
// Who jammed and from which spot (filled by spotContext): lets the call-off use the
// range that player ACTUALLY jams there instead of a generic top-x%.
export interface JamContext {
  raiseLevel?: number    // genuine preflop raises incl. the jam (1 open-jam, 2 3-bet jam, 3 4-bet jam, 4 5-bet jam)
  potOdds?: number       // price of the call (capped to the hero's stack)
  jammer?: { position: string; level: number; priorRaises: number; priceBB: number; live?: boolean }
}

// A 169-key range (per-combo weight) → the exact weighted combos it contains.
const SUIT4 = ['♠', '♥', '♦', '♣'] as const
export function rangeToCombos(range: Record<string, number>): { cards: [Card, Card]; w: number }[] {
  const out: { cards: [Card, Card]; w: number }[] = []
  for (const key in range) {
    const w = range[key]
    if (!(w > 0)) continue
    const r1 = key[0], r2 = key[1]
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
      if (key.length === 2 ? b <= a : key.endsWith('s') ? a !== b : a === b) continue
      out.push({ cards: [{ rank: r1, suit: SUIT4[a] }, { rank: r2, suit: SUIT4[b] }], w })
    }
  }
  return out
}
// The hands a bot jams in that spot, as exact weighted combos (the bots' own policy).
function jammerCombos(j: NonNullable<JamContext['jammer']>): { cards: [Card, Card]; w: number }[] {
  const tier = Math.max(1, Math.min(3, j.level || 2))
  const posBonus = POS_BONUS[j.position] ?? 0.75
  const range: Record<string, number> = {}
  for (const h of RANKED) {
    const rep1: Card = { rank: h.key[0], suit: '♠' }, rep2: Card = { rank: h.key[1], suit: h.key.endsWith('s') ? '♠' : '♥' }
    const w = preflopProbs(preflopStrength(rep1, rep2), posBonus, j.priorRaises, tier, 1, j.priceBB, { key: h.key, live: j.live }).aggr
    if (w > 0) range[h.key] = w
  }
  return rangeToCombos(range)
}
const JAM_EQ_CACHE = new Map<string, Map<string, RangeAction>>()

export function buildJamCallMap(effBB: number, numAllIn: number, icmTighten = 1, raiserBehind = false, jam: JamContext = {}): Map<string, RangeAction> {
  // A single 4-bet+ jam (deep, the jammer faced ≥2 raises): call ONLY with the equity
  // the price demands vs the hands that player really jams there. A generic top-3% kept
  // QQ/AK/JJ calling a bot's AA-KK 5-bet shove (~18% / ~13% equity vs ~40% needed).
  if (numAllIn === 1 && jam.jammer && jam.jammer.priorRaises >= 2 && jam.potOdds !== undefined && jam.potOdds > 0) {
    const need = Math.min(0.95, jam.potOdds / Math.max(0.5, icmTighten) + (raiserBehind ? 0.08 : 0))
    const ck = [jam.jammer.position, jam.jammer.level, jam.jammer.priorRaises, Math.round(jam.jammer.priceBB), jam.jammer.live ? 'L' : '', Math.round(need * 100)].join('|')
    const hit = JAM_EQ_CACHE.get(ck)
    if (hit) return hit
    const range = jammerCombos(jam.jammer)
    const map = new Map<string, RangeAction>()
    for (const h of RANKED) map.set(h.key, 'fold')
    // Walk the call-off priority (≈ equity order) and stop after a run of folds.
    let misses = 0
    for (const k of JAM_PRIORITY) {
      if (misses >= 3) break
      const hole: Card[] = [{ rank: k[0], suit: '♠' }, { rank: k[1], suit: k.endsWith('s') ? '♠' : '♥' }]
      if (equityVsCombos(hole, range, 500) >= need) { map.set(k, 'call'); misses = 0 } else misses++
    }
    JAM_EQ_CACHE.set(ck, map)
    return map
  }
  let pct = effBB <= 10 ? 42 : effBB <= 18 ? 22 : effBB <= 30 ? 13 : effBB <= 50 ? 8 : effBB <= 80 ? 5 : 3.2
  pct *= Math.pow(0.52, Math.max(0, numAllIn - 1))   // each extra jam ~halves the call-off
  pct *= icmTighten                                  // ICM: calling-off tighter near the bubble / pay jumps
  // A live raiser/squeezer is still to act behind you (you don't close the action):
  // their range is stronger and they can re-jam over your call → tighten hard.
  if (raiserBehind) pct *= 0.55
  pct = Math.max(1.2, Math.min(95, pct))             // never below the very top (AA/KK/QQ)
  // A deep 5-bet+ shove with no read on the jammer: still only the very top calls (KK+).
  if ((jam.raiseLevel ?? 0) >= 4 && effBB >= 60) pct = Math.min(pct, 0.9)   // = AA + KK (12 combos)
  const target = (pct / 100) * TOTAL_COMBOS
  const call = new Set<string>()
  let acc = 0
  for (const k of JAM_PRIORITY) { if (acc >= target) break; call.add(k); acc += combosOfKey(k) }
  // Very wide (short-stack) call-offs: top up by playability for the long tail.
  if (acc < target) for (const h of RANKED) { if (acc >= target) break; if (!call.has(h.key)) { call.add(h.key); acc += h.combos } }
  const map = new Map<string, RangeAction>()
  for (const h of RANKED) map.set(h.key, call.has(h.key) ? 'call' : 'fold')
  return map
}

// Cumulative % of all combos at which a hand enters the open ranking (0..100).
// Lets callers tell a "borderline a touch too loose" open from a real punt.
export function handOpenRank(key: string): number {
  let acc = 0
  for (const h of RANKED) { acc += h.combos; if (h.key === key) return (acc / TOTAL_COMBOS) * 100 }
  return 100
}
// The RFI open width (%) used for a given position / players-behind — mirrors the
// logic inside buildRangeMap so a critique can measure how far off an open was.
export function openPctFor(position: string, playersBehind?: number): number {
  return playersBehind !== undefined ? openPctByBehind(playersBehind) : (OPEN_PCT[position] ?? 18)
}

// Canonical hand key (e.g. "AKs", "QQ", "T9o") from two cards.
export function handKeyFromCards(
  c1: { rank: string; suit: string },
  c2: { rank: string; suit: string }
): string {
  if (c1.rank === c2.rank) return c1.rank + c2.rank
  const hi = RVAL[c1.rank] >= RVAL[c2.rank] ? c1 : c2
  const lo = RVAL[c1.rank] >= RVAL[c2.rank] ? c2 : c1
  return hi.rank + lo.rank + (c1.suit === c2.suit ? 's' : 'o')
}

// The grid cell key for row i / col j (suited upper-right, offsuit lower-left).
export function cellKey(i: number, j: number): string {
  if (i === j) return GRID_RANKS[i] + GRID_RANKS[i]
  if (i < j) return GRID_RANKS[i] + GRID_RANKS[j] + 's'
  return GRID_RANKS[j] + GRID_RANKS[i] + 'o'
}

/** vs-4bet: the "4bet" action is a 5-bet ALL-IN. */
export const FIVE_BET_LABEL = '5-BET ALL-IN'
export const ACTION_LABEL: Record<RangeAction, string> = {
  raise: 'OPEN / RAISE', '3bet': '3-BET', '4bet': '4-BET', call: 'CALL', fold: 'FOLD',
}
// i18n keys (resolved with t() at the call site — this lib stays UI-framework-free).
export const SCENARIO_LABEL: Record<Scenario, string> = {
  rfi: 'scen.rfi', iso: 'scen.iso', vsopen: 'scen.vsopen', squeeze: 'scen.squeeze', vs3bet: 'scen.vs3bet', vs4bet: 'scen.vs4bet',
}
