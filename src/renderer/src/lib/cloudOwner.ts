import { supabase, isSupabaseConfigured } from './supabase'
import type { Uid } from './userStorage'

/** Is the Supabase client authenticated as THIS account right now? Reads the stored session.
 *  False when not configured, signed out, or for the DEV-only `admin-local` account → no cloud.
 *  The account can still change right after: rows carry the captured owner as `user_id`, so RLS
 *  (`auth.uid() = user_id`) refuses the write instead of filing it under somebody else. */
export async function signedInAs(owner: Uid | null): Promise<boolean> {
  if (owner === null || !isSupabaseConfigured) return false
  try { const { data } = await supabase.auth.getSession(); return data?.session?.user?.id === owner } catch { return false }
}
