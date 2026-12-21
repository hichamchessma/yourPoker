// ─────────────────────────────────────────────────────────────────────────────
// Per-ACCOUNT local storage. Two people sharing a browser must never see (or overwrite)
// each other's data, so every personal value lives under `yourpoker:user:<uid>:<name>`.
// Device-wide preferences (language, sound, consent…) keep their own plain keys.
//
// THE RULE: an operation captures its owner when it STARTS (`currentUid()`), and passes it
// along. A late answer for account A is then written to A's space — or dropped — and can
// never land in the account that happens to be signed in when it arrives.
//
// `epoch` counts REAL account changes (A → none → A is two of them); a token refresh is not
// one. An async read compares it before touching the in-memory stores.
//
// A space only accepts writes once OPENED by a sign-in (its `meta` key). Deleting an account
// removes `meta` and marks the space `purged`, so a late save can't bring the deleted data back.
//
// Pure: no React, no Supabase. The pre-accounts keys (`yourpoker_history_cash`…) have no known
// owner: nothing here reads, writes or deletes them.
// ─────────────────────────────────────────────────────────────────────────────
export type Uid = string

const PREFIX = 'yourpoker:user:'
const META = 'meta'
const keyOf = (owner: Uid, name: string): string => `${PREFIX}${owner}:${name}`

let uid: Uid | null = null
let epoch = 0
const openFailed = new Set<Uid>()   // storage full / blocked at sign-in → retried on the next write
const purged = new Set<Uid>()   // deleted on purpose (≠ openFailed): never re-opened by a late save
const reloaders = new Set<() => void>()

/** The signed-in account, or null. */
export const currentUid = (): Uid | null => uid
/** Number of real account changes since the app started. */
export const currentEpoch = (): number => epoch
/** Is the account (and the very same sign-in) an operation started with still the active one? */
export const isCurrent = (owner: Uid | null, ep: number): owner is Uid => owner !== null && owner === uid && ep === epoch

/** Run when the account changes, synchronously, BEFORE the new session is published. */
export function onUserSwitch(reload: () => void): void { reloaders.add(reload) }

const purgers = new Set<(owner: Uid) => void>()
/** Run when an account's data is removed from this device: whatever else is kept about it goes too. */
export function onUserPurge(drop: (owner: Uid) => void): void { purgers.add(drop) }

/** Called by authStore only. A no-op when the account is unchanged (token refresh, tab focus…). */
export function switchUser(next: Uid | null): void {
  if (next === uid) return
  uid = next; epoch++
  if (next !== null && purged.has(next)) {          // a real new sign-in: what a waiting erasure left goes first…
    wipeKeys(next); purged.delete(next)
    if (purgeLeft(next) === 'all') notePurge(next, 'idb')      // …and what it saves from now on is its own
  }
  if (next !== null) { if (open(next)) openFailed.delete(next); else openFailed.add(next) }
  reloaders.forEach(fn => fn())
}

function open(owner: Uid): boolean {
  try {
    if (localStorage.getItem(keyOf(owner, META)) === null) localStorage.setItem(keyOf(owner, META), JSON.stringify({ v: 1, openedAt: Date.now() }))
    return true
  } catch { return false }
}

/** What can be done with an account's space right now:
 *  'open'        read and write (a write can still fail: storage full)
 *  'unavailable' the account is fine, this browser's storage is not (full since the sign-in, blocked):
 *                its data may go to ITS cloud, never be dropped as if it had been deleted
 *  'closed'      no owner, or its data was deleted from this device (here or in another tab): nothing
 *                may be saved any more, anywhere */
export type Space = 'open' | 'unavailable' | 'closed'
export function spaceOf(owner: Uid | null): Space {
  if (owner === null || purged.has(owner)) return 'closed'
  if (openFailed.has(owner) && owner === uid && open(owner)) openFailed.delete(owner)
  try {
    if (localStorage.getItem(keyOf(owner, META)) !== null) return 'open'
    return openFailed.has(owner) ? 'unavailable' : 'closed'
  } catch { return 'unavailable' }
}
export const isOpen = (owner: Uid | null): owner is Uid => spaceOf(owner) === 'open'

export function readUser<T>(owner: Uid | null, name: string): T | null {
  if (owner === null || purged.has(owner)) return null
  try { return JSON.parse(localStorage.getItem(keyOf(owner, name)) || 'null') as T | null } catch { return null }
}

/** The stored text itself, to tell cheaply whether it changed. */
export function rawUser(owner: Uid, name: string): string | null {
  if (purged.has(owner)) return null
  try { return localStorage.getItem(keyOf(owner, name)) } catch { return null }
}

/** False when nothing was written: no owner, deleted account, storage full or blocked. */
export function writeUser(owner: Uid | null, name: string, value: unknown): boolean {
  if (!isOpen(owner)) return false
  try { localStorage.setItem(keyOf(owner, name), JSON.stringify(value)); return true } catch { return false }
}

/** What became of an item given back by lib/legacyMigration.ts: 'present' / 'deleted' = nothing to do,
 *  'noRoom' (list at its limit) / 'failed' (storage) = not done, the original is still there. */
export type RestoreResult = 'restored' | 'present' | 'deleted' | 'noRoom' | 'failed'

/** writeUser for data that has another copy: refuses to eat the room the player's next saves need. */
const RESERVE = 300_000
export function writeUserSpare(owner: Uid, name: string, value: unknown): boolean {
  const probe = `${PREFIX}probe`
  try {
    const extra = JSON.stringify(value).length - (localStorage.getItem(keyOf(owner, name))?.length ?? 0)
    try { localStorage.setItem(probe, 'x'.repeat(Math.max(0, extra) + RESERVE)) } finally { localStorage.removeItem(probe) }
  } catch { return false }
  return writeUser(owner, name, value)
}

// ── What the storage refused, kept in this tab until it closes ──
// Per account, and shown to nobody else: an account finds its own again if it comes back.
const held = new Map<string, unknown[]>()
export const heldFor = <T>(owner: Uid | null, name: string): T[] => (owner === null || purged.has(owner) ? [] : (held.get(keyOf(owner, name)) ?? []) as T[])
export function hold(owner: Uid, name: string, items: unknown[]): void { if (items.length) held.set(keyOf(owner, name), items); else held.delete(keyOf(owner, name)) }

// An account's deletion that IndexedDB has not confirmed (tab closed meanwhile…): done at the next
// start. Outside the account's space, which is gone by then.
// An erasure not finished yet, by account: 'all' = its keys and its IndexedDB rows, 'idb' = only the rows (its keys
// went, or the account signed in again: what it saves from then on is its own). Written down, and kept in this tab's
// memory too: when even the note can't be written, this tab still finishes the job.
export type PurgePart = 'all' | 'idb'
const TO_PURGE = 'yourpoker:purge'
const toPurge = new Map<Uid, PurgePart>()
function notedPurges(): Record<Uid, PurgePart> {
  try {
    const o = JSON.parse(localStorage.getItem(TO_PURGE) || '{}') as unknown
    return o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => v === 'all' || v === 'idb')) as Record<Uid, PurgePart> : {}
  } catch { return {} }
}
/** The waiting part for an account, if any ('all' wins over 'idb'). */
export function purgeLeft(owner: Uid): PurgePart | null {
  const a = toPurge.get(owner), b = notedPurges()[owner]
  return a === 'all' || b === 'all' ? 'all' : a ?? b ?? null
}
export const unfinishedPurges = (): Uid[] => [...new Set([...Object.keys(notedPurges()), ...toPurge.keys()])]
/** null = done. False = the note could not be written down (it only lives in this tab). */
export function notePurge(owner: Uid, left: PurgePart | null): boolean {
  if (left) toPurge.set(owner, left); else toPurge.delete(owner)
  const was = notedPurges(), next = { ...was }
  if (left) next[owner] = left; else delete next[owner]
  if (JSON.stringify(next) === JSON.stringify(was)) return true
  try { if (!Object.keys(next).length) localStorage.removeItem(TO_PURGE); else localStorage.setItem(TO_PURGE, JSON.stringify(next)); return true } catch { return false }
}
/** An erasure written down survives a restart: the account's space stays closed until its keys are gone. */
function restorePurges(): void { for (const [u, p] of Object.entries(notedPurges())) if (p === 'all') purged.add(u) }
restorePurges()
/** What a restart of the app leaves (benches only): the memory goes, what is written down stays. */
export function reloadUserStorage(): void { purged.clear(); toPurge.clear(); held.clear(); openFailed.clear(); restorePurges() }


/** Remove ONE account's data from this device. Other accounts, device preferences and the
 *  un-owned legacy keys are left alone. The space is closed even if the browser refuses to
 *  delete the keys; returns false when some are still on the disk. */
export function purgeUser(owner: Uid): boolean {
  purged.add(owner)
  for (const k of [...held.keys()]) if (k.startsWith(keyOf(owner, ''))) held.delete(k)
  try { return wipeKeys(owner) } finally { purgers.forEach(fn => fn(owner)) }
}
/** The account's keys, removed (meta first). False = some are still there, or the storage is blocked.
 *  Only for an account already closed by purgeUser (or by a noted erasure, after a restart). */
export function wipeKeys(owner: Uid): boolean {
  try {
    const mine: string[] = []
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(keyOf(owner, ''))) mine.push(k) }
    mine.sort((a, b) => +(b === keyOf(owner, META)) - +(a === keyOf(owner, META)))      // meta first: closes the space for the other tabs
    let all = true
    for (const k of mine) try { localStorage.removeItem(k) } catch { all = false }
    return all
  } catch { return false }      // storage blocked
}
