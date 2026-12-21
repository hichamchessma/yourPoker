// End of an operation that signs its own account out (account deleted, password changed). It took
// a while: another account may have signed in meanwhile, here or in another tab, and from then on
// the screen and the Supabase session are theirs.
import type { Session } from '@supabase/supabase-js'
import { fenceSession, isAuthStorageKey, peekSession, revokeRemotely, supabase } from './supabase'
import { currentUid } from './userStorage'
import { useAuthStore } from '../store/authStore'

/** The session Supabase holds NOW. It can change without the React store knowing yet (other tab). */
export async function storedSession(): Promise<Session | null> {
  try { return (await supabase.auth.getSession()).data?.session ?? null } catch { return null }
}

/** Sign `owner` out, and nobody else. 'out' = nobody is signed in any more; 'left' = the screen
 *  belongs to another account (or had already been left): don't redirect, don't reload.
 *  No await from the check to the effect: the stored session is dropped only if it is still `owner`'s
 *  (fenceSession), and the screen is left only if it still shows `owner`. */
export async function leaveAccount(owner: string): Promise<'out' | 'left'> {
  fenceSession(owner)
  const shown = currentUid(), next = peekSession()
  if (shown !== owner) return 'left'
  if (next && next.user.id !== owner) { useAuthStore.getState().setSession(next as Session); return 'left' }      // this tab hadn't followed yet
  useAuthStore.getState().signOut()
  return 'out'
}

/** Nobody signed in, here or in another tab: only then may a screen be redirected or reloaded.
 *  Read just before acting (no await in between). */
export function stillSignedOut(): boolean {
  if (currentUid() !== null) return false
  const other = peekSession()
  if (other) { useAuthStore.getState().setSession(other as Session); return false }      // follow the account that arrived
  return true
}

/** The "Déconnexion" button: effective on this device at once, network or not. The server is then asked
 *  to end that session (one try, the token is not kept). The account's data stay in its own space. */
export function signOutHere(): void {
  const owner = currentUid()
  if (owner === null) return
  const s = peekSession()
  void leaveAccount(owner)
  if (s?.user.id === owner) void revokeRemotely(s)
}

/** Another tab signed in or out (storage event), or this one comes back (visible again, back/forward
 *  cache): show the account the browser really holds now. A token refresh of the same account changes nothing. */
export function followStoredSession(): void {
  const { session, loading } = useAuthStore.getState()
  if (loading || session?.access_token === 'admin-local') return          // a callback being exchanged; the DEV account isn't stored
  const stored = peekSession()
  if ((stored?.user.id ?? null) === (session?.user.id ?? null)) return
  if (stored) useAuthStore.getState().setSession(stored as Session)
  else useAuthStore.getState().signOut()
}
export function watchOtherTabs(): void {
  window.addEventListener('storage', e => { if (e.key === null || isAuthStorageKey(e.key)) followStoredSession() })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') followStoredSession() })
  window.addEventListener('pageshow', e => { if (e.persisted) followStoredSession() })
  document.addEventListener('resume', () => followStoredSession())      // a frozen tab woken up: it missed the storage events
}
