// Comparing two versions of one session. The cloud only keeps the last hands, so a SHORTER version
// that is the end of a longer one is the same session; anything else contradicts it.
// Pure. Says nothing about WHOSE session it is (see legacyMigration.ts).
import { canonical } from './canonical'
import type { SavedSession } from './historyStore'

const meta = (s: SavedSession): string => canonical([Date.parse(s.date), s.title, s.subtitle, s.resultBB, s.currency ?? null])

export function isShorterCopy(short: SavedSession, long: SavedSession): boolean {
  const n = short.hands.length
  return n > 0 && n < long.hands.length && meta(short) === meta(long) && canonical(short.hands) === canonical(long.hands.slice(-n))
}
const isSame = (a: SavedSession, b: SavedSession): boolean => a === b || (a.hands.length === b.hands.length && meta(a) === meta(b) && canonical(a.hands) === canonical(b.hands))

/** Is everything in `s` already in `list`? */
export const covers = (list: SavedSession[], s: SavedSession): boolean => list.some(x => x.id === s.id && (isSame(x, s) || isShorterCopy(s, x)))

/** `list` with `s` in it: the complete version replaces its shorter copies, a contradictory one is
 *  added beside the other. Nothing is merged, nothing is lost. Same array when nothing changes. */
export function absorb(list: SavedSession[], s: SavedSession): SavedSession[] {
  return covers(list, s) ? list : [...list.filter(x => x.id !== s.id || !isShorterCopy(x, s)), s]
}

/** The complete version when all the others are shorter copies of it, whatever their order; else null. */
export function wholeVersion(versions: SavedSession[]): SavedSession | null {
  const [top, ...rest] = [...versions].sort((a, b) => b.hands.length - a.hands.length)
  return top && rest.every(v => isShorterCopy(v, top)) ? top : null
}
