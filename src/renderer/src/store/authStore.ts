import { create } from 'zustand'
import { Session, User } from '@supabase/supabase-js'
import { currentUid, switchUser } from '../lib/userStorage'
import { isRefused } from '../lib/supabase'
import { trackAppEvent } from '../lib/analytics'
import { useGuest } from './guestStore'
import { useWallet } from './walletStore'
import { submitPendingReferral } from '../lib/referral'

interface AuthState {
  session: Session | null
  user: User | null
  loading: boolean
  // True after a password-recovery link is opened: the app must show the
  // "set a new password" screen instead of the lobby, even though a (recovery)
  // session is technically active. Always about the ACTIVE account.
  passwordRecovery: boolean
  /** `recovery` = this very session comes from a recovery link: the context travels WITH its session,
   *  so a session refused (signed out on this device) leaves nothing behind for the next one. */
  setSession: (session: Session | null, opts?: { recovery?: boolean }) => void
  setLoading: (loading: boolean) => void
  /** Only to put the "new password" screen away (false). */
  setPasswordRecovery: (v: false) => void
  signOut: () => void
}

export const useAuthStore = create<AuthState>((set, get) => ({
  session: null,
  user: null,
  // Start in loading: the app shows a spinner until Supabase restores the session,
  // so a logged-in user never flashes the landing/login before redirecting.
  loading: true,
  passwordRecovery: false,
  // THE single point where the account changes: the personal stores are reloaded for the new
  // account BEFORE the session is published, so nothing renders with the previous one's data.
  setSession: (session, opts) => {
    // a session signed out on this device (a late token refresh, an old tab's event): never shown again
    if (session && isRefused(session)) { set({ loading: false }); return }
    const id = session?.user?.id ?? null
    // a token refresh (same account) keeps the "new password" screen, any other account drops it
    const passwordRecovery = id !== null && (!!opts?.recovery || (id === currentUid() && get().passwordRecovery))
    const prev = currentUid()
    switchUser(id)
    set({ passwordRecovery, session, user: session?.user ?? null, loading: false })
    if (id && id !== prev && !opts?.recovery) {
      trackAppEvent('login', { provider: String((session?.user?.app_metadata as any)?.provider ?? 'email') })
      const guestGain = useGuest.getState().claimPendingOnSignup()
      if (guestGain > 0) useWallet.getState().creditGuestWinnings(guestGain)
      void useWallet.getState().pullFromCloud()
      void submitPendingReferral(session?.access_token, id)
    }
  },
  setLoading: (loading) => set({ loading }),
  setPasswordRecovery: () => set({ passwordRecovery: false }),
  signOut: () => {
    try { sessionStorage.removeItem('pb_login_tracked') } catch { /* ignore */ }
    switchUser(null)
    set({ session: null, user: null, passwordRecovery: false })
  }
}))
