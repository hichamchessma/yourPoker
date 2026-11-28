// Decision functions for the simulation engine. The BOT decider ports the in-game
// decideBotAction; the COACH decider builds the SAME spot context as the live table and
// the replay (lib/spotContext) and calls the shared coach entry points — so the sim
// measures the actual coach, not an approximation.
import { preflopProbs, policyFor, madeStrength, preflopStrength, hasStrongDraw, POS_BONUS } from './rangeEstimator'
import { handKeyFromCards } from './preflopRanges'
import { buildSpotContext, coachPreflopMap, coachPostflopAdvice, isFiveBetJam, type SpotSnapshot } from './spotContext'
import type { HistoryAction } from './handTypes'
import type { SimSeat, HandState, SimDecision, Decider } from './simEngine'


const totalPot = (hs: HandState) => hs.pot + hs.seats.reduce((a, s) => a + s.bet, 0)

// Count REAL pre-flop raises so far (open + 3-bet + 4-bet + all-in raises) by walking
// the bet level; an all-in CALL doesn't raise the level so it isn't counted.
function preflopRaises(hs: HandState): number {
  let mx = hs.bb, r = 0
  for (const a of hs.actions) { if (a.street !== 'preflop') continue; if ((a.type === 'BET' || a.type === 'RAISE' || a.type === 'ALL-IN') && a.amount > mx) { r++; mx = a.amount } }
  return r
}
// ── BOT ──────────────────────────────────────────────────────────────────────
function botDecision(seat: SimSeat, hs: HandState): SimDecision {
  const c1 = seat.hole![0], c2 = seat.hole![1]
  const tier = Math.max(1, Math.min(3, seat.tier))
  const posBonus = POS_BONUS[seat.position] ?? 0.75
  const toCall = hs.currentBet - seat.bet
  const pot = totalPot(hs)
  const potOdds = pot > 0 ? toCall / (pot + toCall) : 0
  const board = hs.board
  const onBoard = board.length >= 3
  const strength = onBoard ? madeStrength([c1, c2], board) : (preflopStrength(c1, c2) * posBonus) / 10
  const draw = onBoard ? hasStrongDraw([c1, c2], board) : false
  const rand = Math.random()
  const p = policyFor(tier, false)
  const bb = hs.bb
  const allInTo = seat.bet + seat.stack
  const minTo = hs.currentBet + hs.minRaise
  const roundBB = (x: number) => Math.max(bb, Math.round(x / bb) * bb)
  const betTo = (frac: number) => Math.min(allInTo, roundBB(pot * frac))
  const raiseTo = (frac: number) => Math.min(allInTo, Math.max(minTo, hs.currentBet + roundBB((pot + toCall) * frac)))
  if (!onBoard) {
    const psv = preflopStrength(c1, c2)
    const pp = preflopProbs(psv, posBonus, preflopRaises(hs), tier, toCall, bb > 0 ? toCall / bb : 0, { key: handKeyFromCards(c1, c2) })
    let acc = pp.aggr
    if (rand < acc) { const size = preflopRaises(hs) === 0 ? 0.8 : 0.9; return toCall === 0 ? { action: 'bet', to: raiseTo(size) } : { action: 'raise', to: raiseTo(size) } }
    acc += pp.call; if (rand < acc) return toCall > 0 ? { action: 'call' } : { action: 'check' }
    acc += pp.check; if (rand < acc) return { action: 'check' }
    return { action: 'fold' }
  }
  if (toCall === 0) {
    if (strength >= p.betValue) { if (rand < p.betFreqStrong) return { action: 'bet', to: betTo(strength >= 0.85 ? 0.78 : 0.62) }; return { action: 'check' } }
    if (draw && rand < p.semiBluff) return { action: 'bet', to: betTo(0.5) }
    if (rand < p.bluff) return { action: 'bet', to: betTo(0.55) }
    return { action: 'check' }
  }
  if (strength >= p.raiseValue) return { action: 'raise', to: raiseTo(strength >= 0.85 ? 0.95 : 0.65) }
  if (draw && rand < p.semiBluff * 0.7) return { action: 'raise', to: raiseTo(0.8) }
  if (strength >= potOdds + p.callEdge) return { action: 'call' }
  if (draw && strength + 0.18 >= potOdds) return { action: 'call' }
  if (rand < p.spew) return { action: 'call' }
  if (tier >= 2 && rand < p.bluff * 0.6) return { action: 'raise', to: raiseTo(0.8) }
  return { action: 'fold' }
}

// ── COACH (the real brain) ─────────────────────────────────────────────────────
// The sim's table → the SAME spot snapshot the live table and the replay build, so the
// coach decides here exactly as it does in a real game (one context, lib/spotContext).
function simSnapshot(seat: SimSeat, hs: HandState): SpotSnapshot {
  const idxOf = (id: number) => hs.seats.findIndex(s => s.id === id)
  const name = (id: number) => 'S' + id
  // Blinds aren't logged by the sim → re-create them so the raise accounting starts right.
  const blinds: HistoryAction[] = []
  hs.seats.forEach((s, i) => {
    if (!s.inHand) return
    if (s.position === 'SB' || s.position === 'BTN/SB') blinds.push({ phase: 'preflop', seatIdx: i, name: name(s.id), isHero: s.id === seat.id, actionType: 'SB', amount: hs.sb, potAfter: 0 })
    if (s.position === 'BB') blinds.push({ phase: 'preflop', seatIdx: i, name: name(s.id), isHero: s.id === seat.id, actionType: 'BB', amount: hs.bb, potAfter: 0 })
  })
  const acts: HistoryAction[] = hs.actions.map(a => ({
    phase: a.street, seatIdx: idxOf(a.id), name: name(a.id), isHero: a.id === seat.id, actionType: a.type, amount: a.amount, potAfter: 0,
  }))
  return {
    seats: hs.seats.map((s, i) => ({
      idx: i, position: s.position, isHero: s.id === seat.id, level: Math.max(1, Math.min(3, s.tier || 2)), human: false,
      dealt: s.inHand, folded: s.folded, allIn: s.allIn, stack: s.stack, bet: s.bet,
    })),
    dealerIdx: hs.buttonIdx, phase: hs.street, board: hs.board, pot: totalPot(hs), currentBet: hs.currentBet, bb: hs.bb,
    actions: [...blinds, ...acts], icmTighten: 1,
  }
}

function coachDecision(seat: SimSeat, hs: HandState): SimDecision {
  const c1 = seat.hole![0], c2 = seat.hole![1]
  const toCall = hs.currentBet - seat.bet
  const allInTo = seat.bet + seat.stack
  const minTo = hs.currentBet + hs.minRaise
  const bb = hs.bb
  const pot = totalPot(hs)
  const rb = (x: number) => Math.max(bb, Math.round(x / bb) * bb)
  const ctx0 = buildSpotContext(simSnapshot(seat, hs))
  if (!ctx0) return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
  // Lighter Monte-Carlo: thousands of simulated tournaments; the stats stay stable.
  const ctx = { ...ctx0, iters: 400 }

  if (hs.board.length < 3) {
    const chart = coachPreflopMap(ctx).get(handKeyFromCards(c1, c2)) ?? 'fold'
    if (chart === 'fold') return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
    if (chart === 'call') return toCall <= 0 ? { action: 'check' } : { action: 'call' }
    if (ctx.effBB <= 13 || ctx.numAllIn >= 1) return { action: 'allin' }
    if (chart === 'raise' && (ctx.scenario === 'vsopen' || ctx.scenario === 'squeeze')) return { action: 'allin' } // re-shove zone
    if (isFiveBetJam(ctx, chart)) return { action: 'allin' } // a 5-bet is all-in, never a 2.3× raise
    let to: number
    if (chart === '3bet') to = Math.round(hs.currentBet * 3)
    else if (chart === '4bet') to = Math.round(hs.currentBet * 2.3)
    else { const limpers = hs.seats.filter(s => s.inHand && !s.folded && s.id !== seat.id && s.bet >= bb && s.bet < hs.currentBet).length; to = Math.round((ctx.scenario === 'iso' ? 3.5 : 2.5) * bb) + limpers * bb }
    return { action: toCall <= 0 ? 'bet' : 'raise', to: Math.min(allInTo, Math.max(minTo, rb(to))) }
  }

  const adv = coachPostflopAdvice(ctx, [c1, c2])
  if (adv.action === 'FOLD') return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
  if (adv.action === 'CHECK') return { action: 'check' }
  if (adv.action === 'CALL') return { action: 'call' }
  if (adv.jam) return { action: 'allin' }
  if (adv.action === 'BET') return { action: 'bet', to: Math.min(allInTo, Math.max(bb, rb(pot * (adv.betFrac || 0.6)))) }
  if (adv.action === 'RAISE') return { action: 'raise', to: Math.min(allInTo, Math.max(minTo, rb(hs.currentBet + (pot + toCall) * (adv.betFrac || 0.66)))) }
  return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
}

export function makeSimDecider(seats: SimSeat[]): Decider {
  return (id, hs) => {
    const seat = seats.find(s => s.id === id)!
    if (!seat.hole) return { action: 'fold' }
    return seat.kind === 'coach' ? coachDecision(seat, hs) : botDecision(seat, hs)
  }
}
