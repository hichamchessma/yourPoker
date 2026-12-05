import { create } from 'zustand'

// Table visual-effects settings, persisted locally (like soundStore).
const LS_CINEMATIC = 'yourpoker_allin_cinematic'
const LS_COACH_MODE = 'yourpoker_coach_mode'

interface FxState {
  /** All-in cinematic (fire auras + the showdown overlay with the dramatic runout). */
  allInCinematic: boolean
  toggleAllInCinematic: () => void
  /** Coach strategy: GTO baseline, or EXPLOIT (deviates vs each opponent's live profile). */
  coachMode: 'gto' | 'exploit'
  toggleCoachMode: () => void
  setCoachMode: (m: 'gto' | 'exploit') => void
}

function initial(): boolean {
  try { return localStorage.getItem(LS_CINEMATIC) !== '0' } catch { return true }
}

function initialMode(): 'gto' | 'exploit' {
  try { return localStorage.getItem(LS_COACH_MODE) === 'exploit' ? 'exploit' : 'gto' } catch { return 'gto' }
}

export const useFxStore = create<FxState>((set, get) => ({
  allInCinematic: initial(),
  coachMode: initialMode(),
  toggleCoachMode: () => {
    const coachMode = get().coachMode === 'gto' ? 'exploit' : 'gto'
    try { localStorage.setItem(LS_COACH_MODE, coachMode) } catch { /* private mode */ }
    set({ coachMode })
  },
  setCoachMode: (coachMode) => {
    try { localStorage.setItem(LS_COACH_MODE, coachMode) } catch { /* private mode */ }
    set({ coachMode })
  },
  toggleAllInCinematic: () => {
    const allInCinematic = !get().allInCinematic
    try { localStorage.setItem(LS_CINEMATIC, allInCinematic ? '1' : '0') } catch { /* private mode */ }
    set({ allInCinematic })
  },
}))
