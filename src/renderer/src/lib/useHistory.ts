import { useSyncExternalStore } from 'react'
import { HISTORY_SYNCED_EVENT, historyState, historyVersion } from './historyStore'

const subscribe = (cb: () => void): (() => void) => { window.addEventListener(HISTORY_SYNCED_EVENT, cb); return () => window.removeEventListener(HISTORY_SYNCED_EVENT, cb) }

/** Re-renders when the saved history changes; `version` is the dependency for what is computed from it. */
export function useHistory(): { version: number; state: ReturnType<typeof historyState> } {
  return { version: useSyncExternalStore(subscribe, historyVersion), state: useSyncExternalStore(subscribe, historyState) }
}
