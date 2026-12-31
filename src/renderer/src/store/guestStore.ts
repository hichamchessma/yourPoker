// Guest trial state (device-wide, survives Google OAuth redirect so pending winnings transfer).
// Visitors get up to GUEST_MAX_HANDS hands without logging in; winnings are held in escrow until signup.
import { create } from 'zustand'

export const GUEST_MAX_HANDS = 20
const KEY = 'yp_guest_v1'

interface GuestData {
  handsPlayed: number
  pendingDelta: number
  handsWon: number
}

const EMPTY: GuestData = { handsPlayed: 0, pendingDelta: 0, handsWon: 0 }

function load(): GuestData {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...EMPTY }
    const p = JSON.parse(raw) as Partial<GuestData>
    return {
      handsPlayed: typeof p.handsPlayed === 'number' ? Math.max(0, Math.round(p.handsPlayed)) : 0,
      pendingDelta: typeof p.pendingDelta === 'number' && Number.isFinite(p.pendingDelta) ? Math.round(p.pendingDelta) : 0,
      handsWon: typeof p.handsWon === 'number' ? Math.max(0, Math.round(p.handsWon)) : 0,
    }
  } catch { return { ...EMPTY } }
}

function save(d: GuestData): void {
  try { localStorage.setItem(KEY, JSON.stringify(d)) } catch { /* private mode */ }
}

interface GuestState extends GuestData {
  recordHand: (delta: number) => void
  /** Called once right after a guest signs up / logs in — returns positive escrow chips & resets. */
  claimPendingOnSignup: () => number
  resetGuest: () => void
}

export const useGuest = create<GuestState>((set, get) => ({
  ...load(),

  recordHand: (delta) => {
    const s = get()
    const d = Math.round(delta)
    const next: GuestData = {
      handsPlayed: s.handsPlayed + 1,
      pendingDelta: s.pendingDelta + d,
      handsWon: s.handsWon + (d > 0 ? 1 : 0),
    }
    save(next)
    set(next)
  },

  claimPendingOnSignup: () => {
    const gain = Math.max(0, get().pendingDelta)
    if (get().handsPlayed > 0 || get().pendingDelta !== 0) {
      save({ ...EMPTY })
      set({ ...EMPTY })
    }
    return gain
  },

  resetGuest: () => {
    save({ ...EMPTY })
    set({ ...EMPTY })
  },
}))
