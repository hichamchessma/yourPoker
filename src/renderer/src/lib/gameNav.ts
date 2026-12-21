// What `/game` receives through the browser history. An entry outlives a sign-out: after A leaves,
// B can press "Back" onto it. So every entry names its owner, and a resumed table travels as a
// REFERENCE (re-read from the account's own storage), never as a copy of the session. Pure.
import type { LiveFormat, ResumableSession } from '../store/liveSessionStore'
import { currentUid, type Uid } from './userStorage'

type Cfg = Record<string, unknown>
export type GameNav = { owner: Uid | null; cfg: Cfg } | { owner: Uid | null; resume: LiveFormat }

/** Router state for a new table / scenario. */
export const newGame = (cfg: Cfg): GameNav => ({ owner: currentUid(), cfg })
/** Router state to pick the account's saved table back up. */
export const resumeGame = (resume: LiveFormat): GameNav => ({ owner: currentUid(), resume })

export type GameEntry =
  | { kind: 'idle' }                 // a bare /game: the idle table, as before
  | { kind: 'play'; cfg: Cfg }
  | { kind: 'refused' }              // someone else's entry, one from before owners existed, or nothing to resume

export function resolveGame(state: unknown, uid: Uid | null, saved: Record<LiveFormat, ResumableSession | null>): GameEntry {
  if (state === null || state === undefined) return { kind: 'idle' }
  const s = state as { owner?: unknown; cfg?: unknown; resume?: unknown }
  if (uid === null || s.owner !== uid) return { kind: 'refused' }
  if (s.resume === 'cash' || s.resume === 'tournament') {
    const session = saved[s.resume]
    return session ? { kind: 'play', cfg: { ...session.cfg, resume: session } } : { kind: 'refused' }
  }
  return s.cfg && typeof s.cfg === 'object' ? { kind: 'play', cfg: s.cfg as Cfg } : { kind: 'refused' }
}
