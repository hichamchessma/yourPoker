// ─── Real-time opponent profiler (EXPLOIT mode) ─────────────────────────────
// Per-seat session stats — VPIP, PFR, limp, fold-to-c-bet, WTSD — counted from the
// recorded hands and blended with a PRIOR matching the bot's archetype (so a seat reads
// sensibly from hand 1 and converges to what it really does). Each seat is then filed in
// one of 4 exploitable archetypes. Pure: no React / i18n (bench-testable).
import type { HistoryAction } from './handTypes'

export type Archetype = 'station' | 'nit' | 'reg' | 'maniac'

export interface ProfileCounts {
  hands: number; vpip: number; pfr: number; limp: number
  cbetFaced: number; cbetFolded: number; sawFlop: number; wtsd: number
}
export interface PlayerProfile {
  tag: Archetype
  /** Blended rates 0..1 (prior + session). */
  vpip: number; pfr: number; limp: number; foldToCbet: number; wtsd: number
  /** Hands actually observed this session. */
  hands: number
}

/** What EXPLOIT mode knows about a seat (frozen per hand on the record for the replay). */
export interface ExploitRead { tag: Archetype; name: string; vpip: number; pfr: number }

export const emptyCounts = (): ProfileCounts => ({ hands: 0, vpip: 0, pfr: 0, limp: 0, cbetFaced: 0, cbetFolded: 0, sawFlop: 0, wtsd: 0 })

// Priors by bot level (1 Amateur = loose-passive, 2 Pro = TAG reg, 3 Expert = aggressive reg),
// worth PRIOR_HANDS observed hands. Hidden-profile tables pass the neutral level 2.
const PRIOR: Record<number, { vpip: number; pfr: number; limp: number; foldToCbet: number; wtsd: number }> = {
  1: { vpip: 0.45, pfr: 0.07, limp: 0.30, foldToCbet: 0.35, wtsd: 0.38 },
  2: { vpip: 0.22, pfr: 0.17, limp: 0.03, foldToCbet: 0.45, wtsd: 0.27 },
  3: { vpip: 0.27, pfr: 0.22, limp: 0.02, foldToCbet: 0.40, wtsd: 0.28 },
}
const PRIOR_HANDS = 12

/** Add one finished hand to the per-seat counts (opponents only; the hero is skipped). */
export function accumulateHand(counts: Record<string, ProfileCounts>, keyOf: (seatIdx: number) => string | null,
  players: { idx: number; isHero: boolean; dealt: boolean; foldedAtEnd: boolean }[], actions: HistoryAction[], bb: number): void {
  // Preflop: voluntary money, raises (the bet level went UP), limps (a call before any raise).
  let top = bb, raised = false, pfrSeat = -1
  const vpip = new Set<number>(), pfr = new Set<number>(), limp = new Set<number>(), foldedPre = new Set<number>()
  for (const a of actions) {
    if (a.phase !== 'preflop' || a.seatIdx < 0 || a.actionType === 'SB' || a.actionType === 'BB') continue
    if (a.actionType === 'FOLD') { foldedPre.add(a.seatIdx); continue }
    if (a.actionType === 'CHECK') continue
    vpip.add(a.seatIdx)
    if (a.amount > top + 1e-6 && a.actionType !== 'CALL') { top = a.amount; raised = true; pfr.add(a.seatIdx); pfrSeat = a.seatIdx }
    else if (a.actionType === 'CALL' && !raised) limp.add(a.seatIdx)
  }
  // Flop: the preflop raiser's first flop bet is the c-bet; who faced it and folded.
  const sawFlop = actions.some(a => a.seatIdx === -1 && a.phase === 'flop')
  const faced = new Set<number>(), foldedCbet = new Set<number>()
  if (sawFlop && pfrSeat >= 0) {
    let cbetMade = false
    for (const a of actions) {
      if (a.phase !== 'flop' || a.seatIdx < 0) continue
      if (!cbetMade) { if (a.seatIdx === pfrSeat && a.actionType === 'BET') cbetMade = true; else if (a.actionType === 'BET') break; continue }
      if (a.seatIdx === pfrSeat || faced.has(a.seatIdx)) continue
      faced.add(a.seatIdx)
      if (a.actionType === 'FOLD') foldedCbet.add(a.seatIdx)
    }
  }
  const showdown = players.filter(p => p.dealt && !p.foldedAtEnd).length >= 2
  for (const p of players) {
    if (p.isHero || !p.dealt) continue
    const k = keyOf(p.idx)
    if (!k) continue
    const c = counts[k] ?? (counts[k] = emptyCounts())
    c.hands++
    if (vpip.has(p.idx)) c.vpip++
    if (pfr.has(p.idx)) c.pfr++
    if (limp.has(p.idx)) c.limp++
    if (faced.has(p.idx)) { c.cbetFaced++; if (foldedCbet.has(p.idx)) c.cbetFolded++ }
    const sawIt = sawFlop && !foldedPre.has(p.idx)
    if (sawIt) { c.sawFlop++; if (showdown && !p.foldedAtEnd) c.wtsd++ }
  }
}

/** Blend the session counts with the level prior and file the seat in an archetype. */
export function profileOf(c: ProfileCounts | undefined, level: number): PlayerProfile {
  const pr = PRIOR[Math.max(1, Math.min(3, level))] ?? PRIOR[2]
  const n = c ?? emptyCounts()
  const mix = (hits: number, of: number, prior: number) => (hits + prior * PRIOR_HANDS) / (of + PRIOR_HANDS)
  const vpip = mix(n.vpip, n.hands, pr.vpip), pfr = mix(n.pfr, n.hands, pr.pfr), limp = mix(n.limp, n.hands, pr.limp)
  const foldToCbet = mix(n.cbetFolded, n.cbetFaced, pr.foldToCbet), wtsd = mix(n.wtsd, n.sawFlop, pr.wtsd)
  return { tag: earlyTag(n) ?? classify(vpip, pfr, limp), vpip, pfr, limp, foldToCbet, wtsd, hands: n.hands }
}

// FAST BOOTSTRAP (first 20 hands): one limp is a recreational tell → STATION until proven
// otherwise; folding to two c-bets, or never putting a chip in over 4+ hands → NIT /
// fit-or-fold. Past 20 hands the blended stats decide.
function earlyTag(n: ProfileCounts): Archetype | null {
  if (n.hands >= 20) return null
  if (n.limp >= 1 && n.pfr <= n.limp) return 'station'
  if (n.cbetFolded >= 2 || (n.hands >= 4 && n.vpip === 0)) return 'nit'
  return null
}

export function classify(vpip: number, pfr: number, limp: number): Archetype {
  if (pfr >= 0.27 || (vpip >= 0.38 && pfr >= 0.22)) return 'maniac'      // raises / 3-bets a lot
  if ((vpip >= 0.34 && pfr / Math.max(vpip, 1e-6) < 0.45) || limp >= 0.15) return 'station'  // loose-passive, limps
  if (vpip <= 0.17) return 'nit'                                            // tight, fit-or-fold
  return 'reg'
}
