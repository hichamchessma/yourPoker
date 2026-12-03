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
export type TurnWhy = 'overcard' | 'paired' | 'draw' | 'improve' | 'completes' | 'brick'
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
  if (flop.some(c => c.rank === turn.rank)) return { cat: 'aggro', why: 'paired' }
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
  const draw = hasStrongDraw(hole, board4)
  const pair = ownPair(hole, board4)
  const value = why === 'improve'
  const fire = sprTurn <= 2 ? 'shove' : 'barrel'
  if (cat === 'stop') return pair ? 'control' : 'checkfold'
  if (cat === 'aggro') return tag === 'station' && !value && !draw ? 'checkfold' : fire   // no pure bluff vs a station
  if (draw && tag !== 'station') return fire                                              // brick: barrel only with equity
  return pair ? 'control' : 'checkfold'
}

export interface TPSpot {
  format: 'cash' | 'mtt'
  stackBB: number                 // starting stacks (effective)
  hole: [Card, Card]; flop: Card[]
  potFlopBB: number; spr: number  // flop, before the c-bet
  cbetBB: number; potTurnBB: number; stackTurnBB: number; sprTurn: number
  q2: Card[]; q3: Card[]          // 3 turn candidates each (one aggro / one stop)
  turn: Card; turnCat: TurnCat; turnWhy: TurnWhy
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
      answer: turnAction(hole, flop, turn, sprTurn, tag),
    }
  }
  throw new Error('generateTurnSpot: no spot')
}
