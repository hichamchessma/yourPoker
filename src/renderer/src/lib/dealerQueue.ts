// ─────────────────────────────────────────────────────────────────────────────
// Pure dealer animation choreography descriptors & timing helpers (Casino Table V2).
// Strictly decoupled from React state & poker logic: the engine decides the cards and
// actions; these helpers only compute visual positions, delays, and durations.
// ─────────────────────────────────────────────────────────────────────────────
import { speedMultiplier, type DealerSpeed } from './tableV2Flag'

export type DealerPhase = 'idle' | 'shuffling' | 'dealingHole' | 'burning' | 'dealingBoard'

/** Percentage coordinates of the dealer shoe and its adjacent burn pile inside the table box. */
export function getShoePosPct(portrait: boolean, topSeatCentered = false): { x: number; y: number } {
  if (portrait) return { x: 50, y: 17 }
  return topSeatCentered ? { x: 64.5, y: 12.5 } : { x: 50, y: 11 }
}

/** Burn-card pile sits visibly to the left of the shoe so players watch each card get burned. */
export function getBurnPosPct(portrait: boolean, topSeatCentered = false): { x: number; y: number } {
  if (portrait) return { x: 35, y: 18 }
  return topSeatCentered ? { x: 58.2, y: 13.5 } : { x: 41.5, y: 13 }
}

export interface DealTiming {
  shuffleMs: number
  holeStepMs: number
  holeFlightMs: number
  burnMs: number
  boardStaggerMs: number
  boardSlideMs: number
  boardFlipMs: number
}

export function getDealTiming(speed: DealerSpeed): DealTiming {
  const m = speedMultiplier(speed)
  return {
    shuffleMs:      Math.round(480 * m),
    holeStepMs:     Math.round(72 * m),
    holeFlightMs:   Math.round(280 * m),
    burnMs:         Math.round(260 * m),
    boardStaggerMs: Math.round(110 * m),
    boardSlideMs:   Math.round(260 * m),
    boardFlipMs:    Math.round(300 * m),
  }
}

/** Percentage center of board card slot `i` (0..4) inside the table container. */
export function getBoardSlotPct(i: number, portrait: boolean): { x: number; y: number } {
  const y = portrait ? 41 : 34
  const spread = portrait ? 13 : 5.65
  return { x: 50 + (i - 2) * spread, y }
}

/** Number of cards burned so far based on revealed community card count. */
export function burnCountForBoard(communityCount: number, burnEnabled: boolean): number {
  if (!burnEnabled) return 0
  if (communityCount >= 5) return 3
  if (communityCount >= 4) return 2
  if (communityCount >= 3) return 1
  return 0
}
