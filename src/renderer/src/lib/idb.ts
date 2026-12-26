// ─────────────────────────────────────────────────────────────────────────────
// The app's IndexedDB: opening, versions, transactions. No React, no business rule.
// Everything here REJECTS when the browser can't do it: the callers have their own fallback.
//
// Schema changes must stay ADDITIVE (new stores / indexes only): a tab still running the previous
// version opens the newer database as it is.
// ─────────────────────────────────────────────────────────────────────────────
export const DB_NAME = 'yourpoker'
export const DB_VERSION = 2
/** A browser may never answer (another tab blocks the upgrade, broken profile…): the player doesn't wait for it. */
const OPEN_MS = 4000
/** …nor again at every operation that follows. */
const MUTE_MS = 30_000
let muteUntil = 0
const TX_MS = 20_000

const STORES: Record<string, (db: IDBDatabase) => void> = {
  // the accounts that may be written to: no row = deleted from this device
  accounts: db => { db.createObjectStore('accounts', { keyPath: 'uid' }) },
  // one row per VERSION of a session (`v`): contradictory ones live side by side
  sessions: db => { db.createObjectStore('sessions', { keyPath: ['uid', 'id', 'v'] }).createIndex('byDate', ['uid', 'kind', 'at']) },
  deleted: db => { db.createObjectStore('deleted', { keyPath: ['uid', 'id'] }) },
  // what the app wrote before the accounts had their own space; belongs to nobody (lib/legacyArchive.ts)
  archives: db => { db.createObjectStore('archives', { keyPath: ['key', 'sha'] }) },
  archiveLog: db => { db.createObjectStore('archiveLog', { keyPath: ['key', 'sha'] }) },
  // v2 — what the cloud must still get (lib/outboxDb.ts): by account; the due ones in order; the ones about one item
  outbox: db => {
    const s = db.createObjectStore('outbox', { keyPath: ['uid', 'op'] })
    s.createIndex('byDue', ['uid', 'state', 'due', 'seq'])
    s.createIndex('byTarget', ['uid', 'target'])
  },
}

export function hasIdb(): boolean { try { return typeof indexedDB !== 'undefined' && !!indexedDB } catch { return false } }

let opened: Promise<IDBDatabase> | null = null

function request(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, version)
    let late = false
    const timer = setTimeout(() => { late = true; muteUntil = Date.now() + MUTE_MS; reject(new Error('indexedDB: no answer')) }, OPEN_MS)
    r.onupgradeneeded = () => { for (const [name, create] of Object.entries(STORES)) if (!r.result.objectStoreNames.contains(name)) create(r.result) }
    r.onerror = () => { clearTimeout(timer); reject(r.error) }
    r.onsuccess = () => { clearTimeout(timer); if (late) { muteUntil = 0; r.result.close() } else resolve(r.result) }
  })
}

function openDb(): Promise<IDBDatabase> {
  if (opened) return opened
  const mine: Promise<IDBDatabase> = (async () => {
    if (!hasIdb()) throw new Error('indexedDB: none')
    if (Date.now() < muteUntil) throw new Error('indexedDB: no answer')
    const db = await request(DB_VERSION).catch(e => { if ((e as Error)?.name === 'VersionError') return request(); throw e })
    const forget = (): void => { if (opened === mine) opened = null }
    db.onversionchange = () => { forget(); db.close() }      // a newer version waits in another tab: let it through
    db.onclose = forget                                      // closed by the browser: the next call opens again
    return db
  })()
  opened = mine
  mine.catch(() => { if (opened === mine) opened = null })
  return mine
}
export async function closeDb(): Promise<void> { const was = opened; opened = null; muteUntil = 0; (await was?.catch(() => null))?.close() }

export const req = <T>(r: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })

/** One atomic transaction. Resolves only once the browser says it is COMPLETE; anything thrown inside
 *  undoes all of it. `work` may await nothing but requests of this very transaction. */
export type Work<T> = (store: (name: string) => IDBObjectStore) => Promise<T>
export type Runner = <T>(stores: string[], mode: 'readonly' | 'readwrite', work: Work<T>) => Promise<T>
const begin = (db: IDBDatabase, stores: string[], mode: 'readonly' | 'readwrite'): IDBTransaction => db.transaction(stores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
export async function tx<T>(stores: string[], mode: 'readonly' | 'readwrite', work: Work<T>): Promise<T> {
  let t: IDBTransaction
  try { t = begin(await openDb(), stores, mode) }
  catch (e) { if ((e as Error)?.name !== 'InvalidStateError') throw e; opened = null; t = begin(await openDb(), stores, mode) }      // the connection had just been closed
  return run(t, work)
}
/** The same, on a connection of its own (what another tab has: the benches use it). */
export const txOn = (db: IDBDatabase): Runner => (stores, mode, work) => Promise.resolve().then(() => run(begin(db, stores, mode), work))
function run<T>(t: IDBTransaction, work: Work<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let out: T, why: unknown
    const abort = (e: unknown): void => { why ??= e; try { t.abort() } catch { reject(why) } }
    const timer = setTimeout(() => abort(new Error('indexedDB: stuck')), TX_MS)
    t.oncomplete = () => { clearTimeout(timer); resolve(out) }
    t.onabort = () => { clearTimeout(timer); reject(why ?? t.error ?? new Error('indexedDB: aborted')) }
    work(n => t.objectStore(n)).then(v => { out = v }, abort)
  })
}
