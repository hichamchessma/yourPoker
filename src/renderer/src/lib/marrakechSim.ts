// ─── MARRAKECH TURBO SIM — a whole hand, preflop → river, with branches ───────────
// A 15-min Turbo MTT (BB ante) in 3 phases: accumulation (50–100 BB), the critical zone
// (22–40 BB) and the bubble (12–22 BB). Each scenario is one of 12 TRAP archetypes (the
// spots players get wrong: iso vs a station, borderline opens, merged / light 3-bets,
// discipline vs a nit, BB defence + check-raise, small c-bets, value max, paired turns,
// stop-bluff, blocker 3-barrels, resteal shoves, hero-folds). The hero plays the whole
// hand: every decision is JUDGED (GTO = the reference charts, profile-blind · PRO EXPLOIT =
// the live PRO coach's ranges + profile reads) and the villain REACTS with his real cards
// according to his profile, so each choice changes the rest of the hand. Pure (no React /
// i18n): the UI translates the `why` keys; the bench drives it directly.
import type { Card } from './postflopAdvisor'
import { bestHandScore } from './pokerEngine'
import { madeStrength, preflopStrength } from './rangeEstimator'
import { buildRangeMap, type RangeAction } from './preflopRanges'
import { getExploitPreflopRange, expandHands, proIsoBB, type ProPreIn } from './proExploitCoach'
import { drawOuts, classifyTurn, turnAction } from './turnProjection'

export type MTag = 'station' | 'nit' | 'reg' | 'maniac'
export type MMode = 'gto' | 'pro'
export type MStreet = 'pre' | 'flop' | 'turn' | 'river'
export type MOpt = 'fold' | 'check' | 'call' | 'limp' | 'open' | 'iso' | 'threeBet' | 'shove' | 'bet33' | 'bet66' | 'bet80' | 'raise'
type PreCtx = 'rfi' | 'iso' | 'vsopen' | 'vs3bet' | 'vsallin'
type HClass = 'monster' | 'strong' | 'medium' | 'draw' | 'weak' | 'air'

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
// postflop order (first to act first)
const ORDER = ['SB', 'BB', 'UTG', 'UTG+1', 'MP', 'HJ', 'CO', 'BTN']

export interface MScenario {
  id: string
  arch: number                    // 1..12
  phase: 1 | 2 | 3
  level: number; sb: number; bb: number
  playersLeft: number; itm: number
  heroPos: string; villPos: string; villTag: MTag
  others: { pos: string; tag: MTag }[]
  heroStack0: number; villStack0: number   // BB, before the blinds
  hole: [Card, Card]; vill: [Card, Card]; board: Card[]
  pre: 'unopened' | 'limpers' | 'open'
  limpers: number; openBB: number
  heroIP: boolean
}

export interface MWhy { key: string; p: Record<string, string | number>; extra?: string[] }
export interface MStep { street: MStreet; choice: MOpt; best: MOpt; score: number; spr: number; pot: number; why: MWhy; mode: MMode; amts: Partial<Record<MOpt, number>> }
export interface MEvent { street: MStreet; who: 'hero' | 'vill' | 'other' | 'deal'; act: string; bb?: number; cards?: Card[] }
export interface MState {
  street: MStreet; preCtx: PreCtx
  pot: number                       // every chip in the middle (current-street bets included)
  hero: number; vill: number        // stacks behind
  heroBet: number; villBet: number  // committed on this street
  heroInv: number                   // hero's total investment in the hand
  aggressor: 'hero' | 'vill' | null // last aggressor (initiative)
  villActed: boolean                // villain already acted on this street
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
const isDry = (flop: Card[]) => Math.max(...Object.values(suitCount(flop))) <= 1 && maxInWindow(flop) <= 2
const isVeryWet = (flop: Card[]) => Math.max(...Object.values(suitCount(flop))) >= 3 || (maxInWindow(flop) >= 3 && Math.max(...Object.values(suitCount(flop))) >= 2)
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

// ── the 12 archetypes ──
interface Arch {
  phases: (1 | 2 | 3)[]; bb?: [number, number]
  pre: 'unopened' | 'limpers' | 'open'
  heroPos: string[]; villPos: (h: string) => string[]; tags: MTag[]
  hero: string; vill: string
  /** optional board builder / filter (flop, turn, river) */
  board?: (hole: Card[], vill: Card[], deck: Card[], rnd: () => number) => Card[] | null
}
const BB_DEF = '22+, A2s+, A7o+, K5s+, KTo+, Q8s+, QTo+, J8s+, JTo, T7s+, 97s+, 86s+, 75s+, 64s+, 54s'
const LATE_OPEN = '22+, A2s+, A2o+, K7s+, K9o+, Q8s+, QTo+, J8s+, T8s+, 97s+, 86s+, 76s, 65s, 54s'
const randomBoard = (deck: Card[], rnd: () => number): Card[] => { const d = [...deck]; return [0, 1, 2, 3, 4].map(() => d.splice(Math.floor(rnd() * d.length), 1)[0]) }
const take = (deck: Card[], f: (c: Card) => boolean, rnd: () => number, used: Card[]): Card | null => {
  const c = deck.filter(x => f(x) && !used.some(u => same(u, x)))
  return c.length ? pick(c, rnd) : null
}

const ARCHS: Arch[] = [
  // 1 · iso 1–2 limpers (STATION) in position with a playable hand
  { phases: [1, 2], pre: 'limpers', heroPos: ['CO', 'BTN'], villPos: () => ['UTG+1', 'MP'], tags: ['station'],
    hero: 'K9s, A7o, 77, T9s, KTs, A9o, QJo, 88, A8o, J9s, QTs, 66', vill: 'A2o-A9o, K2s-K9s, Q8s+, J8s+, T8s+, 97s+, 86s+, 75s+, 22-99, K9o-KJo, QTo+, JTo' },
  // 2 · borderline open UTG / MP on a REG / NIT table
  { phases: [1, 2], pre: 'unopened', heroPos: ['UTG', 'UTG+1', 'MP'], villPos: () => ['BB'], tags: ['reg', 'nit'],
    hero: 'KJo, 66, A9s, T9s, ATo, QJs, 55, KTs, A8s, 77, QTs, KQo, AJo, 98s, J9s, A5s', vill: BB_DEF },
  // 3 · merged 3-bet vs a STATION's open / light 3-bet with a blocker vs a late REG
  { phases: [1, 2], pre: 'open', heroPos: ['BTN', 'SB'], villPos: () => ['HJ', 'CO'], tags: ['station', 'reg'],
    hero: 'AJo, KQs, TT, AQo, KQo, 99, ATs, KJs, A5s, A4s, KTs, K9s, A3s, QTs, J9s', vill: LATE_OPEN },
  // 4 · discipline vs a NIT's open, out of position
  { phases: [1, 2, 3], pre: 'open', heroPos: ['BB', 'SB'], villPos: () => ['UTG', 'UTG+1'], tags: ['nit'],
    hero: 'AQs, JJ, KQo, AJo, KJs, TT, AQo, 99, ATs, AJs, 88, KQs', vill: 'TT+, AQs+, AKo, AJs, KQs' },
  // 5 · BB defence vs a BTN open, then a semi-bluff check-raise on a connected flop
  { phases: [1, 2], bb: [30, 100], pre: 'open', heroPos: ['BB'], villPos: () => ['BTN'], tags: ['reg', 'maniac'],
    hero: 'T9s, 98s, 87s, 76s, J9s, 65s, T8s, 97s, JTs, 86s', vill: LATE_OPEN,
    board: (hole, _v, deck, rnd) => {
      for (let k = 0; k < 300; k++) {
        const b = randomBoard(deck, rnd)
        const flop = b.slice(0, 3)
        if (drawOuts(hole, flop) >= 8 && !ownPairOn(hole, flop) && bestHandScore([...hole, ...flop]).cat === 0) return b
      }
      return null
    } },
  // 6 · small c-bet on a dry flop vs NIT / REG, then the 2-barrel question
  { phases: [1, 2], pre: 'unopened', heroPos: ['CO', 'BTN'], villPos: () => ['BB'], tags: ['nit', 'reg'],
    hero: 'AQo, AJo, KQo, KJo, AJs, ATs, KTs, QJs, AQs, KQs, ATo', vill: BB_DEF,
    board: (hole, _v, deck, rnd) => {
      for (let k = 0; k < 400; k++) {
        const b = randomBoard(deck, rnd); const flop = b.slice(0, 3)
        if (isDry(flop) && Math.max(...flop.map(c => RV[c.rank])) >= 13 && flop.filter(c => RV[c.rank] <= 9).length === 2
          && new Set(flop.map(c => c.rank)).size === 3 && !ownPairOn(hole, flop)) return b
      }
      return null
    } },
  // 7 · value max with top pair vs a STATION
  { phases: [1, 2], pre: 'unopened', heroPos: ['HJ', 'CO', 'BTN'], villPos: () => ['BB'], tags: ['station'],
    hero: 'AKo, AQo, KQo, AJo, AKs, AQs, KJs, QJs, KQs', vill: BB_DEF,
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
  { phases: [1, 2], pre: 'unopened', heroPos: ['CO', 'BTN'], villPos: () => ['BB'], tags: ['nit', 'reg', 'station'],
    hero: 'AKo, AKs, AJo, KJo, AJs, KJs, ATo, KTo', vill: BB_DEF,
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
  { phases: [1, 2], pre: 'unopened', heroPos: ['CO', 'BTN'], villPos: () => ['BB'], tags: ['reg', 'station', 'nit'],
    hero: 'AKo, AQo, KQo, AJo, KJo', vill: BB_DEF,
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
  { phases: [1], pre: 'unopened', heroPos: ['CO', 'BTN'], villPos: () => ['BB'], tags: ['nit', 'reg'],
    hero: 'AKo, AQo, AJo, KQo, ATo, KJo', vill: BB_DEF,
    board: (hole, vill, deck, rnd) => {
      const used = [...hole, ...vill]
      const ace = hole.find(h => h.rank === 'A')
      const X = ace && rnd() < 0.6 ? ace.suit : pick(SUITS.filter(s => !hole.some(h => h.suit === s)), rnd)
      for (let k = 0; k < 400; k++) {
        const flop = randomBoard(deck, rnd).slice(0, 3)
        if (flop.filter(c => c.suit === X).length !== 1 || Math.max(...Object.values(suitCount(flop))) > 1 || ownPairOn(hole, flop)
          || new Set(flop.map(c => c.rank)).size < 3 || Math.max(...flop.map(c => RV[c.rank])) > 10 || maxInWindow(flop) > 2) continue
        const turn = take(deck, c => c.suit === X && RV[c.rank] >= 11 && !hole.some(h => h.rank === c.rank), rnd, [...used, ...flop])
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
  { phases: [2, 3], bb: [14, 24], pre: 'open', heroPos: ['SB', 'BB', 'BTN'], villPos: h => h === 'BTN' ? ['CO'] : ['CO', 'BTN'], tags: ['reg', 'maniac', 'station'],
    hero: 'A8s, A5s, 66, 77, KJs, ATo, A9s, KQo, 55, A7s, QJs, KTs, A4s, 44, AJo, K9s, A9o', vill: LATE_OPEN },
  // 12 · hero-fold on the river vs a check-raise from a passive profile
  { phases: [1], pre: 'unopened', heroPos: ['HJ', 'CO', 'BTN'], villPos: () => ['BB'], tags: ['nit', 'station'],
    hero: 'AKo, AQo, AKs, KQs, AJs, QQ, JJ', vill: '22-99, 54s, 65s, 76s, 87s, 98s, T9s, A5s, A4s',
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
]

const PHASE_ARCHS: number[] = ARCHS.map((_, i) => i + 1)

export interface GenOpts { mode?: MMode; rnd?: () => number; avoidArch?: number; arch?: number }
/** A complex spot (one of the 12 traps) — 1 000+ unique combinations (archetype × hand × suits
 *  × positions × profile × stacks × level × board). */
export function generateMarrakechScenario(o: GenOpts = {}): MScenario {
  const rnd = o.rnd ?? Math.random
  for (let tries = 0; tries < 400; tries++) {
    const arch = o.arch ?? pick(PHASE_ARCHS.filter(a => a !== o.avoidArch), rnd)
    const A = ARCHS[arch - 1]
    const phase = pick(A.phases, rnd)
    let [lo, hi] = PHASE_BB[phase]
    if (A.bb) { lo = Math.max(lo, A.bb[0]); hi = Math.min(hi, A.bb[1]) }
    if (lo > hi) continue
    const effBB = Math.round(lo + rnd() * (hi - lo))
    const level = pick(PHASE_LEVELS[phase], rnd)
    const [sb, bb] = LEVELS[level - 1]
    const heroPos = pick(A.heroPos, rnd), villPos = pick(A.villPos(heroPos), rnd)
    const tag = pick(A.tags, rnd)
    const hole = cardsFor(pick(expandHands(A.hero), rnd), rnd, [])
    if (!hole) continue
    const vill = cardsFor(pick(expandHands(A.vill), rnd), rnd, hole)
    if (!vill) continue
    const deck = SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s } as Card))).filter(c => ![...hole, ...vill].some(d => same(d, c)))
    const board = A.board ? A.board(hole, vill, deck, rnd) : randomBoard(deck, rnd)
    if (!board) continue
    const heroCovers = rnd() < 0.5
    const heroStack0 = heroCovers ? Math.round(effBB * (1.1 + rnd() * 0.6)) : effBB
    const villStack0 = heroCovers ? effBB : Math.round(effBB * (1.1 + rnd() * 0.6))
    const limpers = A.pre === 'limpers' ? (rnd() < 0.5 ? 1 : 2) : 0
    const openBB = A.pre === 'open' ? (phase === 1 ? 2.5 : 2.2) : 0
    const itm = 15
    const playersLeft = phase === 1 ? 70 + Math.floor(rnd() * 70) : phase === 2 ? 22 + Math.floor(rnd() * 24) : 16 + Math.floor(rnd() * 4)
    const seatsTaken = new Set([heroPos, villPos])
    const others = ORDER.filter(p => !seatsTaken.has(p)).slice(0, 4).map(pos => ({ pos, tag: pick<MTag>(['nit', 'reg', 'station', 'maniac'], rnd) }))
    const heroIP = ORDER.indexOf(heroPos) > ORDER.indexOf(villPos)
    const id = [arch, handKey(hole[0], hole[1]), hole.map(c => c.rank + c.suit).join(''), board.map(c => c.rank + c.suit).join(''), heroPos, villPos, tag, effBB, level].join('|')
    return { id, arch, phase, level, sb, bb, playersLeft, itm, heroPos, villPos, villTag: tag, others, heroStack0, villStack0, hole, vill, board, pre: A.pre, limpers, openBB, heroIP }
  }
  throw new Error('generateMarrakechScenario: no spot')
}

// ── the hand ──
export function startHand(scn: MScenario): MState {
  const st: MState = {
    street: 'pre', preCtx: scn.pre === 'unopened' ? 'rfi' : scn.pre === 'limpers' ? 'iso' : 'vsopen',
    pot: 0, hero: scn.heroStack0, vill: scn.villStack0, heroBet: 0, villBet: 0, heroInv: 0,
    aggressor: null, villActed: true, heroBarrels: [], events: [], steps: [], over: null,
  }
  const post = (who: 'hero' | 'vill', x: number, street = true) => {
    if (who === 'hero') { st.hero -= x; st.heroInv += x; if (street) st.heroBet += x } else { st.vill -= x; if (street) st.villBet += x }
    st.pot += x
  }
  // blinds + BB ante (the BB pays the ante)
  st.pot += 1.5 + 1
  if (scn.heroPos === 'SB') { post('hero', 0.5); st.pot -= 0.5 }
  if (scn.heroPos === 'BB') { post('hero', 1); post('hero', 1, false); st.pot -= 2 }
  if (scn.villPos === 'SB') { post('vill', 0.5); st.pot -= 0.5 }
  if (scn.villPos === 'BB') { post('vill', 1); post('vill', 1, false); st.pot -= 2 }
  if (scn.pre === 'limpers') {
    st.pot += scn.limpers - 1
    post('vill', 1)
    st.events.push({ street: 'pre', who: 'vill', act: 'limp', bb: 1 })
    if (scn.limpers > 1) st.events.push({ street: 'pre', who: 'other', act: 'limp', bb: 1 })
  } else if (scn.pre === 'open') {
    post('vill', scn.openBB - st.villBet)
    st.aggressor = 'vill'
    st.events.push({ street: 'pre', who: 'vill', act: 'open', bb: scn.openBB })
  } else {
    st.events.push({ street: 'pre', who: 'other', act: 'foldsTo' })
  }
  return st
}

const effStack = (st: MState) => Math.min(st.hero + st.heroBet, st.vill + st.villBet)
export const sprOf = (st: MState): number => st.pot > 0 ? Math.min(st.hero, st.vill) / st.pot : 0
const toCallOf = (st: MState) => Math.max(0, st.villBet - st.heroBet)

/** Raise-to amount (street total) of a hero option. */
export function optAmount(scn: MScenario, st: MState, o: MOpt): number {
  const allIn = st.hero + st.heroBet
  const cap = (x: number) => Math.min(r1(x), allIn)
  switch (o) {
    case 'call': return Math.min(st.villBet, allIn)
    case 'limp': return 1
    case 'open': return cap(scn.phase === 1 ? 2.5 : 2.2)
    case 'iso': return cap(proIsoBB(scn.limpers) + (scn.limpers > 1 ? 0.5 : 0))
    case 'threeBet': return cap(half(st.villBet * (scn.heroIP ? 3 : 3.8)))
    case 'shove': return allIn
    case 'bet33': return cap(st.pot * 0.33)
    case 'bet66': return cap(st.pot * 0.66)
    case 'bet80': return cap(st.pot * 0.8)
    case 'raise': return cap(st.villBet * 3)
    default: return st.heroBet
  }
}

/** The hero's choices right now. */
export function heroOptions(scn: MScenario, st: MState): MOpt[] {
  if (st.over) return []
  const allIn = st.hero + st.heroBet
  const toCall = toCallOf(st)
  const eff = effStack(st)
  const out: MOpt[] = []
  const add = (o: MOpt) => { if (!out.includes(o)) out.push(o) }
  const bigOrShove = (o: MOpt) => { const a = optAmount(scn, st, o); if (a >= allIn * 0.8 || a >= st.vill + st.villBet) add('shove'); else add(o) }
  if (st.street === 'pre') {
    add('fold')
    if (st.preCtx === 'rfi') { if (eff > 13) add('open'); add('shove') }
    else if (st.preCtx === 'iso') { add('limp'); if (eff > 13) bigOrShove('iso'); if (eff <= 30) add('shove') }
    else if (st.preCtx === 'vsopen') { add('call'); if (eff > 20) bigOrShove('threeBet'); if (eff <= 45) add('shove') }
    else if (st.preCtx === 'vs3bet') { add('call'); add('shove') }
    else add('call')
    return out
  }
  if (toCall > 0) {
    add('fold'); add('call')
    if (toCall < st.hero && st.vill > 0) { bigOrShove('raise'); if (sprOf(st) <= 3) add('shove') }
    return out
  }
  add('check')
  for (const o of ['bet33', 'bet66', 'bet80'] as MOpt[]) bigOrShove(o)
  if (sprOf(st) <= 2.5) add('shove')
  return out
}

// ── judging ──
const AGGR: MOpt[] = ['open', 'iso', 'threeBet', 'shove', 'raise', 'bet33', 'bet66', 'bet80']
interface Verdict { best: MOpt; alts: Partial<Record<MOpt, number>>; why: MWhy }

function preMap(scn: MScenario, st: MState, mode: MMode): { map: Map<string, RangeAction>; notes: string[]; shove: boolean } {
  const effBB = effStack(st)
  const icmTighten = scn.phase === 3 ? 0.85 : 1
  const villIP = !scn.heroIP
  const ctx = st.preCtx
  let base: Map<string, RangeAction>
  if (ctx === 'rfi') base = buildRangeMap('rfi', scn.heroPos, undefined, { effBB, icmTighten })
  else if (ctx === 'iso') base = buildRangeMap('iso', scn.heroPos, undefined, { effBB, icmTighten })
  else if (ctx === 'vsopen') base = buildRangeMap('vsopen', scn.heroPos, undefined, { vsOpenerPos: scn.villPos, raiseToBB: scn.openBB, effBB, icmTighten, closingAction: scn.heroPos === 'BB' })
  else base = buildRangeMap('vs3bet', scn.heroPos, undefined, { effBB, reRaiseRatio: 3.2, threeBettorIP: villIP, icmTighten })
  if (mode === 'gto' || ctx === 'vsallin') return { map: base, notes: [], shove: false }
  const tag = scn.villTag as ProPreIn['raiserTag']
  const out = getExploitPreflopRange(base, {
    scenario: ctx, position: scn.heroPos, effBB, heroIP: scn.heroIP, raiserPos: scn.villPos, raiserTag: tag,
    blindTags: ctx === 'rfi' ? [tag] : [], limpers: scn.limpers,
  })
  return { map: out.map, notes: out.notes, shove: out.shove }
}

/** Preflop why keys (literal → checked by the bench in the 3 locales). */
const PRE_KEY: Partial<Record<PreCtx, Partial<Record<MOpt, string>>>> = {
  rfi: { open: 'mk.wPre_rfi_open', shove: 'mk.wPre_rfi_shove', fold: 'mk.wPre_rfi_fold' },
  iso: { iso: 'mk.wPre_iso_iso', limp: 'mk.wPre_iso_limp', shove: 'mk.wPre_iso_shove', fold: 'mk.wPre_iso_fold' },
  vsopen: { call: 'mk.wPre_vsopen_call', threeBet: 'mk.wPre_vsopen_threeBet', shove: 'mk.wPre_vsopen_shove', fold: 'mk.wPre_vsopen_fold' },
  vs3bet: { call: 'mk.wPre_vs3bet_call', shove: 'mk.wPre_vs3bet_shove', fold: 'mk.wPre_vs3bet_fold' },
}

function judgePre(scn: MScenario, st: MState, mode: MMode): Verdict {
  const key = handKey(scn.hole[0], scn.hole[1])
  const eff = effStack(st)
  const p = { hand: key, pos: scn.heroPos, vpos: scn.villPos, bb: Math.round(eff) }
  if (st.preCtx === 'vsallin') {
    // facing a shove: call the top of the range only (tighter vs a NIT, wider vs a MANIAC)
    const tag = mode === 'gto' ? 'reg' : scn.villTag
    const callSet = expandHands(tag === 'nit' ? 'QQ+, AKs, AKo' : tag === 'maniac' ? 'TT+, AQs+, AQo+, AJs' : 'JJ+, AKs, AKo, AQs')
    const call = callSet.includes(key)
    return { best: call ? 'call' : 'fold', alts: {}, why: { key: call ? 'mk.wCallAllin' : 'mk.wFoldAllin', p } }
  }
  const { map, notes, shove } = preMap(scn, st, mode)
  const a = map.get(key) ?? 'fold'
  let best: MOpt = 'fold'
  if (st.preCtx === 'rfi') best = a === 'raise' ? (eff <= 13 ? 'shove' : 'open') : 'fold'
  else if (st.preCtx === 'iso') best = a === 'raise' || a === '3bet' ? (eff <= 13 ? 'shove' : 'iso') : a === 'call' ? 'limp' : 'fold'
  else if (st.preCtx === 'vsopen') best = a === 'raise' ? 'shove' : a === '3bet' || a === '4bet' ? (shove || eff <= 25 ? 'shove' : 'threeBet') : a === 'call' ? 'call' : 'fold'
  else best = a === '4bet' || a === '3bet' || a === 'raise' ? 'shove' : a === 'call' ? 'call' : 'fold'
  const alts: Partial<Record<MOpt, number>> = {}
  if (best === 'threeBet') { alts.shove = 50; alts.call = 30 }
  if (best === 'shove') { alts.threeBet = 50; alts.open = 40; alts.iso = 40 }
  if (best === 'open' || best === 'iso') alts.shove = 40
  if (best === 'call') { alts.threeBet = 30; alts.shove = 20 }
  if (best === 'fold') alts.call = 15
  if (best === 'limp') alts.iso = 50
  const why = { key: PRE_KEY[st.preCtx]?.[best] ?? 'mk.wPre_fold', p, extra: notes.slice(0, 2) }
  return { best, alts, why }
}

const tag3 = (t: MTag): 'nit' | 'reg' | 'station' => t === 'maniac' ? 'reg' : t

function judgePost(scn: MScenario, st: MState, mode: MMode): Verdict {
  const tag: MTag = mode === 'gto' ? 'reg' : scn.villTag
  const board = boardAt(scn, st.street), flop = board.slice(0, 3)
  const hc = handClass(scn.hole, board)
  const outs = st.street === 'river' ? 0 : drawOuts(scn.hole, board)
  const spr = sprOf(st)
  const toCall = toCallOf(st)
  const p: Record<string, string | number> = { outs, spr: r1(spr), eq: Math.min(99, outs * (st.street === 'flop' ? 4 : 2)) }
  const V = (best: MOpt, key: string, alts: Partial<Record<MOpt, number>> = {}): Verdict => ({ best, alts, why: { key, p } })
  const heroFirstVsPFR = st.aggressor === 'vill' && !st.villActed

  if (toCall <= 0) {
    if (hc === 'monster' || hc === 'strong') {
      if (spr <= 1.2) return V('shove', 'mk.wValueShove', { bet80: 60 })
      if (heroFirstVsPFR && st.street !== 'river') return V('check', hc === 'monster' ? 'mk.wTrapXR' : 'mk.wCheckToPFR', { bet33: 50, bet66: 40 })
      return tag === 'station' ? V('bet80', 'mk.wValueMax', { bet66: 50, bet33: 20 }) : V('bet66', 'mk.wValue', { bet80: 50, bet33: 50 })
    }
    if (hc === 'medium') {
      if (st.street === 'flop' && st.aggressor === 'hero' && isDry(flop) && (tag === 'nit' || tag === 'reg')) return V('bet33', 'mk.wCbetThin', { check: 50 })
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
      if (st.aggressor === 'hero' && !isVeryWet(flop)) return V('bet33', isDry(flop) ? 'mk.wCbetDry' : 'mk.wCbetSmall', { bet66: 30, check: 20 })
      return V('check', 'mk.wGiveUp')
    }
    if (st.street === 'turn') {
      const turn = board[3]
      const { why } = classifyTurn(scn.hole, flop, turn)
      p.card = turn.rank + turn.suit; p.why = why
      if (st.heroBarrels.includes('flop')) {
        const a = turnAction(scn.hole, flop, turn, spr, tag3(tag))
        if (a === 'barrel') return V('bet66', 'mk.wTurnBarrel', { bet80: 50, bet33: 30 })
        if (a === 'shove') return V('shove', 'mk.wTurnShove', { bet80: 50, bet66: 50 })
        return V('check', 'mk.wTurnStop', { bet33: 10 })
      }
      if (scn.heroIP && st.villActed) return V('bet33', 'mk.wStab', { bet66: 50, check: 30 })
      return V('check', 'mk.wGiveUp')
    }
    // river: the blocker bluff when the flush gets there
    const river = board[4]
    const sc = suitCount(board)
    const X = Object.keys(sc).find(s => sc[s] >= 3)
    if (X && river.suit === X && (tag === 'nit' || tag === 'reg') && madeStrength(scn.hole, board) < 0.32) {
      const top = 'AKQJT'.split('').find(r => !board.some(c => c.suit === X && c.rank === r))
      p.card = (top ?? 'A') + X
      if (scn.hole.some(h => h.suit === X && h.rank === top)) return V('bet80', 'mk.wRiverBlocker', { bet66: 60 })
      return V('check', 'mk.wRiverNoBlocker')
    }
    return V('check', madeStrength(scn.hole, board) >= 0.32 ? 'mk.wShowdown' : 'mk.wGiveUp')
  }

  // facing a bet / raise / all-in
  const facingRaise = st.heroBet > 0
  const odds = toCall / (st.pot + toCall)
  p.odds = Math.round(odds * 100)
  const allIn = st.vill === 0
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

/** The verdict for the hero's decision in this state (mode = the strategy that judges). */
export function judge(scn: MScenario, st: MState, mode: MMode): Verdict {
  const v = st.street === 'pre' ? judgePre(scn, st, mode) : judgePost(scn, st, mode)
  const opts = heroOptions(scn, st)
  if (!opts.includes(v.best)) {
    // fit the verdict to what's on offer (a big bet that is really a shove, a raise that is all-in…)
    const chain: Partial<Record<MOpt, MOpt[]>> = {
      bet80: ['shove', 'bet66'], bet66: ['shove', 'bet80', 'bet33'], bet33: ['bet66', 'shove'], raise: ['shove', 'call'],
      shove: ['raise', 'bet80', 'call'], threeBet: ['shove'], iso: ['shove'], open: ['shove'], limp: ['fold'],
    }
    const alt = (chain[v.best] ?? []).find(o => opts.includes(o))
    if (alt) v.best = alt
  }
  return v
}

export function scoreOf(v: Verdict, choice: MOpt): number {
  if (choice === v.best) return 100
  const a = v.alts[choice]
  if (a !== undefined) return a
  // same family (two bet sizes) is never a zero
  if (AGGR.includes(choice) && AGGR.includes(v.best)) return 25
  return 0
}

// ── villain ──
const CALL_3B: Record<MTag, number> = { station: 4, maniac: 5, reg: 8, nit: 10 }
const FOURBET: Record<MTag, number> = { station: 99, maniac: 9, reg: 12, nit: 13 }
const THREEBET: Record<MTag, number> = { station: 99, maniac: 9, reg: 12, nit: 14 }
const CALL_SHOVE: Record<MTag, number> = { station: 7, maniac: 6, reg: 9, nit: 11 }

type VAct = { act: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'shove'; to?: number }

function villainPre(scn: MScenario, st: MState): VAct {
  const chen = preflopStrength(scn.vill[0], scn.vill[1])
  const tag = scn.villTag
  const heroAllIn = st.hero === 0
  if (heroAllIn) return chen >= CALL_SHOVE[tag] - (scn.phase === 3 && tag === 'nit' ? -1 : 0) ? { act: 'call' } : { act: 'fold' }
  const reraise = st.heroBet > 2.6 && st.preCtx !== 'rfi' && st.preCtx !== 'iso'   // the hero 3-bet him
  if (reraise) {
    if (chen >= FOURBET[tag]) return { act: 'shove' }
    return chen >= CALL_3B[tag] ? { act: 'call' } : { act: 'fold' }
  }
  // the hero opened / isolated
  if (chen >= THREEBET[tag] && st.villBet < 2) {
    const to = half(st.heroBet * (scn.heroIP ? 3.6 : 3))
    return to >= (st.vill + st.villBet) * 0.4 ? { act: 'shove' } : { act: 'raise', to }
  }
  return { act: 'call' }          // his hand was dealt from the range that continues vs an open / iso
}

function villainPost(scn: MScenario, st: MState, rng: () => number): VAct {
  const tag = scn.villTag
  const board = boardAt(scn, st.street)
  const vc = handClass(scn.vill, board)
  const toCall = st.heroBet - st.villBet
  const river = st.street === 'river'
  const passive = tag === 'station' || tag === 'nit'
  const betTo = (f: number) => ({ act: 'bet' as const, to: Math.min(r1(st.pot * f), st.vill + st.villBet) })
  if (toCall <= 0) {
    // first to act / checked to
    if (st.aggressor === 'vill' && st.street === 'flop') {   // c-bet as the preflop raiser
      if (tag === 'reg') return betTo(0.33)
      if (tag === 'maniac') return betTo(0.5)
      if (tag === 'nit') return vc === 'air' || vc === 'weak' ? { act: 'check' } : betTo(0.5)
      return vc === 'monster' || vc === 'strong' ? betTo(0.5) : { act: 'check' }
    }
    if (st.aggressor === 'hero' && st.street === 'flop' && tag !== 'maniac') return { act: 'check' }   // no donk into the raiser
    if (vc === 'monster') return passive ? { act: 'check' } : betTo(0.6)
    if (vc === 'strong') return tag === 'nit' ? { act: 'check' } : passive && !river ? { act: 'check' } : betTo(0.55)
    if (vc === 'draw') return tag === 'reg' || tag === 'maniac' ? betTo(0.55) : { act: 'check' }
    if (tag === 'maniac') return rng() < 0.65 ? betTo(0.7) : { act: 'check' }
    if (tag === 'reg' && st.street !== 'flop' && rng() < 0.35) return betTo(0.5)
    return { act: 'check' }
  }
  // facing the hero's bet / raise
  const f = toCall / Math.max(0.1, st.pot - toCall)
  const heroAllIn = st.hero === 0
  const facingRaise = st.villBet > 0
  const raiseTo = (): VAct => {
    const to = r1(st.heroBet * 3)
    return to >= (st.vill + st.villBet) * 0.6 ? { act: 'shove' } : { act: 'raise', to }
  }
  if (heroAllIn || facingRaise) {
    if (vc === 'monster') return heroAllIn ? { act: 'call' } : { act: 'shove' }
    if (vc === 'strong') return tag === 'nit' && facingRaise ? { act: 'fold' } : { act: 'call' }
    if (vc === 'medium' || vc === 'draw') return tag === 'station' || tag === 'maniac' ? { act: 'call' } : { act: 'fold' }
    return { act: 'fold' }
  }
  if (vc === 'monster') return passive ? (river ? raiseTo() : { act: 'call' }) : st.street === 'flop' && tag === 'reg' ? { act: 'call' } : raiseTo()
  if (vc === 'strong') return tag === 'maniac' && st.street === 'flop' ? raiseTo() : tag === 'nit' && river && f > 0.7 ? { act: 'fold' } : { act: 'call' }
  if (vc === 'medium') {
    if (tag === 'station' || tag === 'maniac') return { act: 'call' }
    if (tag === 'reg') return f <= (river ? 0.5 : 0.7) ? { act: 'call' } : { act: 'fold' }
    return f <= 0.4 && st.street === 'flop' ? { act: 'call' } : { act: 'fold' }
  }
  if (vc === 'draw') return tag === 'maniac' ? raiseTo() : tag === 'nit' && f > 0.5 ? { act: 'fold' } : { act: 'call' }
  if (vc === 'weak') return tag === 'station' && !river ? { act: 'call' } : tag === 'reg' && st.street === 'flop' && f <= 0.4 ? { act: 'call' } : { act: 'fold' }
  // air
  if (tag === 'maniac' && st.street === 'flop' && rng() < 0.3) return raiseTo()
  if (tag === 'station' && st.street === 'flop' && f <= 0.5 && Math.max(...scn.vill.map(c => RV[c.rank])) > Math.max(...board.map(c => RV[c.rank]))) return { act: 'call' }
  return { act: 'fold' }
}

// ── state machine ──
const clone = (st: MState): MState => ({ ...st, heroBarrels: [...st.heroBarrels], events: [...st.events], steps: [...st.steps] })

function finish(scn: MScenario, st: MState, how: 'heroFold' | 'villFold' | 'showdown') {
  if (how === 'heroFold') { st.over = { how, net: r1(-st.heroInv), result: 'lose' }; return }
  if (how === 'villFold') { st.over = { how, net: r1(st.pot - st.heroInv), result: 'win' }; return }
  // run it out
  const h = bestHandScore([...scn.hole, ...scn.board]).score, v = bestHandScore([...scn.vill, ...scn.board]).score
  st.street = 'river'
  const result = h > v ? 'win' : h < v ? 'lose' : 'split'
  const net = result === 'win' ? st.pot - st.heroInv : result === 'split' ? st.pot / 2 - st.heroInv : -st.heroInv
  st.events.push({ street: 'river', who: 'deal', act: 'showdown', cards: scn.vill })
  st.over = { how, net: r1(net), result }
}

/** An all-in called for less: give the uncalled part back. */
function refund(st: MState) {
  if (st.heroBet > st.villBet && st.vill === 0) { const d = st.heroBet - st.villBet; st.heroBet -= d; st.hero += d; st.heroInv -= d; st.pot -= d }
  if (st.villBet > st.heroBet && st.hero === 0) { const d = st.villBet - st.heroBet; st.villBet -= d; st.vill += d; st.pot -= d }
}

const NEXT: Record<MStreet, MStreet> = { pre: 'flop', flop: 'turn', turn: 'river', river: 'river' }

function closeStreet(scn: MScenario, st: MState, rng: () => number) {
  refund(st)
  if (st.street === 'river' || st.hero === 0 || st.vill === 0) { finish(scn, st, 'showdown'); return }
  st.street = NEXT[st.street]
  st.heroBet = 0; st.villBet = 0; st.villActed = false
  const b = boardAt(scn, st.street)
  st.events.push({ street: st.street, who: 'deal', act: 'deal', cards: st.street === 'flop' ? b : [b[b.length - 1]] })
  if (scn.heroIP) villainMove(scn, st, rng)   // the villain acts first out of position
}

function villainMove(scn: MScenario, st: MState, rng: () => number) {
  const a = st.street === 'pre' ? villainPre(scn, st) : villainPost(scn, st, rng)
  st.villActed = true
  const put = (to: number) => { const x = Math.min(to - st.villBet, st.vill); st.vill -= x; st.villBet += x; st.pot += x }
  if (a.act === 'fold') { st.events.push({ street: st.street, who: 'vill', act: 'fold' }); finish(scn, st, 'villFold'); return }
  if (a.act === 'check') {
    st.events.push({ street: st.street, who: 'vill', act: 'check' })
    if (!scn.heroIP) closeStreet(scn, st, rng)          // the hero (OOP) checked first → street over
    return
  }
  if (a.act === 'call') {
    put(st.heroBet); st.events.push({ street: st.street, who: 'vill', act: 'call', bb: r1(st.villBet) })
    closeStreet(scn, st, rng); return
  }
  const to = a.act === 'shove' ? st.vill + st.villBet : a.to!
  put(to); st.aggressor = 'vill'
  st.events.push({ street: st.street, who: 'vill', act: a.act === 'shove' || st.vill === 0 ? 'allin' : a.act, bb: r1(st.villBet) })
  if (st.street === 'pre') st.preCtx = st.vill === 0 ? 'vsallin' : 'vs3bet'
}

/** Play the hero's choice: records the judged step, then lets the villain react (and deals
 *  the next streets) until the hero must act again or the hand is over. */
export function play(scn: MScenario, st0: MState, choice: MOpt, mode: MMode): MState {
  const st = clone(st0)
  const v = judge(scn, st, mode)
  const amts: Partial<Record<MOpt, number>> = {}
  for (const o of heroOptions(scn, st)) amts[o] = r1(optAmount(scn, st, o))
  amts[v.best] ??= r1(optAmount(scn, st, v.best))
  st.steps.push({ street: st.street, choice, best: v.best, score: scoreOf(v, choice), spr: r1(sprOf(st)), pot: r1(st.pot), why: v.why, mode, amts })
  const rng = mulberry(hashStr(scn.id) + st.events.length * 7919)
  const put = (to: number) => { const x = Math.min(to - st.heroBet, st.hero); st.hero -= x; st.heroBet += x; st.heroInv += x; st.pot += x }
  if (choice === 'fold') { st.events.push({ street: st.street, who: 'hero', act: 'fold' }); finish(scn, st, 'heroFold'); return st }
  if (choice === 'check') {
    st.events.push({ street: st.street, who: 'hero', act: 'check' })
    if (scn.heroIP) closeStreet(scn, st, rng)
    else villainMove(scn, st, rng)
    return st
  }
  if (choice === 'call' || choice === 'limp') {
    put(optAmount(scn, st, choice))
    st.events.push({ street: st.street, who: 'hero', act: choice === 'limp' ? 'limp' : st.hero === 0 ? 'callAllin' : 'call', bb: r1(st.heroBet) })
    if (choice === 'limp') { st.preCtx = 'iso'; closeStreet(scn, st, rng); return st }  // the BB checks his option
    closeStreet(scn, st, rng)
    return st
  }
  // bets / raises
  put(optAmount(scn, st, choice))
  st.aggressor = 'hero'
  if (st.street !== 'pre') st.heroBarrels.push(st.street)
  st.events.push({ street: st.street, who: 'hero', act: st.hero === 0 ? 'allin' : choice, bb: r1(st.heroBet) })
  villainMove(scn, st, rng)
  return st
}

/** Score of a finished hand (average of its decisions) + grade. */
export function handGrade(st: MState): { score: number; grade: 'S' | 'A' | 'B' | 'C' | 'D' } {
  const score = st.steps.length ? Math.round(st.steps.reduce((a, s) => a + s.score, 0) / st.steps.length) : 0
  const grade = score >= 90 ? 'S' : score >= 75 ? 'A' : score >= 60 ? 'B' : score >= 40 ? 'C' : 'D'
  return { score, grade }
}
