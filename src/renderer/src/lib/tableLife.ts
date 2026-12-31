// The life of one mounted live table. The hand flow is a chain of timers that re-arm each other:
// clearing the known handles on unmount missed the street transitions, so a closed table could
// finish its hand, deal the next one, spend a daily credit and overwrite the saved session.
// Every engine timer goes through `later`: once the table is closed — or the account changed —
// whatever is still pending fires into nothing and the chain ends. Pure (bench: storage-bench).
import { currentUid, type Uid } from './userStorage'

export interface TableLife {
  /** Mounted, and its owner is still the signed-in account. */
  live: () => boolean
  later: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  open: () => void
  close: () => void
}

export function createTableLife(owner: Uid | null): TableLife {
  let opened = true, gen = 0
  const live = (): boolean => opened && currentUid() === owner
  return {
    live,
    later: (fn, ms) => { const g = gen; return setTimeout(() => { if (g === gen && live()) fn() }, ms) },
    open: () => { opened = true },                  // (React StrictMode unmounts and remounts in dev)
    close: () => { opened = false; gen++ },
  }
}
