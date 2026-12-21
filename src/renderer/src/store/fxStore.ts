import { create } from 'zustand'
import { currentUid, onUserSwitch, readUser, writeUser } from '../lib/userStorage'

// Table settings, persisted locally (like soundStore). The cinematic is a DEVICE preference; the
// coach mode belongs to the ACCOUNT (🔥 PRO EXPLOIT is tied to its PRO status).
const LS_CINEMATIC = 'yourpoker_allin_cinematic'
const COACH_MODE = 'coach_mode'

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
  return readUser<string>(currentUid(), COACH_MODE) === 'exploit' ? 'exploit' : 'gto'
}

export const useFxStore = create<FxState>((set, get) => ({
  allInCinematic: initial(),
  coachMode: initialMode(),
  toggleCoachMode: () => {
    get().setCoachMode(get().coachMode === 'gto' ? 'exploit' : 'gto')
  },
  setCoachMode: (coachMode) => {
    writeUser(currentUid(), COACH_MODE, coachMode)
    set({ coachMode })
  },
  toggleAllInCinematic: () => {
    const allInCinematic = !get().allInCinematic
    try { localStorage.setItem(LS_CINEMATIC, allInCinematic ? '1' : '0') } catch { /* private mode */ }
    set({ allInCinematic })
  },
}))

onUserSwitch(() => useFxStore.setState({ coachMode: initialMode() }))
