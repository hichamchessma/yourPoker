// Felt geometry shared by the LIVE table and the hand-history replay, so a bet
// stack is drawn in the same place in both (it used to be a private helper inside
// GamePage that the replay could only reach by importing the whole page).
export const POT_POS = { x: 50, y: 50 }
// Offset (in % of table box) of a player's committed-bet chip stack, placed
// on the line from the seat toward the table center.
export function betOffset(leftPct: number, topPct: number): { x: number; y: number } {
  // The hole CARDS sit ABOVE the seat-panel centre, so the line "cards → pot" is NOT the
  // same as "seat → pot". Anchor the chips on the CARDS→pot line so seat-cards-chips-pot
  // read as one straight line pointing at the pot, for EVERY seat (top, sides, bottom).
  const isHero = topPct > 62 && Math.abs(leftPct - 50) < 16
  const co = isHero ? 15 : 6                 // keep hero's bet pill cleanly above hole cards
  const ay = topPct - co                     // the cards' y — the line's anchor
  const dx = 50 - leftPct, dy = 50 - ay
  const len = Math.hypot(dx, dy) || 1
  // Push the chips PAST the cards toward the pot. Bottom seats only clear their cards;
  // top/side seats must clear the whole panel that sits between their cards and the pot.
  const d = isHero ? 10 : topPct > 60 ? 8 : topPct < 30 ? 20 : 16   // top seats: clear their action badge too
  return { x: (dx / len) * d, y: -co + (dy / len) * d }
}

/**
 * Clean placement offset (in % of the table box) for each player's visual chip stack
 * (Casino Table V2). Kept strictly off seat badges, avatars, hole cards, and the dealer button.
 */
export function stackOffsetForSeat(leftPct: number, topPct: number): { x: number; y: number } {
  const isHero = topPct > 62 && Math.abs(leftPct - 50) < 16
  if (isHero) return { x: -10.5, y: -1.5 }
  if (topPct < 30) {
    // Top seats (BTN / SB / HJ / CO): tuck onto the inner felt corner away from the rail & dealer badge.
    return { x: leftPct < 50 ? -7.8 : 7.8, y: 6.2 }
  }
  if (topPct > 64) {
    // Bottom flank seats (UTG+1 / MP+1 / BB): sit inside the bottom felt arc.
    return { x: leftPct < 50 ? 11.2 : -11.2, y: 0.8 }
  }
  // Mid flank seats (MP / CO / UTG / BB): place strictly inside the felt, clear of badges & rail.
  return { x: leftPct < 50 ? 11.2 : -11.2, y: 1.8 }
}
