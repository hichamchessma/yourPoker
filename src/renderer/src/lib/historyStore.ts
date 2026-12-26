// ─────────────────────────────────────────────────────────────────────────────
// Saved session history. A completed tournament or cash session is stored with
// the hands that were played — but ONLY the "highlight" hands: the ones where the
// hero VOLUNTARILY put money in (call / bet / raise / all-in). Free folds and
// blind-only fold-arounds are dropped so the history stays meaningful.
//
// OFFLINE-FIRST, CLOUD-BACKED: this device is the source of truth, and Supabase is a mirror so
// the ACCOUNT is portable. Losing your whole progression by switching phone makes a monthly
// subscription impossible to defend — hence the backup.
//
// WHERE A SESSION IS, by priority (the most complete version always wins, see sessionVersions.ts):
//   1. IndexedDB (lib/historyDb.ts): all of them, whole. Its latest ones are kept in memory for the
//      signed-in account, so that reading stays instant and synchronous.
//   2. localStorage, only when IndexedDB is missing or refuses (`history_cash`…), or for the instant
//      a save takes to reach it (`history_pending`). Taken into IndexedDB at the next chance.
//   3. this tab's memory (`heldFor`), when neither took it: the player is told.
//
// Every cloud call is fire-and-forget and silently no-ops when Supabase isn't
// configured or nobody is signed in: the app must behave identically offline.
//
// PER ACCOUNT: every function works for an `owner`, captured when the operation starts (see
// lib/userStorage.ts). A live table passes its own: its last save may outlive the sign-in.
// ─────────────────────────────────────────────────────────────────────────────
import type { HandHistoryRecord } from './handTypes'
import { supabase } from './supabase'
import { signedInAs } from './cloudOwner'
import { hasIdb } from './idb'
import { deleteSessions, openAccount, purgeAccount, putSessions, readHistory, type GoneMark } from './historyDb'
import { absorb, covers, CLOUD_MAX_HANDS } from './sessionVersions'
import { newOpId, sweepOrphans } from './outboxDb'
import { directFor, directSession, kick } from './cloudSender'
import { settleSave, tellSave } from '../store/saveNoticeStore'
import { currentEpoch, currentUid, heldFor, hold, isCurrent, notePurge, onUserPurge, onUserSwitch, rawUser, readUser, spaceOf, purgeLeft, unfinishedPurges, wipeKeys, writeUser, writeUserSpare, type RestoreResult, type Uid } from './userStorage'

export type SessionKind = 'tournament' | 'cash'

export interface SavedSession {
  id: number
  kind: SessionKind
  date: string            // ISO
  title: string           // e.g. "MTT $20 · 180 joueurs" / "Cash 6-max 1/2"
  subtitle: string        // e.g. "Éliminé 47e · +$320" / "+63 BB en 41 mains"
  resultBB: number        // net hero result in BB (for color)
  currency?: string       // cash: the table's currency symbol ($/€/DH) so replays format right
  hands: HandHistoryRecord[]
  /** Saved by the player and meant for the cloud: the id of its outbox operation (lib/outboxDb.ts). Written WITH the
   *  session (history_pending, the localStorage lists), so the operation can be rebuilt if the tab closes before it
   *  is stored. Never in an IndexedDB row, never sent. Absent from what a pull, a restoration or the old app wrote. */
  o?: string
}

const KEY: Record<SessionKind, string> = {
  tournament: 'history_tournaments',
  cash: 'history_cash',
}
const KINDS: SessionKind[] = ['tournament', 'cash']
const MAX_SESSIONS = 40
/** Pulled back from the cloud, per kind — more than anyone scrolls through. */
const CLOUD_MAX_SESSIONS = 30
export { CLOUD_MAX_HANDS }
/** Lot 2.2.2: what the player saves goes to the cloud through the outbox and its sender (lib/cloudSender.ts) — never
 *  ALSO directly. The direct path below (pushSession, deleteRemoteSession, pushPerf) is only the last resort for what
 *  got no operation: no IndexedDB, or IndexedDB refused it. Such data keeps its marker on the disk: when IndexedDB
 *  takes it in later its operation is rebuilt as `shadow` (the server MAY have it), and sending it again is harmless
 *  (insert-if-absent, then read back). */
export const DIRECT_SEND = false

/** Fired on `window` once a cloud pull has merged new sessions in, so an already
 *  mounted page can refresh instead of showing a stale list until the next nav. */
export const HISTORY_SYNCED_EVENT = 'yourpoker:history-synced'

// A hand is a "highlight" if the hero voluntarily put chips in (not a free fold /
// blind-only fold-around / pure check-down with no money committed).
export function isHighlightHand(rec: HandHistoryRecord): boolean {
  const hero = rec.players.find(p => p.isHero)
  if (!hero) return false
  return rec.actions.some(a => a.seatIdx === hero.idx &&
    (a.actionType === 'CALL' || a.actionType === 'BET' || a.actionType === 'RAISE' || a.actionType === 'ALL-IN'))
}

// ── localStorage and this tab's memory (raw = as stored: dates are ISO strings) ──
const newestFirst = (a: SavedSession, b: SavedSession): number => new Date(b.date).getTime() - new Date(a.date).getTime()
const itemOf = (id: number): string => `session|${id}`

// A deletion mark: the id (every format, as always) or 'kind:id' — only that format, when the other one has a
// session with the same id (two sessions that share an id are never erased together).
type Mark = GoneMark
const scopedMark = (kind: SessionKind, id: number): string => `${kind}:${id}`
const isMark = (m: unknown): m is Mark => (typeof m === 'number' && Number.isFinite(m)) || (typeof m === 'string' && /^(cash|tournament):-?\d+$/.test(m))
const markId = (m: Mark): number => (typeof m === 'number' ? m : Number(m.slice(m.indexOf(':') + 1)))
/** Is that session (its id AND its format) deleted? */
const isGone = (gone: Set<Mark>, s: Pick<SavedSession, 'id' | 'kind'>): boolean => gone.has(s.id) || (s.kind !== undefined && gone.has(scopedMark(s.kind, s.id)))

function onDisk(owner: Uid | null, kind: SessionKind): SavedSession[] {
  const raw = readUser<SavedSession[]>(owner, KEY[kind])
  return Array.isArray(raw) ? raw : []
}
// A save reaches IndexedDB a moment later, and the tab may close before: written here at once, when there is room.
const PENDING = 'history_pending'
function pending(owner: Uid | null): SavedSession[] { const p = readUser<SavedSession[]>(owner, PENDING); return Array.isArray(p) ? p : [] }
function settlePending(owner: Uid, ids: number[]): void { const p = pending(owner); if (p.some(s => ids.includes(s.id))) writeUser(owner, PENDING, p.filter(s => !ids.includes(s.id))) }
/** Not in a list yet. Held first: the object a save is waiting on. */
const waiting = (owner: Uid | null, kind: SessionKind): SavedSession[] => [...heldFor<SavedSession>(owner, KEY[kind]), ...pending(owner).filter(s => s.kind === kind)]

/** localStorage's, plus what could not be stored and this tab still holds (see heldFor),
 *  each in its most complete version, minus the deleted ones wherever they still are. */
function readLocal(owner: Uid | null, kind: SessionKind): SavedSession[] {
  const gone = new Set(deletedIds(owner)), disk = onDisk(owner, kind)
  const all = waiting(owner, kind).reduce(absorb, disk)
  const list = gone.size ? all.filter(s => !isGone(gone, { id: s.id, kind })) : all
  return all === disk ? list : [...list].sort(newestFirst)
}
/** The account's sessions: IndexedDB's latest ones, plus the above. */
function readRaw(owner: Uid | null, kind: SessionKind): SavedSession[] {
  const l = loadedFor(owner)
  if (!l || owner === null) return readLocal(owner, kind)
  // localStorage's list is in there already, unless it changed since
  const more = l.taken[kind] !== undefined && l.taken[kind] === rawUser(owner, KEY[kind]) ? waiting(owner, kind) : readLocal(owner, kind)
  const held = heldFor<SavedSession>(owner, KEY[kind]), gone = new Set(deletedIds(owner))
  return more.reduce(absorb, l.lists[kind]).filter(s => !isGone(gone, { id: s.id, kind })).sort(newestFirst).filter((s, i) => i < MAX_SESSIONS || held.includes(s))
}
/** As stored, dates still strings: for comparisons. */
export const storedSessions = readRaw

/** `written` is stored: what it covers needs neither the memory nor a warning any more. The
 *  rest (an older session the limit keeps out) stays held. */
function release(owner: Uid, kind: SessionKind, written: SavedSession[]): void {
  settlePending(owner, pending(owner).filter(s => s.kind === kind && covers(written, s)).map(s => s.id))
  const held = heldFor<SavedSession>(owner, KEY[kind])
  if (!held.length) return
  hold(owner, KEY[kind], held.filter(s => !covers(written, s)))
  held.filter(s => covers(written, s)).forEach(s => settleSave(owner, itemOf(s.id)))
}
/** Into localStorage. `list` comes from readLocal, so a success also stores what was held. False = nothing was written. */
function writeRaw(owner: Uid | null, kind: SessionKind, list: SavedSession[]): boolean {
  const kept = list.slice(0, MAX_SESSIONS)
  if (owner === null || !writeUser(owner, KEY[kind], kept)) return false
  release(owner, kind, kept)
  return true
}

// Ids the player deleted: a pull or an upload already in flight (here or in another tab) must
// not bring the session back, nor a list that could not be rewritten.
const DELETED = 'history_deleted'
const MAX_DELETED = 200
function localDeleted(owner: Uid | null): Mark[] {
  const ids = readUser<unknown[]>(owner, DELETED)
  return [...new Set([...(Array.isArray(ids) ? ids : []), ...heldFor<Mark>(owner, DELETED)])].filter(isMark)      // held: the list could not be written
}
const deletedIds = (owner: Uid | null): Mark[] => [...localDeleted(owner), ...(loadedFor(owner)?.gone ?? [])]
/** Store the marks: the latest ones, and every one whose session is still in the list. */
function noteDeleted(owner: Uid, ids: Mark[]): void {
  const there = new Set(KINDS.flatMap(k => onDisk(owner, k).map(s => s.id)))
  const marks = ids.filter((id, i) => i >= ids.length - MAX_DELETED || there.has(markId(id)))
  hold(owner, DELETED, writeUser(owner, DELETED, marks) ? [] : marks)
}

/** Bring localStorage in line with what is shown, as far as the room allows: what was held, what was deleted. */
function reconcile(owner: Uid): void {
  if (heldFor(owner, DELETED).length) noteDeleted(owner, localDeleted(owner))
  const gone = new Set(deletedIds(owner))
  for (const kind of KINDS) {
    if (waiting(owner, kind).length || onDisk(owner, kind).some(s => isGone(gone, { id: s.id, kind }))) writeRaw(owner, kind, readLocal(owner, kind))
  }
  if (heldFor(owner, DELETED).length) noteDeleted(owner, localDeleted(owner))      // the lists just got shorter: there may be room now
}

// ── IndexedDB ───────────────────────────────────────────────────────────────
/** What is in memory of the signed-in account's IndexedDB history. A new one at every sign-in: an
 *  answer that comes late finds its own, never the next account's. */
interface Loaded {
  owner: Uid
  state: 'loading' | 'ready' | 'failed'
  lists: Record<SessionKind, SavedSession[]>; gone: Mark[]
  /** localStorage's lists as they were when they were taken in. */
  taken: Partial<Record<SessionKind, string>>
  done: Promise<void>
}
let loaded: Loaded | null = null
const loadedFor = (owner: Uid | null): Loaded | null => (owner !== null && loaded?.owner === owner && spaceOf(owner) !== 'closed' ? loaded : null)
const alive = (owner: Uid) => (): boolean => spaceOf(owner) !== 'closed'

/** 'loading' = an empty list means nothing yet · 'failed' = there may be more than what is shown. */
export const historyState = (): Loaded['state'] => loadedFor(currentUid())?.state ?? 'ready'
let version = 0
/** Changes whenever the history may read differently (with HISTORY_SYNCED_EVENT). */
export const historyVersion = (): number => version
if (typeof window !== 'undefined') window.addEventListener?.(HISTORY_SYNCED_EVENT, () => { version++ })
const announce = (): void => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(HISTORY_SYNCED_EVENT)) }

// the other tabs of the same account read again after a change
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('yourpoker-history')
if (channel) {
  (channel as unknown as { unref?: () => void }).unref?.()      // Node (benches)
  channel.onmessage = e => { const l = loadedFor(e.data as Uid); if (l) void reread(l) }
}
async function reread(l: Loaded): Promise<void> {
  try { Object.assign(l, await readHistory(l.owner, MAX_SESSIONS), { state: 'ready' }) } catch { return }      // what was shown stays
  if (l === loaded) announce()
}
/** After a write: the memory follows, the other tabs are told. */
async function changed(owner: Uid, added: SavedSession[], removed?: Mark): Promise<void> {
  try { channel?.postMessage(owner) } catch { /* closed */ }
  const l = loadedFor(owner)
  if (!l) return
  if (removed !== undefined) {
    const full = KINDS.some(k => l.lists[k].length >= MAX_SESSIONS), gone = new Set([removed])
    l.gone = [...l.gone, removed]
    for (const k of KINDS) l.lists[k] = l.lists[k].filter(s => !isGone(gone, { id: s.id, kind: k }))
    if (full) return reread(l)                 // an older one takes the place
  }
  for (const k of KINDS) l.lists[k] = added.filter(s => s.kind === k).reduce(absorb, l.lists[k]).slice().sort(newestFirst).slice(0, MAX_SESSIONS)
  announce()
}

async function load(l: Loaded): Promise<void> {
  l.state = 'loading'
  try {
    // the account's own erasure first, if one waits; the others don't hold its history up
    if (unfinishedPurges().includes(l.owner)) await purgeHistory(l.owner)
    void retryPurges()
    const { taken = {} } = await openAccount(l.owner, alive(l.owner))
    void sweepOrphans().catch(() => { /* next time */ })      // the queue of an account an older version deleted
    await takeIn(l, taken).catch(() => { /* no room: they stay where they are */ })
    Object.assign(l, await readHistory(l.owner, MAX_SESSIONS), { state: 'ready' })
    kick(l.owner)                                                // what takeIn queued (markers, old pending saves) goes too
  } catch { l.state = 'failed' }
  if (l === loaded) announce()
}
/** The account's IndexedDB space is open (its row exists) as far as this tab can tell: for the other stores that write there. */
export const historyReady = (owner: Uid): Promise<void> => ready(owner).catch(() => {})
/** The signed-in account's history is loaded; tried again if it had failed. */
async function ready(owner: Uid): Promise<void> {
  const l = loadedFor(owner)
  if (l?.state === 'failed') l.done = load(l)
  await l?.done
}
onUserSwitch(() => {
  const owner = currentUid()
  loaded = null
  if (owner === null) { void retryPurges(); return }
  if (!hasIdb()) return
  const l: Loaded = { owner, state: 'loading', lists: { tournament: [], cash: [] }, gone: [], taken: {}, done: Promise.resolve() }
  loaded = l; l.done = load(l)
})

const sha = async (text: string): Promise<string> => {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')
}
/** Into IndexedDB: what is only in localStorage or in this tab. localStorage's lists are left as they are. */
async function takeIn(l: Loaded, known: Record<string, string> = {}): Promise<void> {
  const { owner } = l, marks = localDeleted(owner).filter(id => !l.gone.includes(id))
  if (marks.length) await deleteSessions(owner, marks.map(m => (typeof m === 'number' ? m : { id: markId(m), kind: m.slice(0, m.indexOf(':')) as SessionKind, only: true })), alive(owner), { queue: true })
  for (const kind of KINDS) {
    const raw = rawUser(owner, KEY[kind])
    if (raw === null || raw === l.taken[kind]) continue
    const print = await sha(raw).catch(() => '')
    if (!print || known[kind] !== print) {
      const added = await putSessions(owner, onDisk(owner, kind).map(s => ({ ...s, kind, hands: s.hands ?? [] })), alive(owner), { [kind]: print }, { shadow: true })      // may have gone the direct way
      if (l.state === 'ready') await changed(owner, added)
    }
    l.taken[kind] = raw
  }
  const rest = KINDS.flatMap(k => waiting(owner, k))
  if (!rest.length) return
  const added = await putSessions(owner, rest, alive(owner), undefined, { shadow: true })
  if (l.state !== 'ready') for (const k of KINDS) l.lists[k] = added.filter(s => s.kind === k).reduce(absorb, l.lists[k])      // visible from there BEFORE leaving the memory
  else await changed(owner, added)
  KINDS.forEach(k => release(owner, k, rest.filter(s => s.kind === k)))
}

/** A session already held in memory → IndexedDB WITH its operation ('idb'), else localStorage ('local'). False = it only
 *  lives in this tab. */
async function store(owner: Uid, kind: SessionKind, s: SavedSession): Promise<'idb' | 'local' | false> {
  const noted = writeUser(owner, PENDING, [...pending(owner), s])
  try {
    await ready(owner)
    await changed(owner, await putSessions(owner, [s], alive(owner), undefined, { shadow: DIRECT_SEND }))
    release(owner, kind, [s])
    return 'idb'
  } catch { return (writeRaw(owner, kind, readLocal(owner, kind)) && !heldFor(owner, KEY[kind]).includes(s)) || noted ? 'local' : false }
}
/** True once IndexedDB has the deletion (and its cloud deletion queued when needed). */
async function unstore(owner: Uid, kind: SessionKind, id: number, mark: Mark): Promise<boolean> {
  settlePending(owner, [id])
  try {
    await ready(owner)
    const scoped = await deleteSessions(owner, [{ id, kind, only: typeof mark === 'string' }], alive(owner), { queue: true })
    // IndexedDB found the other format behind that id: the mark here is narrowed too, so it is not hidden
    const final = scoped.includes(id) ? scopedMark(kind, id) : id
    if (final !== mark) noteDeleted(owner, [...localDeleted(owner).filter(x => x !== mark), final])
    await changed(owner, [], final)
    return true
  } catch { return false /* the mark is kept: next time */ }
}

/** 'erased' = CONFIRMED gone: the account's keys AND its IndexedDB rows · 'pending' = not confirmed (keys that
 *  resisted, IndexedDB away or refusing — and an absent IndexedDB proves nothing): written down, finished at the next
 *  chance · 'unrecorded' = not confirmed AND the note couldn't be written: only this tab knows. */
export type PurgeResult = 'erased' | 'pending' | 'unrecorded'
const purging = new Map<Uid, Promise<boolean>>()      // IndexedDB erasures really under way
/** Everything this device keeps for ONE account. Idempotent, never blocks for long (IndexedDB's timeouts). */
export function purgeHistory(owner: Uid): Promise<PurgeResult> {
  const part = purgeLeft(owner) ?? 'all'
  let noted = notePurge(owner, part)                 // first: a tab closed halfway still has it written down
  // 'idb': the keys went already, or the account signed in again and they are its own now
  const reopened = owner === currentUid() && spaceOf(owner) !== 'closed'
  const keys = part === 'idb' || reopened || wipeKeys(owner)
  if (keys && part === 'all') noted = notePurge(owner, 'idb')
  let rows = purging.get(owner)
  if (!rows) {
    rows = hasIdb() ? purgeAccount(owner).then(() => true, () => false) : Promise.resolve(false)
    if (hasIdb()) { const mine = rows; purging.set(owner, mine); void mine.finally(() => { if (purging.get(owner) === mine) purging.delete(owner) }) }
  }
  return rows.then((gone): PurgeResult => {
    if (keys && gone) { notePurge(owner, null); return 'erased' }
    return noted ? 'pending' : 'unrecorded'
  })
}
/** Every erasure still waiting (this tab's and the ones written down): at the start, at each sign-in or out. */
export async function retryPurges(): Promise<void> {
  for (const uid of unfinishedPurges()) if (uid !== currentUid() || spaceOf(uid) === 'closed') await purgeHistory(uid)
}
onUserPurge(owner => { if (loaded?.owner === owner) loaded = null; notePurge(owner, 'all'); void purgeHistory(owner) })
void retryPurges()       // before anybody signs in

export function loadSessions(kind: SessionKind, owner: Uid | null = currentUid()): SavedSession[] {
  // Revive Date objects inside the hand records (JSON stored them as strings).
  return readRaw(owner, kind).map(s => ({ ...s, hands: (s.hands ?? []).map(h => ({ ...h, date: new Date(h.date) })) }))
}

export function saveSession(
  kind: SessionKind,
  meta: Omit<SavedSession, 'id' | 'kind' | 'date' | 'hands'>,
  hands: HandHistoryRecord[],
  owner: Uid | null = currentUid(),
): SavedSession | null {
  if (owner === null || spaceOf(owner) === 'closed') return null        // no known owner, or an account deleted meanwhile
  const highlights = hands.filter(isHighlightHand)
  if (highlights.length === 0) return null // nothing worth keeping
  const session: SavedSession = { id: Date.now(), kind, date: new Date().toISOString(), hands: highlights, ...meta, o: newOpId() }
  let where: 'idb' | 'local' | false | Promise<'idb' | 'local' | false>
  if (hasIdb()) { hold(owner, KEY[kind], [session, ...heldFor(owner, KEY[kind])]); where = store(owner, kind, session) }      // shown at once, stored behind
  else {
    where = writeRaw(owner, kind, [session, ...readLocal(owner, kind)]) ? 'local' : false
    if (!where) hold(owner, KEY[kind], [session, ...heldFor(owner, KEY[kind])])
  }
  // with its operation in the outbox: the sender sends it. Without one (no IndexedDB, or it refused): once, directly
  const local = Promise.resolve(where).then(w => w !== false)
  const push = Promise.resolve(where).then(w => { if (w === 'idb') { kick(owner); return true } return pushSession(owner, kind, session) })
  trackPush(owner, session.id, push)
  // the cloud only takes the last hands: without the local copy, a long session is NOT safe there
  void Promise.all([push, local]).then(([sent, safe]) => { if (!safe && heldFor(owner, KEY[kind]).includes(session)) tellSave(owner, itemOf(session.id), !sent ? 'lost' : session.hands.length > CLOUD_MAX_HANDS ? 'partial' : 'cloud') })
  return session
}

export function deleteSession(kind: SessionKind, id: number, owner: Uid | null = currentUid()): void {
  if (owner === null) return
  // the other format has a session with that id: only this one goes (see Mark)
  const other: SessionKind = kind === 'cash' ? 'tournament' : 'cash'
  const mark: Mark = readRaw(owner, other).some(s => s.id === id) ? scopedMark(kind, id) : id
  noteDeleted(owner, [...localDeleted(owner).filter(x => x !== mark), mark])
  hold(owner, KEY[kind], heldFor<SavedSession>(owner, KEY[kind]).filter(s => s.id !== id))
  settleSave(owner, itemOf(id))
  reconcile(owner)
  // IndexedDB has it: its cloud deletion is queued (sent by the sender, after a creation still on its way); else directly
  if (hasIdb()) void unstore(owner, kind, id, mark).then(ok => { if (ok) kick(owner); else void deleteRemoteSession(owner, id, kind) })
  else void deleteRemoteSession(owner, id, kind)
}

/**
 * Give proven old sessions back (lib/legacyMigration.ts). A session the space
 * already has is left as it is, a deleted one stays deleted, and when the list is full the old one
 * waits outside instead of pushing another out. One result per session.
 */
export function restoreSessions(owner: Uid, kind: SessionKind, old: SavedSession[]): RestoreResult[] {
  const merge = (batch: SavedSession[]): RestoreResult[] => {
    const list = [...readRaw(owner, kind)], mine = [...readLocal(owner, kind)], gone = new Set(deletedIds(owner))
    let changed = false
    const out = batch.map((s): RestoreResult => {
      if (isGone(gone, { id: s.id, kind })) return 'deleted'
      if (list.some(x => x.id === s.id)) return 'present'
      if (list.length >= MAX_SESSIONS) return 'noRoom'
      const back: SavedSession = { id: s.id, kind, date: s.date, title: s.title, subtitle: s.subtitle, resultBB: s.resultBB, ...(s.currency ? { currency: s.currency } : {}), hands: s.hands }
      list.push(back); mine.push(back)
      changed = true
      return 'restored'
    })
    if (!changed) return out
    mine.sort(newestFirst)
    if (!writeUserSpare(owner, KEY[kind], mine)) return out.map(r => (r === 'restored' ? 'failed' : r))
    release(owner, kind, mine)
    return out
  }
  const recent = old.map((s, i) => ({ s, i })).sort((a, b) => new Date(b.s.date).getTime() - new Date(a.s.date).getTime())
  let res = merge(recent.map(x => x.s))
  // too big all at once → as many as fit, most recent first
  if (res.includes('failed') && recent.length > 1) { let full = false; res = recent.map(x => { if (full) return 'failed'; const r = merge([x.s])[0]; full = r === 'failed'; return r }) }
  const l = loadedFor(owner)
  if (l && res.includes('restored')) void ready(owner).then(() => takeIn(l)).catch(() => { /* it stays where it is: next time */ })
  const out: RestoreResult[] = []
  recent.forEach((x, n) => { out[x.i] = res[n] })
  return out
}

// ── Cloud mirror ────────────────────────────────────────────────────────────
// Uploads still on their way: a deletion waits for its own, else the row would land AFTER the
// delete and come back with the next pull.
const pushing = new Map<string, Promise<unknown>>()
function trackPush(owner: Uid, id: number, push: Promise<unknown>): void {
  const k = `${owner}|${id}`
  pushing.set(k, push)
  void push.finally(() => pushing.delete(k))
}

/** True only when the server has it. supabase-js RETURNS its errors (RLS, network…), it doesn't throw. */
async function pushSession(uid: Uid, kind: SessionKind, s: SavedSession): Promise<boolean> {
  if (isGone(new Set(deletedIds(uid)), { id: s.id, kind })) return false
  // insert-if-absent + read back (cloudSender): a contradictory row already there is neither overwritten nor reported as ours
  return directSession(uid, { ...s, kind })
}

async function deleteRemoteSession(uid: Uid | null, id: number, kind: SessionKind): Promise<void> {
  await pushing.get(`${uid}|${id}`)
  const db = await directFor(uid)
  if (!db) return
  // that format only: a row of the other format with the same id is not this session
  try { await db.from('sessions').delete().eq('user_id', uid).eq('id', id).eq('kind', kind) } catch { /* ignore */ }
}

/**
 * Merge the account's cloud history into the local store (union by id, newest
 * first). Called after sign-in; safe to call repeatedly. Emits HISTORY_SYNCED_EVENT
 * when something actually changed.
 */
export async function pullSessionsFromCloud(): Promise<void> {
  const uid = currentUid(), ep = currentEpoch()
  const l = loadedFor(uid)
  if (uid !== null && l) { await ready(uid); await takeIn(l).catch(() => { /* no room there */ }) }
  if (!isCurrent(uid, ep)) return
  reconcile(uid)                                // room again? (no network needed for that)
  if (!await signedInAs(uid)) return
  let news = false
  for (const kind of KINDS) {
    try {
      const { data, error } = await supabase.from('sessions')
        .select('id,played_at,title,subtitle,result_bb,currency,hands')
        .eq('user_id', uid).eq('kind', kind)
        .order('played_at', { ascending: false })
        .limit(CLOUD_MAX_SESSIONS)
      if (!isCurrent(uid, ep)) return            // the account changed: the new sign-in runs its own pull
      if (error || !data) continue
      const local = new Set(readRaw(uid, kind).map(s => s.id)), gone = new Set(deletedIds(uid))
      const incoming: SavedSession[] = data
        .filter(r => !local.has(Number(r.id)) && !isGone(gone, { id: Number(r.id), kind }))
        .map(r => ({
          id: Number(r.id), kind, date: r.played_at as string,
          title: (r.title as string) ?? '', subtitle: (r.subtitle as string) ?? '',
          resultBB: Number(r.result_bb) || 0,
          currency: (r.currency as string | null) ?? undefined,
          hands: (r.hands as HandHistoryRecord[]) ?? [],
        }))
      if (incoming.length === 0) continue
      const stored = l ? await putSessions(uid, incoming, alive(uid)).catch(() => null) : null
      if (stored) { if (stored.length) await changed(uid, stored); continue }
      if (!isCurrent(uid, ep)) return
      if (writeRaw(uid, kind, [...readLocal(uid, kind), ...incoming].sort(newestFirst))) news = true
    } catch { /* offline — keep the local store as-is */ }
  }
  if (news) announce()
}
