// ─── All-in runout equity ──────────────────────────────────────────────────
// Pot share of each all-in player's hand (ties split) for the showdown cinematic.
// Board missing ≤ 2 cards (flop / turn all-in) → EXACT enumeration of the remaining
// deck; preflop (5 to come, 1.7M boards heads-up) → a 3 000-board Monte-Carlo sample (~6 ms).
// Pure: no React / i18n, importable from the node benches.
import type { Card } from './postflopAdvisor'
import { evalFive } from './pokerEngine'

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']
const SUITS = ['♠', '♥', '♦', '♣']
const key = (c: Card) => c.rank + c.suit

// The 21 ways to keep 5 of 7 cards, as index lists (no recursion / allocation per eval).
const PICK7: number[][] = []
for (let a = 0; a < 7; a++) for (let b = a + 1; b < 7; b++) PICK7.push([0, 1, 2, 3, 4, 5, 6].filter(i => i !== a && i !== b))

/** Best 5-card score of exactly 7 cards, and those 5 cards. */
export function best7(cards: Card[]): { score: number; five: Card[] } {
  let score = -1, five: Card[] = []
  const hand = new Array<Card>(5)
  for (const p of PICK7) {
    for (let i = 0; i < 5; i++) hand[i] = cards[p[i]]
    const s = evalFive(hand)
    if (s > score) { score = s; five = [...hand] }
  }
  return { score, five }
}

// Fast 7-card evaluator on ints (card = rank*4 + suit, rank 2..14). Returns the SAME
// score scale as pokerEngine.evalFive (category·15⁵ + kickers) without the 21 sub-hands:
// ~50× faster, which is what keeps a flop runout exact in a few milliseconds.
const P = [1, 15, 225, 3375, 50625, 759375]
function straightHi(mask: number): number {
  if (mask & (1 << 14)) mask |= 2                   // ace also plays low (wheel)
  for (let hi = 14; hi >= 5; hi--) if (((mask >> (hi - 4)) & 31) === 31) return hi
  return 0
}
function tb5(r: number[]): number { return r[0] * P[4] + r[1] * P[3] + r[2] * P[2] + r[3] * P[1] + r[4] }
const cnt = new Int8Array(15)
const suitCnt = new Int8Array(4)
const suitMask = new Int32Array(4)
export function eval7(cards: number[]): number {
  cnt.fill(0); suitCnt.fill(0); suitMask.fill(0)
  let mask = 0
  for (const c of cards) { const r = c >> 2, s = c & 3; cnt[r]++; suitCnt[s]++; suitMask[s] |= 1 << r; mask |= 1 << r }
  for (let s = 0; s < 4; s++) if (suitCnt[s] >= 5) {
    const sf = straightHi(suitMask[s])
    if (sf) return 8 * P[5] + sf
    const top: number[] = []
    for (let r = 14; r >= 2 && top.length < 5; r--) if (suitMask[s] & (1 << r)) top.push(r)
    return 5 * P[5] + tb5(top)
  }
  let quad = 0, t1 = 0, t2 = 0, p1 = 0, p2 = 0
  const singles: number[] = []
  for (let r = 14; r >= 2; r--) {
    const n = cnt[r]
    if (n === 4) quad = r
    else if (n === 3) { if (!t1) t1 = r; else if (!t2) t2 = r }
    else if (n === 2) { if (!p1) p1 = r; else if (!p2) p2 = r; else singles.push(r) }
    else if (n === 1) singles.push(r)
  }
  if (quad) { let k = 0; for (let r = 14; r >= 2; r--) if (r !== quad && cnt[r]) { k = r; break } return 7 * P[5] + tb5([quad, quad, quad, quad, k]) }
  if (t1 && (t2 || p1)) { const p = Math.max(t2, p1); return 6 * P[5] + tb5([t1, t1, t1, p, p]) }
  const st = straightHi(mask)
  if (st) return 4 * P[5] + st
  const desc = (xs: number[]) => xs.sort((a, b) => b - a)
  if (t1) { const k = desc([...singles, p1, p2].filter(Boolean)); return 3 * P[5] + tb5([t1, t1, t1, k[0], k[1]]) }
  if (p1 && p2) { const k = desc([...singles].filter(r => r !== p1 && r !== p2)); return 2 * P[5] + tb5([p1, p1, p2, p2, k[0] ?? 0]) }
  if (p1) return 1 * P[5] + tb5([p1, p1, singles[0], singles[1], singles[2]])
  return tb5(singles)
}

const SUIT_IDX: Record<string, number> = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 }
const RANK_IDX: Record<string, number> = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const enc = (c: Card) => RANK_IDX[c.rank] * 4 + SUIT_IDX[c.suit]

// Credit one completed board: the best hand(s) take the whole share, ties split it.
const buf: number[] = [0, 0, 0, 0, 0, 0, 0]
const sc: number[] = []
function credit(holes: number[][], board: number[], acc: number[]): void {
  let best = -1, n = 0
  for (let i = 0; i < 5; i++) buf[i + 2] = board[i]
  for (let h = 0; h < holes.length; h++) {
    buf[0] = holes[h][0]; buf[1] = holes[h][1]
    const s = eval7(buf); sc[h] = s
    if (s > best) { best = s; n = 1 } else if (s === best) n++
  }
  for (let h = 0; h < holes.length; h++) if (sc[h] === best) acc[h] += 1 / n
}

/**
 * Pot share (0..1) of each hand given the known board (0, 3, 4 or 5 cards).
 * `samples` only matters preflop (Monte-Carlo); 1 card or 2 to come is exact.
 */
export function allInEquity(holes: Card[][], board: Card[], samples = 3000, rand: () => number = Math.random): number[] {
  const used = new Set([...holes.flat(), ...board].map(key))
  const deck: number[] = []
  for (const s of SUITS) for (const r of RANKS) if (!used.has(r + s)) deck.push(enc({ rank: r, suit: s } as Card))
  const H = holes.map(h => [enc(h[0]), enc(h[1])])
  const B = board.map(enc)
  const acc = holes.map(() => 0)
  const missing = 5 - B.length
  let total = 0
  if (missing <= 0) { credit(H, B, acc); total = 1 }
  else if (missing === 1) { for (const c of deck) { credit(H, [...B, c], acc); total++ } }
  else if (missing === 2) {
    const b = [...B, 0, 0]
    for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) { b[3] = deck[i]; b[4] = deck[j]; credit(H, b, acc); total++ }
  } else {
    const d = [...deck]
    const b = [...B, 0, 0, 0, 0, 0].slice(0, 5)
    for (let k = 0; k < samples; k++) {
      // partial Fisher-Yates: draw the `missing` cards
      for (let i = 0; i < missing; i++) { const j = i + Math.floor(rand() * (d.length - i)); const t = d[i]; d[i] = d[j]; d[j] = t; b[B.length + i] = d[i] }
      credit(H, b, acc)
      total++
    }
  }
  return acc.map(a => a / total)
}
