// ─────────────────────────────────────────────────────────────────────────────
// Where auth-js keeps the Supabase session (its `storage` option). Pure: no React, no Supabase.
//
// 1. A sign-out takes effect HERE, network or not: the stored session is dropped and FENCED. A late
//    token refresh of it (an answer already on its way) is refused when auth-js tries to store it, and
//    the store refuses to show it (authStore). A reload finds nothing to restore.
//    The fence: the session's `session_id` claim when the token has one, else a DIGEST of its refresh
//    token (never the token itself), plus the account itself until somebody signs in on purpose
//    (beginSignIn) — a refresh issues a new refresh token, so the digest alone can't catch it.
// 2. Storage full: the write is retried after removing THIS account's stale copy (an old refresh token
//    must not come back after a reload); if it still fails, the session lives in this tab only, and says
//    so (authPersistence) instead of promising a sign-in that a reload will lose.
// 3. Every tab has its own memory, the browser's storage is shared. So the copy in this tab's memory and
//    the copy on disk are judged SEPARATELY, and only a copy that is this tab's own, or the account being
//    left, is ever removed: another tab's session (another account, or a newer sign-in) stays.
// 4. A late answer may not replace a NEWER sign-in of another account: auth-js takes its lock for a
//    refresh, not for signInWithPassword / setSession, and there is no lock at all without Web Locks.
//    A sign-in on purpose (beginSignIn) may replace anything; anything else may not replace another
//    account's session. Replacing an account's session on purpose ends that session on this device, and
//    its stored copy goes with it even when the storage is full (an ordinary write would have overwritten it).
// 5. A copy kept in a tab's memory (storage full) is overtaken by any LATER sign-in on purpose, in any tab
//    (`last`): that tab follows it and its own session ends there (fenced), so that a late answer of it
//    can't come back once the newer one leaves. The account itself is not fenced: a new sign-in of it is fine.
// 6. A sign-out the storage could not record (writes AND removals refused) is said ('unsealed'), not promised.
// Electron keeps everything in memory, as before (no persistent session there).
// One instance per tab (`createAuthStorage`): the app uses the one below, the benches make several.
// ─────────────────────────────────────────────────────────────────────────────
export interface StoredSession { access_token: string; refresh_token?: string; user: { id: string } }

const FENCE = 'yourpoker:auth:fence'
const MAX_IDS = 20
const SIGN_IN_WINDOW = 10 * 60_000        // a sign-in on purpose has that long to store its session
/** On disk: fenced sessions, fenced accounts, when somebody last began a sign-in on purpose (`since`) and
 *  when one last stored its session (`last`). */
interface Fence { ids: string[]; users: string[]; since: number; last: number }

/** FNV-1a, 2 × 32 bits: enough to recognise a token, useless to rebuild it. */
function digest(s: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995) }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0')
}
function claims(token: string): Record<string, unknown> | null {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown> } catch { return null }
}
/** What identifies ONE session (not the account). */
export function sessionMark(s: StoredSession): string | null {
  const sid = claims(s.access_token)?.session_id
  if (typeof sid === 'string' && sid) return `sid:${sid}`
  return typeof s.refresh_token === 'string' && s.refresh_token ? `rt:${digest(s.refresh_token)}` : null
}
function parse(raw: string | null | undefined): StoredSession | null {
  if (!raw) return null
  try { const s = JSON.parse(raw) as StoredSession; return typeof s?.access_token === 'string' && typeof s.user?.id === 'string' ? s : null } catch { return null }
}

export type AuthStorageTab = ReturnType<typeof createAuthStorage>

/** Wall-clock time with sub-millisecond steps, the same base in every tab: a sign-in made in another tab
 *  right after a fence (same millisecond) still comes AFTER it. */
const clock = (): number => (typeof performance !== 'undefined' && performance.timeOrigin ? performance.timeOrigin + performance.now() : Date.now())

/** One tab's adapter: its own memory, the browser's shared storage. */
export function createAuthStorage(now: () => number = clock) {
  let sessionKey = ''
  let persistent = true
  const mem = new Map<string, string>()          // what the browser refused, or everything (Electron)
  /** Fence entries this tab could NOT write (storage blocked): kept here, each account with the last
   *  sign-in on purpose this tab knew of (`since`) — a later one, in any tab, reopens that account. */
  let unsaved: { ids: string[]; users: Array<[string, number]> } = { ids: [], users: [] }
  let mine: string | null | undefined           // the raw session this tab last wrote or started with
  let signingIn = 0                              // until when a sign-in on purpose may store its session
  let seen = 0                                   // the latest `since` this tab has read or written
  let leftover: string | null = null             // a session this tab signed out but could not remove (storage refused)
  const declined = new Set<string>()             // sessions this tab refused to store: never shown here either
  let memAt = 0                                  // the latest sign-in on purpose (`last`) this tab's copy in memory is not older than
  const watchers = new Set<() => void>()

  const get = (k: string): string | null => { if (!persistent) return null; try { return localStorage.getItem(k) } catch { return null } }
  const set = (k: string, v: string): boolean => { if (!persistent) return false; try { localStorage.setItem(k, v); return true } catch { return false } }
  const drop = (k: string): void => { if (persistent) try { localStorage.removeItem(k) } catch { /* blocked */ } }
  const notify = (): void => watchers.forEach(w => w())
  const readable = (): boolean => { if (!persistent) return false; try { localStorage.getItem(FENCE); return true } catch { return false } }
  /** This tab's copy in memory was overtaken by a LATER sign-in on purpose, in any tab (one account, one
   *  session per browser — auth-js itself tells every tab). That session ends here: fenced (not its account),
   *  so that no late answer of it can be stored once the newer one has left. True = it was overtaken. */
  function overtaken(): boolean {
    const here = parse(mem.get(sessionKey))
    if (!here || diskFence().last <= memAt) return false
    mem.delete(sessionKey); mine = null
    addToFence([sessionMark(here)], null)
    notify()
    return true
  }

  function diskFence(): Fence {
    try {
      const f = JSON.parse(get(FENCE) || 'null') as Partial<Fence> | null
      const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      const since = typeof f?.since === 'number' ? f.since : 0, last = typeof f?.last === 'number' ? f.last : 0
      seen = Math.max(seen, since, last)
      return { ids: list(f?.ids), users: list(f?.users), since, last }
    } catch { return { ids: [], users: [], since: 0, last: 0 } }
  }
  /** The disk's fence plus what this tab could not write — minus the accounts somebody signed in to on
   *  purpose since (in any tab): a sign-in elsewhere reopens the account here too. */
  function readFence(): Fence {
    const d = diskFence()
    unsaved.users = unsaved.users.filter(([, t]) => t >= d.since)
    const f: Fence = { ids: [...new Set([...d.ids, ...unsaved.ids])], users: [...new Set([...d.users, ...unsaved.users.map(([u]) => u)])], since: d.since, last: d.last }
    // what this tab could not write is written as soon as the storage takes it: the other tabs learn it too
    if ((unsaved.ids.length || unsaved.users.length) && set(FENCE, JSON.stringify({ ...f, ids: f.ids.slice(-MAX_IDS) }))) unsaved = { ids: [], users: [] }
    return f
  }
  function writeFence(f: Fence): void {
    const next: Fence = { ids: f.ids.slice(-MAX_IDS), users: f.users, since: f.since, last: f.last }
    seen = Math.max(seen, next.since, next.last)
    if (set(FENCE, JSON.stringify(next))) { unsaved = { ids: [], users: [] }; return }
    const t = Math.max(now(), seen)          // when this tab fenced it — never before a sign-in it knew of
    unsaved = { ids: next.ids, users: next.users.map((u): [string, number] => [u, unsaved.users.find(([x]) => x === u)?.[1] ?? t]) }
  }
  /** The copy this tab could not remove is no longer what the storage holds (removed elsewhere, or replaced
   *  by another session — never removed here), and the fence is on disk: the sign-out is recorded, the
   *  incident is over. Only on a storage really read: an unreadable one proves nothing. */
  function settleLeftover(): void {
    if (leftover === null || !readable() || get(sessionKey) === leftover || unsaved.ids.length || unsaved.users.length) return
    leftover = null; notify()
  }
  function addToFence(marks: Array<string | null>, user: string | null, last?: number): void {
    const f = readFence(), ids = [...f.ids]
    for (const m of marks) if (m && !ids.includes(m)) ids.push(m)
    writeFence({ ids, users: user && !f.users.includes(user) ? [...f.users, user] : f.users, since: f.since, last: last ?? f.last })
  }

  /** A session that was signed out here: never stored, never shown again. */
  function isRefused(s: StoredSession | null | undefined): boolean {
    if (!s?.user?.id) return false
    const f = readFence(), mark = sessionMark(s)
    return (mark !== null && (f.ids.includes(mark) || declined.has(mark))) || f.users.includes(s.user.id)
  }

  const authStorage = {
    getItem(k: string): string | null {
      const raw = mem.has(k) ? mem.get(k)! : get(k)
      if (k !== sessionKey) return raw
      if (mine === undefined) mine = raw              // what this tab starts with
      readFence()                                     // what this tab could not record is written as soon as it can be
      settleLeftover()
      if (mem.has(k) && overtaken()) return authStorage.getItem(k)
      if (!isRefused(parse(raw))) return raw
      // the copy THIS tab signed out and could not remove then: the sign-out is finished now. Never a
      // copy merely found refused — another tab's cache may lag, and a removal applies to what is there NOW
      if (!mem.has(k) && raw !== null && raw === leftover && get(k) === raw) { drop(k); if (get(k) !== raw) { leftover = null; notify() } }
      return null
    },
    setItem(k: string, v: string): void {
      if (k !== sessionKey) { if (set(k, v)) mem.delete(k); else { drop(k); if (set(k, v)) mem.delete(k); else mem.set(k, v) } return }
      const s = parse(v), onPurpose = signingIn > now()
      if (!onPurpose && mem.has(k)) overtaken()       // a later sign-in elsewhere ended this tab's copy first
      if (isRefused(s)) return                        // a late refresh of a session signed out: not stored
      const rawDisk = get(k), found = parse(rawDisk), onDisk = isRefused(found) ? null : found, here = parse(mem.get(k))
      const decline = (): void => { const m = s && sessionMark(s); if (m) declined.add(m) }
      if (s && onDisk && onDisk.user.id !== s.user.id && !onPurpose) {
        // another account signed in meanwhile (another tab): a late answer does not replace it — unless it
        // belongs to the session this very tab lives on in memory, which goes on here only
        if (here && here.user.id === s.user.id) { mem.set(k, v); mine = v; notify() } else decline()
        return
      }
      // this tab's stored copy was removed by another tab meanwhile (a sign-out, or replaced on purpose while
      // the storage was full — the fence may not have been writable): a late answer does not bring it back
      if (s && !onPurpose && !here && rawDisk === null && typeof mine === 'string' && parse(mine)?.user.id === s.user.id && readable()) { decline(); return }
      // replaced on purpose: what was on disk (if not already ended) and this tab's own copy, whoever's
      const replaced = onPurpose && s ? [onDisk, here].filter((o): o is StoredSession => !!o && sessionMark(o) !== sessionMark(s)) : []
      if (onPurpose && s) signingIn = 0
      if (set(k, v)) mem.delete(k)
      else {
        // full: the copy being replaced goes first — THIS account's stale one (an old refresh token must not
        // come back), or, on purpose, the one an ordinary write would have overwritten; never another's else
        if (rawDisk !== null && get(k) === rawDisk && ((onDisk && s && onDisk.user.id === s.user.id) || (onPurpose && s) || rawDisk === leftover)) {
          drop(k)
          if (onPurpose && found && get(k) === rawDisk) leftover = rawDisk   // removal refused: finished later, by this tab
        }
        if (set(k, v)) mem.delete(k); else mem.set(k, v)
      }
      mine = v
      // on purpose: the sessions replaced end here, and every tab's copy in memory older than this sign-in
      // is overtaken (`last`) — written AFTER the new session, so that no tab woken by it finds the old one
      if (onPurpose && s) {
        const last = Math.max(now(), seen + 0.001)
        if (mem.has(k)) memAt = last
        addToFence(replaced.map(sessionMark), null, last)
      } else if (mem.has(k) && !here) memAt = seen       // a copy gone to memory now: as recent as what this tab knows
      notify()
    },
    removeItem(k: string): void {
      if (k !== sessionKey) { mem.delete(k); drop(k); return }
      const had = mem.get(k)
      mem.delete(k)
      // the disk copy goes only if it is still the one this tab wrote (or started with): a session another
      // tab stored since — another account, or a new sign-in — is not this tab's to remove
      const disk = get(k)
      if (disk !== null && had === undefined && (disk === mine || mine === undefined)) drop(k)
      mine = null
      notify()
    },
  }

  return {
    configure(key: string, durable: boolean): void { sessionKey = key; persistent = durable },
    isKey: (k: string): boolean => k === sessionKey || k === FENCE,
    isRefused,
    authStorage,
    /** The session this tab lives on (its own copy in memory first), unless signed out. */
    readStoredSession: (): StoredSession | null => parse(authStorage.getItem(sessionKey)),
    /** Sign `owner` out on this device, NOW, with no network. The copy in this tab's memory and the copy
     *  on disk are judged one by one: each is dropped and fenced only if it is `owner`'s. `owner` stays
     *  fenced until somebody signs in on purpose. True = a session of `owner` was dropped. */
    fenceSession(owner: string): boolean {
      const here = parse(mem.get(sessionKey)), rawDisk = get(sessionKey), onDisk = parse(rawDisk)
      // storage unreadable (blocked): the session this tab wrote or started with is the one it can name
      const known = onDisk || readable() ? null : parse(mine)
      const gone = [here, onDisk, known].filter((s): s is StoredSession => !!s && s.user.id === owner)
      addToFence(gone.map(sessionMark), owner)
      if (here?.user.id === owner) mem.delete(sessionKey)
      // read again right before removing: what is removed is what was judged, nothing written since
      if (onDisk?.user.id === owner && get(sessionKey) === rawDisk) drop(sessionKey)
      // the removal refused (or the storage unreadable): finished by this tab as soon as it can
      // (a copy this tab replaced on purpose and could not remove stays this tab's to finish)
      leftover = onDisk?.user.id === owner && get(sessionKey) === rawDisk ? rawDisk : !onDisk && known ? mine ?? null : leftover !== null && (get(sessionKey) === leftover || !readable()) ? leftover : null
      if (gone.length) { mine = null; notify() }
      return gone.length > 0
    },
    /** Somebody is signing in on purpose (form, OAuth return, link from an e-mail): accounts are no longer
     *  fenced as a whole (in every tab: `since`), and the session about to arrive may replace another
     *  account's. The sessions themselves stay fenced. */
    beginSignIn(): void {
      signingIn = now() + SIGN_IN_WINDOW
      const f = readFence()
      unsaved.users = []
      writeFence({ ids: f.ids, users: [], since: Math.max(now(), f.since + 0.001, seen + 0.001), last: f.last })
    },
    /** 'volatile' = the browser refused to keep the session: a reload will sign out. 'unsealed' = a session
     *  this tab ended is still in the storage, which refused to remove it: a reload could find it again. */
    authPersistence: (): 'durable' | 'volatile' | 'unsealed' => (persistent && mem.has(sessionKey) ? 'volatile' : persistent && leftover !== null ? 'unsealed' : 'durable'),
    onAuthPersistence(fn: () => void): () => void { watchers.add(fn); return () => watchers.delete(fn) },
    /** A reload of this tab (benches): its memory goes, the browser's storage stays. */
    forget(): void { mem.clear(); unsaved = { ids: [], users: [] }; mine = undefined; signingIn = 0; seen = 0; leftover = null; memAt = 0 },
  }
}

// ── this tab ──
const tab = createAuthStorage()
export const configureAuthStorage = tab.configure
export const isAuthStorageKey = tab.isKey
export const isRefused = tab.isRefused
export const authStorage = tab.authStorage
export const readStoredSession = tab.readStoredSession
export const fenceSession = tab.fenceSession
export const beginSignIn = tab.beginSignIn
export const authPersistence = tab.authPersistence
export const onAuthPersistence = tab.onAuthPersistence
export const forgetAuthMemory = tab.forget
