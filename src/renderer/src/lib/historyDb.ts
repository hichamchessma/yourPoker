// ─────────────────────────────────────────────────────────────────────────────
// The accounts' session histories in IndexedDB: every session, whole. Pure storage — what is shown,
// the fallbacks and the cloud are historyStore's business.
//
// Every key starts with the account. A write needs the account's row (opened by a real sign-in,
// removed with the account) and `alive()`, asked inside the transaction: a late save can't bring a
// deleted account back. A deleted session stays out for good (`deleted`).
//
// The OUTBOX (lib/outboxDb.ts) moves in the same transactions: a session saved by the player and the operation
// that sends it are stored together or not at all; a deletion cancels its creations and queues its own; a more
// complete version takes over the operations of the one it replaces; an account's purge takes its queue with it.
// ─────────────────────────────────────────────────────────────────────────────
import { req, tx } from './idb'
import { absorb, covers, projectionPrint } from './sessionVersions'
import { cancelIn, isOpId, queueIn, retargetIn, type OpSpec } from './outboxDb'
import type { SavedSession, SessionKind } from './historyStore'
import type { Uid } from './userStorage'

interface Row { uid: Uid; id: number; v: number; kind: SessionKind; at: number; s: SavedSession }
interface Account { uid: Uid; /** Digest of the localStorage lists already taken in. */ taken?: Record<string, string>; seq?: number; [more: string]: unknown }
/** A deletion mark. No `kind` = every format of that id (as always); `kind` = only that one, when another format
 *  has the same id (see deleteSessions). */
interface Mark { uid: Uid; id: number; kind?: SessionKind }
type Alive = () => boolean
type Store = (name: string) => IDBObjectStore

const all = (uid: Uid, ...id: number[]): IDBKeyRange => IDBKeyRange.bound([uid, ...id], [uid, ...id, []])      // an array sorts after any number
async function account(store: Store, uid: Uid, alive: Alive): Promise<Account> {
  const a = await req<Account | undefined>(store('accounts').get(uid))
  if (!a || !alive()) throw new Error('history: closed')
  return a
}
const hides = (m: Mark | undefined, kind: SessionKind | undefined): boolean => !!m && (m.kind === undefined || kind === undefined || m.kind === kind)

/** Only from a real sign-in. */
export const openAccount = (uid: Uid, alive: Alive): Promise<Account> => tx(['accounts'], 'readwrite', async store => {
  const a = await req<Account | undefined>(store('accounts').get(uid))
  if (!alive()) throw new Error('history: closed')
  if (a) return a
  const made: Account = { uid }
  await req(store('accounts').put(made))
  return made
})

/** The operation that sends `s` (a session the player saved: its marker `o`). */
const sendSpec = (s: SavedSession, op: string, shadow: boolean): OpSpec => {
  const print = projectionPrint(s)
  return { op, kind: 'session.put', target: `s:${s.id}`, print, shadow, ref: { id: s.id, kind: s.kind, print } }
}

/** Store what is not there yet; returns it. A shorter copy never replaces a complete session, a
 *  contradictory one is kept beside it. `taken` is recorded in the same transaction.
 *  A session carrying a valid marker `o` (saved by the player, see historyStore.saveSession) gets its operation in the
 *  same transaction, once; nothing else creates one. The marker is not stored in the row. `shadow`: the direct path
 *  also sends it (lot 2.2.1). */
export async function putSessions(uid: Uid, list: SavedSession[], alive: Alive, taken?: Record<string, string>, opts: { shadow?: boolean } = {}): Promise<SavedSession[]> {
  const clean = JSON.parse(JSON.stringify(list)) as SavedSession[]      // dates as strings, like everywhere else on a disk
  const marked = new Map<SavedSession, string>()
  for (const s of clean) { if (isOpId(s.o)) marked.set(s, s.o); delete s.o }
  return tx(['accounts', 'sessions', 'deleted', 'outbox'], 'readwrite', async store => {
    const a = await account(store, uid, alive), added: SavedSession[] = []
    let next = a
    for (const s of clean) {
      if (hides(await req<Mark | undefined>(store('deleted').get([uid, s.id])), s.kind)) continue
      const rows = await req<Row[]>(store('sessions').getAll(all(uid, s.id))), was = rows.map(r => r.s), now = absorb(was, s)
      if (now !== was) {
        for (const r of rows) if (!now.includes(r.s)) {
          await retargetIn(store, uid, s.id, s.kind, projectionPrint(r.s), projectionPrint(s))      // its operations now send the complete one
          await req(store('sessions').delete([uid, r.id, r.v]))
        }
        const row: Row = { uid, id: s.id, v: Math.max(0, ...rows.map(r => r.v)) + 1, kind: s.kind, at: Date.parse(s.date) || 0, s }
        await req(store('sessions').put(row))
        added.push(s)
      }
      const op = marked.get(s)
      // queued NOW, before the next version of the list can replace this row (its retargetIn must find the operation)
      if (op) next = (await queueIn(store, next, [sendSpec(now !== was ? s : now.find(x => covers([x], s)) ?? s, op, !!opts.shadow)])).account as Account      // the version that covers it
    }
    if (taken || next !== a) await req(store('accounts').put(taken ? { ...next, taken: { ...next.taken, ...taken } } : next))
    return added
  })
}

/** A deletion by the player: `id` (every format) or `{ id, kind }`. When another format has rows with that id, only
 *  `kind` goes and the mark says so — two sessions that share an id are never erased together.
 *  `only`: limited to that format whatever IndexedDB holds (the device saw the other one elsewhere).
 *  `queue`: its creations are cancelled and the deletion is queued for the cloud, in the same transaction.
 *  Returns the ids whose mark ended up limited to one format. */
export const deleteSessions = (uid: Uid, items: Array<number | { id: number; kind: SessionKind; only?: boolean }>, alive: Alive, opts: { queue?: boolean } = {}): Promise<number[]> => tx(['accounts', 'sessions', 'deleted', 'outbox'], 'readwrite', async store => {
  const a = await account(store, uid, alive), scoped: number[] = [], specs: OpSpec[] = []
  for (const it of items) {
    const id = typeof it === 'number' ? it : it.id, wanted = typeof it === 'number' ? undefined : it.kind
    const rows = await req<Row[]>(store('sessions').getAll(all(uid, id))), was = await req<Mark | undefined>(store('deleted').get([uid, id]))
    // already deleted here (every format, or this one): its cloud deletion was queued then — never again
    // (historyStore takes the localStorage marks in at every start, a confirmed deletion must stay settled)
    const already = !!was && (was.kind === undefined || was.kind === wanted)
    const other = wanted !== undefined && rows.some(r => (r.s.kind ?? r.kind) !== wanted)
    // already every format, or now both formats: no limit; another format still there: this one only
    const only = typeof it !== 'number' && !!it.only      // the device already saw the other format behind that id
    const kind = wanted === undefined || (was && (was.kind === undefined || was.kind !== wanted)) ? undefined : other || only || was?.kind === wanted ? wanted : undefined
    await req(store('deleted').put(kind === undefined ? { uid, id } : { uid, id, kind }))
    if (kind !== undefined) scoped.push(id)
    for (const r of rows) if (kind === undefined || (r.s.kind ?? r.kind) === kind) await req(store('sessions').delete([uid, r.id, r.v]))
    if (!opts.queue || already) continue
    const { mayBeThere, neverLeft, inFlight } = await cancelIn(store, uid, `s:${id}`, kind ?? null)
    // the cloud may have it (an older save, a pull, another path…) unless its only creations never left this device
    if (neverLeft > 0 && !mayBeThere) continue
    // a creation on its way: the deletion goes after it (claim waits while its reservation runs)
    specs.push({ kind: 'session.delete', target: `s:${id}`, print: `del:${kind ?? wanted ?? '*'}`, del: { id, kind: kind ?? wanted ?? null }, ...(inFlight[0] ? { after: inFlight[0].op } : {}) })
  }
  const { account: next } = await queueIn(store, a, specs)
  if (next !== a) await req(store('accounts').put(next))
  return scoped
})

/** The row an operation sends (same id, format and cloud projection), or null: deleted, or replaced by a version
 *  that sends something else. Read by the sender, outside any transaction it keeps open. */
export const rowFor = (uid: Uid, ref: { id: number; kind: SessionKind; print: string }): Promise<SavedSession | null> => tx(['sessions', 'deleted'], 'readonly', async store => {
  if (hides(await req<Mark | undefined>(store('deleted').get([uid, ref.id])), ref.kind)) return null
  const rows = await req<Row[]>(store('sessions').getAll(all(uid, ref.id)))
  return rows.map(r => r.s).find(s => (s.kind ?? ref.kind) === ref.kind && projectionPrint({ ...s, kind: ref.kind }) === ref.print) ?? null
})

/** Marks as historyStore reads them: an id (every format) or 'kind:id' (one format). */
export type GoneMark = number | string
export interface History { lists: Record<SessionKind, SavedSession[]>; gone: GoneMark[] }
/** The `limit` most recent sessions of each kind, newest first. */
export const readHistory = (uid: Uid, limit: number): Promise<History> => tx(['sessions', 'deleted'], 'readonly', async store => {
  const newest = async (kind: SessionKind): Promise<SavedSession[]> => {
    const keys = await req(store('sessions').index('byDate').getAllKeys(IDBKeyRange.bound([uid, kind], [uid, kind, []])))      // keys alone: an old history costs nothing
    const rows = await Promise.all(keys.slice(-limit).reverse().map(k => req<Row>(store('sessions').get(k))))
    return rows.map(r => r.s)
  }
  const [tournament, cash, marks] = await Promise.all([newest('tournament'), newest('cash'), req<Mark[]>(store('deleted').getAll(all(uid)))])
  return { lists: { tournament, cash }, gone: marks.map(m => (m.kind ? `${m.kind}:${m.id}` : m.id)) }
})

/** Everything about ONE account, its outbox included. The other accounts and the archives are not touched. */
export const purgeAccount = (uid: Uid): Promise<void> => tx(['accounts', 'sessions', 'deleted', 'outbox'], 'readwrite', async store => {
  await req(store('accounts').delete(uid))
  await req(store('sessions').delete(all(uid)))
  await req(store('deleted').delete(all(uid)))
  await req(store('outbox').delete(IDBKeyRange.bound([uid], [uid, []])))
})
