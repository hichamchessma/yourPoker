// ─── TURN PROJECTION & SPR trainer — the engine ───────────────────────────────
// A single-raised pot: hero opens the BTN (2.5 BB), the BB calls (pot 5.5 BB), the flop
// comes, hero c-bets ~33% with a bluff / semi-bluff and gets called. The trainer asks:
//   1. the SPR and the street plan (≤ 3 → 2 streets · 4-7 → 3 streets geometric · > 8 deep);
//   2. which of 3 turn cards is the ideal 2-barrel card;
//   3. which of 3 turn cards must stop the bluff;
//   4. the real turn falls → the final action given the SPR left and the villain's profile.
// Every turn card of the deck is classified for that spot (🟢 aggression · 🟡 brick ·
// 🔴 stop) with the same reads as the PRO EXPLOIT coach (lib/proExploitCoach). Pure.
import type { Card } from './postflopAdvisor'
import { hasStrongDraw } from './rangeEstimator'
import { bestHandScore } from './pokerEngine'

export type TurnCat = 'aggro' | 'neutral' | 'stop'
export type TurnWhy = 'overcard' | 'pairedTop' | 'pairedMid' | 'pairedLow' | 'draw' | 'improve' | 'completes' | 'brick'
export type TPAction = 'barrel' | 'shove' | 'control' | 'checkfold'
export type SprBucket = 'short' | 'mid' | 'deep'
export type TPTag = 'nit' | 'reg' | 'station'

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']
const SUITS = ['♠', '♥', '♦', '♣']
const RV: Record<string, number> = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit
const suitCount = (cs: Card[]) => { const m: Record<string, number> = {}; cs.forEach(c => (m[c.suit] = (m[c.suit] ?? 0) + 1)); return m }
function maxInWindow(cs: Card[]): number {
  const v = [...new Set(cs.map(c => RV[c.rank]))]; const w = v.includes(14) ? [...v, 1] : v
  let best = 0
  for (let lo = 1; lo <= 10; lo++) best = Math.max(best, w.filter(x => x >= lo && x < lo + 5).length)
  return best
}
/** EXACT draw outs on the turn: the river cards that give the hero a straight / flush he
 *  doesn't have yet (a card that only plays the board — board straight / flush — isn't an out).
 *  5-6-7 + T-9 → 4 (only the 8: a gutshot), OESD → 8, flush draw → 9. */
export function drawOuts(hole: Card[], board4: Card[]): number {
  if (bestHandScore([...hole, ...board4]).cat >= 4) return 0
  const dead = [...hole, ...board4]
  let outs = 0
  for (const s of SUITS) for (const r of RANKS) {
    const c = { rank: r, suit: s } as Card
    if (dead.some(d => same(d, c))) continue
    const cat = bestHandScore([...hole, ...board4, c]).cat
    if (cat >= 4 && cat > bestHandScore([...board4, c]).cat) outs++
  }
  return outs
}

const ownPair = (hole: Card[], board: Card[]) => hole[0].rank === hole[1].rank || hole.some(h => board.some(b => b.rank === h.rank))

/** What a turn card does to the hero's c-bet bluff on this flop. */
export function classifyTurn(hole: Card[], flop: Card[], turn: Card): { cat: TurnCat; why: TurnWhy } {
  const board4 = [...flop, turn]
  const heroCat = bestHandScore([...hole, ...board4]).cat
  const flushIn = (suitCount(flop)[turn.suit] ?? 0) === 2
  const straightIn = maxInWindow(board4) >= 4 && maxInWindow(flop) < 4
  if ((flushIn || straightIn) && heroCat < 4) return { cat: 'stop', why: 'completes' }
  if (heroCat >= 4 || hole.some(h => h.rank === turn.rank)) return { cat: 'aggro', why: 'improve' }
  if (RV[turn.rank] >= 11 && RV[turn.rank] > Math.max(...flop.map(c => RV[c.rank]))) return { cat: 'aggro', why: 'overcard' }
  // paired turn: TOP card = the PFR's card (keep firing) · MIDDLE = equity needed · BOTTOM = the BB's
  // card (A5s / 65s / 75s / 54s) → no more pure bluffs
  const fv = [...new Set(flop.map(c => RV[c.rank]))].sort((a, b) => b - a)
  if (flop.some(c => c.rank === turn.rank)) {
    const v = RV[turn.rank]
    return v === fv[0] ? { cat: 'aggro', why: 'pairedTop' } : v === fv[fv.length - 1] ? { cat: 'neutral', why: 'pairedLow' } : { cat: 'neutral', why: 'pairedMid' }
  }
  if (hasStrongDraw(hole, board4) && !hasStrongDraw(hole, flop)) return { cat: 'aggro', why: 'draw' }
  return { cat: 'neutral', why: 'brick' }
}

/** Every live turn card of the deck, classified for this spot. */
export function deckCategories(hole: Card[], flop: Card[]): { card: Card; cat: TurnCat; why: TurnWhy }[] {
  const dead = [...hole, ...flop]
  const out: { card: Card; cat: TurnCat; why: TurnWhy }[] = []
  for (const s of SUITS) for (const r of RANKS) {
    const card = { rank: r, suit: s } as Card
    if (dead.some(d => same(d, card))) continue
    out.push({ card, ...classifyTurn(hole, flop, card) })
  }
  return out
}

export const sprBucket = (spr: number): SprBucket => spr <= 3.5 ? 'short' : spr <= 7.5 ? 'mid' : 'deep'

/** The right turn action for the hero (bluff / semi-bluff c-bet line). */
export function turnAction(hole: Card[], flop: Card[], turn: Card, sprTurn: number, tag: TPTag): TPAction {
  const { cat, why } = classifyTurn(hole, flop, turn)
  const board4 = [...flop, turn]
  const outs = drawOuts(hole, board4)
  const bigDraw = outs >= 8                                     // OESD / flush draw — a gutshot (4) is NOT one
  const pair = ownPair(hole, board4)
  const fire = sprTurn <= 2 ? 'shove' : 'barrel'
  const giveUp = pair ? 'control' : 'checkfold'
  const twoOvers = hole.every(h => RV[h.rank] > Math.max(...flop.map(c => RV[c.rank])))
  if (cat === 'stop') return giveUp
  if (why === 'improve') return fire                                                    // value
  // 8+ outs: the semi-bluff stays profitable — even vs a STATION once the SPR is ≤ 2.5 (no fold
  // equity needed: ~32 % + the pot already in)
  if (bigDraw && (tag !== 'station' || sprTurn <= 2.5)) return fire
  if (tag === 'station') return giveUp                                                  // no bluff (gutshot ~9 %) vs a station
  if (why === 'overcard' || why === 'pairedTop') return fire
  if (why === 'pairedMid') return twoOvers ? fire : giveUp
  if (why === 'draw' && hasStrongDraw(hole, board4)) return fire
  return giveUp
}

/** Box 3 of the decision map: the turn's impact IN CONTEXT — an aggression card the profile
 *  blocks (overcard vs a STATION) reads "stop bluff", a brick with 8+ outs reads "semi-bluff",
 *  so it can never contradict the final action. */
export function turnImpact(s: Pick<TPSpot, 'turnCat' | 'answer'>): 'aggro' | 'blocked' | 'semi' | 'neutral' | 'stop' {
  const fires = s.answer === 'barrel' || s.answer === 'shove'
  if (s.turnCat === 'aggro') return fires ? 'aggro' : 'blocked'
  if (s.turnCat === 'neutral') return fires ? 'semi' : 'neutral'
  return 'stop'
}

export interface TPSpot {
  format: 'cash' | 'mtt'
  stackBB: number                 // starting stacks (effective)
  hole: [Card, Card]; flop: Card[]
  potFlopBB: number; spr: number  // flop, before the c-bet
  cbetBB: number; potTurnBB: number; stackTurnBB: number; sprTurn: number
  q2: Card[]; q3: Card[]          // 3 turn candidates each (one aggro / one stop)
  turn: Card; turnCat: TurnCat; turnWhy: TurnWhy
  outs: number                    // exact draw outs after the turn (4 = gutshot, 8 = OESD, 9 = flush draw)
  tag: TPTag
  answer: TPAction
}

const r1 = (x: number) => Math.round(x * 10) / 10
const pick = <T,>(a: T[], rnd: () => number): T => a[Math.floor(rnd() * a.length)]
const shuffle = <T,>(a: T[], rnd: () => number): T[] => a.map(x => [rnd(), x] as const).sort((p, q) => p[0] - q[0]).map(p => p[1])

export function generateTurnSpot(format: 'cash' | 'mtt', rnd: () => number = Math.random): TPSpot {
  const stackBB = format === 'cash' ? 100 : pick([20, 30, 40, 55], rnd)
  for (let tries = 0; tries < 400; tries++) {
    const deck = SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s } as Card)))
    const take = () => deck.splice(Math.floor(rnd() * deck.length), 1)[0]
    const hole: [Card, Card] = [take(), take()]
    const flop = [take(), take(), take()]
    // a bluff / semi-bluff c-bet: no made hand on the flop, at least one big card in hand
    if (ownPair(hole, flop) || bestHandScore([...hole, ...flop]).cat >= 1 || Math.max(RV[hole[0].rank], RV[hole[1].rank]) < 10) continue
    const cats = deckCategories(hole, flop)
    const by = (c: TurnCat) => cats.filter(x => x.cat === c).map(x => x.card)
    const aggro = by('aggro'), neutral = by('neutral'), stop = by('stop')
    if (!aggro.length || !stop.length || neutral.length < 2) continue
    const potFlopBB = 5.5, cbetBB = r1(potFlopBB * 0.33)
    const potTurnBB = r1(potFlopBB + 2 * cbetBB), stackTurnBB = r1(stackBB - 2.5 - cbetBB)
    const sprTurn = stackTurnBB / potTurnBB
    // Q2 shows a real BLUFF continuation card (overcard / paired / new draw) when there is one
    const bluffAggro = cats.filter(x => x.cat === 'aggro' && x.why !== 'improve').map(x => x.card)
    const q2 = shuffle([pick(bluffAggro.length ? bluffAggro : aggro, rnd), ...shuffle([...neutral, ...stop], rnd).slice(0, 2)], rnd)
    const q3 = shuffle([pick(stop, rnd), ...shuffle([...neutral, ...aggro], rnd).filter(c => !q2.some(x => same(x, c))).slice(0, 2)], rnd)
    const turnPool = pick([aggro, neutral, stop], rnd)
    const turn = pick(turnPool, rnd)
    const { cat, why } = classifyTurn(hole, flop, turn)
    const tag = pick<TPTag>(['nit', 'reg', 'station'], rnd)
    return {
      format, stackBB, hole, flop, potFlopBB, spr: (stackBB - 2.5) / potFlopBB,
      cbetBB, potTurnBB, stackTurnBB, sprTurn, q2, q3, turn, turnCat: cat, turnWhy: why, tag,
      outs: drawOuts(hole, [...flop, turn]),
      answer: turnAction(hole, flop, turn, sprTurn, tag),
    }
  }
  throw new Error('generateTurnSpot: no spot')
}
