// ─────────────────────────────────────────────────────────────────────────────
// The OUTBOX: what the player produced and the cloud must get, kept in IndexedDB until it is settled.
// Pure storage (no network, no React): the sender (phase 2.2.2) reserves an operation, sends it OUTSIDE
// any transaction, then confirms it — only if the operation is still the one it reserved.
//
// IDENTITIES, never mixed:
//   the DATA     `target` 's:<id>' (a session, the server key) · 'p:<kind>:<µs>' (a score, lib/instant.ts)
//   its CONTENT  `print`  (sessions: the cloud projection, sessionVersions.ts; scores: their values)
//   the OPERATION `op`    (128 random bits) — and its VERSION `rev`, +1 at every reservation or change
// Per account (`uid` first in every key); an operation is only ever written while the account's row exists,
// in the same transaction (`account()`): a late callback can't bring a deleted account's queue back.
//
// Only a closed list of fields is ever stored (`record`): no token, no header, no password, nothing else.
// An operation of an unknown kind or format (a newer app) is left exactly as it is.
// ─────────────────────────────────────────────────────────────────────────────
import { req, tx, type Runner } from './idb'
import type { SessionKind } from './historyStore'
import type { Uid } from './userStorage'

export const OP_FMT = 1
export type OpKind = 'session.put' | 'session.delete' | 'perf.put'
const KINDS: OpKind[] = ['session.put', 'session.delete', 'perf.put']
/** ready = to send · cancelled = a creation made useless (may have left: never sent again) · conflict / blocked =
 *  kept until resolved or purged, never sent again by themselves · kept = a score the cloud has, whose only durable
 *  copy on this device is this row (it goes once the score is back in its list). */
export type OpState = 'ready' | 'cancelled' | 'conflict' | 'blocked' | 'kept'

export interface SessionRef { id: number; kind: SessionKind; print: string }
export interface PerfBody { kind: SessionKind; date: string; score: number; grade: string; decisions: number }
export interface OutboxOp {
  uid: Uid; op: string; fmt: number; kind: OpKind; target: string; print: string
  seq: number; rev: number; state: OpState; due: number; attempts: number; createdAt: number
  lease?: { by: string; until: number }
  /** An operation that must be settled first (a deletion waits for a creation that may be in flight). */
  after?: string
  lastError?: string
  /** Also sent by the previous, direct path (lot 2.2.1): the server MAY have it even if never reserved here. */
  shadow?: true
  ref?: SessionRef        // session.put: the IndexedDB row it sends (by content, kept in step by putSessions)
  body?: PerfBody         // perf.put: its own copy
  del?: { id: number; kind: SessionKind | null }      // session.delete: null = every format of that id
}
/** What a caller asks for; the rest is filled in here. */
export interface OpSpec { op?: string; kind: OpKind; target: string; print: string; due?: number; after?: string; shadow?: boolean; ref?: SessionRef; body?: PerfBody; del?: OutboxOp['del'] }
export interface Claim { op: string; rev: number; print: string; kind: OpKind; attempts: number; ref?: SessionRef; body?: PerfBody; del?: OutboxOp['del'] }

type Store = (name: string) => IDBObjectStore
type Alive = () => boolean
interface Account { uid: Uid; seq?: number; [more: string]: unknown }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
/** A marker written with the data (localStorage, history_pending) proves an operation was meant: only this shape counts. */
export const isOpId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export function newOpId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (typeof c?.randomUUID === 'function') return c.randomUUID()
  const b = new Uint8Array(16); c!.getRandomValues(b); b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const all = (uid: Uid): IDBKeyRange => IDBKeyRange.bound([uid], [uid, []])
const known = (o: OutboxOp): boolean => o.fmt === OP_FMT && KINDS.includes(o.kind)
const str = (v: unknown): string => String(v)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const kindOf = (v: unknown): SessionKind => (v === 'tournament' ? 'tournament' : 'cash')

/** The stored record: these fields and nothing else, whatever the spec carried. */
function record(uid: Uid, s: OpSpec, seq: number, now: number): OutboxOp {
  const o: OutboxOp = { uid, op: s.op ?? newOpId(), fmt: OP_FMT, kind: s.kind, target: str(s.target), print: str(s.print), seq, rev: 0, state: 'ready', due: s.due ?? now, attempts: 0, createdAt: now }
  if (s.after) o.after = str(s.after)
  if (s.shadow) o.shadow = true
  if (s.ref) o.ref = { id: num(s.ref.id), kind: kindOf(s.ref.kind), print: str(s.ref.print) }
  if (s.body) o.body = { kind: kindOf(s.body.kind), date: str(s.body.date), score: num(s.body.score), grade: str(s.body.grade), decisions: num(s.body.decisions) }
  if (s.del) o.del = { id: num(s.del.id), kind: s.del.kind === null ? null : kindOf(s.del.kind) }
  return o
}

async function account(store: Store, uid: Uid, alive: Alive): Promise<Account> {
  const a = await req<Account | undefined>(store('accounts').get(uid))
  if (!a || !alive()) throw new Error('outbox: closed')
  return a
}
const opsOfIn = (store: Store, uid: Uid): Promise<OutboxOp[]> => req<OutboxOp[]>(store('outbox').getAll(all(uid)))
const byTarget = (store: Store, uid: Uid, target: string): Promise<OutboxOp[]> => req<OutboxOp[]>(store('outbox').index('byTarget').getAll([uid, target]))

/** INSIDE a transaction that holds 'accounts' and 'outbox', with the account's row already read. Writes the
 *  operations that are not there yet (same op id, or same data, kind and content still pending) with the next
 *  numbers of the account's sequence. Returns the account as it must be written back (seq moved), and what was made. */
export async function queueIn(store: Store, a: Account, specs: OpSpec[], now = Date.now()): Promise<{ account: Account; made: OutboxOp[] }> {
  let seq = a.seq ?? 0
  const made: OutboxOp[] = []
  for (const s of specs) {
    if (s.op && await req(store('outbox').get([a.uid, s.op])) !== undefined) continue
    const twins = await byTarget(store, a.uid, s.target)
    if (twins.some(o => o.kind === s.kind && o.print === s.print && o.state !== 'cancelled')) continue
    const o = record(a.uid, s, ++seq, now)
    await req(store('outbox').put(o))
    made.push(o)
  }
  return { account: seq === (a.seq ?? 0) ? a : { ...a, seq }, made }
}

/** INSIDE a transaction: the creations of `target` (a given format, or all) are made useless. One that never
 *  left and that no other path sent goes; one that may have left is kept as 'cancelled' (never sent again).
 *  Returns whether the server may have it, and the reservations still running. */
export async function cancelIn(store: Store, uid: Uid, target: string, kind: SessionKind | null): Promise<{ mayBeThere: boolean; neverLeft: number; inFlight: OutboxOp[] }> {
  let mayBeThere = false, neverLeft = 0
  const inFlight: OutboxOp[] = []
  for (const o of await byTarget(store, uid, target)) {
    if (o.kind !== 'session.put' || !known(o) || (kind !== null && o.ref?.kind !== kind)) continue
    if (o.state === 'cancelled') { mayBeThere = true; if (o.lease) inFlight.push(o); continue }
    if (o.attempts === 0 && !o.shadow && o.state === 'ready') { await req(store('outbox').delete([uid, o.op])); neverLeft++; continue }
    mayBeThere = true
    if (o.lease) inFlight.push(o)
    await req(store('outbox').put({ ...o, state: 'cancelled', rev: o.rev + 1 }))
  }
  return { mayBeThere, neverLeft, inFlight }
}

/** INSIDE a transaction: a version of a session replaced by a more complete one — the operations that sent the
 *  old one now send the new one (a new revision: an answer about the old content can't confirm it). */
export async function retargetIn(store: Store, uid: Uid, id: number, kind: SessionKind, from: string, to: string): Promise<void> {
  if (from === to) return
  for (const o of await byTarget(store, uid, `s:${id}`)) {
    if (o.kind !== 'session.put' || o.ref?.kind !== kind || o.ref.print !== from) continue
    const next: OutboxOp = { ...o, print: to, ref: { ...o.ref, print: to }, rev: o.rev + 1 }
    delete next.lease
    await req(store('outbox').put(next))
  }
}

// ── standalone operations ──
/** Operations for an account whose row exists and that is still alive. */
export const enqueue = (uid: Uid, specs: OpSpec[], alive: Alive, on: Runner = tx): Promise<OutboxOp[]> => on(['accounts', 'outbox'], 'readwrite', async store => {
  const a = await account(store, uid, alive)
  const { account: next, made } = await queueIn(store, a, specs)
  if (next !== a) await req(store('accounts').put(next))
  return made
})

/** Every operation of the account (any state, any format). */
export const opsOf = (uid: Uid): Promise<OutboxOp[]> => tx(['outbox'], 'readonly', store => opsOfIn(store, uid))

/** The account's operations that can be sent now, by due time then sequence (index byDue: only the due ones are read,
 *  in pages): ready, of a known kind and format, not reserved, not waiting for another one still in flight. */
const PAGE = 50
async function sendable(store: Store, uid: Uid, now: number, limit: number): Promise<OutboxOp[]> {
  const out: OutboxOp[] = []
  let lower: unknown[] = [uid, 'ready', -Infinity], open = false
  for (;;) {
    const page = await req<OutboxOp[]>(store('outbox').index('byDue').getAll(IDBKeyRange.bound(lower, [uid, 'ready', now, []], open, false), PAGE))
    for (const o of page) {
      if (!known(o) || (o.lease && o.lease.until > now)) continue
      if (o.after) { const dep = await req<OutboxOp | undefined>(store('outbox').get([uid, o.after])); if (dep && (dep.lease?.until ?? 0) > now) continue }
      out.push(o)
      if (out.length >= limit) return out
    }
    if (page.length < PAGE) return out
    const last = page[page.length - 1]; lower = [uid, 'ready', last.due, last.seq]; open = true
  }
}
export const dueOps = (uid: Uid, now = Date.now(), limit = 50): Promise<OutboxOp[]> => tx(['outbox'], 'readonly', store => sendable(store, uid, now, limit))

/** Reserve the next sendable operation for `tab` until `now + leaseMs`. Null = nothing to do. */
export const claim = (uid: Uid, tab: string, leaseMs: number, now = Date.now(), on: Runner = tx): Promise<Claim | null> => on(['outbox'], 'readwrite', async store => {
  const [o] = await sendable(store, uid, now, 1)
  if (!o) return null
  const next: OutboxOp = { ...o, rev: o.rev + 1, attempts: o.attempts + 1, lease: { by: tab, until: now + leaseMs } }
  await req(store('outbox').put(next))
  return { op: next.op, rev: next.rev, print: next.print, kind: next.kind, attempts: next.attempts, ref: next.ref, body: next.body, del: next.del }
})

/** Still the operation `c` reserved — same revision, same content, reserved by `tab`, reservation not over? */
const holdsClaim = (o: OutboxOp | undefined, c: Pick<Claim, 'op' | 'rev' | 'print'>, tab: string, now: number): o is OutboxOp =>
  !!o && o.rev === c.rev && o.print === c.print && o.lease?.by === tab && o.lease.until > now

/** The cloud has it. Only for the very reservation: an older answer changes nothing ('stale'). `keep` (scores): the row
 *  stays as the device's durable copy ('kept'). A confirmed deletion also lets go of the creations it cancelled. */
export const confirm = (uid: Uid, c: Pick<Claim, 'op' | 'rev' | 'print'>, tab: string, opts: { keep?: boolean } = {}, now = Date.now(), on: Runner = tx): Promise<'done' | 'kept' | 'stale'> => on(['outbox'], 'readwrite', async store => {
  const o = await req<OutboxOp | undefined>(store('outbox').get([uid, c.op]))
  if (!holdsClaim(o, c, tab, now)) return 'stale'
  if (opts.keep && o.kind === 'perf.put') {
    const next: OutboxOp = { ...o, state: 'kept', rev: o.rev + 1 }
    delete next.lease
    await req(store('outbox').put(next))
    return 'kept'
  }
  await req(store('outbox').delete([uid, o.op]))
  if (o.kind === 'session.delete') for (const x of await byTarget(store, uid, o.target)) if (x.kind === 'session.put' && x.state === 'cancelled' && (o.del?.kind == null || x.ref?.kind === o.del.kind)) await req(store('outbox').delete([uid, x.op]))
  return 'done'
})

/** Not confirmed: try again at `retryAt`, or keep it aside ('conflict' / 'blocked'). Only for the very reservation. */
export const settle = (uid: Uid, c: Pick<Claim, 'op' | 'rev'>, tab: string, outcome: { retryAt: number; error?: string } | { state: 'conflict' | 'blocked'; error?: string }, now = Date.now(), on: Runner = tx): Promise<'done' | 'stale'> => on(['outbox'], 'readwrite', async store => {
  const o = await req<OutboxOp | undefined>(store('outbox').get([uid, c.op]))
  if (!o || o.rev !== c.rev || o.lease?.by !== tab || o.lease.until <= now) return 'stale'      // a run-out reservation: another tab may hold it
  const next: OutboxOp = { ...o, rev: o.rev + 1, ...('state' in outcome ? { state: outcome.state } : { due: Math.max(now, outcome.retryAt) }) }
  if (outcome.error) next.lastError = str(outcome.error).slice(0, 40)
  delete next.lease
  await req(store('outbox').put(next))
  return 'done'
})

/** When the next operation of the account can be sent (its due time, or the end of another tab's reservation);
 *  null = nothing waits. The sender's timer. */
export const nextDue = (uid: Uid): Promise<number | null> => tx(['outbox'], 'readonly', async store => {
  const ready = await req<OutboxOp[]>(store('outbox').index('byDue').getAll(IDBKeyRange.bound([uid, 'ready', -Infinity], [uid, 'ready', Infinity, []])))
  const at: number[] = []
  for (const o of ready) {
    if (!known(o)) continue
    const dep = o.after ? await req<OutboxOp | undefined>(store('outbox').get([uid, o.after])) : undefined
    at.push(Math.max(o.due, o.lease?.until ?? 0, dep?.lease?.until ?? 0))      // a deletion waits for the creation in flight
  }
  return at.length ? Math.min(...at) : null
})

/** The network is back: what waits for a later retry is due now (attempts kept, reservations untouched). */
export const hasten = (uid: Uid, now = Date.now()): Promise<number> => tx(['outbox'], 'readwrite', async store => {
  let n = 0
  for (const o of await req<OutboxOp[]>(store('outbox').index('byDue').getAll(IDBKeyRange.bound([uid, 'ready', now, []], [uid, 'ready', Infinity, []], true)))) {
    if (!known(o)) continue
    await req(store('outbox').put({ ...o, due: now })); n++      // not reserved (its due time is still ahead)
  }
  return n
})

/** `tab` is done with `op`, whatever became of it meanwhile (a stale answer): its reservation ends now, so what waits
 *  for it (a deletion after a creation) can go. Nothing else changes. */
export const release = (uid: Uid, op: string, tab: string, on: Runner = tx): Promise<void> => on(['outbox'], 'readwrite', async store => {
  const o = await req<OutboxOp | undefined>(store('outbox').get([uid, op]))
  if (!o || o.lease?.by !== tab) return
  const next: OutboxOp = { ...o }
  delete next.lease
  await req(store('outbox').put(next))
})

/** The creations of a session made useless (see cancelIn), without deleting it. */
export const cancelFor = (uid: Uid, target: string, kind: SessionKind | null, alive: Alive): Promise<{ mayBeThere: boolean }> => tx(['accounts', 'outbox'], 'readwrite', async store => {
  await account(store, uid, alive)
  return { mayBeThere: (await cancelIn(store, uid, target, kind)).mayBeThere }
})

/** Score operations whose very score (same instant, same values) the cloud was shown to have, and that are not
 *  reserved: settled, nothing left to send or keep (lib/perfStore.ts decides when). */
export const dropPerf = (uid: Uid, items: Array<{ target: string; print: string }>, now = Date.now(), states?: OpState[]): Promise<number> => tx(['outbox'], 'readwrite', async store => {
  let n = 0
  for (const it of items) for (const o of await byTarget(store, uid, it.target)) {
    if (o.kind !== 'perf.put' || !known(o) || o.print !== it.print || (o.lease && o.lease.until > now) || (states && !states.includes(o.state))) continue
    await req(store('outbox').delete([uid, o.op])); n++
  }
  return n
})

/** Operations of an account this device no longer has (its row removed — by a purge of an older app version
 *  that had no outbox). An account merely signed out keeps its row, hence its operations. */
export const sweepOrphans = (): Promise<number> => tx(['accounts', 'outbox'], 'readwrite', async store => {
  const accounts = new Set((await req<IDBValidKey[]>(store('accounts').getAllKeys())).map(String))
  let n = 0
  for (const k of await req<IDBValidKey[]>(store('outbox').getAllKeys())) {
    const [uid, op] = k as [string, string]
    if (accounts.has(uid)) continue
    await req(store('outbox').delete([uid, op])); n++
  }
  return n
})
