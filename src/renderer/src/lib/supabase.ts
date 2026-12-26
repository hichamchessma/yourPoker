import { createClient, Session, SupabaseClient } from '@supabase/supabase-js'
import { isElectron } from './platform'
import { authStorage, configureAuthStorage, fenceSession as fence, readStoredSession, type StoredSession } from './authStorage'
export { authPersistence, beginSignIn, isAuthStorageKey, isRefused, onAuthPersistence } from './authStorage'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

const isConfigured = supabaseUrl && supabaseUrl !== 'your_supabase_project_url' && supabaseAnonKey && supabaseAnonKey !== 'your_supabase_anon_key'

// Returns a no-op client when Supabase is not configured yet
function createNoopClient(): SupabaseClient {
  return {
    auth: {
      getSession: () => Promise.resolve({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signInWithPassword: () => Promise.resolve({ data: { session: null, user: null }, error: { message: 'Supabase non configuré — ajoutez vos credentials dans .env' } as never }),
      signInWithOAuth: () => Promise.resolve({ data: { provider: null, url: null }, error: null })
    }
  } as unknown as SupabaseClient
}

// auth-js's own default key: an existing sign-in survives this change
const storageKey = isConfigured ? `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token` : ''
// The session goes through lib/authStorage.ts: a sign-out holds without network, a late refresh can't undo it.
// Desktop uses a deep-link token flow (session injected manually) and keeps it in memory only, as before.
// On the web we handle the OAuth/recovery callback OURSELVES in main.tsx (detectSessionInUrl off) — the
// automatic parser races with the HashRouter and can silently miss the code.
configureAuthStorage(storageKey, !isElectron)
export const supabase: SupabaseClient = isConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: isElectron
        ? { persistSession: true, storage: authStorage, storageKey }
        : { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: authStorage, storageKey }
    })
  : createNoopClient()

/** The session stored now, read synchronously (no await: nothing can change in between). */
export const peekSession = (): StoredSession | null => (isConfigured ? readStoredSession() : null)
/** Sign `owner` out on THIS device, now, without network (see authStorage.fenceSession). */
export const fenceSession = (owner: string): boolean => (isConfigured ? fence(owner) : false)

/** Ask the server to end THAT session (and only it). One try: the token is not kept for later. */
export async function revokeRemotely(s: StoredSession): Promise<boolean> {
  if (!isConfigured) return false
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 5000)
  try {
    const r = await fetch(`${supabaseUrl}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${s.access_token}` }, signal: stop.signal })
    return r.ok || r.status === 401 || r.status === 403 || r.status === 404      // already dead counts as ended
  } catch { return false } finally { clearTimeout(timer) }
}

/** A client tied to ONE session (in memory, no storage, no refresh timer): what it sends is done as
 *  that account, whoever signs in on the shared client meanwhile. */
export async function clientFor(session: Session): Promise<SupabaseClient> {
  const c = createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'yp-one-session' } })
  const { error } = await c.auth.setSession(session)
  if (error) throw error
  return c
}

/** Database calls made with ONE access token, and only it (no auth module: no storage, no refresh, no listener).
 *  The outbox's sender (lib/cloudSender.ts) uses it: what it sends for an account is sent as that account, even
 *  if another one signs in on the shared client while the request is on its way. */
export const restFor = (accessToken: string): SupabaseClient =>
  createClient(supabaseUrl, supabaseAnonKey, { accessToken: async () => accessToken })

export const isSupabaseConfigured = isConfigured
