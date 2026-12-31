// -----------------------------------------------------------------------------
// Replay reconstruction + the coach's verdict on a hero decision. PURE logic (no
// React, no JSX): rebuild the state at any step of a recorded hand, re-derive the
// exact spot the hero faced, and judge the move with the SAME engine the live coach
// uses -- so the live advice and the "Juge mon coup" verdict can never disagree.
//
// Extracted from GamePage so the perf report, the history page and the simulation
// replay can use it without pulling in the live game engine.
// -----------------------------------------------------------------------------
import i18n from '../i18n'
// Module-level helper: this file is not a component, so there is no useTranslation.
const tc = (k: string, o?: Record<string, unknown>) => i18n.t(k, o) as string
import { handKeyFromCards, handOpenRank, openPctFor } from './preflopRanges'
import { buildEquityReasoning, pctVs, type EquityReasoning } from './postflopAdvisor'
import { snapshotFromRecord, buildSpotContext, coachPreflopMap, coachPostflopAdvice, COACH_ITERS, realPreflopRaises, isAggroAction } from './spotContext'
import { initRange, applyAction, actionSummary, POS_BONUS, type RangeWeights, type ActCat } from './rangeEstimator'
import type { Card, Phase, HandHistoryRecord, HistoryAction, LeakKind, MoveCritique, Street, StreetStat, SessionMistake, SessionEval } from './handTypes'

export function computeStepState(record: HandHistoryRecord, stepIdx: number): {
  players: Array<HandHistoryRecord['players'][number] & { stack: number }>
  board: (Card|null)[]
  pot: number
  currentPhase: Phase
  streetBets: Record<number, number>   // live bet sitting in front of each player
  lastActorIdx: number                 // who just acted at this step
} {
  // Rebuild state at a given action step
  const players = record.players.map(p => ({
    ...p,
    isFolded: false,
    stack: p.startStack,
  }))
  let pot = 0
  let board: (Card|null)[] = [null,null,null,null,null]
  let currentPhase: Phase = 'preflop'
  let lastActorIdx = -1

  const streetBets: Record<number, number> = {}
  players.forEach(p => { streetBets[p.idx] = 0 })

  for (let i = 0; i <= stepIdx && i < record.actions.length; i++) {
    const a = record.actions[i]
    if (a.seatIdx === -1) {
      // Phase event — new street: bets are collected into the pot.
      currentPhase = a.phase
      if (a.phase !== 'preflop') players.forEach(p => { streetBets[p.idx] = 0 })
      if (a.phase === 'flop') board = [record.board[0], record.board[1], record.board[2], null, null]
      else if (a.phase === 'turn') board = [record.board[0], record.board[1], record.board[2], record.board[3], null]
      else if (a.phase === 'river' || a.phase === 'showdown') board = [...record.board]
    } else {
      currentPhase = a.phase
      lastActorIdx = a.seatIdx
      const p = players.find(x => x.idx === a.seatIdx)
      if (p) {
        if (a.actionType === 'FOLD') {
          p.isFolded = true
        } else if (a.actionType === 'CHECK') {
          // no chips
        } else {
          const added = a.amount - (streetBets[p.idx] ?? 0)
          p.stack -= Math.max(0, added)
          streetBets[p.idx] = a.amount
          pot = a.potAfter
        }
      }
    }
  }

  return { players, board, pot, currentPhase, streetBets, lastActorIdx }
}

// ─── "Coach juge" — constructive critique of a hero action in the replay ──────
// Stable, language-agnostic leak buckets (for the session perf report aggregation).
export function boardForPhase(board: (Card | null)[], phase: Phase): Card[] {
  const b = board.filter(Boolean) as Card[]
  if (phase === 'flop') return b.slice(0, 3)
  if (phase === 'turn') return b.slice(0, 4)
  if (phase === 'river' || phase === 'showdown') return b
  return []
}
// Pre-flop action order for a seat (0 = first to act = UTG / left of the BB),
// derived from the button position stored on the record. Used to count how many
// live players still act behind the hero (→ RFI steal width).
export function preflopActIndex(seatIdx: number, players: HandHistoryRecord['players']): number {
  const n = players.length
  const dealerIdx = players.find(p => p.position === 'BTN' || p.position === 'BTN/SB')?.idx ?? 0
  const bbOffset = n === 2 ? 1 : 2
  const firstOffset = (bbOffset + 1) % n
  return ((((seatIdx - dealerIdx) % n + n) % n) - firstOffset + n) % n
}

// Preflop raise accounting lives with the spot context (one source for live + replay).
export { realPreflopRaises, isAggroAction }

export function critiqueHeroMove(record: HandHistoryRecord, actionIdx: number, iters?: number): MoveCritique | null {
  const act = record.actions[actionIdx]
  if (!act || act.seatIdx < 0 || !act.isHero) return null
  if (act.actionType === 'SB' || act.actionType === 'BB') return null // blinds aren't a decision
  const hero = record.players.find(p => p.isHero)
  if (!hero || !hero.holeCards[0] || !hero.holeCards[1]) return null

  // Rebuild the exact spot the hero faced with the SAME context the live coach used
  // (real postflop order, ICM frozen for the hand, players behind, loose read, MC iters).
  const snap = snapshotFromRecord(record, actionIdx)
  const spot0 = snap ? buildSpotContext(snap) : null
  if (!spot0) return null
  const spot = iters !== undefined ? { ...spot0, iters } : spot0
  // Name of the last player who put in a raise/bet before the hero (for the wording only).
  let lastAggressorName = '', maxBet = 0
  for (let i = 0; i < actionIdx; i++) {
    const a = record.actions[i]
    if (a.seatIdx === -1) { if (a.phase !== 'preflop') maxBet = 0; continue }
    if (a.amount > maxBet && (a.actionType === 'RAISE' || a.actionType === 'BET' || a.actionType === 'ALL-IN')) lastAggressorName = a.name
    if (a.amount > maxBet) maxBet = a.amount
  }
  const phase: Phase = act.phase
  const { board, pot, toCall, effStack, opponents } = spot
  const heroCat: 'fold' | 'passive' | 'aggr' =
    act.actionType === 'FOLD' ? 'fold' : (act.actionType === 'CALL' || act.actionType === 'CHECK') ? 'passive' : 'aggr'
  const pct = (x: number) => `${Math.round(x * 100)}%`
  const lines: string[] = []
  let verdict: MoveCritique['verdict'] = 'ok'
  let headline = ''
  let reasoning: EquityReasoning | null = null
  // Hoisted out of the per-branch blocks so the leak bucket can be derived once at the end.
  let recCatOut: 'fold' | 'passive' | 'aggr' = 'fold'
  let sizing: 'big' | 'small' | null = null

  if (phase === 'preflop') {
    const scenario = spot.scenario === 'postflop' ? 'rfi' : spot.scenario
    const { playersBehind, numAllIn } = spot
    const vsJam = numAllIn >= 1
    const map = coachPreflopMap(spot)
    const key = handKeyFromCards(hero.holeCards[0], hero.holeCards[1])
    const rec = map.get(key) ?? 'fold'
    const recCat: 'fold' | 'passive' | 'aggr' = rec === 'fold' ? 'fold' : rec === 'call' ? 'passive' : 'aggr'
    recCatOut = recCat
    // NOTE: no equity-vs-pot-odds reasoning block pre-flop — there the decision is a
    // RANGE call (domination / realizability), not a pot-odds one, so the "I have/don't
    // have the price" framing would contradict a correct range fold (e.g. ATo folds a
    // 3-bet despite ~45% raw equity vs the field). The reasoning block is postflop-only.
    // A 'raise' cell in a vs-open/squeeze map is a RE-SHOVE (3-bet jam) — the 14-25bb
    // jam-or-fold zone marks jam hands 'raise' (the normal path would use '3bet').
    const isReshoveCrit = rec === 'raise' && (scenario === 'vsopen' || scenario === 'squeeze')
    // MICRO-STACK forced jam: at ≤~7bb the open range widens toward ANY TWO — you're
    // committed (the blinds dwarf your stack), so a trash hand "opens" only because of
    // that widening. That's a desperation jam, NOT a strength open → narrate it honestly
    // (otherwise it reads as the absurd "72s is strong enough to open, folding is a leak").
    const heroEffBB = spot.effBB
    const microJamOpen = (scenario === 'rfi' || scenario === 'iso') && rec === 'raise'
      && heroEffBB <= 7 && handOpenRank(key) > openPctFor(hero.position, playersBehind)
    const recLabel = rec === 'fold' ? 'FOLD'
      : rec === 'call' ? (vsJam ? tc('crit.recCallJam') : tc('crit.recCall'))
      : rec === '3bet' ? (scenario === 'squeeze' ? tc('crit.recSqueeze') : tc('crit.rec3bet'))
      : rec === '4bet' ? (scenario === 'vs4bet' ? tc('crit.rec5betJam') : tc('crit.rec4bet'))
      : isReshoveCrit ? tc('crit.recReshove')
      : microJamOpen ? tc('crit.recMicroJam')
      : scenario === 'iso' ? tc('crit.recIso') : tc('crit.recOpen')
    const from = lastAggressorName ? tc('crit.ctxFrom', { name: lastAggressorName }) : ''
    const ctx = vsJam ? tc('crit.ctxJam', { pos: hero.position, n: numAllIn })
      : scenario === 'rfi' ? tc('crit.ctxRfi', { pos: hero.position })
      : scenario === 'iso' ? tc('crit.ctxIso', { pos: hero.position })
      : scenario === 'vsopen' ? tc('crit.ctxVsopen', { pos: hero.position, from })
      : scenario === 'squeeze' ? tc('crit.ctxSqueeze', { pos: hero.position })
      : scenario === 'vs4bet' ? tc('crit.ctxVs4bet', { pos: hero.position })
      : tc('crit.ctxVs3bet', { pos: hero.position, from })
    lines.push(tc('crit.pfSituation', { ctx, key }))
    lines.push(tc('crit.pfRefRange', { key, rec: recLabel }))
    // For an "open too wide" call, separate a genuine punt from a borderline open
    // that's only a hair outside the range — the latter is a mix, not a leak.
    const openMargin = scenario === 'rfi' ? handOpenRank(key) - openPctFor(hero.position, playersBehind) : 99
    if (heroCat === recCat) { verdict = 'good'; headline = tc('crit.hGood', { rec: recLabel }); lines.push(tc('crit.lGoodPre')) }
    else if (recCat === 'fold' && heroCat === 'aggr' && openMargin <= 12) { verdict = 'ok'; headline = tc('crit.hOpenBorderline'); lines.push(tc('crit.lOpenBorderline', { key, rec: rec === 'fold' ? tc('crit.foldWord') : recLabel })) }
    else if (recCat === 'fold' && heroCat !== 'fold') { verdict = 'mistake'; headline = tc('crit.hTooWide'); lines.push(tc('crit.lTooWide', { key })) }
    else if (recCat === 'aggr' && heroCat === 'passive') { verdict = 'ok'; headline = tc('crit.hTooPassive'); lines.push(tc('crit.lTooPassivePre', { key, rec: recLabel })) }
    else if (recCat === 'aggr' && heroCat === 'fold' && microJamOpen) { verdict = 'ok'; headline = tc('crit.hMicroJamFold'); lines.push(tc('crit.lMicroJamFold', { key, bb: Math.round(heroEffBB) })) }
    else if (recCat === 'aggr' && heroCat === 'fold') { verdict = 'mistake'; headline = tc('crit.hFoldTooTight'); lines.push(tc('crit.lFoldTooTight', { key, rec: recLabel })) }
    else if (recCat === 'passive' && heroCat === 'aggr') { verdict = 'ok'; headline = tc('crit.hOverAggro'); lines.push(tc('crit.lOverAggroPre', { key })) }
    else if (recCat === 'passive' && heroCat === 'fold') { verdict = 'ok'; headline = tc('crit.hFoldSlightlyTight'); lines.push(tc('crit.lFoldSlightlyTight', { key })) }
  } else {
    const adv = coachPostflopAdvice(spot, [hero.holeCards[0], hero.holeCards[1]])
    const recAggr = adv.action === 'BET' || adv.action === 'RAISE'
    const recCat: 'fold' | 'passive' | 'aggr' = adv.action === 'FOLD' ? 'fold' : recAggr ? 'aggr' : 'passive'
    recCatOut = recCat
    if (toCall > 0) reasoning = buildEquityReasoning({ hole: [hero.holeCards[0], hero.holeCards[1]], board, pot, toCall, equity: adv.equity,
      decision: adv.action === 'FOLD' ? 'fold' : adv.action === 'CALL' ? 'call' : 'aggro' })
    const phaseLbl = tc(phase === 'flop' ? 'crit.phaseFlop' : phase === 'turn' ? 'crit.phaseTurn' : phase === 'river' ? 'crit.phaseRiver' : 'crit.phasePreflop')
    lines.push(tc('crit.pSituation', { phase: phaseLbl, board: board.map(c => c.rank + c.suit).join(' '), aggr: lastAggressorName && toCall > 0 ? tc('crit.pBetSuffix', { name: lastAggressorName }) : '' }))
    // Facing a bet, the "COMMENT JE RAISONNE" block already spells out equity vs the price in
    // full → don't restate it here, just name the hand. No bet to call → keep the equity note.
    const drawsTxt = adv.draws.length ? tc('crit.pDraws', { draws: adv.draws.join(' + ') }) : ''
    lines.push(toCall > 0
      ? tc('crit.pHandOnly', { made: adv.madeHand, draws: drawsTxt })
      : tc('crit.pEquityHand', { eq: pct(adv.equity), odds: '', made: adv.madeHand, draws: drawsTxt }))
    lines.push(tc('crit.pOptimal', { action: adv.action, sizing: adv.sizingText }))
    adv.reasons.slice(1, 3).forEach(r => lines.push(r))
    if (heroCat === recCat) {
      verdict = 'good'; headline = tc('crit.hGoodPost', { action: adv.action }); lines.push(tc('crit.lGoodPost'))
      // SIZING check on a value BET: the right action category isn't enough — a giant
      // overbet/jam folds out the worse hands you beat (lost value), while a tiny bet
      // under-charges draws. Only when you opened the betting (toCall === 0).
      if (toCall === 0 && adv.action === 'BET' && pot > 0 && (act.actionType === 'BET' || act.actionType === 'ALL-IN' || act.actionType === 'RAISE')) {
        // Size the bet by what can ACTUALLY be called: a jam for more than the biggest
        // live opponent can match is only effectively `effStack` — the excess is returned,
        // never wagered. Judging the raw shove ($47k) as a 172% overbet when only $22k
        // (0.8× pot) is callable is a false "SURBET". Cap at effStack → the real % of pot.
        const betFrac = Math.min(act.amount, effStack) / pot
        const sprNow = effStack / pot
        const isValue = adv.equity >= 0.6
        const coachOverbet = (adv.betFrac ?? 0) > 1.15
        const coachSmall = (adv.betFrac ?? 1) < 0.4
        if (isValue && betFrac > 1.15 && !coachOverbet) {
          verdict = 'ok'; sizing = 'big'; headline = tc('crit.hSizeOverbet')
          lines.push(tc('crit.lSizeOverbet', { pct: Math.round(betFrac * 100), allin: act.actionType === 'ALL-IN' ? tc('crit.pAllinSuffix') : '', tail: sprNow <= 1.8 ? tc('crit.lSizeOverbetLowSpr', { spr: sprNow.toFixed(1) }) : tc('crit.lSizeOverbetHighSpr') }))
        } else if (isValue && betFrac < 0.4 && !coachSmall) {
          verdict = 'ok'; sizing = 'small'; headline = tc('crit.hSizeTooSmall')
          lines.push(tc('crit.lSizeTooSmall', { pct: Math.round(betFrac * 100) }))
        }
      }
    }
    else if (recCat === 'fold' && heroCat !== 'fold') { verdict = 'mistake'; headline = tc('crit.hContinueTooMuch'); if (toCall <= 0) lines.push(tc('crit.lContinueTooMuch', { eq: pctVs(adv.equity, adv.potOdds)[0], odds: pctVs(adv.equity, adv.potOdds)[1] })) }
    else if (recCat === 'aggr' && heroCat === 'passive') {
      // CHECKING a LOCKED monster (full house+) multiway is a valid slow-play/trap, not
      // a leak: the hand needs no protection (board paired) and betting folds out the
      // air that would otherwise bluff/jam into you. Don't condemn it.
      const monster = adv.madeCat >= 6 && !adv.playsBoard // locked full house+, NOT playing the board
      if (act.actionType === 'CHECK' && monster && opponents >= 2) {
        verdict = 'good'; headline = tc('crit.hSlowplayOK')
        lines.push(tc('crit.lSlowplayOK', { made: adv.madeHand }))
      } else {
        verdict = 'ok'; headline = tc('crit.hTooPassive'); lines.push(tc('crit.lTooPassivePost'))
      }
    }
    else if (recCat === 'aggr' && heroCat === 'fold') { verdict = 'mistake'; headline = tc('crit.hFoldTooMany'); lines.push(tc('crit.lFoldTooMany')) }
    else if (recCat === 'passive' && heroCat === 'aggr') { verdict = 'ok'; headline = tc('crit.hOverAggro'); lines.push(tc('crit.lOverAggroPost')) }
    else if (recCat === 'passive' && heroCat === 'fold') { verdict = 'mistake'; headline = tc('crit.hMissedFold'); lines.push(tc('crit.lMissedFold', { eq: pctVs(adv.equity, adv.potOdds)[0], odds: pctVs(adv.equity, adv.potOdds)[1] })) }
  }
  // Map the verdict to a stable leak bucket for the session perf report. A 'good' move
  // (incl. the slow-play exception) leaks nothing; otherwise the recommended-vs-actual
  // mismatch (or the sizing flag) tells us WHICH leak it is.
  let leak: LeakKind | null = null
  if (verdict !== 'good') {
    if (sizing) leak = sizing === 'big' ? 'sizing-big' : 'sizing-small'
    else if (recCatOut === 'fold' && heroCat !== 'fold') leak = phase === 'preflop' ? 'pf-loose' : 'overcall'
    else if (recCatOut === 'aggr' && heroCat === 'passive') leak = 'passive'
    else if (recCatOut === 'aggr' && heroCat === 'fold') leak = 'overfold'
    else if (recCatOut === 'passive' && heroCat === 'aggr') leak = 'overaggro'
    else if (recCatOut === 'passive' && heroCat === 'fold') leak = 'overfold'
  }
  return { verdict, headline, lines, reasoning, phase, leak }
}

// ─── Session performance report ──────────────────────────────────────────────
// Run the coach critique over EVERY hero decision of the session and aggregate it
// into a graded report: an alignment score, per-street accuracy, the dominant leaks
// and the worst spots to review. Pure data — the modal just renders it.
const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river']
interface SessionAcc {
  streets: Record<Street, StreetStat>; leakCounts: Map<LeakKind, number>; flagged: SessionMistake[]
  good: number; ok: number; mistake: number; decisions: number
}
function newSessionAcc(): SessionAcc {
  const st = (): StreetStat => ({ n: 0, good: 0, ok: 0, mistake: 0, acc: 0 })
  return { streets: { preflop: st(), flop: st(), turn: st(), river: st() }, leakCounts: new Map(), flagged: [], good: 0, ok: 0, mistake: 0, decisions: 0 }
}
// Judge every hero decision of ONE hand into the accumulator.
function evaluateHandInto(acc: SessionAcc, rec: HandHistoryRecord): void {
  for (let i = 0; i < rec.actions.length; i++) {
    const a = rec.actions[i]
    if (a.seatIdx < 0 || !a.isHero) continue
    // Same Monte-Carlo budget as the live coach and "Juge mon coup" (the equity is seeded
    // by the spot incl. the iteration count → identical verdicts; cached when already seen).
    const c = critiqueHeroMove(rec, i, COACH_ITERS)
    if (!c) continue
    const ph = (c.phase ?? a.phase) as Phase
    if (ph !== 'preflop' && ph !== 'flop' && ph !== 'turn' && ph !== 'river') continue
    acc.decisions++
    const s = acc.streets[ph]; s.n++
    if (c.verdict === 'good') { acc.good++; s.good++ }
    else if (c.verdict === 'ok') { acc.ok++; s.ok++ }
    else { acc.mistake++; s.mistake++ }
    if (c.leak) acc.leakCounts.set(c.leak, (acc.leakCounts.get(c.leak) ?? 0) + 1)
    if (c.verdict !== 'good') acc.flagged.push({ handId: rec.id, handNum: rec.handNum, actionIdx: i, phase: ph, headline: c.headline, leak: c.leak ?? null, verdict: c.verdict })
  }
}
function finishSession(acc: SessionAcc): SessionEval {
  const { streets, good, ok, mistake, decisions } = acc
  // Alignment with the coach: a 'good' move scores full, an 'ok' (right idea, wrong
  // sizing / a touch off) scores half, a 'mistake' scores zero.
  const score = decisions ? Math.round(((good + ok * 0.5) / decisions) * 100) : 100
  const grade: SessionEval['grade'] = score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 68 ? 'B' : score >= 55 ? 'C' : 'D'
  STREETS.forEach(k => { const s = streets[k]; s.acc = s.n ? (s.good + s.ok * 0.5) / s.n : 0 })
  const leaks = [...acc.leakCounts.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count)
  // Best / worst street need a meaningful sample (≥3 decisions) to call out.
  const rated = STREETS.filter(k => streets[k].n >= 3)
  const worstStreet = rated.length ? rated.reduce((w, k) => streets[k].acc < streets[w].acc ? k : w) : null
  const bestStreet = rated.length ? rated.reduce((b, k) => streets[k].acc > streets[b].acc ? k : b) : null
  // Mistakes first, then sizing/borderline 'ok's. Show ALL flagged spots (the modal
  // scrolls) so nothing is hidden — a capped list silently dropped real mistakes.
  const topMistakes = acc.flagged.sort((a, b) => (a.verdict === b.verdict ? 0 : a.verdict === 'mistake' ? -1 : 1))
  return { score, grade, decisions, good, ok, mistake, streets, leaks, worstStreet, bestStreet: worstStreet === bestStreet ? null : bestStreet, topMistakes }
}
export function evaluateSession(records: HandHistoryRecord[]): SessionEval {
  const acc = newSessionAcc()
  for (const rec of records) evaluateHandInto(acc, rec)
  return finishSession(acc)
}
// Same report, but yields to the browser between hands: at the full coach budget each
// postflop decision costs ~0.25 s, so a long session must not freeze the page.
export async function evaluateSessionAsync(records: HandHistoryRecord[]): Promise<SessionEval> {
  const acc = newSessionAcc()
  for (const rec of records) {
    evaluateHandInto(acc, rec)
    await new Promise<void>(r => setTimeout(r, 0))
  }
  return finishSession(acc)
}

// Replay the hand up to `stepIdx` through the range estimator → each player's
// estimated range at that moment (for the history hover, same engine as in-game).
export function reconstructRanges(record: HandHistoryRecord, stepIdx: number): Record<number, RangeWeights> {
  const ranges: Record<number, RangeWeights> = {}
  record.players.forEach(p => { ranges[p.idx] = initRange() })
  let currentBet = 0, pot = 0, preRaises = 0, limpers = 0
  const bet: Record<number, number> = {}
  record.players.forEach(p => { bet[p.idx] = 0 })
  for (let i = 0; i <= stepIdx && i < record.actions.length; i++) {
    const a = record.actions[i]
    if (a.seatIdx === -1) {
      if (a.phase !== 'preflop') { record.players.forEach(p => (bet[p.idx] = 0)); currentBet = 0; preRaises = 0 }
      pot = a.potAfter
      continue
    }
    const p = record.players.find(x => x.idx === a.seatIdx)
    if (!p) continue
    if (a.actionType !== 'SB' && a.actionType !== 'BB') {
      const preflop = a.phase === 'preflop'
      const board = boardForPhase(record.board, a.phase)
      const toCall = Math.max(0, currentBet - (bet[a.seatIdx] ?? 0))
      const cat: ActCat = a.actionType === 'FOLD' ? 'fold' : a.actionType === 'CHECK' ? 'check' : a.actionType === 'CALL' ? 'call' : 'aggr'
      ranges[a.seatIdx] = applyAction(ranges[a.seatIdx] ?? initRange(board), cat, {
        preflop, board, toCall, potOdds: toCall > 0 ? toCall / (pot + toCall) : 0,
        posBonus: POS_BONUS[p.position] ?? 0.75,
        tier: record.hiddenProfiles ? 2 : Math.max(1, Math.min(3, p.level)),
        human: p.seatType === 'human', mood: 0,
        priorRaises: preRaises,
        live: record.tableStyle === 'live',
        limpers: preflop && preRaises === 0 ? limpers : 0,
        // size of a BET or RAISE as a fraction of the pot → a big size polarizes the
        // read, a small one merges it.
        betFrac: !preflop && cat === 'aggr' && pot > 0 ? a.amount / pot : undefined,
        // Same price signal as the live table (see trackRange) so the replay's ranges match.
        priceBB: preflop && record.bb > 0 ? toCall / record.bb : 0,
      })
    }
    const raisedBet = a.actionType !== 'FOLD' && a.actionType !== 'CHECK' && a.amount > currentBet + 1e-6
    if (a.actionType === 'FOLD') { /* stays */ }
    else if (a.actionType !== 'CHECK') { bet[a.seatIdx] = a.amount; if (a.amount > currentBet) currentBet = a.amount; pot = a.potAfter }
    if (raisedBet && (a.actionType === 'RAISE' || a.actionType === 'BET' || a.actionType === 'ALL-IN')) preRaises++
    else if (a.phase === 'preflop' && a.actionType === 'CALL' && preRaises === 0) limpers++
  }
  return ranges
}

// Short "move + effect" summary of a player's latest action up to a step.
export function playerLastMeta(record: HandHistoryRecord, idx: number, stepIdx: number): { move: string; effect: string } {
  let last: HistoryAction | null = null, numCallers = 0, raises = 0
  for (let i = 0; i <= stepIdx && i < record.actions.length; i++) {
    const a = record.actions[i]
    if (a.seatIdx === -1) { if (a.phase !== 'preflop') { numCallers = 0; raises = 0 } continue }
    if (a.actionType === 'CALL') numCallers++
    if (a.actionType === 'RAISE' || a.actionType === 'BET' || a.actionType === 'ALL-IN') raises++
    if (a.seatIdx === idx && a.actionType !== 'SB' && a.actionType !== 'BB') last = a
  }
  if (!last) return { move: '—', effect: i18n.t('xtra.notSpokenYet') as string }
  const cat: ActCat = last.actionType === 'FOLD' ? 'fold' : last.actionType === 'CHECK' ? 'check' : last.actionType === 'CALL' ? 'call' : 'aggr'
  return actionSummary(cat, { preflop: last.phase === 'preflop', numCallers, was3betPlus: cat === 'aggr' && raises >= 2 })
}
