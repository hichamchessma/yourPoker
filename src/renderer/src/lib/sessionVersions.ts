// Comparing two versions of one session. The cloud only keeps the last hands, so a SHORTER version
// that is the end of a longer one is the same session; anything else contradicts it.
// A session is its id AND its format: a cash session never absorbs a tournament that has the same id
// (two formats saved in one millisecond, two devices…). A version that does not say its format (very old
// data) is judged on the rest, as before.
// Pure. Says nothing about WHOSE session it is (see legacyMigration.ts).
import { canonical } from './canonical'
import { instantOf } from './instant'
import type { SavedSession } from './historyStore'

/** Hands mirrored per session. Replays are the heavy part AND the cheap part to lose,
 *  so one player's history can never eat the database quota. */
export const CLOUD_MAX_HANDS = 20

const meta = (s: SavedSession): string => canonical([Date.parse(s.date), s.title, s.subtitle, s.resultBB, s.currency ?? null])
const sameKind = (a: SavedSession, b: SavedSession): boolean => a.kind === undefined || b.kind === undefined || a.kind === b.kind

export function isShorterCopy(short: SavedSession, long: SavedSession): boolean {
  const n = short.hands.length
  return n > 0 && n < long.hands.length && sameKind(short, long) && meta(short) === meta(long) && canonical(short.hands) === canonical(long.hands.slice(-n))
}
const isSame = (a: SavedSession, b: SavedSession): boolean => a === b || (a.hands.length === b.hands.length && sameKind(a, b) && meta(a) === meta(b) && canonical(a.hands) === canonical(b.hands))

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

// ── What the cloud gets of a session ────────────────────────────────────────
/** EXACTLY what is sent: id and format, the instant, the shown texts and the result, at most the last
 *  CLOUD_MAX_HANDS hands. The owner is the account the row is filed under. Nothing else ever leaves. */
export interface CloudProjection { id: number; kind: SavedSession['kind']; played_at: string; title: string; subtitle: string; result_bb: number; currency: string | null; hands: unknown[] }
export const cloudProjection = (s: SavedSession): CloudProjection => ({
  id: s.id, kind: s.kind, played_at: s.date, title: s.title, subtitle: s.subtitle, result_bb: s.resultBB,
  currency: s.currency ?? null, hands: s.hands.slice(-CLOUD_MAX_HANDS),
})

/** 64 bits of a text, synchronously (usable INSIDE an IndexedDB transaction, unlike crypto.subtle). An
 *  identity check between versions of one session of one account, not a security digest. */
export function fingerprint(text: string): string {
  let h1 = 0xdeadbeef ^ text.length, h2 = 0x41c6ce57 ^ text.length
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677) }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}
/** The print of what the cloud would get: two versions with the same last 20 hands and the same texts send the same thing. */
export const projectionPrint = (s: SavedSession): string => {
  const p = cloudProjection(s)
  return fingerprint(canonical([p.id, p.kind ?? null, instantOf(p.played_at) ?? p.played_at, p.title, p.subtitle, p.result_bb, p.currency, p.hands]))
}
