// Password recovery, tied to the account whose link was opened. `passwordRecovery` (authStore) is
// only ever raised together with that account's session, and any change of account drops it.
import type { Session } from '@supabase/supabase-js'
import { clientFor } from './supabase'
import { currentEpoch, currentUid, isCurrent } from './userStorage'
import { leaveAccount, storedSession } from './leaveAccount'
import { useAuthStore } from '../store/authStore'

/** `token` = the access token the e-mail link came back with (implicit flow). */
export interface RecoveryLink { token: string | null }
export function recoveryLink(href: string): RecoveryLink | null {
  if (!href.includes('type=recovery')) return null
  return { token: new URLSearchParams(href.split('#')[1] ?? '').get('access_token') }
}

/** Publish a session coming from Supabase. The implicit flow announces a recovery link as a plain
 *  SIGNED_IN, so the link's session is recognised by its token: while the link loads, the events of
 *  an account already signed in on this browser stay ordinary ones. */
export function applyAuth(event: string, session: Session | null, link: RecoveryLink | null): void {
  // the context is published WITH its session (one call): refused, it leaves no pending recovery behind
  const recovery = !!session && (event === 'PASSWORD_RECOVERY' || (!!link?.token && session.access_token === link.token))
  useAuthStore.getState().setSession(session, { recovery })
}

/** Submit the "new password" form. 'left' = the account changed meanwhile: nothing more to show. */
export async function changeRecoveredPassword(password: string): Promise<{ done: 'changed' | 'left' } | { error: unknown }> {
  const owner = currentUid(), ep = currentEpoch()
  const mine = (): boolean => isCurrent(owner, ep) && useAuthStore.getState().passwordRecovery
  try {
    const session = await storedSession()
    if (!mine()) return { done: 'left' }
    if (!session) throw new Error('Auth session missing!')
    if (session.user.id !== owner) { useAuthStore.getState().setSession(session); return { done: 'left' } }   // changed in another tab
    // A client of its own: the shared one would send the password to whoever is signed in when the
    // request leaves, possibly another account.
    const client = await clientFor(session)
    if (!mine()) return { done: 'left' }
    const { error } = await client.auth.updateUser({ password })
    if (error) throw error
    await client.auth.signOut()                       // every session of THIS account, as before
    if (!mine()) return { done: 'left' }
    return { done: await leaveAccount(session.user.id) === 'out' ? 'changed' : 'left' }
  } catch (error) { return mine() ? { error } : { done: 'left' } }
}
