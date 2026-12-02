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
import { type Scenario, type RangeAction, type JamContext, buildRangeMap, buildJamCallMap, rangeToCombos } from './preflopRanges'
import { getPostflopAdvice, monteCarloEquity, equityVsCombos, type Advice, type VillainTier, type Card, type PreRanges } from './postflopAdvisor'
import { applyAction, initRange, handCombos, preflopStrength, POS_BONUS, type RangeWeights, type ActCat } from './rangeEstimator'
import type { Archetype, ExploitRead } from './playerProfiler'
import { applyProExploit, getExploitPreflopRange, proIsoBB, type ProPreIn, type ProPreOut } from './proExploitCoach'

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
  idx: number; position: string; isHero: boolean; level: number; human: boolean
  /** The level is KNOWN (visible profiles, or the hero tagged him) — else it's a guess. */
  levelKnown: boolean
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
  live?: boolean             // "live" table dynamic (the bots limp / call wide — see preflopProbs)
  /** Seats that limp a lot this SESSION (hidden tables: a recreational tell). */
  frequentLimpers?: number[]
  /** EXPLOIT mode: the profiler's read of each opponent (absent = GTO mode). */
  exploit?: Record<number, ExploitRead>
}

// Live table → snapshot. Takes the GamePage seat shape structurally (no import of the page).
export function liveSnapshot(g: {
  seats: Array<{ idx: number; position: string; isHero: boolean; level?: number; seatType?: string; isSittingOut?: boolean; isEliminated?: boolean
    holeCards: (Card | null)[]; isFolded: boolean; isAllIn: boolean; stack: number; bet: number }>
  dealerIdx: number; phase: Phase; community: (Card | null)[]; pot: number; currentBet: number; bb: number
  actions: HistoryAction[]; icmTighten?: number
  /** Hidden-profile table: every bot is read as a standard reg (level 2)… */
  hiddenProfiles?: boolean; live?: boolean
  /** …unless the hero tagged him (manual note → level 1 recreational / 2 tight reg / 3 aggro reg). */
  readLevels?: Record<number, number>
  frequentLimpers?: number[]
  exploit?: Record<number, ExploitRead>
}): SpotSnapshot {
  return {
    seats: g.seats.map(s => ({
      idx: s.idx, position: s.position, isHero: s.isHero, level: g.hiddenProfiles ? (g.readLevels?.[s.idx] ?? 2) : s.level ?? 2, human: !s.isHero && s.seatType === 'human',
      levelKnown: !g.hiddenProfiles || g.readLevels?.[s.idx] !== undefined,
      dealt: !s.isSittingOut && !s.isEliminated && (s.holeCards[0] !== null || s.holeCards[1] !== null),
      folded: s.isFolded, allIn: s.isAllIn, stack: s.stack, bet: s.bet,
    })),
    dealerIdx: g.dealerIdx, phase: g.phase, board: g.community.filter(Boolean) as Card[],
    pot: g.pot, currentBet: g.currentBet, bb: g.bb, actions: g.actions, icmTighten: g.icmTighten ?? 1, live: !!g.live,
    frequentLimpers: g.frequentLimpers, exploit: g.exploit,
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
        idx: p.idx, position: p.position, isHero: p.isHero, level: record.hiddenProfiles ? (record.readLevels?.[p.idx] ?? 2) : p.level ?? 2, human: !p.isHero && p.seatType === 'human',
        levelKnown: !record.hiddenProfiles || record.readLevels?.[p.idx] !== undefined,
        dealt: p.holeCards[0] !== null || p.holeCards[1] !== null,
        // a blind/bet that took the whole stack is all-in too (no ALL-IN label on it)
        folded: folded.has(p.idx), allIn: allIn.has(p.idx) || (stack <= 0 && (committed[p.idx] ?? 0) > 0),
        stack, bet: bet[p.idx] ?? 0,
      }
    }),
    dealerIdx, phase: act.phase, board: boardAt(record.board, act.phase),
    pot, currentBet, bb: record.bb, actions: record.actions.slice(0, actionIdx), icmTighten: record.icmTighten ?? 1,
    live: record.tableStyle === 'live', frequentLimpers: record.frequentLimpers,
    exploit: record.coachMode === 'exploit' ? (record.exploitProfiles ?? {}) : undefined,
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
  /** Sizing inputs: the hero's chips already in this street, the bet to match, the minimum
   *  raise increment, players who CALLED the last raise (squeeze), limpers (iso). */
  heroBet: number; currentBet: number; minRaise: number; callersAfterRaise: number; limpers: number
  numAllIn: number; raiserBehindJam: boolean; jam: JamContext
  icmTighten: number
  aggression: number; barrels: number; aggressors: number; villainTier?: VillainTier
  cappedRange: boolean; callPressure: number; donkLead: boolean; facingRaise: boolean; delayedBet: boolean; checkedThrough: boolean
  villainLoose: boolean
  /** At least one live opponent is (probably) a recreational: known level 1, or — when the
   *  profiles are hidden and untagged — he limped this hand, started it on ≤25 BB, or limps
   *  a lot this session. Seats in `recSeats`. */
  likelyRecreational: boolean
  recSeats: number[]
  /** The opponent who holds the INITIATIVE (last aggressor) acts AFTER the hero postflop. */
  villainHasInitiative: boolean
  /** Bot level (1 Amateur · 2 Pro · 3 Expert) of the opponent the decision is about. */
  villainLevel?: number
  /** Level / position of the last preflop raiser (vs-4bet: an Amateur's 4-bet is pure value). */
  raiserLevel?: number
  raiserPos?: string
  /** Each live opponent's PREFLOP range, replayed through the bots' own policy
   *  (rangeEstimator) — per-combo weight 0..1 by hand key. */
  villainRanges: Record<number, Record<string, number>>
  /** Live opponents, the ones driving the action first (aggressors → slots of the equity model). */
  oppOrder: number[]
  iters: number
  /** EXPLOIT mode — the preflop deviation in play and the opponent it targets… */
  exploitPre?: { kind: ExploitPreKind; tag: Archetype; name: string }
  /** …and, postflop, the profiled opponent the decision is about. */
  exploitPost?: { tag: Archetype; name: string }
  /** PRO EXPLOIT coach on (the table's EXPLOIT mode): accumulation rules on top. */
  proMode?: boolean
  /** PRO EXPLOIT preflop inputs (spot, depth, opener / blinds profiles) for getExploitPreflopRange. */
  proPreIn?: ProPreIn
  /** Postflop streets where the hero bet / raised and was only called (he keeps the lead). */
  heroBarrels?: Phase[]
}
export type ExploitPreKind = 'isoStation' | 'stealNit' | 'threeBetNit' | 'foldVsNit3bet' | 'tightVsManiac'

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
  // Minimum raise increment on this street (a raise must at least match the last one).
  let minRaise = bb, top = 0
  for (const a of actions) {
    if (a.seatIdx < 0 || a.phase !== phase) continue
    if (a.amount > top) { const inc = a.amount - top; if (inc >= minRaise && a.actionType !== 'SB' && a.actionType !== 'BB') minRaise = inc; top = a.amount }
  }
  // Preflop: limpers before any raise, and callers of the LAST raise (squeeze sizing).
  let limpers = 0, callersAfterRaise = 0, pTop = bb, raisedYet = false
  for (const a of actions) {
    if (a.seatIdx < 0 || a.phase !== 'preflop' || a.actionType === 'SB' || a.actionType === 'BB') continue
    if (a.amount > pTop + 1e-6 && a.actionType !== 'CALL') { pTop = a.amount; raisedYet = true; callersAfterRaise = 0; continue }
    if (a.actionType === 'CALL' && a.seatIdx !== hero.idx) { if (raisedYet) callersAfterRaise++; else limpers++ }
  }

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
  if (numAllIn === 1) jam.jammer = { ...jammerRead(actions, ai[0], bb), live: !!s.live }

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
  // DELAYED RIVER STAB: the first postflop bet comes on the river after the flop AND the
  // turn were checked through — a capped / polarized range (slow-played value would have
  // bet earlier), NOT a value-heavy lead, whoever raised preflop.
  const delayedBet = toCall > 0 && phase === 'river' && postAggro.length === 1 && postAggro[0].phase === 'river'
    && (['flop', 'turn'] as Phase[]).every(st => actions.some(a => a.seatIdx >= 0 && a.phase === st))
  // CHECKED THROUGH: every earlier postflop street had action and nobody bet it.
  const checkedThrough = si > 0 && streets.slice(0, si).every(st => {
    const acts = actions.filter(a => a.seatIdx >= 0 && a.phase === st)
    return acts.length > 0 && !acts.some(a => a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN')
  })
  const donkLead = !delayedBet && toCall > 0 && lastRaiserSeat >= 0 && lastPostAggressor >= 0 && lastPostAggressor !== lastRaiserSeat
  // FACING A RAISE: ≥2 aggressive actions on this street.
  const curStreetAggro = actions.filter(a => a.phase === phase && (a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN')).length
  const facingRaise = toCall > 0 && phase !== 'preflop' && curStreetAggro >= 2
  // CALL PRESSURE: opponents who called several postflop streets have a value-heavy range.
  const calledStreets = new Set(actions.filter(a => a.seatIdx >= 0 && !a.isHero && a.actionType === 'CALL' && isPost(a.phase)).map(a => a.phase)).size
  const callPressure = Math.min(0.85, calledStreets * 0.25 + (multiway ? 0.15 : 0))
  // EXPLOIT: every live opponent is a tier-1 loose-passive "station".
  const villainLoose = villains.length > 0 && villains.every(x => x.level <= 1)
  // RECREATIONAL READ. Chips each seat put in this hand (→ the stack it started with) and
  // who limped (called the blind before any raise) — the classic live recreational tells.
  const committed: Record<number, number> = {}, lastAmt: Record<number, number> = {}
  const limpedSeats = new Set<number>()
  let curPhase: Phase | '' = '', lTop = bb, lRaised = false
  for (const a of actions) {
    if (a.seatIdx < 0) continue
    if (a.phase !== curPhase) { curPhase = a.phase; for (const k in lastAmt) lastAmt[k] = 0 }
    if (a.actionType !== 'FOLD' && a.actionType !== 'CHECK') {
      committed[a.seatIdx] = (committed[a.seatIdx] ?? 0) + Math.max(0, a.amount - (lastAmt[a.seatIdx] ?? 0))
      lastAmt[a.seatIdx] = a.amount
    }
    if (a.phase === 'preflop' && a.actionType !== 'SB' && a.actionType !== 'BB') {
      if (a.amount > lTop + 1e-6 && a.actionType !== 'CALL') { lTop = a.amount; lRaised = true }
      else if (a.actionType === 'CALL' && !lRaised) limpedSeats.add(a.seatIdx)
    }
  }
  const freq = new Set(s.frequentLimpers ?? [])
  const recSeats = villains.filter(v => v.levelKnown
    ? v.level <= 1
    : limpedSeats.has(v.idx) || (bb > 0 && (v.stack + (committed[v.idx] ?? 0)) / bb <= 25) || freq.has(v.idx)).map(v => v.idx)
  // INITIATIVE: who made the last aggressive move (a genuine preflop raise, or a postflop
  // bet/raise — the hero's own included). If it's a live opponent who acts AFTER the
  // hero, betting into him gives up the bluffs he'd have fired: check to the raiser.
  let lastAgg = lastRaiserSeat
  for (const a of actions) if (a.seatIdx >= 0 && isPost(a.phase) && (a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN')) lastAgg = a.seatIdx
  const aggSeat = lastAgg >= 0 && lastAgg !== hero.idx ? villains.find(x => x.idx === lastAgg) : undefined
  const villainHasInitiative = phase !== 'preflop' && !!aggSeat && post(aggSeat.idx) > post(hero.idx)
  // The opponent the decision is about: the one betting at us / holding the initiative,
  // else a lone opponent. Multiway with no aggressor → no single read.
  const focus = aggSeat ?? (lastPostAggressor >= 0 ? villains.find(x => x.idx === lastPostAggressor) : undefined) ?? (villains.length === 1 ? villains[0] : undefined)
  const raiser = lastRaiserSeat >= 0 && lastRaiserSeat !== hero.idx ? s.seats.find(x => x.idx === lastRaiserSeat) : undefined
  const villainRanges: Record<number, Record<string, number>> = {}
  for (const v of villains) villainRanges[v.idx] = preflopRangeOf(v, actions, bb, !!s.live)
  // EXPLOIT mode: which deviation applies, against whom.
  let exploitPre: SpotContext['exploitPre'], exploitPost: SpotContext['exploitPost']
  if (s.exploit) {
    const ex = s.exploit
    const tagOf = (i: number) => ex[i]?.tag
    const who = (i: number) => ({ tag: ex[i].tag, name: ex[i].name })
    if (phase === 'preflop') {
      if (scenario === 'iso') {
        const st = [...limpedSeats].find(i => i !== hero.idx && tagOf(i) === 'station')
        if (st !== undefined) exploitPre = { kind: 'isoStation', ...who(st) }
      } else if (scenario === 'rfi') {
        const behind = villains.filter(x => pre(x.idx) > pre(hero.idx) && ex[x.idx])
        const maniac = behind.find(x => tagOf(x.idx) === 'maniac')
        if (maniac) exploitPre = { kind: 'tightVsManiac', ...who(maniac.idx) }
        else if (['CO', 'BTN', 'SB', 'BTN/SB'].includes(hero.position) && behind.length > 0 && behind.every(x => tagOf(x.idx) === 'nit'))
          exploitPre = { kind: 'stealNit', ...who(behind[0].idx) }
      } else if (scenario === 'vsopen' && lastRaiserSeat >= 0 && tagOf(lastRaiserSeat) === 'nit' && post(hero.idx) > post(lastRaiserSeat)) {
        exploitPre = { kind: 'threeBetNit', ...who(lastRaiserSeat) }
      } else if (scenario === 'vs3bet' && lastRaiserSeat >= 0 && tagOf(lastRaiserSeat) === 'nit' && threeBettorIP) {
        exploitPre = { kind: 'foldVsNit3bet', ...who(lastRaiserSeat) }
      }
    } else {
      // The opponent betting / holding the initiative, else a lone one; multiway: a table of
      // one kind, else any calling station (value bigger vs him).
      const same = villains.length > 0 && villains.every(v => tagOf(v.idx) === tagOf(villains[0].idx))
      const target = (focus && ex[focus.idx] ? focus : undefined) ?? (same && ex[villains[0].idx] ? villains[0] : undefined)
        ?? villains.find(v => tagOf(v.idx) === 'station')
      if (target) exploitPost = who(target.idx)
    }
  }
  // PRO EXPLOIT: preflop accumulation spots, and the streets the hero has barrelled.
  let proPreIn: ProPreIn | undefined
  let heroBarrels: Phase[] = []
  if (s.exploit) {
    if (phase === 'preflop') {
      const ex = s.exploit
      proPreIn = {
        scenario, position: hero.position, effBB,
        heroIP: lastRaiserSeat >= 0 ? post(hero.idx) > post(lastRaiserSeat) : true,
        raiserPos: lastRaiserSeat >= 0 ? seat(lastRaiserSeat)?.position : undefined,
        raiserTag: lastRaiserSeat >= 0 ? ex[lastRaiserSeat]?.tag : undefined,
        blindTags: villains.filter(v => ['SB', 'BB', 'BTN/SB'].includes(v.position) && pre(v.idx) > pre(hero.idx)).map(v => ex[v.idx]?.tag),
        limpers,
      }
    }
    heroBarrels = (['flop', 'turn'] as Phase[]).filter(st => {
      const agg = actions.filter(a => a.phase === st && a.seatIdx >= 0 && (a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN'))
      return agg.length > 0 && agg[agg.length - 1].seatIdx === hero.idx
    })
  }
  const aggOrder = [...new Set(postAggro.map(a => a.seatIdx).reverse())]
  const oppOrder = [...aggOrder.filter(i => villains.some(x => x.idx === i)), ...villains.map(x => x.idx).filter(i => !aggOrder.includes(i))]

  return {
    heroIdx: hero.idx, position: hero.position, phase, board: s.board, bb,
    pot, toCall, heroStack: hero.stack, effStack, effBB,
    scenario, preflopRaises, lastRaiserSeat, heroRaisedPre, numCallers,
    activePlayers, opponents, multiway, playersBehind, closingAction: playersBehind === 0,
    inPosition, notClosing, vsOpenerPos, reRaiseRatio, threeBettorIP, heroIPvsRaiser,
    raiseToBB: bb > 0 ? currentBet / bb : 2.5, potOdds,
    heroBet: hero.bet, currentBet, minRaise, callersAfterRaise, limpers,
    numAllIn, raiserBehindJam, jam, icmTighten: s.icmTighten,
    aggression, barrels, aggressors, villainTier, cappedRange, callPressure, donkLead, facingRaise, delayedBet, checkedThrough,
    villainLoose, likelyRecreational: recSeats.length > 0, recSeats, villainHasInitiative, villainLevel: focus?.level, raiserLevel: raiser?.level, raiserPos: raiser?.position,
    villainRanges, oppOrder, iters: COACH_ITERS,
    ...(exploitPre ? { exploitPre } : {}), ...(exploitPost ? { exploitPost } : {}),
    ...(s.exploit ? { proMode: true, heroBarrels, ...(proPreIn ? { proPreIn } : {}) } : {}),
  }
}

// A player's PREFLOP range, replayed action by action through the bots' own policy (the
// same applyAction as Range Vision), raises counted like the bots count them. Returned as
// a per-combo weight 0..1 (max = 1) so the equity model can weight each sampled hand.
function preflopRangeOf(v: SpotSeat, actions: HistoryAction[], bb: number, live: boolean): Record<string, number> {
  let r: RangeWeights = initRange()
  let maxTo = bb, raises = 0, pot = 0, limpers = 0
  const last: Record<number, number> = {}
  for (const a of actions) {
    if (a.phase !== 'preflop' || a.seatIdx < 0) continue
    if (a.actionType === 'SB' || a.actionType === 'BB') { last[a.seatIdx] = a.amount; pot = a.potAfter; continue }
    if (a.seatIdx === v.idx && a.actionType !== 'FOLD') {
      const toCall = Math.max(0, maxTo - (last[a.seatIdx] ?? 0))
      const cat: ActCat = a.actionType === 'CHECK' ? 'check' : a.amount > maxTo + 1e-6 ? 'aggr' : 'call'
      r = applyAction(r, cat, {
        preflop: true, board: [], toCall, potOdds: toCall > 0 ? toCall / (pot + toCall) : 0,
        posBonus: POS_BONUS[v.position] ?? 0.75, tier: Math.max(1, Math.min(3, v.level)), human: v.human, mood: 0,
        priorRaises: raises, priceBB: bb > 0 ? toCall / bb : 0, live, limpers,
      })
    }
    if (a.amount > maxTo + 1e-6) { raises++; maxTo = a.amount }
    else if (raises === 0 && a.actionType === 'CALL') limpers++
    if (a.actionType !== 'FOLD' && a.actionType !== 'CHECK') last[a.seatIdx] = a.amount
    pot = a.potAfter
  }
  const per: Record<string, number> = {}
  let max = 0
  for (const k in r) { const w = (r[k] ?? 0) / handCombos(k); per[k] = w; if (w > max) max = w }
  const out: Record<string, number> = {}
  for (const k in per) if (per[k] > 0 && max > 0) out[k] = Math.round((per[k] / max) * 1000) / 1000
  return out
}

// Who jammed, and in what spot — so the call-off is judged against the range THAT
// player jams there (the bots' own preflop policy), not a generic "top x%".
// Raise counting mirrors the bots exactly: a raise = the bet level went UP.
function jammerRead(actions: HistoryAction[], j: SpotSeat, bb: number): NonNullable<JamContext['jammer']> {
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
  const base = buildRangeMap(c.scenario as Scenario, c.position, c.playersBehind, {
    effBB: c.effBB, raiseToBB: c.raiseToBB, multiway: c.multiway, numCallers: c.numCallers,
    vsOpenerPos: c.vsOpenerPos, reRaiseRatio: c.reRaiseRatio, threeBettorIP: c.threeBettorIP,
    heroIP: c.heroIPvsRaiser, raiserLevel: c.raiserLevel, icmTighten: c.icmTighten, closingAction: c.closingAction, potOdds: c.potOdds,
  })
  const ex = c.exploitPre ? exploitPreflop(base, c.exploitPre.kind) : base
  return c.proPreIn ? getExploitPreflopRange(ex, c.proPreIn).map : ex
}
/** PRO EXPLOIT preflop adaptation of this spot (grid subtitle, whys, iso / shove sizing). */
export function coachPreflopPro(c: SpotContext): ProPreOut | null {
  if (!c.proPreIn || c.numAllIn >= 1) return null
  const base = buildRangeMap(c.scenario as Scenario, c.position, c.playersBehind, {
    effBB: c.effBB, raiseToBB: c.raiseToBB, multiway: c.multiway, numCallers: c.numCallers,
    vsOpenerPos: c.vsOpenerPos, reRaiseRatio: c.reRaiseRatio, threeBettorIP: c.threeBettorIP,
    heroIP: c.heroIPvsRaiser, raiserLevel: c.raiserLevel, icmTighten: c.icmTighten, closingAction: c.closingAction, potOdds: c.potOdds,
  })
  return getExploitPreflopRange(c.exploitPre ? exploitPreflop(base, c.exploitPre.kind) : base, c.proPreIn)
}

// EXPLOIT preflop deviations (on top of the GTO chart):
//  · iso vs a STATION limper: merged value range (ATo+, KJo+, QJs, 77+), sized bigger;
//  · steal vs NIT blinds (CO/BTN/SB) and 3-bet light IP vs a NIT opener: A2s-A9s, K9s+,
//    QTs+, suited connectors; vs a NIT's 3-bet OOP: fold AJo, KQo, TT (it's QQ+/AK);
//  · a MANIAC behind: tighten the open (no weak offsuit / gapper opens he 3-bets off).
const ISO_MERGED = ['ATo', 'AJo', 'AQo', 'AKo', 'KJo', 'KQo', 'QJs', '77', '88', '99', 'TT', 'JJ', 'QQ', 'KK', 'AA']
const LIGHT_VS_NIT = ['A2s', 'A3s', 'A4s', 'A5s', 'A6s', 'A7s', 'A8s', 'A9s', 'K9s', 'KTs', 'KJs', 'KQs', 'QTs', 'QJs', 'JTs', 'T9s', '98s', '87s', '76s', '65s', '54s']
function keyChen(k: string): number {
  const suited = k.endsWith('s')
  return preflopStrength({ rank: k[0], suit: '♠' } as Card, { rank: k[1], suit: suited ? '♠' : '♥' } as Card)
}
export function exploitPreflop(m: Map<string, RangeAction>, kind: ExploitPreKind): Map<string, RangeAction> {
  const out = new Map(m)
  const loosen = (keys: string[], a: RangeAction) => keys.forEach(k => { const cur = out.get(k) ?? 'fold'; if (cur === 'fold' || cur === 'call') out.set(k, a) })
  if (kind === 'isoStation') loosen(ISO_MERGED, 'raise')
  else if (kind === 'stealNit') loosen(LIGHT_VS_NIT, 'raise')
  else if (kind === 'threeBetNit') loosen(LIGHT_VS_NIT, '3bet')
  else if (kind === 'foldVsNit3bet') ['AJo', 'KQo', 'TT'].forEach(k => out.set(k, 'fold'))
  else if (kind === 'tightVsManiac') {
    for (const [k, a] of out) {
      const pair = k.length === 2
      if (a === 'raise' && (pair ? 'AKQJT98765'.indexOf(k[0]) < 0 : keyChen(k) < 7)) out.set(k, 'fold')
    }
  }
  return out
}

export function coachPostflopAdvice(c: SpotContext, hole: Card[]): Advice {
  const adv = baselinePostflopAdvice(c, hole)
  if (!c.proMode) return adv
  return applyProExploit({
    phase: c.phase, board: c.board, pot: c.pot, toCall: c.toCall, effStack: c.effStack, inPosition: c.inPosition,
    opponents: c.opponents, facingRaise: c.facingRaise, heroPFR: c.heroRaisedPre && c.lastRaiserSeat === c.heroIdx,
    heroBarrels: c.heroBarrels ?? [], tag: c.exploitPost?.tag,
  }, adv, hole)
}
function baselinePostflopAdvice(c: SpotContext, hole: Card[]): Advice {
  return getPostflopAdvice({
    hole, board: c.board, pot: c.pot, toCall: c.toCall, heroStack: c.heroStack, effStack: c.effStack,
    opponents: c.opponents, inPosition: c.inPosition, aggression: c.aggression, barrels: c.barrels, bb: c.bb,
    villainTier: c.villainTier, villainLoose: c.villainLoose, aggressors: c.aggressors, cappedRange: c.cappedRange,
    callPressure: c.callPressure, donkLead: c.donkLead, facingRaise: c.facingRaise, delayedBet: c.delayedBet, checkedThrough: c.checkedThrough, notClosing: c.notClosing,
    villainHasInitiative: c.villainHasInitiative, villainLevel: c.villainLevel, pre: preRangesOf(c),
    likelyRecreational: c.likelyRecreational,
    exploit: c.exploitPost, heroPFR: c.heroRaisedPre && c.lastRaiserSeat === c.heroIdx,
    iters: c.iters,
  })
}

// Each equity-model opponent slot gets THAT opponent's own preflop range (aggressors first),
// instead of one pot-type template applied to everybody.
export function preRangesOf(c: SpotContext): PreRanges | undefined {
  const w = c.oppOrder.slice(0, c.opponents).map(i => c.villainRanges[i] ?? null)
  if (!w.length || w.every(x => !x)) return undefined
  const sig = w.map(r => r ? Object.keys(r).length + ':' + Object.values(r).reduce((a, b) => a + b, 0).toFixed(2) : '-').join(',')
  return { sig, w }
}

/** Preflop equity the coach SHOWS: vs the estimated range of the player who raised (or
 *  jammed) into us — not vs random hands. Unopened pots stay vs random opponents. */
export function coachPreflopEquity(c: SpotContext, hole: Card[]): { eq: number; vsSeat: number | null } {
  const facing = c.toCall > 0 && c.lastRaiserSeat >= 0 && c.lastRaiserSeat !== c.heroIdx ? c.villainRanges[c.lastRaiserSeat] : undefined
  if (!facing) return { eq: monteCarloEquity(hole, [], c.opponents, 1000), vsSeat: null }
  return { eq: equityVsCombos(hole, rangeToCombos(facing), 900), vsSeat: c.lastRaiserSeat }
}

// ── Exact recommended size ──────────────────────────────────────────────────────
export type CoachMove = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
export interface CoachSize { move: CoachMove; to: number }   // `to` = total bet-to (call: the bet to match)
const roundTo = (x: number, bb: number) => Math.max(bb, Math.round(x / bb) * bb)
function sized(c: SpotContext, move: 'bet' | 'raise', to: number): CoachSize {
  const allInTo = c.heroBet + c.heroStack
  // Preflop sizes live in half-BB steps (a 2.5 BB open stays 2.5 BB, not 3); postflop, whole BB.
  const unit = c.phase === 'preflop' ? c.bb / 2 : c.bb
  const t = Math.min(allInTo, Math.max(move === 'raise' ? c.currentBet + c.minRaise : c.bb, roundTo(to, unit)))
  return t >= allInTo ? { move: 'allin', to: allInTo } : { move, to: t }
}
/** Preflop: open 2.5 BB (+1 per limper; iso 3.5 BB), 3-bet 3× (+1× per caller = SQUEEZE),
 *  4-bet 2.3×; ALL-IN when short, vs a jam, for a 5-bet / re-shove, or when the raise
 *  would put in more than half the effective stack (no point keeping a sliver behind). */
export function coachPreflopSize(c: SpotContext, chart: RangeAction): CoachSize {
  const allInTo = c.heroBet + c.heroStack
  if (chart === 'fold') return c.toCall > 0 ? { move: 'fold', to: 0 } : { move: 'check', to: 0 }
  if (chart === 'call') return c.toCall > 0 ? { move: 'call', to: c.currentBet } : { move: 'check', to: 0 }
  const reshove = chart === 'raise' && (c.scenario === 'vsopen' || c.scenario === 'squeeze')
  const pro = coachPreflopPro(c)
  if (c.effBB <= 13 || c.numAllIn >= 1 || isFiveBetJam(c, chart) || reshove || (pro?.shove && chart === '3bet')) return { move: 'allin', to: allInTo }
  const to = chart === '3bet' ? c.currentBet * (3 + c.callersAfterRaise)
    : chart === '4bet' ? c.currentBet * 2.3
    : c.scenario === 'iso' && pro?.iso ? proIsoBB(c.limpers) * c.bb
    : (c.scenario === 'iso' ? (c.exploitPre?.kind === 'isoStation' ? 4.5 : 3.5) : 2.5) * c.bb + c.limpers * c.bb
  if (to > c.effStack * 0.5) return { move: 'allin', to: allInTo }
  return sized(c, c.currentBet > c.bb || c.toCall > 0 ? 'raise' : 'bet', to)
}
/** Postflop: the advice's pot fraction turned into a real amount. */
export function coachPostflopSize(c: SpotContext, adv: Advice): CoachSize {
  if (adv.action === 'FOLD') return c.toCall > 0 ? { move: 'fold', to: 0 } : { move: 'check', to: 0 }
  if (adv.action === 'CHECK') return { move: 'check', to: 0 }
  if (adv.action === 'CALL') return { move: 'call', to: c.currentBet }
  if (adv.jam) return { move: 'allin', to: c.heroBet + c.heroStack }
  if (adv.action === 'BET') return sized(c, 'bet', c.pot * (adv.betFrac || 0.6))
  return sized(c, 'raise', c.currentBet + (c.pot + c.toCall) * (adv.betFrac || 0.66))
}

/** vs-4bet: the "4bet" cell is a 5-bet ALL-IN, not a raise to 2.3×. */
export function isFiveBetJam(c: Pick<SpotContext, 'scenario'>, chart: RangeAction): boolean {
  return c.scenario === 'vs4bet' && chart === '4bet'
}
