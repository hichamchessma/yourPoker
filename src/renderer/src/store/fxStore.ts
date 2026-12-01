import { create } from 'zustand'

// Table visual-effects settings, persisted locally (like soundStore).
const LS_CINEMATIC = 'yourpoker_allin_cinematic'

interface FxState {
  /** All-in cinematic (fire auras + the showdown overlay with the dramatic runout). */
  allInCinematic: boolean
  toggleAllInCinematic: () => void
}

function initial(): boolean {
  try { return localStorage.getItem(LS_CINEMATIC) !== '0' } catch { return true }
}

export const useFxStore = create<FxState>((set, get) => ({
  allInCinematic: initial(),
  toggleAllInCinematic: () => {
    const allInCinematic = !get().allInCinematic
    try { localStorage.setItem(LS_CINEMATIC, allInCinematic ? '1' : '0') } catch { /* private mode */ }
    set({ allInCinematic })
  },
}))
