// ─── MARRAKECH TURBO SIM — a whole hand, preflop → river, with branches ───────────
// A 15-min Turbo MTT (BB ante) in 3 phases: accumulation (50–100 BB), the critical zone
// (22–40 BB) and the bubble (12–22 BB). Each scenario is one of 16 TRAP archetypes — 12
// heads-up (iso vs a station, borderline opens, merged / light 3-bets, discipline vs a nit,
// BB defence + check-raise, small c-bets, value max, paired turns, stop-bluff, blocker
// 3-barrels, resteal shoves, hero-folds) and 4 MULTIWAY (limped 3/4-way pot, squeeze, 3-way
// pot as the PFR, multiway defence in position). The hero plays the whole hand at an 8-max
// table: every decision is JUDGED (GTO = the reference charts, profile-blind · PRO EXPLOIT =
// the live PRO coach's ranges + profile reads · MY RANGES = the user's own preflop charts) and
// each villain REACTS with his real cards according to his profile, so every choice changes the
// rest of the hand. Pure (no React / i18n): the UI translates the `why` keys; the bench drives it.
import type { Card } from './postflopAdvisor'
import { bestHandScore } from './pokerEngine'
import { madeStrength, preflopStrength } from './rangeEstimator'
import { buildRangeMap, type RangeAction } from './preflopRanges'
import { getExploitPreflopRange, expandHands, proIsoBB, type ProPreIn } from './proExploitCoach'
import { drawOuts, turnAction } from './turnProjection'

export type MTag = 'station' | 'nit' | 'reg' | 'maniac'
export type MMode = 'gto' | 'pro' | 'mine'
export type MStreet = 'pre' | 'flop' | 'turn' | 'river'
export type MOpt = 'fold' | 'check' | 'call' | 'limp' | 'open' | 'iso' | 'threeBet' | 'shove' | 'bet33' | 'bet66' | 'bet80' | 'bet100' | 'raise'
export type PreCtx = 'rfi' | 'iso' | 'vsopen' | 'squeeze' | 'vs3bet' | 'vsallin'
export type GridAct = 'raise' | 'call' | 'fold'
type HClass = 'monster' | 'strong' | 'medium' | 'draw' | 'weak' | 'air'
/** The user's "Customise My Ranges" charts (Hand Trainer editor): scenario → position → hand → action. */
export type MyRanges = Record<'open' | 'vsopen', Record<string, Record<string, 'open' | 'call' | '3bet' | 'fold'>>>

const RV: Record<string, number> = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const RANKS = '23456789TJQKA'.split('')
const SUITS = ['♠', '♥', '♦', '♣']
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit
const r1 = (x: number) => Math.round(x * 10) / 10
const half = (x: number) => Math.round(x * 2) / 2

/** Turbo structure, BB ante from level 1 (chips). */
export const LEVELS: [number, number][] = [[50, 100], [100, 200], [150, 300], [200, 400], [250, 500], [300, 600],
  [400, 800], [500, 1000], [600, 1200], [800, 1600], [1000, 2000], [1200, 2400]]
const PHASE_LEVELS: Record<1 | 2 | 3, number[]> = { 1: [1, 2, 3, 4], 2: [5, 6, 7, 8], 3: [9, 10, 11, 12] }
const PHASE_BB: Record<1 | 2 | 3, [number, number]> = { 1: [50, 100], 2: [22, 40], 3: [12, 22] }
/** 8-max seats, in POSTFLOP order (first to act first). */
export const SEATS = ['SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN']
const PRE_ORDER = ['UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN', 'SB', 'BB']

export interface MSeat {
  pos: string; tag: MTag; stack0: number             // BB, before the blinds
  role: 'hero' | 'vill' | 'other'                     // 'other' = folds preflop
  hole?: [Card, Card]
  always?: boolean                                    // his hand comes from a range that continues vs an open / iso
  script?: 'limp' | 'open' | 'call'                   // his action before the hero
}
export interface MScenario {
  id: string
  arch: number                    // 1..16 (13+ = multiway)
  multiway: boolean
  phase: 1 | 2 | 3
  level: number; sb: number; bb: number
  playersLeft: number; itm: number
  seats: MSeat[]                  // the 8 seats, SEATS order
  heroPos: string
  hole: [Card, Card]; board: Card[]
  openBB: number                  // size of a scripted open
}

/** `base` + `again`: the same reasoning as an earlier street, rewritten for the new card (see streetAware). */
export interface MWhy { key: string; p: Record<string, string | number>; extra?: string[]; base?: string; again?: boolean }
export interface MStep {
  street: MStreet; ctx?: PreCtx; choice: MOpt; best: MOpt; score: number; spr: number; pot: number; opps: number
  why: MWhy; mode: MMode; amts: Partial<Record<MOpt, number>>
  grid?: Record<string, GridAct>    // preflop: the 13×13 chart that judged the spot
  fallback?: boolean                // MY RANGES had nothing for this spot → judged by GTO
}
export interface MEvent { street: MStreet; pos: string; hero: boolean; act: string; bb?: number; cards?: Card[] }
export interface MPlayer {
  pos: string; tag: MTag; hero: boolean; hole: [Card, Card]; always: boolean
  stack: number; bet: number; inv: number; folded: boolean; acted: boolean
  raisedPre: boolean; calledPre: boolean
}
export interface MState {
  street: MStreet
  ps: MPlayer[]                     // the players IN the hand (hero + villains)
  dead: number                      // blinds / antes of the players who folded
  pot: number                       // every chip in the middle (current-street bets included)
  last: number                      // ps index of the last actor on this street (-1 = street start)
  aggressor: number | null          // last raiser / bettor (initiative carries across streets)
  lastRaiser: number | null         // on this street
  raises: number; callers: number; limpers: number   // preflop counters (the hero's context)
  villActed: boolean                // a villain already acted on this street
  heroBarrels: MStreet[]
  events: MEvent[]; steps: MStep[]
  over: null | { how: 'heroFold' | 'villFold' | 'showdown'; net: number; result: 'win' | 'lose' | 'split' }
}

// ── helpers ──
export function handKey(a: Card, b: Card): string {
  const [hi, lo] = RV[a.rank] >= RV[b.rank] ? [a, b] : [b, a]
  if (hi.rank === lo.rank) return hi.rank + lo.rank
  return hi.rank + lo.rank + (hi.suit === lo.suit ? 's' : 'o')
}
function hashStr(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
function mulberry(seed: number): () => number {
  let a = seed
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const pick = <T,>(a: T[], rnd: () => number): T => a[Math.floor(rnd() * a.length)]
function cardsFor(key: string, rnd: () => number, dead: Card[]): [Card, Card] | null {
  for (let k = 0; k < 16; k++) {
    const s1 = pick(SUITS, rnd)
    const s2 = key.endsWith('s') ? s1 : pick(SUITS.filter(x => x !== s1), rnd)
    const a = { rank: key[0], suit: s1 } as Card, b = { rank: key[1], suit: s2 } as Card
    if (!dead.some(d => same(d, a) || same(d, b))) return [a, b]
  }
  return null
}
const suitCount = (cs: Card[]) => { const m: Record<string, number> = {}; cs.forEach(c => (m[c.suit] = (m[c.suit] ?? 0) + 1)); return m }
function maxInWindow(cs: Card[]): number {
  const v = [...new Set(cs.map(c => RV[c.rank]))]; const w = v.includes(14) ? [...v, 1] : v
  let best = 0
  for (let lo = 1; lo <= 10; lo++) best = Math.max(best, w.filter(x => x >= lo && x < lo + 5).length)
  return best
}
export const isDry = (flop: Card[]) => Math.max(...Object.values(suitCount(flop))) <= 1 && maxInWindow(flop) <= 2
export const isVeryWet = (flop: Card[]) => Math.max(...Object.values(suitCount(flop))) >= 3 || (maxInWindow(flop) >= 3 && Math.max(...Object.values(suitCount(flop))) >= 2)
const ownPairOn = (hole: Card[], board: Card[]) => hole[0].rank === hole[1].rank || hole.some(h => board.some(b => b.rank === h.rank))

export const boardAt = (scn: MScenario, street: MStreet): Card[] => scn.board.slice(0, street === 'pre' ? 0 : street === 'flop' ? 3 : street === 'turn' ? 4 : 5)

/** Hand class on a board — the canonical madeStrength + exact draw outs. */
export function handClass(hole: Card[], board: Card[]): HClass {
  const ms = madeStrength(hole, board)
  if (ms >= 0.68) return 'monster'
  if (ms >= 0.55) return 'strong'
  if (ms >= 0.32 && ownPairOn(hole, board)) return 'medium'
  const outs = board.length < 5 ? drawOuts(hole, board) : 0
  if (outs >= 8) return 'draw'
  if (outs >= 4) return 'weak'
  return 'air'
}

// ── the 16 archetypes ──
interface Cast { pos: string; tag: MTag; pool: string; always: boolean; script?: 'limp' | 'open' | 'call' }
interface Arch {
  phases: (1 | 2 | 3)[]; bb?: [number, number]
  heroPos: string[]; tags: MTag[]       // tags = the main villain's profile
  hero: string
  cast: (heroPos: string, tag: MTag, rnd: () => number) => Cast[]
  /** optional board builder / filter (flop, turn, river) — `vill` = the main villain's cards */
  board?: (hole: Card[], vill: Card[], deck: Card[], rnd: () => number) => Card[] | null
}
const BB_DEF = '22+, A2s+, A7o+, K5s+, KTo+, Q8s+, QTo+, J8s+, JTo, T7s+, 97s+, 86s+, 75s+, 64s+, 54s'
const LATE_OPEN = '22+, A2s+, A2o+, K7s+, K9o+, Q8s+, QTo+, J8s+, T8s+, 97s+, 86s+, 76s, 65s, 54s'
const EARLY_OPEN = '22+, A9s+, ATo+, KTs+, KJo+, QTs+, JTs, T9s'
const LIMP = 'A2o-A9o, K2s-K9s, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 22-99, K9o-KJo, QTo+, JTo'
const FLAT_STATION = '22-TT, A2s-AJs, A2o-AJo, K9s+, KTo+, Q9s+, QTo+, J9s+, JTo, T8s+, 98s, 87s, 76s, 65s'
const ANY = '22+, A2s+, K2s+, Q2s+, J2s+, T2s+, 92s+, 82s+, 72s+, 62s+, 52s+, 42s+, 32s, A2o+, K2o+, Q2o+, J2o+, T2o+, 92o+, 82o+, 72o+, 62o+, 52o+, 42o+, 32o'
const randomBoard = (deck: Card[], rnd: () => number): Card[] => { const d = [...deck]; return [0, 1, 2, 3, 4].map(() => d.splice(Math.floor(rnd() * d.length), 1)[0]) }
const take = (deck: Card[], f: (c: Card) => boolean, rnd: () => number, used: Card[]): Card | null => {
  const c = deck.filter(x => f(x) && !used.some(u => same(u, x)))
  return c.length ? pick(c, rnd) : null
}
const bbDefender = (tag: MTag, pool = BB_DEF): Cast[] => [{ pos: 'BB', tag, pool, always: true }]
const opener = (pos: string, tag: MTag, pool = LATE_OPEN): Cast => ({ pos, tag, pool, always: true, script: 'open' })
const anyTag = (rnd: () => number): MTag => pick<MTag>(['nit', 'reg', 'reg', 'station', 'maniac'], rnd)

const ARCHS: Arch[] = [
  // 1 · iso a limper (STATION) in position with a playable hand — the BB is still to act
  { phases: [1, 2], heroPos: ['CO', 'BTN'], tags: ['station'],
    hero: 'K9s, A7o, 77, T9s, KTs, A9o, QJo, 88, A8o, J9s, QTs, 66',
    cast: (_h, tag, rnd) => [{ pos: pick(['UTG+1', 'MP'], rnd), tag, pool: LIMP, always: true, script: 'limp' }, { pos: 'BB', tag: anyTag(rnd), pool: ANY, always: false }] },
  // 2 · borderline open UTG / MP on a REG / NIT table
  { phases: [1, 2], heroPos: ['UTG', 'UTG+1', 'MP'], tags: ['reg', 'nit'],
    hero: 'KJo, 66, A9s, T9s, ATo, QJs, 55, KTs, A8s, 77, QTs, KQo, AJo, 98s, J9s, A5s', cast: (_h, tag) => bbDefender(tag) },
  // 3 · merged 3-bet vs a STATION's open / light 3-bet with a blocker vs a late REG
  { phases: [1, 2], heroPos: ['BTN', 'SB'], tags: ['station', 'reg'],
    hero: 'AJo, KQs, TT, AQo, KQo, 99, ATs, KJs, A5s, A4s, KTs, K9s, A3s, QTs, J9s', cast: (_h, tag, rnd) => [opener(pick(['HJ', 'CO'], rnd), tag)] },
  // 4 · discipline vs a NIT's open, out of position
  { phases: [1, 2, 3], heroPos: ['BB', 'SB'], tags: ['nit'],
    hero: 'AQs, JJ, KQo, AJo, KJs, TT, AQo, 99, ATs, AJs, 88, KQs', cast: (_h, tag, rnd) => [opener(pick(['UTG', 'UTG+1'], rnd), tag, 'TT+, AQs+, AKo, AJs, KQs')] },
  // 5 · BB defence vs a BTN open, then a semi-bluff check-raise on a connected flop
  { phases: [1, 2], bb: [30, 100], heroPos: ['BB'], tags: ['reg', 'maniac'],
    hero: 'T9s, 98s, 87s, 76s, J9s, 65s, T8s, 97s, JTs, 86s', cast: (_h, tag) => [opener('BTN', tag)],
    board: (hole, _v, deck, rnd) => {
      for (let k = 0; k < 300; k++) {
        const b = randomBoard(deck, rnd); const flop = b.slice(0, 3)
        if (drawOuts(hole, flop) >= 8 && !ownPairOn(hole, flop) && bestHandScore([...hole, ...flop]).cat === 0) return b
      }
      return null
    } },
  // 6 · small c-bet on a dry flop vs NIT / REG, then the 2-barrel question
  { phases: [1, 2], heroPos: ['CO', 'BTN'], tags: ['nit', 'reg'],
    hero: 'AQo, AJo, KQo, KJo, AJs, ATs, KTs, QJs, AQs, KQs, ATo', cast: (_h, tag) => bbDefender(tag),
    board: (hole, _v, deck, rnd) => {
      for (let k = 0; k < 400; k++) {
        const b = randomBoard(deck, rnd); const flop = b.slice(0, 3)
        if (isDry(flop) && Math.max(...flop.map(c => RV[c.rank])) >= 13 && flop.filter(c => RV[c.rank] <= 9).length === 2
          && new Set(flop.map(c => c.rank)).size === 3 && !ownPairOn(hole, flop)) return b
      }
      return null
    } },
  // 7 · value max with top pair vs a STATION
  { phases: [1, 2], heroPos: ['HJ', 'CO', 'BTN'], tags: ['station'],
    hero: 'AKo, AQo, KQo, AJo, AKs, AQs, KJs, QJs, KQs', cast: (_h, tag) => bbDefender(tag),
    board: (hole, vill, deck, rnd) => {
      for (let k = 0; k < 400; k++) {
        const b = randomBoard(deck, rnd); const flop = b.slice(0, 3)
        const ms = madeStrength(hole, flop)
        if (ms >= 0.55 && ms < 0.68 && madeStrength(hole, b) < 0.68 && bestHandScore([...hole, ...b]).score > bestHandScore([...vill, ...b]).score
          && handClass(vill, flop) !== 'air') return b
      }
      return null
    } },
  // 8 · paired turn: TOP card (Q-7-5 → Q) vs BOTTOM card (Q-7-5 → 5)
  { phases: [1, 2], heroPos: ['CO', 'BTN'], tags: ['nit', 'reg', 'station'],
    hero: 'AKo, AKs, AJo, KJo, AJs, KJs, ATo, KTo', cast: (_h, tag) => bbDefender(tag),
    board: (hole, vill, deck, rnd) => {
      const used = [...hole, ...vill]
      for (let k = 0; k < 300; k++) {
        const flop = randomBoard(deck, rnd).slice(0, 3)
        const vs = flop.map(c => RV[c.rank]).sort((a, b) => b - a)
        if (new Set(vs).size < 3 || vs[0] < 10 || vs[0] > 12 || vs[2] > 6 || !isDry(flop) || ownPairOn(hole, flop)) continue
        const target = rnd() < 0.5 ? flop.find(c => RV[c.rank] === vs[0])! : flop.find(c => RV[c.rank] === vs[2])!
        const turn = take(deck, c => c.rank === target.rank && !flop.some(f => same(f, c)), rnd, used)
        if (!turn) continue
        const river = take(deck, c => !flop.some(f => same(f, c)) && !same(c, turn) && !flop.some(f => f.rank === c.rank) && !hole.some(h => h.rank === c.rank), rnd, used)
        if (river) return [...flop, turn, river]
      }
      return null
    } },
  // 9 · stop-bluff: the turn completes the obvious draws (9♥ 8♥ 4♣ → 7♥)
  { phases: [1, 2], heroPos: ['CO', 'BTN'], tags: ['reg', 'station', 'nit'],
    hero: 'AKo, AQo, KQo, AJo, KJo', cast: (_h, tag) => bbDefender(tag),
    board: (hole, vill, deck, rnd) => {
      const used = [...hole, ...vill]
      for (let k = 0; k < 400; k++) {
        const flop = randomBoard(deck, rnd).slice(0, 3)
        const sc = suitCount(flop); const ds = Object.keys(sc).find(s => sc[s] === 2)
        if (!ds || hole.some(h => h.suit === ds) || flop.some(c => RV[c.rank] > 10) || maxInWindow(flop) !== 2 || new Set(flop.map(c => c.rank)).size < 3 || ownPairOn(hole, flop)) continue
        const turn = take(deck, c => c.suit === ds && !flop.some(f => same(f, c)) && !hole.some(h => h.rank === c.rank) && !flop.some(f => f.rank === c.rank), rnd, used)
        if (!turn) continue
        const river = take(deck, c => !flop.some(f => same(f, c)) && !same(c, turn), rnd, used)
        if (river) return [...flop, turn, river]
      }
      return null
    } },
  // 10 · river 3-barrel / overbet with the max blocker when the flush comes in — vs giving up without it
  { phases: [1], heroPos: ['CO', 'BTN'], tags: ['nit', 'reg'],
    hero: 'AKo, AQo, AJo, KQo, ATo, KJo', cast: (_h, tag) => bbDefender(tag),
    board: (hole, vill, deck, rnd) => {
      const used = [...hole, ...vill]
      const ace = hole.find(h => h.rank === 'A')
      const X = ace && rnd() < 0.6 ? ace.suit : pick(SUITS.filter(s => !hole.some(h => h.suit === s)), rnd)
      for (let k = 0; k < 400; k++) {
        const flop = randomBoard(deck, rnd).slice(0, 3)
        if (flop.filter(c => c.suit === X).length !== 1 || Math.max(...Object.values(suitCount(flop))) > 1 || ownPairOn(hole, flop)
          || new Set(flop.map(c => c.rank)).size < 3 || Math.max(...flop.map(c => RV[c.rank])) > 10 || maxInWindow(flop) > 2) continue
        // a low brick of the suit on the turn (no overcard: his one pair keeps calling to the river)
        const turn = take(deck, c => c.suit === X && RV[c.rank] < Math.max(...flop.map(f => RV[f.rank])) && !flop.some(f => f.rank === c.rank) && !hole.some(h => h.rank === c.rank), rnd, [...used, ...flop])
        if (!turn) continue
        const river = take(deck, c => c.suit === X && !hole.some(h => h.rank === c.rank) && ![...flop, turn].some(f => f.rank === c.rank), rnd, [...used, ...flop, turn])
        if (!river) continue
        const b = [...flop, turn, river]
        if (maxInWindow(b) >= 4 || bestHandScore([...hole, ...b]).cat >= 1) continue
        const vf = madeStrength(vill, flop)
        if (vf < 0.42 || vf >= 0.68 || madeStrength(vill, b) >= 0.68) continue   // a one-pair hand that calls down, then faces the river
        return b
      }
      return null
    } },
  // 11 · resteal / 3-bet shove at 15–24 BB vs a wide CO / BTN open
  { phases: [2, 3], bb: [14, 24], heroPos: ['SB', 'BB', 'BTN'], tags: ['reg', 'maniac', 'station'],
    hero: 'A8s, A5s, 66, 77, KJs, ATo, A9s, KQo, 55, A7s, QJs, KTs, A4s, 44, AJo, K9s, A9o',
    cast: (h, tag, rnd) => [opener(h === 'BTN' ? 'CO' : pick(['CO', 'BTN'], rnd), tag)] },
  // 12 · hero-fold on the river vs a check-raise from a passive profile
  { phases: [1], heroPos: ['HJ', 'CO', 'BTN'], tags: ['nit', 'station'],
    hero: 'AKo, AQo, AKs, KQs, AJs, QQ, JJ', cast: (_h, tag) => bbDefender(tag, '22-99, 54s, 65s, 76s, 87s, 98s, T9s, A5s, A4s'),
    board: (hole, vill, deck, rnd) => {
      for (let k = 0; k < 600; k++) {
        const b = randomBoard(deck, rnd); const flop = b.slice(0, 3)
        const hm = madeStrength(hole, flop)
        if (hm < 0.55 || hm >= 0.68 || madeStrength(hole, b) >= 0.68) continue
        if (madeStrength(vill, b) < 0.68 || bestHandScore([...vill, ...b]).score <= bestHandScore([...hole, ...b]).score) continue
        if (madeStrength(vill, flop) >= 0.68 || handClass(vill, flop) === 'air' || madeStrength(vill, b.slice(0, 4)) < 0.68) continue   // he gets there on the turn, after calling
        return b
      }
      return null
    } },
  // ── MULTIWAY ──
  // 13 · limped pot: UTG (STATION) limps, MP (STATION) overlimps [+ HJ] → iso 5.5 BB / overlimp / fold, the BB still to act
  { phases: [1, 2], heroPos: ['BTN', 'CO'], tags: ['station'],
    hero: 'K9s, A7o, 77, T9s, KTs, QJo, 88, A9o, J9s, 66, 55, Q9s, A5s, KJo, ATo',
    cast: (h, tag, rnd) => [
      { pos: 'UTG', tag, pool: LIMP, always: true, script: 'limp' }, { pos: 'MP', tag: 'station', pool: LIMP, always: true, script: 'limp' },
      ...(h === 'BTN' && rnd() < 0.4 ? [{ pos: 'HJ', tag: anyTag(rnd), pool: LIMP, always: true, script: 'limp' as const }] : []),
      { pos: 'BB', tag: anyTag(rnd), pool: ANY, always: false }] },
  // 14 · squeeze from the blinds: CO (REG) opens, BTN (STATION) calls
  { phases: [1, 2], heroPos: ['BB', 'SB'], tags: ['reg'],
    hero: 'AQo, AJs, KQs, TT, 99, A5s, A4s, KJs, QJs, 88, AJo, ATs, KTs, 77, A9s, KQo, JJ',
    cast: (_h, tag) => [opener('CO', tag), { pos: 'BTN', tag: 'station', pool: FLAT_STATION, always: true, script: 'call' }] },
  // 15 · 3-way pot as the preflop raiser: the BTN (STATION) and the BB (REG) call
  { phases: [1, 2], heroPos: ['HJ', 'CO'], tags: ['station'],
    hero: 'AQo, AJo, KQo, KJs, AJs, ATs, QJs, KTs, AKo, AQs, KQs, JTs, KJo, ATo',
    cast: (_h, tag) => [{ pos: 'BTN', tag, pool: FLAT_STATION, always: true }, { pos: 'BB', tag: 'reg', pool: BB_DEF, always: true }] },
  // 16 · multiway defence in position: open + cold call, hero on the BTN with a set-miner / suited connector
  { phases: [1, 2], bb: [35, 100], heroPos: ['BTN'], tags: ['reg', 'nit'],
    hero: '22-77, T9s, 98s, A5s, A4s, 87s, 76s, J9s, KTs, QJs, A3s',
    cast: (_h, tag, rnd) => [opener(pick(['UTG', 'MP'], rnd), tag, EARLY_OPEN), { pos: pick(['HJ', 'CO'], rnd), tag: 'station', pool: FLAT_STATION, always: true, script: 'call' }] },
]
const HU_ARCHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], MW_ARCHS = [13, 14, 15, 16]
/** Share of multiway spots in a session. */
export const MULTIWAY_SHARE = 0.35

export interface GenOpts { rnd?: () => number; avoidArch?: number; arch?: number }
/** A complex spot (one of the 16 traps) — 1 000+ unique combinations (archetype × hand × suits
 *  × positions × profiles × stacks × level × board). */
export function generateMarrakechScenario(o: GenOpts = {}): MScenario {
  const rnd = o.rnd ?? Math.random
  // the archetype is drawn ONCE (a retry keeps it → the multiway share stays at MULTIWAY_SHARE)
  const arch = o.arch ?? pick((rnd() < MULTIWAY_SHARE ? MW_ARCHS : HU_ARCHS).filter(a => a !== o.avoidArch), rnd)
  const A = ARCHS[arch - 1]
  for (let tries = 0; tries < 400; tries++) {
    const phase = pick(A.phases, rnd)
    let [lo, hi] = PHASE_BB[phase]
    if (A.bb) { lo = Math.max(lo, A.bb[0]); hi = Math.min(hi, A.bb[1]) }
    if (lo > hi) continue
    const effBB = Math.round(lo + rnd() * (hi - lo))
    const level = pick(PHASE_LEVELS[phase], rnd)
    const [sb, bb] = LEVELS[level - 1]
    const heroPos = pick(A.heroPos, rnd)
    const tag = pick(A.tags, rnd)
    const cast = A.cast(heroPos, tag, rnd)
    const hole = cardsFor(pick(expandHands(A.hero), rnd), rnd, [])
    if (!hole) continue
    const dead: Card[] = [...hole]
    const holes: [Card, Card][] = []
    let okCast = true
    for (const c of cast) {
      const h = cardsFor(pick(expandHands(c.pool), rnd), rnd, dead)
      if (!h) { okCast = false; break }
      holes.push(h); dead.push(...h)
    }
    if (!okCast) continue
    const deck = SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s } as Card))).filter(c => !dead.some(d => same(d, c)))
    const board = A.board ? A.board(hole, holes[0], deck, rnd) : randomBoard(deck, rnd)
    if (!board) continue
    const stackOf = () => Math.round(effBB * (0.9 + rnd() * 0.8))
    const seats: MSeat[] = SEATS.map(pos => {
      const ci = cast.findIndex(c => c.pos === pos)
      if (pos === heroPos) return { pos, tag: 'reg', stack0: effBB, role: 'hero', hole }
      if (ci >= 0) return { pos, tag: cast[ci].tag, stack0: stackOf(), role: 'vill', hole: holes[ci], always: cast[ci].always, script: cast[ci].script }
      return { pos, tag: anyTag(rnd), stack0: stackOf(), role: 'other' }
    })
    // the hero is the effective stack in one spot out of two; otherwise he covers the table
    if (rnd() < 0.5) seats.find(s => s.role === 'hero')!.stack0 = Math.round(effBB * (1.1 + rnd() * 0.5))
    const itm = 15
    const playersLeft = phase === 1 ? 70 + Math.floor(rnd() * 70) : phase === 2 ? 22 + Math.floor(rnd() * 24) : 16 + Math.floor(rnd() * 4)
    const openBB = phase === 1 ? 2.5 : 2.2
    const id = [arch, handKey(hole[0], hole[1]), hole.map(c => c.rank + c.suit).join(''), board.map(c => c.rank + c.suit).join(''), heroPos,
      cast.map(c => c.pos + c.tag).join('.'), effBB, level].join('|')
    return { id, arch, multiway: arch >= 13, phase, level, sb, bb, playersLeft, itm, seats, heroPos, hole, board, openBB }
  }
  throw new Error('generateMarrakechScenario: no spot')
}

// ── the betting engine (N players) ──
const heroIdx = (st: MState) => st.ps.findIndex(p => p.hero)
const hero = (st: MState) => st.ps[heroIdx(st)]
const maxBet = (st: MState) => Math.max(...st.ps.map(p => p.bet))
const live = (st: MState) => st.ps.filter(p => !p.folded)
const opponents = (st: MState) => st.ps.filter(p => !p.folded && !p.hero)
const needs = (st: MState, p: MPlayer) => !p.folded && p.stack > 0 && (!p.acted || p.bet < maxBet(st))
const streetOrder = (st: MState): number[] => {
  const order = st.street === 'pre' ? PRE_ORDER : SEATS
  return st.ps.map((_, i) => i).sort((a, b) => order.indexOf(st.ps[a].pos) - order.indexOf(st.ps[b].pos))
}
function nextActor(st: MState): number {
  const order = streetOrder(st)
  const start = st.last === -1 ? 0 : order.indexOf(st.last) + 1
  for (let k = 0; k < order.length; k++) {
    const i = order[(start + k) % order.length]
    if (needs(st, st.ps[i])) return i
  }
  return -1
}
/** Is the hero in position on everyone still in the hand (postflop)? */
export const heroInPosition = (st: MState): boolean => {
  const h = hero(st)
  return opponents(st).every(p => SEATS.indexOf(p.pos) < SEATS.indexOf(h.pos))
}
export const opponentsOf = (st: MState): MPlayer[] => st.ps.filter(p => !p.folded && !p.hero)
export const sprOf = (st: MState): number => {
  const opp = opponents(st)
  if (!opp.length || st.pot <= 0) return 0
  return Math.min(hero(st).stack, Math.max(...opp.map(p => p.stack))) / st.pot
}
const effStack = (st: MState) => {
  const h = hero(st), opp = opponents(st)
  return Math.min(h.stack + h.bet, Math.max(...opp.map(p => p.stack + p.bet), 0))
}

export function startHand(scn: MScenario): MState {
  const ps: MPlayer[] = scn.seats.filter(s => s.role !== 'other').map(s => ({
    pos: s.pos, tag: s.tag, hero: s.role === 'hero', hole: s.hole!, always: !!s.always,
    stack: s.stack0, bet: 0, inv: 0, folded: false, acted: false, raisedPre: false, calledPre: false,
  }))
  const st: MState = {
    street: 'pre', ps, dead: 0, pot: 0, last: -1, aggressor: null, lastRaiser: null, raises: 0, callers: 0, limpers: 0,
    villActed: false, heroBarrels: [], events: [], steps: [], over: null,
  }
  // blinds + BB ante (paid by the BB)
  const blind = (pos: string, x: number, ante: number) => {
    const p = ps.find(q => q.pos === pos)
    if (p) { p.stack -= x + ante; p.bet += x; p.inv += x + ante } else st.dead += x + ante
    st.pot += x + ante
  }
  blind('SB', 0.5, 0); blind('BB', 1, 1)
  // the scripted action before the hero (preflop order); the others fold
  for (const pos of PRE_ORDER) {
    if (pos === scn.heroPos) break
    const seat = scn.seats.find(s => s.pos === pos)!
    const i = ps.findIndex(p => p.pos === pos)
    if (seat.role !== 'vill' || !seat.script) continue
    const p = ps[i]
    const to = seat.script === 'open' ? scn.openBB : seat.script === 'limp' ? 1 : maxBet(st)
    const x = to - p.bet; p.stack -= x; p.bet = to; p.inv += x; st.pot += x; p.acted = true
    if (seat.script === 'open') { st.raises = 1; st.lastRaiser = i; st.aggressor = i; st.callers = 0; p.raisedPre = true }
    else if (seat.script === 'limp') st.limpers++
    else { st.callers++; p.calledPre = true }
    st.last = i
    st.events.push({ street: 'pre', pos, hero: false, act: seat.script === 'open' ? 'raiseTo' : seat.script, bb: to })
  }
  if (!st.events.length) st.events.push({ street: 'pre', pos: '', hero: false, act: 'foldsTo' })
  advance(scn, st)
  return st
}

/** The hero's preflop context. */
export function preCtx(st: MState): PreCtx {
  if (st.raises === 0) return st.limpers > 0 ? 'iso' : 'rfi'
  const lr = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  if (lr && lr.stack === 0 && !lr.hero) return 'vsallin'
  if (hero(st).raisedPre) return 'vs3bet'
  return st.callers > 0 ? 'squeeze' : 'vsopen'
}

/** Raise-to amount (street total) of a hero option. */
export function optAmount(scn: MScenario, st: MState, o: MOpt): number {
  const h = hero(st)
  const allIn = h.stack + h.bet
  const mb = maxBet(st)
  const cap = (x: number) => Math.min(r1(x), allIn)
  const ip = st.street === 'pre' ? h.pos !== 'SB' && h.pos !== 'BB' : heroInPosition(st)
  switch (o) {
    case 'call': return Math.min(mb, allIn)
    case 'limp': return Math.min(1, allIn)
    case 'open': return cap(scn.phase === 1 ? 2.5 : 2.2)
    case 'iso': return cap(proIsoBB(st.limpers) + (st.limpers > 1 ? 0.5 : 0))
    case 'threeBet': return cap(half(preCtx(st) === 'squeeze' ? mb * 3 + mb * st.callers + (ip ? 0 : 1) : mb * (ip ? 3 : 3.8)))
    case 'shove': return allIn
    case 'bet33': return cap(st.pot * 0.33)
    case 'bet66': return cap(st.pot * 0.66)
    case 'bet80': return cap(st.pot * 0.8)
    case 'bet100': return cap(st.pot)
    case 'raise': return cap(mb * 3)
    default: return h.bet
  }
}

/** The hero's choices right now. */
export function heroOptions(scn: MScenario, st: MState): MOpt[] {
  if (st.over) return []
  const h = hero(st)
  const allIn = h.stack + h.bet
  const toCall = maxBet(st) - h.bet
  const eff = effStack(st)
  const maxOpp = Math.max(...opponents(st).map(p => p.stack + p.bet))
  const out: MOpt[] = []
  const add = (o: MOpt) => { if (!out.includes(o)) out.push(o) }
  const bigOrShove = (o: MOpt) => { const a = optAmount(scn, st, o); if (a >= allIn * 0.8 || a >= maxOpp) add('shove'); else add(o) }
  if (st.street === 'pre') {
    const ctx = preCtx(st)
    add('fold')
    if (ctx === 'rfi') { if (eff > 13) add('open'); add('shove') }
    else if (ctx === 'iso') { if (toCall > 0) add('limp'); else add('check'); if (eff > 13) bigOrShove('iso'); if (eff <= 30) add('shove') }
    else if (ctx === 'vsopen' || ctx === 'squeeze') { add('call'); if (eff > 20) bigOrShove('threeBet'); if (eff <= 45) add('shove') }
    else if (ctx === 'vs3bet') { add('call'); add('shove') }
    else add('call')
    if (toCall <= 0) { const i = out.indexOf('fold'); if (i >= 0) out.splice(i, 1) }
    return out
  }
  if (toCall > 0) {
    add('fold'); add('call')
    if (toCall < h.stack && opponents(st).some(p => p.stack > 0)) { bigOrShove('raise'); if (sprOf(st) <= 3) add('shove') }
    return out
  }
  add('check')
  for (const o of ['bet33', 'bet66', 'bet80'] as MOpt[]) bigOrShove(o)
  if (sprOf(st) <= 2.5) add('shove')
  return out
}

// ── judging ──
const AGGR: MOpt[] = ['open', 'iso', 'threeBet', 'shove', 'raise', 'bet33', 'bet66', 'bet80', 'bet100']
export interface Verdict { best: MOpt; alts: Partial<Record<MOpt, number>>; why: MWhy; grid?: Record<string, GridAct>; fallback?: boolean }
export interface JudgeOpts { myRanges?: MyRanges | null }

/** Preflop why keys (literal → checked by the bench in the 3 locales). */
const PRE_KEY: Partial<Record<PreCtx, Partial<Record<MOpt, string>>>> = {
  rfi: { open: 'mk.wPre_rfi_open', shove: 'mk.wPre_rfi_shove', fold: 'mk.wPre_rfi_fold' },
  iso: { iso: 'mk.wPre_iso_iso', limp: 'mk.wPre_iso_limp', check: 'mk.wPre_iso_limp', shove: 'mk.wPre_iso_shove', fold: 'mk.wPre_iso_fold' },
  vsopen: { call: 'mk.wPre_vsopen_call', threeBet: 'mk.wPre_vsopen_threeBet', shove: 'mk.wPre_vsopen_shove', fold: 'mk.wPre_vsopen_fold' },
  squeeze: { call: 'mk.wPre_sq_call', threeBet: 'mk.wPre_sq_threeBet', shove: 'mk.wPre_sq_shove', fold: 'mk.wPre_sq_fold' },
  vs3bet: { call: 'mk.wPre_vs3bet_call', shove: 'mk.wPre_vs3bet_shove', fold: 'mk.wPre_vs3bet_fold' },
}
const MY_POS: Record<string, string> = { 'UTG+1': 'UTG' }
const VALUE_SQ = new Set(expandHands('TT+, AQs+, AKo, AQo, KQs'))

function preMap(scn: MScenario, st: MState, mode: MMode, o: JudgeOpts): { map: Map<string, RangeAction>; extra: string[]; shove: boolean; fallback: boolean; base: Map<string, RangeAction> } {
  const effBB = effStack(st)
  const icmTighten = scn.phase === 3 ? 0.85 : 1
  const ctx = preCtx(st)
  const h = hero(st)
  const raiser = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  const mb = maxBet(st)
  let base: Map<string, RangeAction>
  if (ctx === 'rfi') base = buildRangeMap('rfi', h.pos, undefined, { effBB, icmTighten })
  else if (ctx === 'iso') base = buildRangeMap('iso', h.pos, undefined, { effBB, icmTighten })
  else if (ctx === 'vsopen') base = buildRangeMap('vsopen', h.pos, undefined, { vsOpenerPos: raiser?.pos, raiseToBB: mb, effBB, icmTighten, closingAction: h.pos === 'BB' })
  else if (ctx === 'squeeze') base = buildRangeMap('squeeze', h.pos, undefined, { vsOpenerPos: raiser?.pos, raiseToBB: mb, effBB, icmTighten, numCallers: st.callers, closingAction: h.pos === 'BB' })
  else base = buildRangeMap('vs3bet', h.pos, undefined, { effBB, reRaiseRatio: 3.2, threeBettorIP: !!raiser && SEATS.indexOf(raiser.pos) > SEATS.indexOf(h.pos), icmTighten })
  const plain = { map: base, extra: [], shove: false, fallback: false, base }
  if (mode === 'gto' || ctx === 'vsallin') return plain
  if (mode === 'mine') {
    const chart = ctx === 'rfi' || ctx === 'iso' ? o.myRanges?.open : ctx === 'vsopen' || ctx === 'squeeze' ? o.myRanges?.vsopen : undefined
    const mine = chart?.[MY_POS[h.pos] ?? h.pos]
    if (!mine) return { ...plain, fallback: true }
    const m = new Map<string, RangeAction>()
    for (const [k, a] of Object.entries(mine)) m.set(k, a === 'open' ? 'raise' : a)
    return { map: m, extra: [], shove: false, fallback: false, base }
  }
  // 🔥 PRO EXPLOIT
  if (ctx === 'squeeze') {
    // a STATION among the callers: squeeze for value only (no fold equity), flat the rest in position / closing
    if (!opponents(st).some(p => p.tag === 'station')) return plain
    const m = new Map(base)
    for (const [k, a] of m) if ((a === '3bet' || a === '4bet') && !VALUE_SQ.has(k)) m.set(k, h.pos === 'BB' || h.pos === 'BTN' ? 'call' : 'fold')
    VALUE_SQ.forEach(k => m.set(k, '3bet'))
    return { map: m, extra: [], shove: false, fallback: false, base }
  }
  const out = getExploitPreflopRange(base, {
    scenario: ctx, position: h.pos, effBB, heroIP: h.pos !== 'SB' && h.pos !== 'BB', raiserPos: raiser?.pos, raiserTag: raiser?.tag as ProPreIn['raiserTag'],
    blindTags: ctx === 'rfi' ? opponents(st).map(p => p.tag as ProPreIn['raiserTag']) : [], limpers: st.limpers,
  })
  return { map: out.map, extra: out.label ? [out.label] : [], shove: out.shove, fallback: false, base }
}

function toBest(ctx: PreCtx, a: RangeAction | undefined, eff: number, shove: boolean): MOpt {
  if (ctx === 'rfi') return a === 'raise' ? (eff <= 13 ? 'shove' : 'open') : 'fold'
  if (ctx === 'iso') return a === 'raise' || a === '3bet' ? (eff <= 13 ? 'shove' : 'iso') : a === 'call' ? 'limp' : 'fold'
  if (ctx === 'vsopen' || ctx === 'squeeze') return a === 'raise' ? 'shove' : a === '3bet' || a === '4bet' ? (shove || eff <= 25 ? 'shove' : 'threeBet') : a === 'call' ? 'call' : 'fold'
  return a === '4bet' || a === '3bet' || a === 'raise' ? 'shove' : a === 'call' ? 'call' : 'fold'
}
const GRID_RANKS = 'AKQJT98765432'
const gridKey = (i: number, j: number) => i === j ? GRID_RANKS[i] + GRID_RANKS[j] : i < j ? GRID_RANKS[i] + GRID_RANKS[j] + 's' : GRID_RANKS[j] + GRID_RANKS[i] + 'o'

function judgePre(scn: MScenario, st: MState, mode: MMode, o: JudgeOpts): Verdict {
  const key = handKey(scn.hole[0], scn.hole[1])
  const eff = effStack(st)
  const ctx = preCtx(st)
  const raiser = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  const p = { hand: key, pos: hero(st).pos, vpos: raiser?.pos ?? '', bb: Math.round(eff), n: st.callers + st.limpers }
  if (ctx === 'vsallin') {
    // facing a shove: call the top of the range only (tighter vs a NIT, wider vs a MANIAC)
    const tag = mode === 'pro' ? raiser?.tag ?? 'reg' : 'reg'
    const callSet = expandHands(tag === 'nit' ? 'QQ+, AKs, AKo' : tag === 'maniac' ? 'TT+, AQs+, AQo+, AJs' : 'JJ+, AKs, AKo, AQs')
    const call = callSet.includes(key)
    const grid: Record<string, GridAct> = {}
    for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) { const k = gridKey(i, j); grid[k] = callSet.includes(k) ? 'call' : 'fold' }
    return { best: call ? 'call' : 'fold', alts: {}, why: { key: call ? 'mk.wCallAllin' : 'mk.wFoldAllin', p }, grid }
  }
  const { map, extra, shove, fallback, base } = preMap(scn, st, mode, o)
  const toCall = maxBet(st) - hero(st).bet
  let best = toBest(ctx, map.get(key), eff, shove)
  if (best === 'limp' && toCall <= 0) best = 'check'
  if (best === 'fold' && toCall <= 0) best = 'check'
  const alts: Partial<Record<MOpt, number>> = {}
  if (best === 'threeBet') { alts.shove = 50; alts.call = 30 }
  if (best === 'shove') { alts.threeBet = 50; alts.open = 40; alts.iso = 40 }
  if (best === 'open' || best === 'iso') alts.shove = 40
  if (best === 'call') { alts.threeBet = 30; alts.shove = 20 }
  if (best === 'fold') alts.call = 15
  if (best === 'limp' || best === 'check') alts.iso = 50
  // the 13×13 chart that judged it
  const grid: Record<string, GridAct> = {}
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
    const k = gridKey(i, j); const b = toBest(ctx, map.get(k), eff, shove)
    grid[k] = b === 'fold' ? 'fold' : b === 'call' || b === 'limp' ? 'call' : 'raise'
  }
  // the PRO label only when PRO really changed THIS hand (never "wider defence: call" under a 3-bet verdict)
  const changed = mode === 'pro' && toBest(ctx, base.get(key), eff, false) !== best
  return { best, alts, why: { key: PRE_KEY[ctx]?.[best] ?? 'mk.wPre_fold', p, extra: changed ? extra : [] }, grid, fallback }
}

const tag3 = (t: MTag): 'nit' | 'reg' | 'station' => t === 'maniac' ? 'reg' : t

/** The board shows 3+ cards of a suit, the hero has no flush and holds NO card of that suit
 *  (no blocker): 3 = a flush is possible, 4 = one card of the suit is a flush. */
export function flushDanger(hole: Card[], board: Card[]): 0 | 3 | 4 {
  if (bestHandScore([...hole, ...board]).cat >= 5) return 0
  const sc = suitCount(board)
  const s = Object.keys(sc).find(k => sc[k] >= 3)
  if (!s || hole.some(h => h.suit === s)) return 0
  return sc[s] >= 4 ? 4 : 3
}

/** A pocket pair under exactly ONE overcard on a dry rainbow flop (K-6-3 with JJ / TT): no set. */
export function underpairDeny(hole: Card[], board: Card[]): boolean {
  if (board.length !== 3 || hole[0].rank !== hole[1].rank || !isDry(board)) return false
  const r = RV[hole[0].rank]
  return r >= 9 && !board.some(c => c.rank === hole[0].rank) && board.filter(c => RV[c.rank] > r).length === 1 && new Set(board.map(c => c.rank)).size === 3
}

/** Reasons that get their own "same plan, new card" sentence on a later street. */
const AGAIN = new Set(['mb.wStationNoBluff', 'mb.wMwCheck', 'mb.wMediumCheck', 'mb.wValueStation', 'mb.wValue', 'mb.wGiveUp',
  'mk.wValue', 'mk.wMwControl', 'mk.wGiveUp', 'mk.wMwCheck', 'mk.wControl', 'mk.wMwValue', 'mk.wNoBluffStation', 'mk.wValueMax'])
/** The turn / river reuses a reason already given on an earlier street → the sentence is rewritten
 *  around the new card (`nc`), never copied word for word (the board changed in between). */
export function streetAware(st: MState, board: Card[], v: Verdict): Verdict {
  if (st.street === 'pre' || st.street === 'flop' || v.why.again) return v
  const seen = st.steps.some(s => s.street !== 'pre' && s.street !== st.street && (s.why.base ?? s.why.key) === v.why.key)
  if (!seen) return v
  const c = board[board.length - 1]
  const key = AGAIN.has(v.why.key) ? v.why.key + '_again' : v.why.key
  return { ...v, why: { ...v.why, key, base: v.why.key, again: true, p: { ...v.why.p, nc: c.rank + c.suit } } }
}

function judgePost(scn: MScenario, st: MState, mode: MMode): Verdict {
  const h = hero(st)
  const opp = opponents(st)
  const nOpp = opp.length
  const toCall = maxBet(st) - h.bet
  const bettor = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  // the profile that matters: the bettor's · multiway, a STATION in the pot rules (no bluffs)
  const tag: MTag = mode !== 'pro' ? 'reg'
    : toCall > 0 && bettor ? bettor.tag
    : opp.some(p => p.tag === 'station') ? 'station' : opp.every(p => p.tag === 'nit') ? 'nit' : opp[0].tag
  const board = boardAt(scn, st.street), flop = board.slice(0, 3)
  const hc = handClass(scn.hole, board)
  const outs = st.street === 'river' ? 0 : drawOuts(scn.hole, board)
  const spr = sprOf(st)
  const p: Record<string, string | number> = { outs, spr: r1(spr), eq: Math.min(99, outs * (st.street === 'flop' ? 4 : 2)), n: nOpp + 1 }
  const V = (best: MOpt, key: string, alts: Partial<Record<MOpt, number>> = {}): Verdict => ({ best, alts, why: { key, p } })
  const heroAgg = st.aggressor === heroIdx(st)
  const heroFirstVsPFR = st.aggressor !== null && !heroAgg && !st.villActed
  // JJ / TT under ONE overcard on a dry rainbow flop: a small c-bet denies the overcards' equity
  if (toCall <= 0 && heroAgg && underpairDeny(scn.hole, board)) { p.pp = scn.hole[0].rank + scn.hole[1].rank; return V('bet33', 'mk.wUnderpairDeny', { check: 60, bet66: 40 }) }

  if (nOpp >= 2) {
    // ── MULTIWAY: no automatic c-bet, value bets bigger, draws need a price ──
    if (toCall <= 0) {
      const fd = flushDanger(scn.hole, board)
      if ((hc === 'monster' || hc === 'strong') && (fd === 4 || (fd === 3 && st.street !== 'flop' && hc === 'strong'))) return V('check', fd === 4 ? 'mk.wFlushBoardCheck' : 'mk.wFlushPotControl', { bet33: fd === 4 ? 10 : 40 })
      if (hc === 'monster' || hc === 'strong') return spr <= 1.2 ? V('shove', 'mk.wValueShove', { bet80: 60 }) : V(tag === 'station' ? 'bet80' : 'bet66', 'mk.wMwValue', { bet80: 60, bet66: 60, bet33: 20 })
      if (hc === 'draw') return tag === 'station' ? V('check', 'mk.wMwDrawCheck', { bet66: 30 }) : V('bet66', 'mk.wMwSemi', { check: 50, bet33: 30 })
      if (hc === 'medium') return V('check', 'mk.wMwControl', { bet33: 15 })
      return V('check', heroAgg ? 'mk.wMwCheck' : 'mk.wGiveUp', { bet33: 10 })
    }
    const odds = toCall / (st.pot + toCall); p.odds = Math.round(odds * 100)
    const eqDraw = outs * (st.street === 'flop' ? 4 : 2) / 100
    if (hc === 'monster') return V(h.bet > 0 || spr <= 1.5 ? 'shove' : 'raise', 'mk.wRaiseValue', { call: 50 })
    if (hc === 'strong') return h.bet > 0 && tag !== 'maniac' ? V('fold', 'mk.wHeroFold', { call: 20 }) : V('call', 'mk.wCallStrong', { raise: 30, fold: 10 })
    if (hc === 'draw' || hc === 'weak') return eqDraw + 0.06 >= odds ? V('call', 'mk.wMwCallDraw', { fold: 25 }) : V('fold', 'mk.wFoldDrawOdds', { call: 20 })
    if (hc === 'medium') return odds <= 0.2 && tag !== 'nit' ? V('call', 'mk.wCallOdds', { fold: 40 }) : V('fold', 'mk.wMwFoldMedium', { call: 20 })
    return V('fold', 'mk.wFoldAir', { call: 5 })
  }

  const villActed = st.villActed
  if (toCall <= 0) {
    if (hc === 'monster' || hc === 'strong') {
      // a flush on board and no card of the suit: a bet only gets called by better
      const fd = flushDanger(scn.hole, board)
      if (fd === 4) return V('check', 'mk.wFlushBoardCheck', { bet33: 10 })
      if (fd === 3 && st.street !== 'flop' && hc === 'strong') {
        return tag === 'nit' ? V('check', 'mk.wFlushPotControl', { bet33: 40 }) : V('bet33', 'mk.wFlushThin', { check: 70, bet66: 30 })
      }
      if (spr <= 1.2) return V('shove', 'mk.wValueShove', { bet80: 60 })
      if (heroFirstVsPFR && st.street !== 'river') return V('check', hc === 'monster' ? 'mk.wTrapXR' : 'mk.wCheckToPFR', { bet33: 50, bet66: 40 })
      return tag === 'station' ? V('bet80', 'mk.wValueMax', { bet66: 50, bet33: 20 }) : V('bet66', 'mk.wValue', { bet80: 50, bet33: 50 })
    }
    if (hc === 'medium') {
      if (st.street === 'flop' && heroAgg && isDry(flop) && (tag === 'nit' || tag === 'reg')) return V('bet33', 'mk.wCbetThin', { check: 50 })
      return V('check', 'mk.wControl', { bet33: 25 })
    }
    if (hc === 'draw') {
      if (tag === 'station' && spr > 2.5) return V('check', 'mk.wDrawStation', { bet33: 20 })
      if (heroFirstVsPFR && st.street === 'flop') return V('check', 'mk.wDrawXR', { bet66: 40 })
      if (spr <= 2) return V('shove', 'mk.wSemiShove', { bet66: 50, bet80: 50 })
      return V('bet66', 'mk.wSemiBluff', { bet80: 50, bet33: 40, shove: 20 })
    }
    // weak draw / air
    if (tag === 'station') return V('check', 'mk.wNoBluffStation')
    if (st.street === 'flop') {
      if (heroAgg && !isVeryWet(flop)) return V('bet33', isDry(flop) ? 'mk.wCbetDry' : 'mk.wCbetSmall', { bet66: 30, check: 20 })
      return V('check', 'mk.wGiveUp')
    }
    if (st.street === 'turn') {
      const turn = board[3]
      p.card = turn.rank + turn.suit
      if (st.heroBarrels.includes('flop')) {
        const a = turnAction(scn.hole, flop, turn, spr, tag3(tag))
        if (a === 'barrel') return V('bet66', 'mk.wTurnBarrel', { bet80: 50, bet33: 30 })
        if (a === 'shove') return V('shove', 'mk.wTurnShove', { bet80: 50, bet66: 50 })
        return V('check', 'mk.wTurnStop', { bet33: 10 })
      }
      if (heroInPosition(st) && villActed) return V('bet33', 'mk.wStab', { bet66: 50, check: 30 })
      return V('check', 'mk.wGiveUp')
    }
    // river: the blocker bluff when the flush gets there
    const river = board[4]
    const sc = suitCount(board)
    const X = Object.keys(sc).find(s => sc[s] >= 3)
    if (X && river.suit === X && (tag === 'nit' || tag === 'reg') && madeStrength(scn.hole, board) < 0.32) {
      const top = 'AKQJT'.split('').find(r => !board.some(c => c.suit === X && c.rank === r))
      p.card = (top ?? 'A') + X
      if (scn.hole.some(c => c.suit === X && c.rank === top)) return V('bet80', 'mk.wRiverBlocker', { bet66: 60 })
      return V('check', 'mk.wRiverNoBlocker')
    }
    return V('check', madeStrength(scn.hole, board) >= 0.32 ? 'mk.wShowdown' : 'mk.wGiveUp')
  }

  // facing a bet / raise / all-in
  const facingRaise = h.bet > 0
  const odds = toCall / (st.pot + toCall)
  p.odds = Math.round(odds * 100)
  const allIn = !!bettor && bettor.stack === 0
  const eqDraw = outs * (st.street === 'flop' ? 4 : 2) / 100
  if (hc === 'monster') return facingRaise || allIn || spr <= 1.5 ? V(allIn ? 'call' : 'shove', 'mk.wMonsterRaise', { call: 60 }) : V('raise', 'mk.wRaiseValue', { call: 50, shove: 40 })
  if (hc === 'strong') {
    if (facingRaise) return tag === 'maniac' ? V('call', 'mk.wCallManiac', { fold: 30 }) : V('fold', 'mk.wHeroFold', { call: 15 })
    if (st.street === 'river' && tag === 'nit' && toCall >= st.pot * 0.35) return V('fold', 'mk.wHeroFoldNit', { call: 20 })
    if (allIn) return tag === 'nit' ? V('fold', 'mk.wHeroFoldNit', { call: 25 }) : V('call', 'mk.wCallStrong', { fold: 20 })
    return V('call', 'mk.wCallStrong', { raise: 30, shove: 15 })
  }
  if (hc === 'medium') {
    if (facingRaise) return V('fold', 'mk.wHeroFold', { call: 10 })
    if (tag === 'maniac') return V('call', 'mk.wCallManiac', { fold: 30 })
    if (tag === 'nit') return V('fold', 'mk.wFoldNitBet', { call: 20 })
    const ok = st.street === 'river' ? odds <= 0.26 : odds <= 0.3
    return ok ? V('call', 'mk.wCallOdds', { fold: 30 }) : V('fold', 'mk.wFoldOdds', { call: 25 })
  }
  if (hc === 'draw') {
    if (allIn) return eqDraw >= odds ? V('call', 'mk.wCallDrawOdds', { fold: 20 }) : V('fold', 'mk.wFoldDrawOdds', { call: 20 })
    if (st.street === 'flop' && !facingRaise && tag !== 'station' && spr > 1.5) return V('raise', 'mk.wXRSemi', { call: 50, shove: 40 })
    return eqDraw + 0.05 >= odds ? V('call', 'mk.wCallDrawOdds', { fold: 20, raise: 20 }) : V('fold', 'mk.wFoldDrawOdds', { call: 25 })
  }
  if (hc === 'weak' && eqDraw >= odds) return V('call', 'mk.wCallDrawOdds', { fold: 40 })
  return V('fold', hc === 'weak' ? 'mk.wFoldDrawOdds' : 'mk.wFoldAir', { call: 5 })
}

/** The verdict for the hero's decision in this state (mode = the strategy that judges;
 *  MY RANGES judges the preflop with the user's charts, the postflop like GTO). */
export function judge(scn: MScenario, st: MState, mode: MMode, o: JudgeOpts = {}): Verdict {
  const v = st.street === 'pre' ? judgePre(scn, st, mode, o) : streetAware(st, boardAt(scn, st.street), judgePost(scn, st, mode))
  const opts = heroOptions(scn, st)
  if (!opts.includes(v.best)) {
    // fit the verdict to what's on offer (a big bet that is really a shove, a raise that is all-in…)
    const chain: Partial<Record<MOpt, MOpt[]>> = {
      bet100: ['shove', 'bet80', 'bet66'], bet80: ['shove', 'bet100', 'bet66'], bet66: ['shove', 'bet80', 'bet100', 'bet33'], bet33: ['bet66', 'shove'], raise: ['shove', 'call'],
      shove: ['raise', 'bet80', 'call'], threeBet: ['shove'], iso: ['shove'], open: ['shove'], limp: ['check', 'fold'], check: ['limp'], fold: ['check'],
    }
    const alt = (chain[v.best] ?? []).find(x => opts.includes(x))
    if (alt) v.best = alt
  }
  return v
}

export function scoreOf(v: Verdict, choice: MOpt): number {
  if (choice === v.best) return 100
  const a = v.alts[choice]
  if (a !== undefined) return a
  if (AGGR.includes(choice) && AGGR.includes(v.best)) return 25   // two sizings of the same idea: never a zero
  return 0
}

// ── villains ──
const CALL_OPEN: Record<MTag, number> = { station: -1, maniac: 2, reg: 5, nit: 8 }
const CALL_3B: Record<MTag, number> = { station: 4, maniac: 5, reg: 8, nit: 10 }
const FOURBET: Record<MTag, number> = { station: 99, maniac: 9, reg: 12, nit: 13 }
const THREEBET: Record<MTag, number> = { station: 99, maniac: 9, reg: 12, nit: 14 }
const CALL_SHOVE: Record<MTag, number> = { station: 7, maniac: 6, reg: 9, nit: 11 }

type VAct = { act: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'shove'; to?: number }

function villainPre(scn: MScenario, st: MState, i: number): VAct {
  const v = st.ps[i]
  const chen = preflopStrength(v.hole[0], v.hole[1])
  const tag = v.tag
  const mb = maxBet(st)
  if (mb - v.bet <= 0) return { act: 'check' }                       // the BB's option
  const lr = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  if (lr && lr.stack === 0) return chen >= CALL_SHOVE[tag] + (scn.phase === 3 && tag === 'nit' ? 1 : 0) ? { act: 'call' } : { act: 'fold' }
  if (lr && lr.hero) {
    if (v.raisedPre) {                                                   // the hero re-raised his open
      if (chen >= FOURBET[tag]) return { act: 'shove' }
      return chen >= CALL_3B[tag] ? { act: 'call' } : { act: 'fold' }
    }
    if (v.calledPre && st.raises >= 2) return chen >= CALL_3B[tag] + (tag === 'station' ? 0 : 1) ? { act: 'call' } : { act: 'fold' }   // squeezed
    // the hero opened / isolated
    if (chen >= THREEBET[tag] && mb < 7) {
      const to = half(mb * 3.4)
      return to >= (v.stack + v.bet) * 0.4 ? { act: 'shove' } : { act: 'raise', to }
    }
    return v.always || chen >= CALL_OPEN[tag] ? { act: 'call' } : { act: 'fold' }
  }
  // another villain raised (a 4-bet over the hero's squeeze…)
  return chen >= 12 ? { act: 'call' } : { act: 'fold' }
}

function villainPost(scn: MScenario, st: MState, i: number, rng: () => number): VAct {
  const v = st.ps[i]
  const tag = v.tag
  const board = boardAt(scn, st.street)
  const vc = handClass(v.hole, board)
  const mb = maxBet(st)
  const toCall = mb - v.bet
  const river = st.street === 'river'
  const passive = tag === 'station' || tag === 'nit'
  const multi = live(st).length >= 3
  const betTo = (f: number): VAct => ({ act: 'bet', to: Math.min(r1(st.pot * f), v.stack + v.bet) })
  if (toCall <= 0) {
    if (st.aggressor === i && st.street === 'flop') {   // c-bet as the preflop raiser
      if (multi) return tag === 'maniac' ? betTo(0.5) : vc === 'air' || vc === 'weak' || (passive && vc === 'medium') ? { act: 'check' } : betTo(0.5)
      if (tag === 'reg') return betTo(0.33)
      if (tag === 'maniac') return betTo(0.5)
      if (tag === 'nit') return vc === 'air' || vc === 'weak' ? { act: 'check' } : betTo(0.5)
      return vc === 'monster' || vc === 'strong' ? betTo(0.5) : { act: 'check' }
    }
    // no donk into the raiser: on the flop always; later, while he keeps barrelling (only a monster leads)
    const prev: MStreet = st.street === 'river' ? 'turn' : 'flop'
    const agg = st.aggressor !== null ? st.ps[st.aggressor] : null
    if (agg && st.aggressor !== i && tag !== 'maniac'
      && (st.street === 'flop' || (vc !== 'monster' && (!agg.hero || st.heroBarrels.includes(prev))))) return { act: 'check' }
    // a passive monster traps… unless the hero checked the turn: then it bets the river for value
    if (vc === 'monster') return passive && !(river && !st.heroBarrels.includes('turn')) ? { act: 'check' } : betTo(0.6)
    if (vc === 'strong') return tag === 'nit' ? { act: 'check' } : passive && !river ? { act: 'check' } : betTo(0.55)
    if (vc === 'draw') return !multi && (tag === 'reg' || tag === 'maniac') ? betTo(0.55) : { act: 'check' }
    if (tag === 'maniac') return rng() < 0.65 ? betTo(0.7) : { act: 'check' }
    if (tag === 'reg' && !multi && st.street !== 'flop' && rng() < 0.35) return betTo(0.5)
    return { act: 'check' }
  }
  // facing a bet / raise
  const f = toCall / Math.max(0.1, st.pot - toCall)
  const bettor = st.lastRaiser !== null ? st.ps[st.lastRaiser] : null
  const bettorAllIn = !!bettor && bettor.stack === 0
  const facingRaise = v.bet > 0
  const raiseTo = (): VAct => {
    const to = r1(mb * 3)
    return to >= (v.stack + v.bet) * 0.6 ? { act: 'shove' } : { act: 'raise', to }
  }
  if (bettorAllIn || facingRaise) {
    if (vc === 'monster') return bettorAllIn ? { act: 'call' } : { act: 'shove' }
    if (vc === 'strong') return tag === 'nit' && facingRaise ? { act: 'fold' } : { act: 'call' }
    if (vc === 'medium' || vc === 'draw') return !multi && (tag === 'station' || tag === 'maniac') ? { act: 'call' } : { act: 'fold' }
    return { act: 'fold' }
  }
  if (vc === 'monster') return passive ? (river ? raiseTo() : { act: 'call' }) : st.street === 'flop' && tag === 'reg' ? { act: 'call' } : raiseTo()
  if (vc === 'strong') return tag === 'maniac' && st.street === 'flop' ? raiseTo() : tag === 'nit' && river && f > 0.7 ? { act: 'fold' } : { act: 'call' }
  if (vc === 'medium') {
    if (tag === 'station' || tag === 'maniac') return { act: 'call' }
    // a big turn barrel on an OVERCARD folds the middle pairs (77–99) of a reg
    const overTurn = st.street === 'turn' && RV[board[3].rank] > Math.max(...board.slice(0, 3).map(c => RV[c.rank]))
    if (tag === 'reg') return f <= (river || multi ? 0.5 : overTurn ? 0.55 : 0.7) ? { act: 'call' } : { act: 'fold' }
    return f <= 0.4 && st.street === 'flop' && !multi ? { act: 'call' } : { act: 'fold' }
  }
  if (vc === 'draw') return tag === 'maniac' ? raiseTo() : tag === 'nit' && f > 0.5 ? { act: 'fold' } : { act: 'call' }
  if (vc === 'weak') return tag === 'station' && !river ? { act: 'call' } : tag === 'reg' && st.street === 'flop' && f <= 0.4 ? { act: 'call' } : { act: 'fold' }
  // air
  if (tag === 'maniac' && st.street === 'flop' && !multi && rng() < 0.3) return raiseTo()
  if (tag === 'station' && st.street === 'flop' && f <= 0.5 && Math.max(...v.hole.map(c => RV[c.rank])) > Math.max(...board.map(c => RV[c.rank]))) return { act: 'call' }
  return { act: 'fold' }
}

// ── state machine ──
const clone = (st: MState): MState => ({
  ...st, ps: st.ps.map(p => ({ ...p })), heroBarrels: [...st.heroBarrels], events: [...st.events], steps: [...st.steps],
})
const NEXT: Record<MStreet, MStreet> = { pre: 'flop', flop: 'turn', turn: 'river', river: 'river' }

function put(st: MState, i: number, to: number) {
  const p = st.ps[i]
  const x = Math.max(0, Math.min(to - p.bet, p.stack))
  p.stack -= x; p.bet += x; p.inv += x; st.pot += x
}

/** Showdown with side pots (dead money goes to the main pot). Returns the hero's winnings. */
function showdownWinnings(scn: MScenario, st: MState): { won: number; result: 'win' | 'lose' | 'split' } {
  const score = (p: MPlayer) => bestHandScore([...p.hole, ...scn.board]).score
  const levels = [...new Set(st.ps.map(p => p.inv))].filter(x => x > 0).sort((a, b) => a - b)
  let prev = 0, won = 0, dead = st.dead, heroShared = false, heroLost = false
  for (const lv of levels) {
    const amount = st.ps.reduce((a, p) => a + Math.max(0, Math.min(p.inv, lv) - prev), 0) + dead
    dead = 0
    const elig = st.ps.filter(p => !p.folded && p.inv >= lv)
    if (elig.length) {
      const best = Math.max(...elig.map(score))
      const winners = elig.filter(p => score(p) === best)
      if (winners.some(p => p.hero)) { won += amount / winners.length; if (winners.length > 1) heroShared = true }
      else if (elig.some(p => p.hero)) heroLost = true
    }
    prev = lv
  }
  const inv = st.ps.find(p => p.hero)!.inv
  return { won, result: heroShared && !heroLost && Math.abs(won - inv) < 0.05 * inv + 0.01 ? 'split' : won > inv ? 'win' : 'lose' }
}

function finish(scn: MScenario, st: MState, how: 'heroFold' | 'villFold' | 'showdown') {
  const h = hero(st)
  if (how === 'heroFold') { st.over = { how, net: r1(-h.inv), result: 'lose' }; return }
  if (how === 'villFold') { st.over = { how, net: r1(st.pot - h.inv), result: 'win' }; return }
  st.street = 'river'
  const { won, result } = showdownWinnings(scn, st)
  for (const p of opponents(st)) st.events.push({ street: 'river', pos: p.pos, hero: false, act: 'showdown', cards: p.hole })
  st.over = { how, net: r1(won - h.inv), result }
}

/** Uncalled bet → back to its owner. */
function refund(st: MState) {
  const bets = st.ps.map(p => p.bet).sort((a, b) => b - a)
  const top = st.ps.find(p => p.bet === bets[0])!
  const d = bets[0] - (bets[1] ?? 0)
  if (d > 0) { top.bet -= d; top.stack += d; top.inv -= d; st.pot -= d }
}

function closeStreet(scn: MScenario, st: MState) {
  refund(st)
  const inHand = live(st)
  if (inHand.length === 1) { finish(scn, st, inHand[0].hero ? 'villFold' : 'heroFold'); return }
  const canAct = inHand.filter(p => p.stack > 0)
  if (st.street === 'river' || canAct.length <= 1 || hero(st).stack === 0) { finish(scn, st, 'showdown'); return }
  st.street = NEXT[st.street]
  st.ps.forEach(p => { p.bet = 0; p.acted = false })
  st.last = -1; st.lastRaiser = null; st.villActed = false
  const b = boardAt(scn, st.street)
  st.events.push({ street: st.street, pos: '', hero: false, act: 'deal', cards: st.street === 'flop' ? b : [b[b.length - 1]] })
}

/** Apply an action of player i. */
function apply(st: MState, i: number, a: VAct) {
  const p = st.ps[i]
  const mb = maxBet(st)
  p.acted = true; st.last = i
  if (!p.hero) st.villActed = true
  if (a.act === 'fold') { p.folded = true; st.events.push({ street: st.street, pos: p.pos, hero: p.hero, act: 'fold' }); return }
  if (a.act === 'check') { st.events.push({ street: st.street, pos: p.pos, hero: p.hero, act: 'check' }); return }
  if (a.act === 'call') {
    put(st, i, mb)
    if (st.street === 'pre') { st.callers++; p.calledPre = true }
    st.events.push({ street: st.street, pos: p.pos, hero: p.hero, act: p.stack === 0 ? 'callAllin' : 'call', bb: r1(p.bet) })
    return
  }
  const to = a.act === 'shove' ? p.stack + p.bet : a.to!
  put(st, i, to)
  const isRaise = mb > (st.street === 'pre' ? 1 : 0)
  if (p.bet > mb) {
    st.lastRaiser = i; st.aggressor = i
    if (st.street === 'pre') { st.raises++; st.callers = 0; p.raisedPre = true }
  }
  st.events.push({ street: st.street, pos: p.pos, hero: p.hero, act: p.stack === 0 ? 'allin' : isRaise || st.street === 'pre' ? 'raiseTo' : 'bet', bb: r1(p.bet) })
}

/** Let the villains act (and deal the streets) until the hero must act or the hand is over. */
function advance(scn: MScenario, st: MState) {
  for (let guard = 0; guard < 200 && !st.over; guard++) {
    if (live(st).length === 1) { closeStreet(scn, st); continue }
    const i = nextActor(st)
    if (i === -1) { closeStreet(scn, st); continue }
    if (st.ps[i].hero) return
    const rng = mulberry(hashStr(scn.id) + st.events.length * 7919 + i)
    apply(st, i, st.street === 'pre' ? villainPre(scn, st, i) : villainPost(scn, st, i, rng))
  }
}

/** Play the hero's choice: records the judged step, then lets the villains react (and deals the
 *  next streets) until the hero must act again or the hand is over. */
export function play(scn: MScenario, st0: MState, choice: MOpt, mode: MMode, o: JudgeOpts = {}): MState {
  return playWith(scn, st0, choice, judge(scn, st0, mode, o), mode, heroOptions(scn, st0))
}

/** Records the step with a GIVEN verdict (another trainer's judge) and plays the choice. */
export function playWith(scn: MScenario, st0: MState, choice: MOpt, v: Verdict, mode: MMode, offered: MOpt[]): MState {
  const st = clone(st0)
  const amts: Partial<Record<MOpt, number>> = {}
  for (const x of offered) amts[x] = r1(optAmount(scn, st, x))
  amts[v.best] ??= r1(optAmount(scn, st, v.best))
  st.steps.push({
    street: st.street, ctx: st.street === 'pre' ? preCtx(st) : undefined, choice, best: v.best, score: scoreOf(v, choice),
    spr: r1(sprOf(st)), pot: r1(st.pot), opps: opponents(st).length, why: v.why, mode, amts, grid: v.grid, fallback: v.fallback,
  })
  const hi = heroIdx(st)
  if (choice === 'fold') { apply(st, hi, { act: 'fold' }); finish(scn, st, 'heroFold'); return st }
  if (choice === 'check') apply(st, hi, { act: 'check' })
  else if (choice === 'call' || choice === 'limp') apply(st, hi, { act: 'call' })
  else {
    apply(st, hi, { act: 'raise', to: optAmount(scn, st, choice) })
    if (st.street !== 'pre') st.heroBarrels.push(st.street)
  }
  advance(scn, st)
  return st
}

/** Score of a finished hand (average of its decisions) + grade. */
export function handGrade(st: MState): { score: number; grade: 'S' | 'A' | 'B' | 'C' | 'D' } {
  const score = st.steps.length ? Math.round(st.steps.reduce((a, s) => a + s.score, 0) / st.steps.length) : 0
  const grade = score >= 90 ? 'S' : score >= 75 ? 'A' : score >= 60 ? 'B' : score >= 40 ? 'C' : 'D'
  return { score, grade }
}
