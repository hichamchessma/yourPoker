// Decision functions for the simulation engine. The BOT decider ports the in-game
// decideBotAction; the COACH decider builds the SAME spot context as the live table and
// the replay (lib/spotContext) and calls the shared coach entry points — so the sim
// measures the actual coach, not an approximation.
import { preflopProbs, policyFor, madeStrength, preflopStrength, hasStrongDraw, POS_BONUS } from './rangeEstimator'
import { handKeyFromCards } from './preflopRanges'
import { buildSpotContext, coachPreflopMap, coachPostflopAdvice, coachPreflopSize, coachPostflopSize, type SpotSnapshot } from './spotContext'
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
  // A STYLE (benchmark pools) reshapes the tier play: station = loose-passive amateur,
  // nit = tight fit-or-fold, maniac = loose and hyper-aggressive, reg = the pro baseline.
  const style = seat.style
  const tier = style ? (style === 'station' ? 1 : style === 'maniac' ? 3 : 2) : Math.max(1, Math.min(3, seat.tier))
  const posBonus = POS_BONUS[seat.position] ?? 0.75
  const toCall = hs.currentBet - seat.bet
  const pot = totalPot(hs)
  const potOdds = pot > 0 ? toCall / (pot + toCall) : 0
  const board = hs.board
  const onBoard = board.length >= 3
  const strength = onBoard ? madeStrength([c1, c2], board) : (preflopStrength(c1, c2) * posBonus) / 10
  const draw = onBoard ? hasStrongDraw([c1, c2], board) : false
  const rand = Math.random()
  const p = { ...policyFor(tier, false) }
  if (style === 'nit') { p.callEdge += 0.08; p.bluff = 0; p.semiBluff *= 0.5 }
  else if (style === 'maniac') { p.bluff = Math.min(0.4, p.bluff * 3); p.semiBluff = 0.9; p.raiseValue -= 0.08; p.callEdge -= 0.04 }
  else if (style === 'station') { p.callEdge -= 0.1; p.bluff = 0.02 }
  const bb = hs.bb
  const allInTo = seat.bet + seat.stack
  const minTo = hs.currentBet + hs.minRaise
  const roundBB = (x: number) => Math.max(bb, Math.round(x / bb) * bb)
  const betTo = (frac: number) => Math.min(allInTo, roundBB(pot * frac))
  const raiseTo = (frac: number) => Math.min(allInTo, Math.max(minTo, hs.currentBet + roundBB((pot + toCall) * frac)))
  if (!onBoard) {
    const psv = preflopStrength(c1, c2) + (style === 'nit' ? -2 : style === 'maniac' ? 2 : 0)
    const effCall = Math.min(toCall, seat.stack)
    const oppDeep = Math.max(0, ...hs.seats.filter(s => s !== seat && s.inHand && !s.folded).map(s => s.stack + s.bet))
    const pp = preflopProbs(psv, posBonus, preflopRaises(hs), tier, toCall, bb > 0 ? toCall / bb : 0, {
      key: handKeyFromCards(c1, c2),
      openShift: style === 'nit' ? -1 : style === 'maniac' ? 1 : 0,
      potOdds: effCall > 0 ? effCall / (pot + effCall) : 0,
      effBB: bb > 0 ? Math.min(seat.stack + seat.bet, oppDeep) / bb : 0,
    })
    if (style === 'maniac') { const shift = pp.call * 0.5; pp.call -= shift; pp.aggr += shift }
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
/** What the PRO coach "knows" about a bot: by default its true style (a converged profiler);
 *  a diagnostic passes the live profiler's read instead (starts from zero). */
export type ReadsOf = (s: SimSeat) => { tag: 'station' | 'nit' | 'reg' | 'maniac'; vpip: number; pfr: number } | undefined
function simSnapshot(seat: SimSeat, hs: HandState, mode: 'gto' | 'pro' = 'gto', readsOf?: ReadsOf): SpotSnapshot {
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
      idx: i, position: s.position, isHero: s.id === seat.id, level: Math.max(1, Math.min(3, s.tier || 2)), human: false, levelKnown: true,
      dealt: s.inHand, folded: s.folded, allIn: s.allIn, stack: s.stack, bet: s.bet,
    })),
    dealerIdx: hs.buttonIdx, phase: hs.street, board: hs.board, pot: totalPot(hs), currentBet: hs.currentBet, bb: hs.bb,
    actions: [...blinds, ...acts], icmTighten: 1,
    // PRO EXPLOIT: the profiler's read of each bot (assumed converged on its true style).
    exploit: mode === 'pro' ? Object.fromEntries(hs.seats.map((s, i) => [i, s]).filter(([, s]) => (s as SimSeat).id !== seat.id)
      .map(([i, s]) => { const x = s as SimSeat; const r = readsOf ? readsOf(x) : undefined
        return [i, r ? { ...r, name: 'S' + x.id } : { tag: x.style ?? (x.tier <= 1 ? 'station' : 'reg'), name: 'S' + x.id, vpip: 0.25, pfr: 0.18 }] })) : undefined,
  }
}

export function coachDecision(seat: SimSeat, hs: HandState, mode: 'gto' | 'pro' = 'gto', iters = 400, readsOf?: ReadsOf): SimDecision {
  const c1 = seat.hole![0], c2 = seat.hole![1]
  const toCall = hs.currentBet - seat.bet
  const ctx0 = buildSpotContext(simSnapshot(seat, hs, mode, readsOf))
  if (!ctx0) return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
  // Lighter Monte-Carlo: thousands of simulated tournaments; the stats stay stable.
  const ctx = { ...ctx0, iters }
  // Same decision AND same exact size as the live coach (lib/spotContext).
  const size = hs.board.length < 3
    ? coachPreflopSize(ctx, coachPreflopMap(ctx).get(handKeyFromCards(c1, c2)) ?? 'fold')
    : coachPostflopSize(ctx, coachPostflopAdvice(ctx, [c1, c2]))
  if (size.move === 'fold') return toCall <= 0 ? { action: 'check' } : { action: 'fold' }
  if (size.move === 'check') return { action: 'check' }
  if (size.move === 'call') return { action: 'call' }
  if (size.move === 'allin') return { action: 'allin' }
  return { action: toCall <= 0 ? 'bet' : 'raise', to: size.to }
}

/** `mode`: the coach plays GTO, or the 🔥 PRO EXPLOIT strategy; `iters`: its Monte-Carlo budget. */
export function makeSimDecider(seats: SimSeat[], mode: 'gto' | 'pro' = 'gto', iters = 400, readsOf?: ReadsOf): Decider {
  return (id, hs) => {
    const seat = seats.find(s => s.id === id)!
    if (!seat.hole) return { action: 'fold' }
    return seat.kind === 'coach' ? coachDecision(seat, hs, mode, iters, readsOf) : botDecision(seat, hs)
  }
}
