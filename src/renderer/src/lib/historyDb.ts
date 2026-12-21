// ─────────────────────────────────────────────────────────────────────────────
// The accounts' session histories in IndexedDB: every session, whole. Pure storage — what is shown,
// the fallbacks and the cloud are historyStore's business.
//
// Every key starts with the account. A write needs the account's row (opened by a real sign-in,
// removed with the account) and `alive()`, asked inside the transaction: a late save can't bring a
// deleted account back. A deleted session stays out for good (`deleted`).
// ─────────────────────────────────────────────────────────────────────────────
import { req, tx } from './idb'
import { absorb } from './sessionVersions'
import type { SavedSession, SessionKind } from './historyStore'
import type { Uid } from './userStorage'

interface Row { uid: Uid; id: number; v: number; kind: SessionKind; at: number; s: SavedSession }
interface Account { uid: Uid; /** Digest of the localStorage lists already taken in. */ taken?: Record<string, string> }
type Alive = () => boolean
type Store = (name: string) => IDBObjectStore

const all = (uid: Uid, ...id: number[]): IDBKeyRange => IDBKeyRange.bound([uid, ...id], [uid, ...id, []])      // an array sorts after any number
async function account(store: Store, uid: Uid, alive: Alive): Promise<Account> {
  const a = await req<Account | undefined>(store('accounts').get(uid))
  if (!a || !alive()) throw new Error('history: closed')
  return a
}

/** Only from a real sign-in. */
export const openAccount = (uid: Uid, alive: Alive): Promise<Account> => tx(['accounts'], 'readwrite', async store => {
  const a = await req<Account | undefined>(store('accounts').get(uid))
  if (!alive()) throw new Error('history: closed')
  if (a) return a
  const made: Account = { uid }
  await req(store('accounts').put(made))
  return made
})

/** Store what is not there yet; returns it. A shorter copy never replaces a complete session, a
 *  contradictory one is kept beside it. `taken` is recorded in the same transaction. */
export async function putSessions(uid: Uid, list: SavedSession[], alive: Alive, taken?: Record<string, string>): Promise<SavedSession[]> {
  const clean = JSON.parse(JSON.stringify(list)) as SavedSession[]      // dates as strings, like everywhere else on a disk
  return tx(['accounts', 'sessions', 'deleted'], 'readwrite', async store => {
    const a = await account(store, uid, alive), added: SavedSession[] = []
    for (const s of clean) {
      if (await req(store('deleted').getKey([uid, s.id])) !== undefined) continue
      const rows = await req<Row[]>(store('sessions').getAll(all(uid, s.id))), was = rows.map(r => r.s), now = absorb(was, s)
      if (now === was) continue
      for (const r of rows) if (!now.includes(r.s)) await req(store('sessions').delete([uid, r.id, r.v]))
      const row: Row = { uid, id: s.id, v: Math.max(0, ...rows.map(r => r.v)) + 1, kind: s.kind, at: Date.parse(s.date) || 0, s }
      await req(store('sessions').put(row))
      added.push(s)
    }
    if (taken) await req(store('accounts').put({ ...a, taken: { ...a.taken, ...taken } }))
    return added
  })
}

export const deleteSessions = (uid: Uid, ids: number[], alive: Alive): Promise<void> => tx(['accounts', 'sessions', 'deleted'], 'readwrite', async store => {
  await account(store, uid, alive)
  for (const id of ids) { await req(store('deleted').put({ uid, id })); await req(store('sessions').delete(all(uid, id))) }
})

export interface History { lists: Record<SessionKind, SavedSession[]>; gone: number[] }
/** The `limit` most recent sessions of each kind, newest first. */
export const readHistory = (uid: Uid, limit: number): Promise<History> => tx(['sessions', 'deleted'], 'readonly', async store => {
  const newest = async (kind: SessionKind): Promise<SavedSession[]> => {
    const keys = await req(store('sessions').index('byDate').getAllKeys(IDBKeyRange.bound([uid, kind], [uid, kind, []])))      // keys alone: an old history costs nothing
    const rows = await Promise.all(keys.slice(-limit).reverse().map(k => req<Row>(store('sessions').get(k))))
    return rows.map(r => r.s)
  }
  const [tournament, cash, marks] = await Promise.all([newest('tournament'), newest('cash'), req(store('deleted').getAllKeys(all(uid)))])
  return { lists: { tournament, cash }, gone: marks.map(k => (k as [string, number])[1]) }
})

/** Everything about ONE account. The other accounts and the archives are not touched. */
export const purgeAccount = (uid: Uid): Promise<void> => tx(['accounts', 'sessions', 'deleted'], 'readwrite', async store => {
  await req(store('accounts').delete(uid))
  await req(store('sessions').delete(all(uid)))
  await req(store('deleted').delete(all(uid)))
})
