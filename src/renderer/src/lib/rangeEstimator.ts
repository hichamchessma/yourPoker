// ─────────────────────────────────────────────────────────────────────────────
// Live opponent RANGE ESTIMATION engine.
//   • Each player starts with the full set of hands (weighted by combos).
//   • Every action multiplies each hand's weight by P(action | hand), computed
//     from the SAME parametric policy the bots use (their tier + mood) and the
//     hand's strength on the current board → an honest, AI-derived range.
//   • Output: a 13×13 frequency heatmap + a one-line "what changed" summary
//     (polarised / capped / tightened / widened) with multiway context.
// Heuristic but coherent with the bot brains — not a solver.
// ─────────────────────────────────────────────────────────────────────────────

import i18n from '../i18n'
import { diagnoseSpot } from './postflopAdvisor'
const tt = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string

export const RANKS = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2']
const RV: Record<string, number> = { A: 14, K: 13, Q: 12, J: 11, T: 10, '9': 9, '8': 8, '7': 7, '6': 6, '5': 5, '4': 4, '3': 3, '2': 2 }

export interface Card { rank: string; suit: string }
export type ActCat = 'fold' | 'check' | 'call' | 'aggr'
export type RangeWeights = Record<string, number> // handKey -> weight (0..combos)

// ── Hand catalog (169 types) ────────────────────────────────────────────────
interface HandType { key: string; combos: number; rep: [Card, Card] }
const HANDS: HandType[] = (() => {
  const out: HandType[] = []
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 13; j++) {
      if (i === j) {
        out.push({ key: RANKS[i] + RANKS[i], combos: 6, rep: [{ rank: RANKS[i], suit: '♠' }, { rank: RANKS[i], suit: '♥' }] })
      } else if (i < j) {
        out.push({ key: RANKS[i] + RANKS[j] + 's', combos: 4, rep: [{ rank: RANKS[i], suit: '♠' }, { rank: RANKS[j], suit: '♠' }] })
      } else {
        out.push({ key: RANKS[j] + RANKS[i] + 'o', combos: 12, rep: [{ rank: RANKS[j], suit: '♠' }, { rank: RANKS[i], suit: '♥' }] })
      }
    }
  }
  // de-dupe (offsuit keys generated twice above)
  const seen = new Set<string>()
  return out.filter(h => (seen.has(h.key) ? false : (seen.add(h.key), true)))
})()
export const HAND_KEYS = HANDS.map(h => h.key)

const CAT_STRENGTH = [0.08, 0.42, 0.68, 0.80, 0.86, 0.91, 0.96, 0.99, 1.0]
// CANONICAL made-hand strength (0..1) — the single source used by the live bots, the
// sim bots AND the range estimator, so a hand is never worth more to one than the other.
// It uses the coach's DEMOTED read (diagnoseSpot): a hand that lives entirely on the
// BOARD — trips on a 9-9-9 flop, a two pair leaning on the board's pair — is SHARED by
// everyone (a chop), not strength. Without the demotion every bot "has the board",
// clears the value-raise bar, and they jam a chopped hand into each other.
// Memo: the estimator evaluates all 169 representative hands on EVERY observed action,
// while the board only changes once per street → after the first action of a street every
// lookup is a cache hit. Keyed by board+hand, and the function is pure, so the cache can
// never hand back a wrong answer (it's reset as soon as the board differs).
let msBoardKey = ''
let msCache = new Map<string, number>()
export function madeStrength(hole: Card[], board: Card[]): number {
  if (hole.length < 2) return 0.08
  const bKey = board.map(c => c.rank + c.suit).join('')
  if (bKey !== msBoardKey) { msBoardKey = bKey; msCache = new Map() }
  const hKey = hole[0].rank + hole[0].suit + hole[1].rank + hole[1].suit
  const hit = msCache.get(hKey)
  if (hit !== undefined) return hit
  const d = diagnoseSpot(hole, board)
  // PLAYING THE BOARD at the river (the hole cards add nothing) → it's a chop, no edge:
  // never value-bet/raise it. diagnoseSpot demotes board pairs/trips/fulls but NOT board
  // straights/flushes, so those are covered by its playsBoard flag (already computed there
  // — recomputing best7 here doubled the cost of the hottest loop in the app).
  const v = d.playsBoard ? 0.20
    : d.effCat !== 1 ? (CAT_STRENGTH[d.effCat] ?? 0.08)
    // One pair → refine by overpair / top / second / weak.
    : d.effPair === 'overpair' ? 0.62 : d.effPair === 'top' ? 0.55 : d.effPair === 'second' ? 0.42 : 0.32
  msCache.set(hKey, v)
  return v
}
export function hasStrongDraw(hole: Card[], board: Card[]): boolean {
  if (board.length >= 5 || board.length < 3) return false
  const all = [...hole, ...board]
  const bs: Record<string, number> = {}; all.forEach(c => (bs[c.suit] = (bs[c.suit] ?? 0) + 1))
  // A flush DRAW requires the HAND to hold a card of that suit — 4 of a suit sitting
  // ENTIRELY on the board is a board flush, not this hand's draw (phantom-draw bug:
  // every player 'had a draw' on a 4-flush board and semi-bluffed/called with air).
  if (Object.entries(bs).some(([s, n]) => n === 4 && hole.some(h => h.suit === s))) return true
  const vals = new Set(all.map(c => RV[c.rank])); if (vals.has(14)) vals.add(1)
  for (let lo = 1; lo <= 10; lo++) { let c = 0; for (let k = lo; k < lo + 5; k++) if (vals.has(k)) c++; if (c === 4 && (!vals.has(lo) || !vals.has(lo + 4))) return true }
  return false
}
// Position bonus feeding preflopProbs' open width (openTh). When folded to, the SB is
// a STEAL seat (only the BB behind + dead money), so it opens nearly as wide as the
// button -- not like an early seat. Single source for the bots, the sim and the
// replay critique, which each used to carry their own copy.
export const POS_BONUS: Record<string, number> = {
  'BTN': 1.00, 'BTN/SB': 1.00, 'CO': 0.88, 'HJ': 0.78,
  'MP': 0.72, 'MP+1': 0.72, 'UTG': 0.62, 'UTG+1': 0.65, 'SB': 0.95, 'BB': 0.82,
}

// Chen formula — a fine-grained, widely-used preflop hand ranking (~ -1 … 20).
// Far more resolution than a coarse chart, so position-based thresholds map to
// realistic range widths. The ONLY copy: GamePage's bots import it from here.
export function preflopStrength(c1: Card, c2: Card): number {
  const r1 = RV[c1.rank] ?? 2, r2 = RV[c2.rank] ?? 2
  const hi = Math.max(r1, r2), lo = Math.min(r1, r2)
  const val = (r: number) => r === 14 ? 10 : r === 13 ? 8 : r === 12 ? 7 : r === 11 ? 6 : r / 2
  if (r1 === r2) return Math.max(5, val(hi) * 2)            // pair
  let s = val(hi)
  if (c1.suit === c2.suit) s += 2                            // suited bonus
  const gap = hi - lo - 1                                    // cards between
  if (gap === 1) s -= 1; else if (gap === 2) s -= 2; else if (gap === 3) s -= 4; else if (gap >= 4) s -= 5
  if (hi - lo <= 2 && hi < 12) s += 1                        // straight bonus (both below Q)
  return s                                                   // unrounded → finer thresholds
}

// ── Bot policy params (mirror of the in-game bot tiers) ──────────────────────
export interface PolicyParams { betValue: number; betFreqStrong: number; semiBluff: number; bluff: number; raiseValue: number; callEdge: number; spew: number }
const TIER: Record<number, PolicyParams> = {
  1: { betValue: 0.62, betFreqStrong: 0.70, semiBluff: 0.15, bluff: 0.05, raiseValue: 0.82, callEdge: -0.06, spew: 0.10 },
  2: { betValue: 0.55, betFreqStrong: 0.86, semiBluff: 0.55, bluff: 0.08, raiseValue: 0.78, callEdge: 0.07, spew: 0 },
  3: { betValue: 0.52, betFreqStrong: 0.92, semiBluff: 0.66, bluff: 0.13, raiseValue: 0.74, callEdge: 0.04, spew: 0 },
}
export function policyFor(tier: number, human: boolean, mood = 0): PolicyParams {
  const base = { ...(TIER[Math.max(1, Math.min(3, tier))] ?? TIER[2]) }
  if (!human) return base
  const p = { ...TIER[2] }
  const tilt = Math.max(0, -mood), conf = Math.max(0, mood)
  p.betValue -= conf * 0.04
  p.bluff += tilt * 0.24 + conf * 0.05
  p.semiBluff += tilt * 0.15
  p.callEdge -= tilt * 0.13
  p.raiseValue -= tilt * 0.08
  p.spew = tilt * 0.30
  return p
}

// ── Pre-flop policy BY RAISE LEVEL — SHARED by the bots (decideBotAction) and the
//    range estimator, so a player's shown range always matches how the bots play.
//    priorRaises = number of raises already made this street before the player acts:
//      0 = unopened (RFI / limped) · 1 = vs an open · 2 = vs a 3-bet · ≥3 = vs a 4-bet+.
//    `psv` is the raw 1..10 hand-chart value (preflopStrength).
// Extra preflop context: the hand's 169 key (some ranges are hand-specific, e.g. a Pro
// 4-bets AKs but not AKo), the "live" table dynamic (Marrakech-style low-stakes live game)
// and the number of limpers already in.
export interface PreflopStyle {
  key?: string; live?: boolean; limpers?: number
  /** Open chart shift: +1 = open like one position later (maniac), −1 = one earlier (nit). */
  openShift?: number
  /** Price of the call: amount to call / (pot + amount to call). Lets a big re-jam be
   *  called on the pot odds (pot-committed) instead of on hand strength alone. */
  potOdds?: number
  /** Effective stack (BB) vs the raiser — the premium lock holds up to 120bb. */
  effBB?: number
}

// Never-fold premiums vs a 3-bet / 4-bet (shove or not) up to 120bb effective: whatever
// the profile, AA-QQ and AK are never folded to a re-raise (a "Solid" bot used to 3-bet
// AKo at 46bb and fold it to the 4-bet jam for a ~3:1 price).
const PREMIUM_LOCK = new Set(['AA', 'KK', 'QQ', 'AKs', 'AKo'])
const PREMIUM_LOCK_MAX_BB = 120
// Equity of the next value tier vs a re-jam range (QQ+, AK + some JJ-TT / AQ / A5s
// bluffs). Against a BIG re-raise these call when the pot odds are good enough
// (pot-committed) — the pure 3-bet bluffs (A2s-A5s, KJo…) aren't listed: they fold.
const JAM_CALL_EQ: Record<string, number> = {
  JJ: 0.45, TT: 0.40, '99': 0.36, '88': 0.34, AQs: 0.40, AQo: 0.37, AJs: 0.36, AJo: 0.33, KQs: 0.35, ATs: 0.34, KQo: 0.32,
}
// A re-raise this big (in BB to call) is a call-OFF decision: pot odds, not flat ranges.
const CALL_OFF_BB = 18
// ── RAISE-FIRST-IN charts by position (8-9 max) ──────────────────────────────
// A Chen threshold can't tell A2s from KJs: it opened A2s+ from UTG. The unopened-pot OPEN
// (no limper in) now reads these charts; flats, 3-bets, isos and limps keep the Chen scale.
// Widths: UTG ≈ 12 %, UTG+1 ≈ 14 %, MP ≈ 17 %, HJ ≈ 22 %, CO ≈ 29 %, BTN ≈ 45 %, SB = CO.
const RV_ORDER = 'AKQJT98765432'
/** Expand a range string ("77+, ATs+, A5s-A2s, KTo+, 98s") into hand keys. */
export function expandRange(str: string): Set<string> {
  const out = new Set<string>(), ix = (r: string) => RV_ORDER.indexOf(r)
  for (const raw of str.split(',').map(x => x.trim()).filter(Boolean)) {
    const plus = raw.endsWith('+'), [a, b] = raw.replace('+', '').split('-')
    if (a.length === 2) {                                         // pairs
      const hi = ix(a[0]), lo = b ? ix(b[0]) : hi
      const from = plus ? 0 : Math.min(hi, lo), to = Math.max(hi, lo)
      for (let i = from; i <= to; i++) out.add(RV_ORDER[i] + RV_ORDER[i])
      continue
    }
    const h = a[0], suf = a[2], k1 = ix(a[1]), k2 = b ? ix(b[1]) : k1
    const from = plus ? ix(h) + 1 : Math.min(k1, k2), to = Math.max(k1, k2)
    for (let i = from; i <= to; i++) out.add(h + RV_ORDER[i] + suf)
  }
  return out
}
const OPEN_CHART_SRC: [string, string][] = [
  ['UTG',   '77+, ATs+, A5s, KTs+, QTs+, JTs, T9s, 98s, AJo+, KJo+'],
  ['UTG+1', '66+, A9s+, A5s, KTs+, QTs+, JTs, T9s, 98s, AJo+, KJo+, QJo'],
  ['MP',    '55+, A9s+, A5s, K9s+, Q9s+, J9s+, T9s, 98s, 87s, ATo+, KTo+, QJo'],
  ['HJ',    '44+, A8s+, A5s-A2s, K9s+, Q9s+, J9s+, T8s+, 98s, 87s, 76s, ATo+, KTo+, QTo+, JTo'],
  ['CO',    '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 65s, 54s, A8o+, K9o+, QTo+, JTo, T9o'],
  ['BTN',   '22+, A2s+, K2s+, Q5s+, J7s+, T7s+, 96s+, 85s+, 74s+, 64s+, 53s+, 43s, A2o+, K8o+, Q9o+, J9o+, T8o+, 98o'],
]
export const OPEN_CHARTS: Record<string, Set<string>> = Object.fromEntries(OPEN_CHART_SRC.map(([k, v]) => [k, expandRange(v)]))
const OPEN_LADDER = OPEN_CHART_SRC.map(([k]) => k)
/** The open chart for a seat, from its position bonus (SB opens like the CO; a fish opens one
 *  position wider — the shark / pro play the chart). */
export function openChartFor(posBonus: number, widen = 0): Set<string> {
  const b = posBonus >= 0.975 ? 'BTN' : posBonus >= 0.915 ? 'CO' /* SB */ : posBonus >= 0.85 ? 'CO' : posBonus >= 0.8 ? 'CO'
    : posBonus >= 0.75 ? 'HJ' : posBonus >= 0.68 ? 'MP' : posBonus >= 0.635 ? 'UTG+1' : 'UTG'
  const i = Math.max(0, Math.min(OPEN_LADDER.length - 1, OPEN_LADDER.indexOf(b) + widen))
  return OPEN_CHARTS[OPEN_LADDER[i]]
}

// J9o, T9o, Q9o, K9o, 98o… = offsuit, no ace, second card below T (KJo / QJo / KTo / QTo / JTo stay broadway)
const OFFSUIT_MEDIUM = /^[KQJT98765432][98765432]o$/, OFFSUIT_MEDIUM_PENALTY = 0.4
const ISO_TIGHT = 0.5, ISO_TIGHT_PER = 0.25   // iso-raise over limpers: +0.5 Chen, +0.25 per extra limper
export function preflopProbs(psv: number, posBonus: number, priorRaises: number, tier: number, toCall: number, priceBB = 0, st: PreflopStyle = {}): Record<ActCat, number> {
  // Chen-scale thresholds. openTh maps to realistic widths:
  //   UTG≈6.7 (~17%) · HJ≈5.9 (~24%) · CO≈5.3 (~27%) · BTN≈4.7 (~42%).
  // ── Tier PERSONALITY (preflop) ──
  //   Beginner (1) = the FISH: opens wider, OPEN-LIMPS a lot, flat-calls raises too wide
  //   and (almost) never 3-bets. Expert (3) = tighter opens + more 3-bets. Pro (2) = the
  //   solid baseline (no modifier → identical to before). The anti-jam discipline below
  //   still applies to EVERY tier (nobody calls off 100bb with trash).
  const fish = tier === 1, shark = tier === 3
  // LIVE table (Marrakech): recreationals limp / over-limp a lot, call raises wide out of
  // position with dominated hands, and only re-raise with monsters; the regs punish the
  // limpers with WIDER iso-raises.
  const live = !!st.live
  const limpers = st.limpers ?? 0
  const isoWiden = live && !fish && priorRaises <= 0 && limpers > 0 ? 0.6 + 0.25 * Math.min(3, limpers) : 0
  // ISO-RAISE over limpers is TIGHTER than a raise-first-in: the limpers' calling ranges
  // stay in, so the raiser needs hands that play well multiway / dominate a limp range —
  // ~18-25 % from HJ / CO, ~25-32 % on the button (never 32s / 65o). More limpers → tighter.
  // Not on the LIVE preset: there the regs deliberately punish the recreational limpers WIDER.
  const isoTight = !fish && !live && priorRaises <= 0 && limpers > 0 ? ISO_TIGHT + ISO_TIGHT_PER * (Math.min(3, limpers) - 1) : 0
  const openTh = (10.0 - posBonus * 5.3) - (fish ? 0.9 : 0) + (shark ? 0.3 : 0) - isoWiden + isoTight
  const RAISE: Record<ActCat, number> = { fold: 0, check: 0, call: 0, aggr: 1 }
  const CALL: Record<ActCat, number> = { fold: 0, check: 0, call: 1, aggr: 0 }
  const key = st.key ?? ''
  const premium = PREMIUM_LOCK.has(key) && (st.effBB ?? 0) <= PREMIUM_LOCK_MAX_BB
  // Calling off a big re-raise on the pot odds: equity vs a jam range ≥ the price.
  const pricedCallOff = priceBB >= CALL_OFF_BB && st.potOdds !== undefined && (JAM_CALL_EQ[key] ?? 0) >= st.potOdds

  // Unopened pot — open our position range, otherwise check (BB) / fold.
  if (priorRaises <= 0) {
    // RAISING first in (open / iso): offsuit NON-broadway, non-ace hands (J9o, T9o, Q9o, K9o, 98o…)
    // rank BELOW the suited connectors / gappers of the same Chen value — they play badly multiway
    // and are dominated — so the raising range fills with 87s-65s, T8s, 97s before J9o / T9o.
    // Scoped to the raise decision: flat / limp ranges (and everything read from them) are unchanged.
    if (!fish && !live && OFFSUIT_MEDIUM.test(key)) psv -= OFFSUIT_MEDIUM_PENALTY
    if (toCall <= 0) return psv >= openTh ? RAISE : { fold: 0, check: 1, call: 0, aggr: 0 }  // BB option: raise limpers or check free
    // Raise first in (nobody limped): the position CHART; over limpers: the Chen iso threshold.
    const opens = limpers <= 0 && key ? openChartFor(posBonus, (fish ? 1 : 0) + (st.openShift ?? 0)).has(key) : psv >= openTh
    if (opens) {
      // The fish OPEN-LIMPS half of its (non-premium) opening range instead of raising
      // (most of it at a live table).
      if (fish && psv < 11) return live ? { fold: 0, check: 0, call: 0.8, aggr: 0.2 } : { fold: 0, check: 0, call: 0.5, aggr: 0.5 }
      return RAISE                               // raise-first-in over limpers / blinds
    }
    // Below opening strength: the fish LIMPS a wide junk range; pros/experts fold.
    const limp = fish && psv >= openTh - (live ? 4.5 : 3) ? (live ? 0.85 : 0.55) : 0
    return { fold: 1 - limp, check: 0, call: limp, aggr: 0 }
  }

  // vs a single OPEN → 3-bet (value QQ+/AK/strong broadways + a few bluffs) / FLAT / fold.
  if (priorRaises === 1) {
    // A live recreational 3-bets only monsters (QQ+) — when he does, believe him.
    const value3bet = fish && live ? 14 : 10 - (shark ? 0.5 : 0)     // ~ QQ+, JJ, TT, AK, AQs… (expert a touch wider)
    const flatLo = (openTh - 0.5) - (fish ? (live ? 2.5 : 1.2) : 0) + (shark ? 0.4 : 0)   // fish calls wider (much wider live), expert tighter
    // The flat/continue range TIGHTENS with the PRICE: you can flat a 2-3bb open wide,
    // but a big re-raise / ALL-IN (e.g. a 100bb jam) is a CALL-OFF — only strong hands
    // continue. Without this the bots flat-called shoves with trash (87o vs a 100bb jam).
    // jamLift 0 at ≤8bb … 1 at ≥30bb collapses the flat floor up to the premium tier.
    const jamLift = Math.max(0, Math.min(1, (priceBB - 8) / 22))
    const contLo = flatLo + jamLift * Math.max(0, value3bet + 1 - flatLo)
    if (psv >= value3bet) return RAISE
    if (psv >= contLo) {
      // Light 3-bet bluffs: expert most, pro some, FISH never (it just flats).
      const bluff = jamLift < 0.4 && psv < contLo + 1.5 ? (shark ? 0.15 : tier === 2 ? 0.07 : 0) : 0
      return { fold: 0, check: 0, call: 1 - bluff, aggr: bluff }
    }
    return { fold: 1, check: 0, call: 0, aggr: 0 }
  }

  // vs a 3-BET → 4-bet the premiums (by level, below), FLAT the value core (JJ-TT, AK, AQs,
  // suited broadways, suited connectors…), fold the junk. This makes a "call vs
  // 3-bet" range correctly capped & condensed (~9%) instead of a 27%-wide soup.
  if (priorRaises === 2) {
    // 4-bet ranges BY LEVEL: Amateur QQ+ only (pure value) · Pro QQ+, AKs · Expert QQ+,
    // AK + A5s at a polarized frequency (its bluff).
    const k = st.key ?? ''
    const value4 = psv >= 14 || (!fish && k === 'AKs') || (shark && k === 'AKo')
    const flatLoBase = 8 - (fish ? (live ? 2.3 : 1.5) : 0) + (shark ? 0.5 : 0)   // fish pays 3-bets too wide
    // Same call-off tightening for a 3-bet JAM (a normal 3-bet ~8bb doesn't tighten; a
    // 3-bet shove for 30bb+ does → fold the flat core, keep only the call-off premiums).
    const jamLift = Math.max(0, Math.min(1, (priceBB - 18) / 30))
    const flatLo = flatLoBase + jamLift * Math.max(0, 13 - flatLoBase)
    if (value4) return RAISE
    if (premium) return CALL                                       // AK / QQ+ never folds a 3-bet
    if (shark && k === 'A5s' && jamLift < 0.4) return { fold: 0.5, check: 0, call: 0, aggr: 0.5 }  // polarized 4-bet bluff
    if (psv >= flatLo || pricedCallOff) return CALL
    return { fold: 1, check: 0, call: 0, aggr: 0 }
  }

  // vs a 4-BET+ → jam the nuts, call the next tier (+ AKo: premium lock), call off the
  // value tier when a big jam prices it in (pot-committed), fold the bluffs.
  if (psv >= 15) return RAISE                     // AA, KK
  if (psv >= 12 || premium) return CALL           // QQ, JJ, AKs, AKo
  if (pricedCallOff) return CALL                  // e.g. TT / AQs for ~3:1 after a 3-bet
  return { fold: 1, check: 0, call: 0, aggr: 0 }
}

// ── Probability of each action category for a given hand strength ────────────
function actionProbs(preflop: boolean, strength: number, draw: boolean, toCall: number, potOdds: number, posBonus: number, tier: number, p: PolicyParams, priorRaises: number, betFrac = 0.66, priceBB = 0, st: PreflopStyle = {}): Record<ActCat, number> {
  // priceBB (the price in big blinds) is what tells a flat-call from a CALL-OFF: without
  // it the estimator showed a bot calling a 100bb jam with its whole opening range while
  // the bot itself (which does pass priceBB) only continues with premiums.
  if (preflop) return preflopProbs(strength, posBonus, priorRaises, tier, toCall, priceBB, st)
  if (toCall <= 0) {
    // SIZE-AWARE betting range. A BIG bet is POLARIZED — strong value + bluffs, the
    // MEDIUM made hands check (pot control). A SMALL bet is MERGED — medium hands bet
    // thin / for protection too. So a medium-strength made hand bets often at a small
    // size and rarely at a big one; strong value always bets, air bluffs at either size.
    let aggr: number
    if (strength >= p.betValue) aggr = p.betFreqStrong
    else if (draw) aggr = p.semiBluff
    else if (strength >= 0.42) aggr = betFrac >= 1 ? 0.05 : betFrac >= 0.66 ? 0.14 : betFrac >= 0.45 ? 0.30 : 0.48
    else aggr = p.bluff
    return { fold: 0, check: 1 - aggr, call: 0, aggr }
  }
  if (strength >= p.raiseValue) return { fold: 0, check: 0, call: 0, aggr: 1 }
  let aggr = draw ? p.semiBluff * 0.7 : 0
  // A SMALL raise merges in some thin/medium value (linear); a BIG raise stays polar
  // (only nuts + bluffs). Mirrors the bet read so the size verdict is honest on raises.
  if (betFrac < 0.5 && strength >= potOdds + p.callEdge + 0.08 && strength < p.raiseValue) aggr = Math.max(aggr, 0.22)
  let call = (strength >= potOdds + p.callEdge) ? 1 : (draw && strength + 0.18 >= potOdds) ? 1 : p.spew
  const bluffR = tier >= 2 ? p.bluff * 0.6 : 0
  aggr = Math.min(1, aggr + bluffR * (1 - call))
  call = Math.min(1 - aggr, call)
  void posBonus
  return { fold: Math.max(0, 1 - aggr - call), check: 0, call, aggr }
}

export interface ActionCtx {
  preflop: boolean
  board: Card[]
  toCall: number       // amount this player faced
  potOdds: number
  posBonus: number
  tier: number
  human: boolean
  mood: number
  priorRaises: number  // preflop: # of raises made before this player acted (0/1/2/≥3)
  betFrac?: number     // postflop: size of the BET this player made (fraction of pot) —
                       // a big bet POLARIZES the read (medium hands cut), small MERGES it
  priceBB?: number     // preflop: the price this player faced, in BB → a jam is a CALL-OFF
                       // (premiums only), not a flat-call of the whole opening range
  live?: boolean       // preflop: "live" table dynamic (Marrakech preset) — see preflopProbs
  limpers?: number     // preflop: limpers already in when this player acted
  effBB?: number       // preflop: effective stack vs the raiser (BB) — the premium lock's depth cap
}

// Multiply a player's range by the likelihood of the observed action category.
export function applyAction(range: RangeWeights, observed: ActCat, ctx: ActionCtx): RangeWeights {
  const p = policyFor(ctx.tier, ctx.human, ctx.mood)
  const out: RangeWeights = {}
  let total = 0, had = 0
  const deadSet = !ctx.preflop && ctx.board.length > 0 ? new Set(ctx.board.map(c => c.rank + c.suit)) : null
  for (const h of HANDS) {
    const w = range[h.key] ?? 0
    if (w <= 0) { out[h.key] = 0; continue }
    had += w
    const [a, b] = h.rep
    const stArg = { key: h.key, live: ctx.live, limpers: ctx.limpers, potOdds: ctx.potOdds, effBB: ctx.effBB }
    if (ctx.preflop) {
      const strength = preflopStrength(a, b)
      const probs = actionProbs(true, strength, false, ctx.toCall, ctx.potOdds, ctx.posBonus, ctx.tier, p, ctx.priorRaises, ctx.betFrac, ctx.priceBB, stArg)
      const nw = w * probs[observed]
      out[h.key] = nw; total += nw
    } else if (deadSet && h.key.endsWith('s')) {
      // Eliminate the ♠♠ suit bias: average across ALL live suited combos of this key so
      // heart/diamond/club flush draws get weighted accurately instead of 0% or 100%.
      let sumP = 0, cnt = 0
      for (const suit of SUITS) {
        if (deadSet.has(a.rank + suit) || deadSet.has(b.rank + suit)) continue
        const pair: [Card, Card] = [{ rank: a.rank, suit: suit as Card['suit'] }, { rank: b.rank, suit: suit as Card['suit'] }]
        const strength = madeStrength(pair, ctx.board)
        const draw = hasStrongDraw(pair, ctx.board)
        const probs = actionProbs(false, strength, draw, ctx.toCall, ctx.potOdds, ctx.posBonus, ctx.tier, p, ctx.priorRaises, ctx.betFrac, ctx.priceBB, stArg)
        sumP += probs[observed]; cnt++
      }
      const nw = w * (cnt > 0 ? sumP / cnt : 0)
      out[h.key] = nw; total += nw
    } else {
      const strength = madeStrength([a, b], ctx.board)
      const draw = hasStrongDraw([a, b], ctx.board)
      const probs = actionProbs(false, strength, draw, ctx.toCall, ctx.potOdds, ctx.posBonus, ctx.tier, p, ctx.priorRaises, ctx.betFrac, ctx.priceBB, stArg)
      const nw = w * probs[observed]
      out[h.key] = nw; total += nw
    }
  }
  // DEGENERATE OBSERVATION: the policy gives this action probability 0 for EVERY hand
  // still in range (e.g. a pot-committed player paying a 100bb jam with trash — the model
  // says nobody flat-calls there). Zeroing the range would blank the heatmap and destroy
  // everything we had learned. An action the model can't explain carries NO information,
  // so keep the range as it stood instead of collapsing it to nothing.
  if (total <= 0 && had > 0) return { ...range }
  return out
}

// Number of starting combos for a 169-grid key (pair=6, suited=4, offsuit=12).
export function handCombos(key: string): number {
  return key.length === 2 ? 6 : key.endsWith('s') ? 4 : 12
}

const SUITS = ['♠', '♥', '♦', '♣']
// EXACT available combos of a 169 key given a set of DEAD cards (board + the hero's
// known hole cards). A hand the dead cards block has fewer combos — e.g. AKs is only
// 3 combos if the hero holds the A♠, AA is 3 combos if one ace is dead, etc.
export function comboCount(key: string, dead: Card[] = []): number {
  const ds = new Set(dead.map(c => c.rank + c.suit))
  if (key.length === 2) {                         // pair
    const r = key[0]
    const avail = SUITS.filter(s => !ds.has(r + s)).length
    return (avail * (avail - 1)) / 2              // C(avail, 2)
  }
  const r1 = key[0], r2 = key[1]
  if (key.endsWith('s')) {                         // suited: same suit, both live
    return SUITS.filter(s => !ds.has(r1 + s) && !ds.has(r2 + s)).length
  }
  let n = 0                                        // offsuit: different suits, both live
  for (const a of SUITS) for (const b of SUITS) if (a !== b && !ds.has(r1 + a) && !ds.has(r2 + b)) n++
  return n
}

// Explain, for ONE hand, why a single observed action kept it (prob→1), cut it
// (prob→0) or only trimmed it (mid) — using the SAME policy the range engine
// applies. Returns the multiplier P(action|hand) plus a human-readable reason, so
// the UI can replay a clicked cell's fate action-by-action.
export function explainHandStep(handKey: string, observed: ActCat, ctx: ActionCtx): { prob: number; reason: string } {
  const h = HANDS.find(x => x.key === handKey)
  if (!h) return { prob: 1, reason: '' }
  const [a, b] = h.rep
  const pol = policyFor(ctx.tier, ctx.human, ctx.mood)
  const strength = ctx.preflop ? preflopStrength(a, b) : madeStrength([a, b], ctx.board)
  const draw = ctx.preflop ? false : hasStrongDraw([a, b], ctx.board)
  const probs = actionProbs(ctx.preflop, strength, draw, ctx.toCall, ctx.potOdds, ctx.posBonus, ctx.tier, pol, ctx.priorRaises, ctx.betFrac, ctx.priceBB, { key: h.key, live: ctx.live, limpers: ctx.limpers, potOdds: ctx.potOdds, effBB: ctx.effBB })
  const prob = probs[observed]
  const pc = (x: number) => `${Math.round(x * 100)}%`
  let reason = ''

  if (ctx.preflop) {
    const openTh = 10.0 - ctx.posBonus * 5.3
    const sv = strength.toFixed(1)
    const th = openTh.toFixed(1)
    if (ctx.priorRaises <= 0) {
      if (observed === 'aggr') reason = prob > 0 ? tt('rng.openAggrKeep', { sv, th }) : tt('rng.openAggrCut', { sv, th })
      else if (observed === 'check') reason = prob > 0 ? tt('rng.openCheckKeep', { sv, th }) : tt('rng.openCheckCut', { sv, th })
      else reason = prob > 0 ? tt('rng.openLimpKeep') : tt('rng.openLimpCut')
    } else if (ctx.priorRaises === 1) {
      if (observed === 'aggr') reason = strength >= 10 ? tt('rng.p1AggrPremium', { sv })
        : prob > 0 ? tt('rng.p1AggrBluff') : tt('rng.p1AggrCut')
      else if (observed === 'call') reason = prob > 0 ? tt('rng.p1CallKeep')
        : strength >= 10 ? tt('rng.p1CallPremiumCut') : tt('rng.p1CallWeakCut')
    } else if (ctx.priorRaises === 2) {
      if (observed === 'aggr') reason = strength >= 14 ? tt('rng.p2AggrMonster') : prob > 0 ? tt('rng.p2AggrBluff') : tt('rng.p2AggrCut')
      else if (observed === 'call') reason = prob > 0 ? tt('rng.p2CallKeep')
        : strength >= 14 ? tt('rng.p2CallPremiumCut') : tt('rng.p2CallWeakCut')
    } else {
      if (observed === 'aggr') reason = strength >= 15 ? tt('rng.p3AggrNuts') : tt('rng.p3AggrCut')
      else if (observed === 'call') reason = strength >= 12 && strength < 15 ? tt('rng.p3CallKeep') : tt('rng.p3CallCut')
    }
  } else {
    const sPct = pc(strength)
    if (ctx.toCall <= 0) {
      const aggrP = strength >= pol.betValue ? pol.betFreqStrong : draw ? pol.semiBluff : pol.bluff
      if (observed === 'check') {
        reason = strength >= pol.betValue
          ? tt('rng.pfCheckStrong', { s: sPct, bet: pc(pol.betFreqStrong), keep: pc(1 - aggrP) })
          : draw ? tt('rng.pfCheckDraw', { semi: pc(pol.semiBluff), keep: pc(1 - aggrP) })
          : tt('rng.pfCheckWeak', { s: sPct, keep: pc(1 - aggrP) })
      } else {
        reason = strength >= pol.betValue
          ? tt('rng.pfBetStrong', { s: sPct, bet: pc(pol.betFreqStrong) })
          : draw ? tt('rng.pfBetDraw', { semi: pc(pol.semiBluff) })
          : tt('rng.pfBetWeak', { bluff: pc(pol.bluff) })
      }
    } else {
      if (strength >= pol.raiseValue) {
        reason = observed === 'aggr'
          ? tt('rng.pfRaiseStrongKeep', { s: sPct })
          : tt('rng.pfRaiseStrongCut', { act: observed === 'call' ? 'CALL' : 'CHECK' })
      } else {
        const callsByOdds = strength >= ctx.potOdds + pol.callEdge
        if (observed === 'call') reason = prob > 0
          ? (callsByOdds ? tt('rng.pfCallOdds', { s: sPct, odds: pc(ctx.potOdds) })
            : draw ? tt('rng.pfCallDraw') : tt('rng.pfCallLight'))
          : tt('rng.pfCallCut', { s: sPct, odds: pc(ctx.potOdds) })
        else reason = prob > 0 ? tt('rng.pfRaiseBluffKeep') : tt('rng.pfRaiseBluffCut')
      }
    }
  }
  return { prob, reason }
}

// Initial range: every hand weighted by its EXACT remaining combos after board blockers.
export function initRange(board: Card[] = []): RangeWeights {
  const r: RangeWeights = {}
  for (const h of HANDS) {
    r[h.key] = board.length > 0 ? comboCount(h.key, board) : h.combos
  }
  return r
}

// ── Display helpers ──────────────────────────────────────────────────────────
export interface RangeView {
  cells: Record<string, number>  // handKey -> intensity 0..1 (relative)
  totalCombos: number            // estimated combos still in range
  pctOfHands: number             // % of all starting hands (1326)
}
export function rangeView(range: RangeWeights): RangeView {
  const cells: Record<string, number> = {}
  let max = 0, total = 0
  for (const h of HANDS) { const w = range[h.key] ?? 0; total += w; if (w > max) max = w }
  for (const h of HANDS) cells[h.key] = max > 0 ? (range[h.key] ?? 0) / max : 0
  return { cells, totalCombos: total, pctOfHands: total > 0 ? Math.min(100, (total / 1326) * 100) : 0 }
}

// One-line "what just happened" for the header above the grid.
export function actionSummary(observed: ActCat, ctx: { preflop: boolean; numCallers: number; was3betPlus: boolean }): { move: string; effect: string } {
  const move = observed === 'aggr' ? (ctx.was3betPlus ? 'RE-RAISE / 3-bet+' : ctx.preflop ? 'OPEN / RAISE' : 'BET / RAISE')
    : observed === 'call' ? 'CALL' : observed === 'check' ? 'CHECK' : 'FOLD'
  let effect: string
  if (observed === 'aggr') {
    effect = ctx.numCallers >= 2 ? tt('rng.effPolarTight') : tt('rng.effPolar')
  } else if (observed === 'call') {
    effect = tt('rng.effCondensed')
  } else if (observed === 'check') {
    effect = tt('rng.effCapped')
  } else {
    effect = tt('rng.effOut')
  }
  return { move, effect }
}
