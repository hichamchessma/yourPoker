import { create } from 'zustand'
import { currentUid, onUserSwitch, readUser, writeUser, type Uid } from '../lib/userStorage'

// ─────────────────────────────────────────────────────────────────────────────
// "Resume" store for live cash / tournament sessions. The table is checkpointed
// here at every hand boundary, so the player can pick it back up where they left.
//
// PERSISTED to localStorage: on mobile the OS kills a backgrounded tab constantly,
// and this used to be memory-only — a 40-minute tournament simply vanished on a
// reload. A few kB of JSON per format is a rounding error next to losing a session.
//
// PER ACCOUNT (lib/userStorage.ts): a table saves for the `owner` that opened it; the in-memory
// state only follows while that account is still the signed-in one.
//
// `activeFormat` is deliberately NOT persisted: it means "a table is mounted and
// playing RIGHT NOW" and drives the leave-confirmation guard. Restoring it after a
// reload would pop "you have a hand in progress" on an empty app.
// ─────────────────────────────────────────────────────────────────────────────

export type LiveFormat = 'cash' | 'tournament'

export interface LiveHandSnapshot {
  /** Exact mid-hand GState (phase, deck, seats, community, pot, bets, actQueue, raiseLevel, dealerIdx, handNum, log). */
  gs: Record<string, unknown>
  /** Stacks at the start of the hand (for hand history / coach profit calculation). */
  handStartStacks: Record<number, number>
  /** Actions already played during the current hand (for history + coach + range estimator). */
  handActions: unknown[]
  /** Estimated opponent ranges so the coach & Range Vision stay consistent after reload. */
  ranges?: Record<number, Record<string, number>>
}

export interface ResumableSession {
  /** GameConfig-shaped object passed back to /game to re-enter the table. */
  cfg: Record<string, unknown>
  /** Clean start-of-hand seats (stacks, positions, eliminations…). */
  seats: unknown[]
  dealerIdx: number
  prevHandNum: number
  /** Exact mid-hand snapshot (present while a hand is in progress on preflop/flop/turn/river). */
  live?: LiveHandSnapshot
  /** Tournament clock snapshot (levelIdx, secondsLeft, playersLeft, place…). */
  tour?: { ref: Record<string, unknown> }
  /** Short human label for the resume dialog, e.g. "Niv 4 · 152 BB · 88e". */
  label: string
  savedAt: number
}

const KEY = 'live_sessions'
// A table older than a week isn't a session you meant to resume — offering it is
// more confusing than helpful (stale stacks, forgotten context).
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

interface Stored { cash: ResumableSession | null; tournament: ResumableSession | null }
const EMPTY: Stored = { cash: null, tournament: null }

function readStored(owner: Uid | null): Stored {
  const raw = readUser<Partial<Stored>>(owner, KEY)
  if (!raw) return EMPTY
  const fresh = (s: ResumableSession | null | undefined): ResumableSession | null =>
    s && typeof s.savedAt === 'number' && Date.now() - s.savedAt < MAX_AGE_MS ? s : null
  return { cash: fresh(raw.cash), tournament: fresh(raw.tournament) }
}

interface LiveSessionState extends Stored {
  /** Set while a cash/tournament table is mounted & playing — drives the leave guard. */
  activeFormat: LiveFormat | null
  saveResumable: (fmt: LiveFormat, s: ResumableSession, owner?: Uid | null) => void
  clearResumable: (fmt: LiveFormat, owner?: Uid | null) => void
  setActive: (fmt: LiveFormat | null, owner?: Uid | null) => void
}

export const useLiveSession = create<LiveSessionState>((set, get) => {
  const put = (fmt: LiveFormat, s: ResumableSession | null, owner: Uid | null): void => {
    const mine = owner !== null && owner === currentUid()
    const { cash, tournament } = mine ? get() : readStored(owner)
    const next: Stored = fmt === 'cash' ? { cash: s, tournament } : { cash, tournament: s }
    if (mine) set(next)
    writeUser(owner, KEY, next)
  }
  return {
    ...readStored(currentUid()),
    activeFormat: null,
    saveResumable: (fmt, s, owner = currentUid()) => put(fmt, s, owner),
    clearResumable: (fmt, owner = currentUid()) => put(fmt, null, owner),
    setActive: (fmt, owner = currentUid()) => { if (owner === currentUid()) set({ activeFormat: fmt }) },
  }
})

onUserSwitch(() => useLiveSession.setState({ ...readStored(currentUid()), activeFormat: null }))
