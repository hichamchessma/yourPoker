// -----------------------------------------------------------------------------
// ONE definition of "the spot the hero faces", shared by every coach surface:
// the live panel ("Dans la tête d'un pro"), the "Suivre le coach" auto-play, the
// replay verdict ("Juge mon coup") and the session report. Each used to derive its
// own inputs (position, ICM, players behind, loose read, MC iterations…) and they
// drifted apart — the same hand could get a different verdict live and in replay.
//
// Flow: a SNAPSHOT (live table state, or a recorded hand rebuilt up to a step) →
// buildSpotContext() → coachPreflopMap() / coachPostflopAdvice(). PURE: no React,
// no i18n — the engine bench checks live ⇄ replay parity directly.
// -----------------------------------------------------------------------------
import type { Phase, HistoryAction, HandHistoryRecord } from './handTypes'
import { type Scenario, type RangeAction, type JamContext, buildRangeMap, buildJamCallMap } from './preflopRanges'
import { getPostflopAdvice, type Advice, type VillainTier, type Card } from './postflopAdvisor'

/** Monte-Carlo iterations for EVERY coach equity (live, auto-play, verdict, report). The
 *  equity is seeded by the spot INCLUDING this count, so one shared value = one answer. */
export const COACH_ITERS = 1800

// ── Preflop raise accounting (shared with the bots' / replay logic) ──────────────
// A preflop ALL-IN only escalates the pot type (counts as a raise / 3-bet level)
// if it actually EXCEEDS the prevailing bet. A short stack that jams for LESS than
// the current bet is dead money / effectively a call — NOT a 3-bet — and must not
// be treated as a raise (→ wrong "3-bet pot" premium range) nor as villain
// aggression (→ wrongly deflated equity).
interface PfAction { seatIdx: number; phase: Phase; actionType: string; amount: number }
export function realPreflopRaises(actions: PfAction[], bb: number): { count: number; lastRaiserSeat: number; amts: number[]; deadAllIn: Set<number> } {
  let currentBet = bb, lastInc = bb, count = 0, lastRaiserSeat = -1
  const amts: number[] = []
  const deadAllIn = new Set<number>()
  for (const a of actions) {
    if (a.phase !== 'preflop' || a.seatIdx < 0) continue
    const inc = a.amount - currentBet
    // A genuine raise reopens the action: a RAISE (engine-enforced full raise), or an
    // ALL-IN that raises by at least the previous increment (a legal full re-raise).
    // A short all-in that only bumps the price a little — a jam UNDER the bet OR an
    // INCOMPLETE raise (~≤2× the bet) — is a short-stack shove, NOT a deep 3-bet.
    if (a.actionType === 'RAISE' || (a.actionType === 'ALL-IN' && inc >= lastInc)) {
      count++; lastRaiserSeat = a.seatIdx; amts.push(a.amount)
      lastInc = inc; currentBet = a.amount
    } else if (a.actionType === 'ALL-IN') {
      deadAllIn.add(a.seatIdx)                 // sub-bet or incomplete jam → dead money, not a 3-bet
      if (a.amount > currentBet) currentBet = a.amount   // it still raises the price to call
    } else if (a.amount > currentBet) {
      currentBet = a.amount
    }
  }
  return { count, lastRaiserSeat, amts, deadAllIn }
}
// A villain action that should count toward "aggression" — excludes a dead short
// all-in (a sub-bet preflop jam isn't a barrel).
export function isAggroAction(a: PfAction & { isHero?: boolean }, deadAllIn: Set<number>): boolean {
  if (a.seatIdx < 0 || a.isHero) return false
  if (a.actionType !== 'BET' && a.actionType !== 'RAISE' && a.actionType !== 'ALL-IN') return false
  return !(a.phase === 'preflop' && a.actionType === 'ALL-IN' && deadAllIn.has(a.seatIdx))
}

// ── Snapshot: the raw table state at the hero's decision ────────────────────────
export interface SpotSeat {
  idx: number; position: string; isHero: boolean; level: number
  dealt: boolean        // in THIS hand (had cards; not sitting out / eliminated)
  folded: boolean; allIn: boolean
  stack: number         // chips still behind
  bet: number           // chips committed on the current street
}
export interface SpotSnapshot {
  seats: SpotSeat[]; dealerIdx: number; phase: Phase
  board: Card[]; pot: number; currentBet: number; bb: number
  actions: HistoryAction[]   // this hand's actions BEFORE the decision (incl. street events)
  icmTighten: number         // tournament ICM factor frozen for the hand (1 = none)
}

// Live table → snapshot. Takes the GamePage seat shape structurally (no import of the page).
export function liveSnapshot(g: {
  seats: Array<{ idx: number; position: string; isHero: boolean; level?: number; isSittingOut?: boolean; isEliminated?: boolean
    holeCards: (Card | null)[]; isFolded: boolean; isAllIn: boolean; stack: number; bet: number }>
  dealerIdx: number; phase: Phase; community: (Card | null)[]; pot: number; currentBet: number; bb: number
  actions: HistoryAction[]; icmTighten?: number
}): SpotSnapshot {
  return {
    seats: g.seats.map(s => ({
      idx: s.idx, position: s.position, isHero: s.isHero, level: s.level ?? 2,
      dealt: !s.isSittingOut && !s.isEliminated && (s.holeCards[0] !== null || s.holeCards[1] !== null),
      folded: s.isFolded, allIn: s.isAllIn, stack: s.stack, bet: s.bet,
    })),
    dealerIdx: g.dealerIdx, phase: g.phase, board: g.community.filter(Boolean) as Card[],
    pot: g.pot, currentBet: g.currentBet, bb: g.bb, actions: g.actions, icmTighten: g.icmTighten ?? 1,
  }
}

function boardAt(board: (Card | null)[], phase: Phase): Card[] {
  const b = board.filter(Boolean) as Card[]
  if (phase === 'flop') return b.slice(0, 3)
  if (phase === 'turn') return b.slice(0, 4)
  if (phase === 'river' || phase === 'showdown') return b
  return []
}

// Recorded hand → snapshot of the table right BEFORE action `actionIdx` (the hero's).
export function snapshotFromRecord(record: HandHistoryRecord, actionIdx: number): SpotSnapshot | null {
  const act = record.actions[actionIdx]
  if (!act) return null
  const bet: Record<number, number> = {}, committed: Record<number, number> = {}
  const folded = new Set<number>(), allIn = new Set<number>()
  record.players.forEach(p => { bet[p.idx] = 0; committed[p.idx] = 0 })
  let pot = 0, currentBet = 0
  for (let i = 0; i < actionIdx; i++) {
    const a = record.actions[i]
    if (a.seatIdx === -1) {
      if (a.phase !== 'preflop') { record.players.forEach(p => (bet[p.idx] = 0)); currentBet = 0 }
      pot = a.potAfter
      continue
    }
    pot = a.potAfter
    if (a.actionType === 'FOLD') { folded.add(a.seatIdx); continue }
    if (a.actionType === 'CHECK') continue
    committed[a.seatIdx] += Math.max(0, a.amount - (bet[a.seatIdx] ?? 0))
    bet[a.seatIdx] = a.amount
    if (a.amount > currentBet) currentBet = a.amount
    if (a.actionType === 'ALL-IN') allIn.add(a.seatIdx)
  }
  const dealerIdx = record.players.find(p => p.position === 'BTN' || p.position === 'BTN/SB')?.idx ?? 0
  return {
    seats: record.players.map(p => {
      const stack = p.startStack - (committed[p.idx] ?? 0)
      return {
        idx: p.idx, position: p.position, isHero: p.isHero, level: p.level ?? 2,
        dealt: p.holeCards[0] !== null || p.holeCards[1] !== null,
        // a blind/bet that took the whole stack is all-in too (no ALL-IN label on it)
        folded: folded.has(p.idx), allIn: allIn.has(p.idx) || (stack <= 0 && (committed[p.idx] ?? 0) > 0),
        stack, bet: bet[p.idx] ?? 0,
      }
    }),
    dealerIdx, phase: act.phase, board: boardAt(record.board, act.phase),
    pot, currentBet, bb: record.bb, actions: record.actions.slice(0, actionIdx), icmTighten: record.icmTighten ?? 1,
  }
}

// ── The derived context every coach surface reads ───────────────────────────────
export interface SpotContext {
  heroIdx: number; position: string; phase: Phase; board: Card[]; bb: number
  pot: number; toCall: number; heroStack: number; effStack: number; effBB: number
  scenario: Scenario | 'postflop'
  preflopRaises: number; lastRaiserSeat: number; heroRaisedPre: boolean; numCallers: number
  activePlayers: number; opponents: number; multiway: boolean
  playersBehind: number; closingAction: boolean
  inPosition: boolean; notClosing: boolean
  vsOpenerPos?: string; reRaiseRatio?: number; threeBettorIP?: boolean
  /** vs-4bet: the hero acts AFTER the 4-bettor postflop. */
  heroIPvsRaiser?: boolean
  raiseToBB: number; potOdds: number
  numAllIn: number; raiserBehindJam: boolean; jam: JamContext
  icmTighten: number
  aggression: number; barrels: number; aggressors: number; villainTier?: VillainTier
  cappedRange: boolean; callPressure: number; donkLead: boolean; facingRaise: boolean
  villainLoose: boolean
  iters: number
}

export function buildSpotContext(s: SpotSnapshot): SpotContext | null {
  const hero = s.seats.find(x => x.isHero)
  if (!hero) return null
  const { bb, pot, currentBet, actions, phase } = s
  const n = s.seats.length
  const seat = (idx: number) => s.seats.find(x => x.idx === idx)
  const live = (x: SpotSeat) => x.dealt && !x.folded
  const villains = s.seats.filter(x => !x.isHero && live(x))
  const toCall = Math.max(0, currentBet - hero.bet)

  // Seat order. Preflop: 0 = first to act (left of the BB). Postflop: button acts last.
  const firstOffset = ((n === 2 ? 1 : 2) + 1) % n
  const pre = (idx: number) => ((((idx - s.dealerIdx) % n + n) % n) - firstOffset + n) % n
  const post = (idx: number) => ((((idx - s.dealerIdx) % n + n) % n) - 1 + n) % n

  const pf = realPreflopRaises(actions, bb)
  const preflopRaises = pf.count
  const lastRaiserSeat = pf.lastRaiserSeat
  const numCallers = actions.filter(a => a.seatIdx >= 0 && a.phase === 'preflop' && a.actionType === 'CALL').length
  const scenario: Scenario | 'postflop' = phase !== 'preflop' ? 'postflop'
    : preflopRaises >= 3 ? 'vs4bet'
    : preflopRaises === 2 ? 'vs3bet'
    : preflopRaises === 1 ? (numCallers > 0 ? 'squeeze' : 'vsopen')
    : numCallers > 0 ? 'iso' : 'rfi'
  // Did the HERO already put in a preflop raise? (I opened and got 3-bet ≠ a cold spot.)
  const heroRaisedPre = actions.some(a => a.seatIdx === hero.idx && a.phase === 'preflop' && (a.actionType === 'RAISE' || a.actionType === 'ALL-IN'))

  const activePlayers = s.seats.filter(live).length
  const opponents = Math.max(1, activePlayers - 1)
  const multiway = activePlayers > 2
  const playersBehind = villains.filter(x => pre(x.idx) > pre(hero.idx)).length
  // Hero is "in position" if no live opponent acts after them postflop (REAL order,
  // not a position label — a CO facing the BTN is out of position).
  const inPosition = !villains.some(x => post(x.idx) > post(hero.idx))
  // SANDWICH: facing a bet, a live player with chips still to act behind the hero who
  // hasn't matched it → can be raised behind + must beat two ranges.
  const notClosing = toCall > 0 && activePlayers >= 3
    && villains.some(x => x.stack > 0 && post(x.idx) > post(hero.idx) && x.bet < currentBet)
  const threeBettorIP = scenario === 'vs3bet' && lastRaiserSeat >= 0 ? post(lastRaiserSeat) > post(hero.idx) : undefined
  const heroIPvsRaiser = scenario === 'vs4bet' && lastRaiserSeat >= 0 ? post(hero.idx) > post(lastRaiserSeat) : undefined
  const vsOpenerPos = scenario === 'vsopen' ? seat(lastRaiserSeat)?.position : undefined
  const reRaiseRatio = pf.amts.length >= 2 && pf.amts[0] > 0 ? pf.amts[1] / pf.amts[0] : undefined

  // Effective stack = what can actually be played for: min(hero, biggest live villain),
  // counted from the start of this street (chips behind + this street's bet).
  const heroTotal = hero.stack + hero.bet
  const effStack = Math.min(heroTotal, villains.length ? Math.max(...villains.map(x => x.stack + x.bet)) : heroTotal)
  const effBB = bb > 0 ? effStack / bb : 100

  // Facing preflop jam(s). Only an all-in at the TOP of the action is a call-off; a
  // short all-in raised over is dead money. A SMALL all-in flat-called by a still-deep
  // player is an iso/squeeze spot, not a call-off.
  const ai = phase === 'preflop' ? villains.filter(x => x.allIn && x.bet >= currentBet) : []
  const jamShove = ai.reduce((m, x) => Math.max(m, x.bet), 0)
  const jamIsoable = ai.length >= 1 && jamShove < heroTotal * 0.5
    && villains.some(x => !x.allIn && x.bet >= currentBet && x.stack >= bb * 10)
  const numAllIn = jamIsoable ? 0 : ai.length
  const raiserBehindJam = numAllIn >= 1 && villains.some(x => !x.allIn && x.bet > bb && x.bet < currentBet)
  // Pot odds of calling (never more than the hero's stack: an over-shove returns the excess).
  const callAmt = Math.min(toCall, hero.stack)
  const potOdds = toCall > 0 ? callAmt / (pot - (toCall - callAmt) + callAmt) : 0
  const jam: JamContext = { raiseLevel: preflopRaises, potOdds }
  if (numAllIn === 1) jam.jammer = jammerRead(actions, ai[0], bb)

  // Postflop reads (aggression model inputs).
  const villainAggro = actions.filter(a => isAggroAction(a, pf.deadAllIn))
  const isPost = (p: Phase) => p === 'flop' || p === 'turn' || p === 'river'
  const postAggro = villainAggro.filter(a => isPost(a.phase))
  const aggressors = new Set(postAggro.map(a => a.seatIdx)).size
  const villainTier: VillainTier | undefined = preflopRaises >= 3 ? '4bet' : preflopRaises === 2 ? '3bet' : undefined
  const preAggrFloor = preflopRaises >= 3 ? 0.6 : preflopRaises === 2 ? 0.4 : 0
  const barrels = new Set(postAggro.map(a => a.phase)).size
  // Size-aware aggression: a BIG bet polarizes far more than a bet count says.
  const sizeFrac = toCall > 0 && (pot - toCall) > 0 ? toCall / (pot - toCall) : 0
  const sizeBoost = sizeFrac >= 1 ? 0.55 : sizeFrac >= 0.66 ? 0.45 : sizeFrac >= 0.45 ? 0.36 : sizeFrac >= 0.25 ? 0.22 : 0.08
  const aggression = Math.min(0.85, Math.max(preAggrFloor, villainAggro.length * 0.28, sizeBoost + (barrels - 1) * 0.18))
  // CAPPED / delayed bet: an earlier postflop street was checked through.
  const streets: Phase[] = ['flop', 'turn', 'river']
  const si = streets.indexOf(phase)
  const cappedRange = si > 0 && streets.slice(0, si).some(st => {
    const acts = actions.filter(a => a.seatIdx >= 0 && a.phase === st)
    return acts.length > 0 && !acts.some(a => a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN')
  })
  // DONK-LEAD: the bettor is not the preflop aggressor.
  const lastPostAggressor = postAggro.length ? postAggro[postAggro.length - 1].seatIdx : -1
  const donkLead = toCall > 0 && lastRaiserSeat >= 0 && lastPostAggressor >= 0 && lastPostAggressor !== lastRaiserSeat
  // FACING A RAISE: ≥2 aggressive actions on this street.
  const curStreetAggro = actions.filter(a => a.phase === phase && (a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN')).length
  const facingRaise = toCall > 0 && phase !== 'preflop' && curStreetAggro >= 2
  // CALL PRESSURE: opponents who called several postflop streets have a value-heavy range.
  const calledStreets = new Set(actions.filter(a => a.seatIdx >= 0 && !a.isHero && a.actionType === 'CALL' && isPost(a.phase)).map(a => a.phase)).size
  const callPressure = Math.min(0.85, calledStreets * 0.25 + (multiway ? 0.15 : 0))
  // EXPLOIT: every live opponent is a tier-1 loose-passive "station".
  const villainLoose = villains.length > 0 && villains.every(x => x.level <= 1)

  return {
    heroIdx: hero.idx, position: hero.position, phase, board: s.board, bb,
    pot, toCall, heroStack: hero.stack, effStack, effBB,
    scenario, preflopRaises, lastRaiserSeat, heroRaisedPre, numCallers,
    activePlayers, opponents, multiway, playersBehind, closingAction: playersBehind === 0,
    inPosition, notClosing, vsOpenerPos, reRaiseRatio, threeBettorIP, heroIPvsRaiser,
    raiseToBB: bb > 0 ? currentBet / bb : 2.5, potOdds,
    numAllIn, raiserBehindJam, jam, icmTighten: s.icmTighten,
    aggression, barrels, aggressors, villainTier, cappedRange, callPressure, donkLead, facingRaise,
    villainLoose, iters: COACH_ITERS,
  }
}

// Who jammed, and in what spot — so the call-off is judged against the range THAT
// player jams there (the bots' own preflop policy), not a generic "top x%".
// Raise counting mirrors the bots exactly: a raise = the bet level went UP.
function jammerRead(actions: HistoryAction[], j: SpotSeat, bb: number): JamContext['jammer'] {
  let maxTo = bb, raises = 0, priorRaises = 0, priceBB = 0
  const last: Record<number, number> = {}
  for (const a of actions) {
    if (a.phase !== 'preflop' || a.seatIdx < 0) continue
    if (a.actionType === 'SB' || a.actionType === 'BB') { last[a.seatIdx] = a.amount; continue }
    if (a.seatIdx === j.idx && a.actionType === 'ALL-IN') {
      priorRaises = raises
      priceBB = bb > 0 ? Math.max(0, maxTo - (last[a.seatIdx] ?? 0)) / bb : 0
    }
    if (a.amount > maxTo + 1e-6) { raises++; maxTo = a.amount }
    last[a.seatIdx] = a.amount
  }
  return { position: j.position, level: j.level, priorRaises, priceBB }
}

// ── The two coach entry points (every surface calls THESE) ──────────────────────
export function coachPreflopMap(c: SpotContext): Map<string, RangeAction> {
  if (c.numAllIn >= 1) return buildJamCallMap(c.effBB, c.numAllIn, c.icmTighten, c.raiserBehindJam, c.jam)
  return buildRangeMap(c.scenario as Scenario, c.position, c.playersBehind, {
    effBB: c.effBB, raiseToBB: c.raiseToBB, multiway: c.multiway, numCallers: c.numCallers,
    vsOpenerPos: c.vsOpenerPos, reRaiseRatio: c.reRaiseRatio, threeBettorIP: c.threeBettorIP,
    heroIP: c.heroIPvsRaiser, icmTighten: c.icmTighten, closingAction: c.closingAction, potOdds: c.potOdds,
  })
}

export function coachPostflopAdvice(c: SpotContext, hole: Card[]): Advice {
  return getPostflopAdvice({
    hole, board: c.board, pot: c.pot, toCall: c.toCall, heroStack: c.heroStack, effStack: c.effStack,
    opponents: c.opponents, inPosition: c.inPosition, aggression: c.aggression, barrels: c.barrels, bb: c.bb,
    villainTier: c.villainTier, villainLoose: c.villainLoose, aggressors: c.aggressors, cappedRange: c.cappedRange,
    callPressure: c.callPressure, donkLead: c.donkLead, facingRaise: c.facingRaise, notClosing: c.notClosing,
    iters: c.iters,
  })
}

/** vs-4bet: the "4bet" cell is a 5-bet ALL-IN, not a raise to 2.3×. */
export function isFiveBetJam(c: Pick<SpotContext, 'scenario'>, chart: RangeAction): boolean {
  return c.scenario === 'vs4bet' && chart === '4bet'
}
