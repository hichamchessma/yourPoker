// "Supprimer mon compte" (GDPR erasure), client side: server call, then the clean-up of THIS device.
// The server can take seconds, and meanwhile another account may sign in (here or in another tab):
// from then on the screen and the Supabase session are theirs, and only A's own data is touched.
import { currentEpoch, currentUid, isCurrent, purgeUser } from './userStorage'
import { purgeHistory, type PurgeResult } from './historyStore'
import { leaveAccount, stillSignedOut, storedSession } from './leaveAccount'

export const DELETE_ERRORS = ['unauthorized', 'active_subscription', 'stripe_cancel_failed', 'not_configured', 'delete_failed', 'network', 'offline'] as const

/** 'deleted' = nobody is signed in any more, go back to the landing.
 *  'left' = deleted too, but the screen is no longer that account's: don't redirect, don't reload.
 *  `local`: what became of the account's data on THIS device (see historyStore.purgeHistory). */
export type DeleteResult = { done: 'deleted' | 'left'; local: PurgeResult } | { error: string }

export async function deleteAccount(): Promise<DeleteResult> {
  const owner = currentUid(), ep = currentEpoch()
  const mine = await storedSession()
  // only ever delete the account on screen, from the very sign-in that asked for it
  if (!mine?.access_token || mine.user?.id !== owner || !isCurrent(owner, ep)) return { error: 'unauthorized' }
  let r: Response
  try {
    r = await fetch('/api/delete-account', { method: 'POST', headers: { Authorization: `Bearer ${mine.access_token}` } })
  } catch { return { error: 'network' } }
  const body = await r.json().catch(() => ({})) as { ok?: boolean; error?: string }
  if (!r.ok || !body.ok) return { error: body.error && (DELETE_ERRORS as readonly string[]).includes(body.error) ? body.error : 'delete_failed' }

  purgeUser(owner)
  const erased = purgeHistory(owner)         // a reload must not cut it short
  // By account, not by epoch: a newer sign-in of the DELETED account is dead as well.
  const left = await leaveAccount(owner), local = await erased
  // the erasure took a while: another account may have signed in meanwhile (another tab)
  return { done: left === 'out' && stillSignedOut() ? 'deleted' : 'left', local }
}
