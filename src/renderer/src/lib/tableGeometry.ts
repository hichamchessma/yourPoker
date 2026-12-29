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
  const d = isHero ? 10 : topPct > 60 ? 8 : topPct < 30 ? 24 : 16   // top seats: clear FOLD badge & + button too
  return { x: (dx / len) * d, y: -co + (dy / len) * d }
}

/**
 * Clean placement offset (in % of the table box) for each player's visual chip stack
 * (Casino Table V2). Kept strictly off seat badges, avatars, hole cards, and the dealer button.
 */
export function stackOffsetForSeat(leftPct: number, topPct: number): { x: number; y: number } {
  const isHero = topPct > 62 && Math.abs(leftPct - 50) < 16
  // Hero: cleanly to the left of the name/stack panel, right inside the felt arc.
  if (isHero) return { x: -11.8, y: -0.2 }
  // Top seats (MP+1 / HJ / BTN / SB): directly below each badge inside the empty felt (away from outer rail & dealer token).
  if (topPct < 30) return { x: leftPct < 50 ? 2.5 : -2.5, y: 8.6 }
  // Bottom flank seats (UTG / SB / UTG+1): inside the bottom felt arc right beside each badge.
  if (topPct > 64) return { x: leftPct < 50 ? 11.4 : -11.4, y: -1.4 }
  // Mid flank seats (MP / CO / UTG+1 / BTN): clearly inside the gold betting line beside each badge.
  return { x: leftPct < 50 ? 11.8 : -11.8, y: 1.6 }
}
