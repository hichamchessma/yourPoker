// ─── BARREL MASTERY — the missed premium, 1, 2 or 3 streets ───────────────────────
// The hero is ALWAYS the preflop raiser with a premium / strong hand (AK, AQ, AJs, KQs, or
// JJ / TT under an A / K) that MISSED the flop; the villain(s) only CALLED preflop (capped
// ranges, never a 3-bet): heads-up ~65 %, 3-way ~35 %, MTT 22 / 35 / 55 BB or cash 100 / 150 BB.
// The hand starts on the flop and the hero picks his plan + exact sizing on every street
// (check · 33 % · 66 % · 100 % / overbet · all-in when SPR ≤ 2); the callers (NIT / REG /
// STATION, real hidden cards from their calling range) react to the size and the board.
// Built on the Marrakech N-player engine (marrakechSim): same betting, villains and showdown;
// this file adds the spot generator, the barrel judge and the overall-plan diagnosis. Pure.
import type { Card } from './postflopAdvisor'
import { preflopStrength } from './rangeEstimator'
import { drawOuts, turnAction } from './turnProjection'
import { expandHands } from './proExploitCoach'
import {
  SEATS, LEVELS, startHand, play, playWith, judge as mkJudge, optAmount, handClass, handKey, boardAt, sprOf, opponentsOf,
  flushDanger, isDry, isVeryWet, scoreOf, streetAware, underpairDeny,
  type MScenario, type MSeat, type MState, type MOpt, type MTag, type Verdict, type MStreet,
} from './marrakechSim'

export type BMFormat = 'mixed' | 'mtt' | 'cash'
export type BMMode = 'gto' | 'pro'
export type BMPlan = 'mb.plan1' | 'mb.plan2' | 'mb.plan3' | 'mb.planDelayed' | 'mb.planCheckMw' | 'mb.planCheck' | 'mb.planValue'

const RV: Record<string, number> = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 }
const RANKS = '23456789TJQKA'.split('')
const SUITS = ['♠', '♥', '♦', '♣']
const same = (a: Card, b: Card) => a.rank === b.rank && a.suit === b.suit
const pick = <T,>(a: T[], rnd: () => number): T => a[Math.floor(rnd() * a.length)]
const r1 = (x: number) => Math.round(x * 10) / 10

/** Share of 3-way spots. */
export const BM_MULTIWAY_SHARE = 0.35
const HERO_HANDS = 'AKo, AKs, AQo, AQs, AJs, KQs, JJ, TT'
// calling ranges (no 3-bet hands: JJ+ / AK / AQs never just call here)
const POOL: Record<'bb' | 'ip', Record<'nit' | 'reg' | 'station', string>> = {
  bb: {
    nit: '22-TT, A9s-AJs, ATo-AJo, KTs+, KJo, QTs+, JTs, T9s, 98s',
    reg: '22-TT, A2s-AJs, A7o-AJo, K8s+, KTo+, Q9s+, QTo+, J8s+, JTo, T8s+, 97s+, 86s+, 75s+, 65s, 54s',
    station: '22-TT, A2s-AJs, A2o-AJo, K2s+, K8o+, Q7s+, Q9o+, J7s+, J9o+, T7s+, T9o, 96s+, 85s+, 75s+, 64s+, 54s',
  },
  ip: {
    nit: '22-TT, ATs-AJs, AJo, KQo, KJs+, QJs, JTs',
    reg: '22-TT, A9s-AJs, AJo, KTs+, KQo, QTs+, JTs, T9s, 98s, 87s, 76s',
    station: '22-TT, A2s-AJs, A8o-AJo, K9s+, KTo+, Q9s+, QTo+, J9s+, JTo, T8s+, 98s, 87s, 76s, 65s',
  },
}
const DEPTHS = { mtt: [22, 35, 55], cash: [100, 150] }

function cardsFor(key: string, rnd: () => number, dead: Card[]): [Card, Card] | null {
  for (let k = 0; k < 16; k++) {
    const s1 = pick(SUITS, rnd)
    const s2 = key.endsWith('s') ? s1 : pick(SUITS.filter(x => x !== s1), rnd)
    const a = { rank: key[0], suit: s1 } as Card, b = { rank: key[1], suit: s2 } as Card
    if (!dead.some(d => same(d, a) || same(d, b))) return [a, b]
  }
  return null
}

/** The hero missed: no pair / no strong draw with two big cards — or JJ / TT under an A or a K. */
export function missedFlop(hole: Card[], flop: Card[]): boolean {
  if (hole[0].rank === hole[1].rank) {
    const r = RV[hole[0].rank]
    return flop.some(c => RV[c.rank] >= 13 && RV[c.rank] > r) && !flop.some(c => c.rank === hole[0].rank)
  }
  const hc = handClass(hole, flop)
  return hc === 'air' || hc === 'weak'
}

/** Board shaping toward a target line: 'two' = dry flop + an overcard turn · 'three' = he calls with a
 *  flush draw (2 of a suit on the flop), overcard turn, the draw MISSES on the river. */
export type BMShape = 'free' | 'two' | 'three'
export interface BMGen { format?: BMFormat; rnd?: () => number; multiway?: boolean; shape?: BMShape }
export function generateBarrelSpot(o: BMGen = {}): MScenario {
  const rnd = o.rnd ?? Math.random
  const fmt: 'mtt' | 'cash' = o.format === 'mtt' || o.format === 'cash' ? o.format : rnd() < 0.5 ? 'mtt' : 'cash'
  const shape = o.shape ?? 'free'
  const mw = shape !== 'free' ? false : o.multiway ?? rnd() < BM_MULTIWAY_SHARE
  for (let tries = 0; tries < 500; tries++) {
    const depth = pick(DEPTHS[fmt], rnd)
    // the line: hero opens, callers act after him (in position on the hero, or from the BB)
    let heroPos: string, cast: { pos: string; side: 'bb' | 'ip' }[]
    if (mw) {
      heroPos = pick(['HJ', 'CO'], rnd)
      cast = [{ pos: heroPos === 'HJ' ? pick(['CO', 'BTN'], rnd) : 'BTN', side: 'ip' }, { pos: 'BB', side: 'bb' }]
    } else if (rnd() < 0.7) { heroPos = pick(['CO', 'BTN', 'HJ'], rnd); cast = [{ pos: 'BB', side: 'bb' }] }
    else { heroPos = pick(['UTG', 'MP', 'HJ'], rnd); cast = [{ pos: 'BTN', side: 'ip' }] }
    const tags: ('nit' | 'reg' | 'station')[] = cast.map((_, i) => shape === 'three' ? 'reg' : shape === 'two' ? pick(['nit', 'reg'] as const, rnd)
      : mw && i === 0 ? pick(['station', 'reg'] as const, rnd) : pick(['nit', 'reg', 'station'] as const, rnd))
    if (mw && !tags.includes('station') && rnd() < 0.5) tags[1] = 'station'
    const hole = cardsFor(pick(expandHands(shape === 'free' ? HERO_HANDS : 'AKo, AKs, AQo, AQs, AJs, KQs'), rnd), rnd, [])
    if (!hole) continue
    const dead: Card[] = [...hole]
    const holes: [Card, Card][] = []
    let ok = true
    // 'three': he calls with a suited connector (the flush draw) in a suit the hero doesn't hold
    const X = pick(SUITS.filter(x => !hole.some(h => h.suit === x)), rnd)
    for (let i = 0; i < cast.length; i++) {
      const h = shape === 'three'
        ? cardsFor(pick(['T9', '98', '87', '76', '65', 'T8', '97'], rnd) + 's', () => SUITS.indexOf(X) / 4 + 0.01, dead)
        : cardsFor(pick(expandHands(POOL[cast[i].side][tags[i]]), rnd), rnd, dead)
      if (!h || preflopStrength(h[0], h[1]) >= 11.5) { ok = false; break }    // a pure caller — never a 3-bet hand
      holes.push(h); dead.push(...h)
    }
    if (!ok) continue
    const deck = SUITS.flatMap(s => RANKS.map(r => ({ rank: r, suit: s } as Card))).filter(c => !dead.some(d => same(d, c)))
    const board = shape === 'free' ? randomBoard(deck, rnd) : shapedBoard(shape, hole, holes[0], deck, X, rnd)
    if (!board || !missedFlop(hole, board.slice(0, 3))) continue
    const level = fmt === 'mtt' ? pick([5, 6, 7, 8], rnd) : 0
    const [sb, bb] = fmt === 'mtt' ? LEVELS[level - 1] : [1, 2]
    const stackOf = () => Math.round(depth * (0.9 + rnd() * 0.8))
    const seats: MSeat[] = SEATS.map(pos => {
      const ci = cast.findIndex(c => c.pos === pos)
      if (pos === heroPos) return { pos, tag: 'reg' as MTag, stack0: depth, role: 'hero' as const, hole }
      if (ci >= 0) return { pos, tag: tags[ci] as MTag, stack0: Math.max(depth, stackOf()), role: 'vill' as const, hole: holes[ci], always: true }
      return { pos, tag: pick<MTag>(['nit', 'reg', 'station', 'maniac'], rnd), stack0: stackOf(), role: 'other' as const }
    })
    const id = ['bm', fmt, handKey(hole[0], hole[1]), hole.map(c => c.rank + c.suit).join(''), board.map(c => c.rank + c.suit).join(''),
      heroPos, cast.map((c, i) => c.pos + tags[i]).join('.'), depth].join('|')
    return {
      id, arch: 0, multiway: mw, phase: fmt === 'mtt' ? 2 : 1, level, sb, bb, playersLeft: 0, itm: 0, seats, heroPos, hole, board,
      openBB: fmt === 'mtt' ? 2.2 : 2.5,
    }
  }
  throw new Error('generateBarrelSpot: no spot')
}

const randomBoard = (deck: Card[], rnd: () => number): Card[] => { const d = [...deck]; return [0, 1, 2, 3, 4].map(() => d.splice(Math.floor(rnd() * d.length), 1)[0]) }
function maxInWindow(cs: Card[]): number {
  const v = [...new Set(cs.map(c => RV[c.rank]))]; const w = v.includes(14) ? [...v, 1] : v
  let best = 0
  for (let lo = 1; lo <= 10; lo++) best = Math.max(best, w.filter(x => x >= lo && x < lo + 5).length)
  return best
}
function shapedBoard(shape: BMShape, hole: Card[], vill: Card[], deck: Card[], X: string, rnd: () => number): Card[] | null {
  const lowHero = Math.min(...hole.map(h => RV[h.rank]))
  const pairsAny = (c: Card, cs: Card[]) => cs.some(x => x.rank === c.rank)
  for (let k = 0; k < 400; k++) {
    const flop = randomBoard(deck, rnd).slice(0, 3)
    if (new Set(flop.map(c => c.rank)).size < 3 || flop.some(c => RV[c.rank] >= Math.min(lowHero, 11)) || maxInWindow(flop) > 2) continue
    const suits = flop.filter(c => c.suit === X).length
    if (shape === 'two' && (new Set(flop.map(c => c.suit)).size < 3)) continue                 // rainbow, dry
    if (shape === 'three' && (suits !== 2 || drawOuts(vill, flop) < 8 || pairsAny(vill[0], flop) || pairsAny(vill[1], flop))) continue
    const top = Math.max(...flop.map(c => RV[c.rank]))
    const rest = deck.filter(c => !flop.some(f => same(f, c)))
    const turns = rest.filter(c => RV[c.rank] > top && RV[c.rank] >= 11 && !pairsAny(c, hole) && c.suit !== X && !pairsAny(c, vill))
    if (!turns.length) continue
    const turn = pick(turns, rnd)
    const b4 = [...flop, turn]
    const rivers = rest.filter(c => !same(c, turn) && !pairsAny(c, hole) && !pairsAny(c, b4) && !pairsAny(c, vill) && c.suit !== X
      && maxInWindow([...b4, c]) < 4 && (shape === 'two' || drawOuts(vill, b4) >= 8))
    if (!rivers.length) continue
    return [...b4, pick(rivers, rnd)]
  }
  return null
}

/** Target mix of the optimal lines: 1 barrel 30 % · 2 barrels 30 % · 3 barrels 20 % · 3-way check-back 20 %. */
export const PLAN_MIX: [BMPlan, number][] = [['mb.plan1', 0.3], ['mb.plan2', 0.3], ['mb.plan3', 0.2], ['mb.planCheckMw', 0.2]]
/** A spot whose OPTIMAL line (replayed with the villains' real hands) is the drawn target line. */
export function generateBalancedSpot(o: { format?: BMFormat; rnd?: () => number; mode?: BMMode; target?: BMPlan } = {}): { scn: MScenario; target: BMPlan; hit: boolean } {
  const rnd = o.rnd ?? Math.random
  let target = o.target
  if (!target) { let x = rnd(); target = PLAN_MIX.find(([, w]) => (x -= w) < 0)?.[0] ?? 'mb.plan1' }
  const shape: BMShape = target === 'mb.plan2' ? 'two' : target === 'mb.plan3' ? 'three' : 'free'
  let last: MScenario | null = null
  for (let k = 0; k < 40; k++) {
    const scn = generateBarrelSpot({ format: o.format, rnd, shape, multiway: target === 'mb.planCheckMw' ? true : target === 'mb.plan1' ? false : undefined })
    last = scn
    if (optimalPlan(scn, startBarrel(scn), o.mode ?? 'gto').plan === target) return { scn, target, hit: true }
  }
  return { scn: last!, target, hit: false }
}

/** Hand to the flop: the hero opens, the callers call (their ranges never 3-bet). */
export function startBarrel(scn: MScenario): MState {
  const st = play(scn, startHand(scn), 'open', 'gto')
  st.steps = []
  return st
}

const toCallOf = (st: MState) => {
  const h = st.ps.find(p => p.hero)!
  return Math.max(...st.ps.map(p => p.bet)) - h.bet
}

/** The hero's choices: check · 33 % · 66 % · 100 % (or all-in when it's most of the stack) · all-in at SPR ≤ 2. */
export function barrelOptions(scn: MScenario, st: MState): MOpt[] {
  if (st.over) return []
  const h = st.ps.find(p => p.hero)!
  const allIn = h.stack + h.bet
  const maxOpp = Math.max(...opponentsOf(st).map(p => p.stack + p.bet))
  const out: MOpt[] = []
  const add = (o: MOpt) => { if (!out.includes(o)) out.push(o) }
  const sized = (o: MOpt) => { const a = optAmount(scn, st, o); if (a >= allIn * 0.8 || a >= maxOpp) add('shove'); else add(o) }
  if (toCallOf(st) > 0) {
    add('fold'); add('call')
    if (toCallOf(st) < h.stack && opponentsOf(st).some(p => p.stack > 0)) sized('raise')
    return out
  }
  add('check')
  for (const o of ['bet33', 'bet66', 'bet100'] as MOpt[]) sized(o)
  if (sprOf(st) <= 2) add('shove')
  return out
}

const tag3 = (t: MTag): 'nit' | 'reg' | 'station' => t === 'maniac' ? 'reg' : t

/** The barrel judge (the hero is the PFR who missed). Facing a bet → the Marrakech judge. */
export function judgeBarrel(scn: MScenario, st: MState, mode: BMMode): Verdict {
  return streetAware(st, boardAt(scn, st.street), judgeBarrelRaw(scn, st, mode))
}
function judgeBarrelRaw(scn: MScenario, st: MState, mode: BMMode): Verdict {
  const opts = barrelOptions(scn, st)
  const fit = (v: Verdict): Verdict => {
    if (opts.includes(v.best)) return v
    const chain: Partial<Record<MOpt, MOpt[]>> = { bet100: ['shove', 'bet66'], bet66: ['shove', 'bet100', 'bet33'], bet33: ['bet66', 'shove'], shove: ['bet100', 'bet66', 'raise', 'call'], raise: ['shove', 'call'], bet80: ['bet100', 'shove', 'bet66'] }
    const alt = (chain[v.best] ?? []).find(x => opts.includes(x))
    return alt ? { ...v, best: alt } : v
  }
  if (toCallOf(st) > 0) return fit(mkJudge(scn, st, mode))
  const opp = opponentsOf(st)
  const nOpp = opp.length
  const tag: MTag = mode !== 'pro' ? 'reg' : opp.some(p => p.tag === 'station') ? 'station' : opp.every(p => p.tag === 'nit') ? 'nit' : 'reg'
  const board = boardAt(scn, st.street), flop = board.slice(0, 3)
  const hc = handClass(scn.hole, board)
  const outs = st.street === 'river' ? 0 : drawOuts(scn.hole, board)
  const spr = sprOf(st)
  const p: Record<string, string | number> = { outs, spr: r1(spr), eq: Math.min(99, outs * (st.street === 'flop' ? 4 : 2)), n: nOpp + 1 }
  const V = (best: MOpt, key: string, alts: Partial<Record<MOpt, number>> = {}): Verdict => fit({ best, alts, why: { key, p } })
  const barreled = (s: MStreet) => st.heroBarrels.includes(s)
  // JJ / TT under ONE overcard on a dry rainbow flop: small c-bet, deny the overcards (HU or 3-way)
  if (underpairDeny(scn.hole, board)) { p.pp = scn.hole[0].rank + scn.hole[1].rank; return V('bet33', 'mk.wUnderpairDeny', { check: 60, bet66: 40 }) }

  // the hero got there (an ace on the turn…): value, unless a flush is on board without a card of the suit
  if (hc === 'monster' || hc === 'strong') {
    const fd = flushDanger(scn.hole, board)
    if (fd === 4 || (fd === 3 && st.street !== 'flop' && hc === 'strong' && tag === 'nit')) return V('check', 'mk.wFlushBoardCheck', { bet33: 30 })
    if (spr <= 1.2) return V('shove', 'mk.wValueShove', { bet100: 60 })
    return tag === 'station' ? V('bet100', 'mb.wValueStation', { bet66: 60, bet33: 20 }) : V('bet66', 'mb.wValue', { bet100: 50, bet33: 40 })
  }
  if (hc === 'medium') {   // JJ under a K: showdown value
    if (st.street === 'flop' && nOpp === 1 && isDry(flop) && tag !== 'station') return V('bet33', 'mb.wMediumThin', { check: 60 })
    return V('check', 'mb.wMediumCheck', { bet33: 30 })
  }
  if (hc === 'draw') {
    if (tag === 'station' && spr > 2) return V('check', 'mk.wDrawStation', { bet33: 20 })
    if (spr <= 2) return V('shove', 'mk.wSemiShove', { bet66: 50, bet100: 50 })
    return V('bet66', 'mb.wDraw', { bet100: 50, bet33: 30 })
  }
  // AIR (or a gutshot): the barrel question
  if (nOpp >= 2) return V('check', 'mb.wMwCheck', { bet33: isDry(flop) && tag !== 'station' ? 30 : 0 })
  if (tag === 'station') return V('check', 'mb.wStationNoBluff')
  if (st.street === 'flop') {
    if (isVeryWet(flop)) return V('check', 'mb.wFlopWetCheck', { bet66: 20 })
    return V('bet33', isDry(flop) ? 'mb.wCbetDry' : 'mb.wCbetSemi', { bet66: isDry(flop) ? 30 : 50, check: 10 })
  }
  if (st.street === 'turn') {
    const turn = board[3]
    p.card = turn.rank + turn.suit
    if (barreled('flop')) {
      const a = turnAction(scn.hole, flop, turn, spr, tag3(tag))
      if (a === 'barrel') return V('bet66', 'mb.wTurnBarrel', { bet100: 60, bet33: 15 })
      if (a === 'shove') return V('shove', 'mb.wTurnShove', { bet100: 50 })
      return V('check', 'mb.wTurnStop', { bet33: 10 })
    }
    // checked flop → a delayed c-bet once he checks to us in position
    if (st.villActed) return V('bet66', 'mb.wDelayed', { bet33: 50, check: 30 })
    return V('check', 'mb.wGiveUp')
  }
  // river: the polarised 3rd barrel needs a story — the flush got there and we hold the max blocker
  const river = board[4]
  const sc: Record<string, number> = {}; board.forEach(c => (sc[c.suit] = (sc[c.suit] ?? 0) + 1))
  const X = Object.keys(sc).find(s => sc[s] >= 3)
  if (barreled('turn') && X && river.suit === X) {
    const top = 'AKQJT'.split('').find(r => !board.some(c => c.suit === X && c.rank === r))
    p.card = (top ?? 'A') + X
    if (scn.hole.some(c => c.suit === X && c.rank === top)) return V('bet100', 'mb.wRiverBlocker', { bet66: 50, shove: 60 })
    return V('check', 'mb.wRiverNoBlocker')
  }
  // the flush draw of the turn MISSED: his calling range is full of busted draws — 3rd barrel, polarised
  const sc4: Record<string, number> = {}; board.slice(0, 4).forEach(c => (sc4[c.suit] = (sc4[c.suit] ?? 0) + 1))
  const drawSuit = Object.keys(sc4).find(x => sc4[x] === 2)
  const blocksMissed = !!drawSuit && scn.hole.some(c => c.suit === drawSuit)
  if (barreled('flop') && barreled('turn') && drawSuit && river.suit !== drawSuit && !blocksMissed && sc4[drawSuit] === 2 && board.slice(0, 3).filter(c => c.suit === drawSuit).length === 2) {
    p.card = river.rank + river.suit
    return V('bet100', 'mb.wRiverMissed', { bet66: 50, shove: 50, check: 10 })
  }
  // two barrels and a brick river vs a NIT: his pairs already hate this board — fire the 3rd
  if (barreled('flop') && barreled('turn') && tag === 'nit') return V('bet100', 'mb.wRiverNit', { bet66: 50, check: 20 })
  return V('check', barreled('turn') ? 'mb.wRiverGiveUp' : 'mb.wGiveUp')
}

export function playBarrel(scn: MScenario, st: MState, choice: MOpt, mode: BMMode): MState {
  return playWith(scn, st, choice, judgeBarrel(scn, st, mode), mode, barrelOptions(scn, st))
}

/** The optimal line from the flop (best choice every time, the villains reacting) → the plan. */
export function optimalPlan(scn: MScenario, flopState: MState, mode: BMMode): { plan: BMPlan; net: number } {
  let st = flopState
  const bets: MStreet[] = []
  let mwCheck = false, value = false
  for (let n = 0; n < 12 && !st.over; n++) {
    const v = judgeBarrel(scn, st, mode)
    if (st.street === 'flop' && n === 0 && opponentsOf(st).length >= 2 && v.best === 'check') mwCheck = true
    if (['bet33', 'bet66', 'bet100', 'shove'].includes(v.best)) {
      bets.push(st.street)
      if (['mb.wValue', 'mb.wValueStation'].includes(v.why.base ?? v.why.key)) value = true
    }
    st = playBarrel(scn, st, v.best, mode)
  }
  const net = st.over?.net ?? 0
  if (value) return { plan: 'mb.planValue', net }
  if (mwCheck && !bets.includes('flop')) return { plan: 'mb.planCheckMw', net }
  if (bets.includes('flop') && bets.includes('turn') && bets.includes('river')) return { plan: 'mb.plan3', net }
  if (bets.includes('flop') && bets.includes('turn')) return { plan: 'mb.plan2', net }
  if (bets.includes('flop')) return { plan: 'mb.plan1', net }
  if (bets.length) return { plan: 'mb.planDelayed', net }
  return { plan: 'mb.planCheck', net }
}

/** Villain hand read for the debrief. */
export type VRead = 'monster' | 'strong' | 'medium' | 'draw' | 'weak' | 'air'
export const villainRead = (scn: MScenario, hole: Card[], street: MStreet): VRead => handClass(hole, boardAt(scn, street))
export { scoreOf }

const C = (s: string): Card => ({ rank: s[0], suit: ({ s: '♠', h: '♥', d: '♦', c: '♣' } as Record<string, string>)[s[1]] } as Card)
/** The landing page's live demo spot: A♦ J♣ opened from the CO, the BTN (STATION) and the BB (REG) call; 9♥ 8♥ 5♠ — the c-bet trap. */
export function signatureSpot(): MScenario {
  const vill: Record<string, [MTag, [Card, Card]]> = { BTN: ['station', [C('7s'), C('7c')]], BB: ['reg', [C('Th'), C('9c')]] }
  const seats: MSeat[] = SEATS.map(pos => pos === 'CO'
    ? { pos, tag: 'reg', stack0: 100, role: 'hero', hole: [C('Ad'), C('Jc')] }
    : vill[pos] ? { pos, tag: vill[pos][0], stack0: 100, role: 'vill', hole: vill[pos][1], always: true }
    : { pos, tag: 'reg', stack0: 100, role: 'other' })
  return {
    id: 'landing-signature', arch: 0, multiway: true, phase: 1, level: 0, sb: 1, bb: 2, playersLeft: 0, itm: 0, seats, heroPos: 'CO',
    hole: [C('Ad'), C('Jc')], board: ['9h', '8h', '5s', '2c', 'Kd'].map(C), openBB: 2.5,
  }
}
