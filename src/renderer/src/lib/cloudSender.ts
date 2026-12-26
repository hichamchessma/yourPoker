// ─────────────────────────────────────────────────────────────────────────────
// The SENDER (lot 2.2.2): what the outbox (lib/outboxDb.ts) holds goes to the cloud, for the signed-in account only.
//
//   when   at sign-in / start (onUserSwitch), right after a save or a deletion (`kick`), when the network comes back
//          ('online': what waited for a retry is due at once), when the tab is shown again, and at the next due time
//   how    one operation at a time: reserve it (a lease, so two tabs never send the same one), send it OUTSIDE any
//          transaction, read the server's row back, then confirm — only for that very reservation (rev + print + lease)
//   as     the captured owner: a client tied to that account's access token (lib/supabase.ts restFor), never the shared
//          one — another sign-in meanwhile can't file the row under another account. A sign-out aborts the request.
//
// Creations are INSERT-IF-ABSENT (ignoreDuplicates): a row already there is never overwritten. The read-back decides:
// the same content → confirmed; another content (another device, the other format behind the same id) → 'conflict',
// kept here, never sent again by itself. A deletion is confirmed once the row is gone. A failure (network, timeout,
// server) → tried again later, 5 s × 2^n up to 10 min; an interruption leaves the result unknown (tried again).
// ─────────────────────────────────────────────────────────────────────────────
import type { SupabaseClient } from '@supabase/supabase-js'
import { supabase, restFor } from './supabase'
import { hasIdb } from './idb'
import { claim, confirm, hasten, newOpId, nextDue, release, settle, type Claim, type PerfBody } from './outboxDb'
import { rowFor } from './historyDb'
import { projectionPrint, cloudProjection } from './sessionVersions'
import { instantOf } from './instant'
import { currentUid, onUserSwitch, spaceOf, type Uid } from './userStorage'
import type { SavedSession, SessionKind } from './historyStore'

/** This tab, for the reservations. */
const TAB = newOpId()
export const LEASE_MS = 60_000
export const TIMEOUT_MS = 20_000
const BASE_MS = 5_000
export const CAP_MS = 600_000
/** Operations sent in one run at most (the next run follows at once if more wait). */
const PER_RUN = 200

/** The delay before the n-th retry (n ≥ 1): 5 s, 10 s, 20 s… up to 10 min, ±20 %. */
export const backoff = (attempts: number, rand = Math.random()): number => Math.round(Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempts - 1)) * (0.8 + 0.4 * rand))

type Outcome = 'ok' | 'conflict' | 'blocked' | 'retry'
/** The server refused for good (no retry would change it): kept aside, never re-sent by itself. */
const FINAL = new Set(['23503', '42501', '22001', '23514', '22P02', '23502'])
const judge = (error: { code?: string } | null | undefined): Outcome | null => (!error ? null : FINAL.has(String(error.code ?? '')) ? 'blocked' : 'retry')

/** How perfStore confirms a score (its marker, its kept copy): registered by it, no import cycle. */
let confirmScore: ((owner: Uid, c: Claim, tab: string) => Promise<'done' | 'kept' | 'stale'>) | null = null
export const onScoreConfirm = (f: typeof confirmScore): void => { confirmScore = f }

// ── one operation ──
/** Insert-if-absent, then read back: 'ok' only if the server's row is THIS content (`print`). Shared by the sender and the
 *  last-resort direct path. */
async function putSession(db: SupabaseClient, owner: Uid, s: SavedSession, print: string, signal: AbortSignal): Promise<Outcome> {
  const p = cloudProjection(s)
  const w = await db.from('sessions').upsert({ ...p, user_id: owner }, { onConflict: 'user_id,id', ignoreDuplicates: true }).abortSignal(signal)
  const bad = judge(w.error); if (bad) return bad
  const r = await db.from('sessions').select('id,kind,played_at,title,subtitle,result_bb,currency,hands').eq('user_id', owner).eq('id', p.id).abortSignal(signal)
  const fail = judge(r.error); if (fail) return fail
  const there = (r.data ?? []) as Array<Record<string, unknown>>
  if (!there.length) return 'retry'                            // deleted meanwhile (another device): asked again later
  const back = there[0], theirs: SavedSession = { id: Number(back.id), kind: back.kind as SessionKind, date: String(back.played_at), title: String(back.title ?? ''), subtitle: String(back.subtitle ?? ''), resultBB: Number(back.result_bb) || 0, currency: (back.currency as string | null) ?? undefined, hands: (back.hands as never[]) ?? [] }
  return projectionPrint(theirs) === print ? 'ok' : 'conflict'
}
async function sendSession(db: SupabaseClient, owner: Uid, c: Claim, signal: AbortSignal): Promise<Outcome> {
  const s = await rowFor(owner, c.ref!)
  if (!s) return 'blocked'                                     // no row sends that content any more (should not happen)
  if (signal.aborted) return 'retry'                           // signed out while reading it: nothing leaves
  return putSession(db, owner, { ...s, kind: c.ref!.kind }, c.print, signal)
}

async function sendDelete(db: SupabaseClient, owner: Uid, c: Claim, signal: AbortSignal): Promise<Outcome> {
  const { id, kind } = c.del!
  const del = db.from('sessions').delete().eq('user_id', owner).eq('id', id)
  const w = await (kind ? del.eq('kind', kind) : del).abortSignal(signal)
  const bad = judge(w.error); if (bad) return bad
  const sel = db.from('sessions').select('id').eq('user_id', owner).eq('id', id)
  const r = await (kind ? sel.eq('kind', kind) : sel).abortSignal(signal)
  const fail = judge(r.error); if (fail) return fail
  return (r.data ?? []).length ? 'retry' : 'ok'
}

async function putScore(db: SupabaseClient, owner: Uid, b: PerfBody, signal: AbortSignal): Promise<Outcome> {
  const w = await db.from('perf_scores').upsert({ user_id: owner, kind: b.kind, scored_at: b.date, score: b.score, grade: b.grade, decisions: b.decisions }, { onConflict: 'user_id,kind,scored_at', ignoreDuplicates: true }).abortSignal(signal)
  const bad = judge(w.error); if (bad) return bad
  const r = await db.from('perf_scores').select('scored_at,score,grade,decisions').eq('user_id', owner).eq('kind', b.kind).eq('scored_at', b.date).abortSignal(signal)
  const fail = judge(r.error); if (fail) return fail
  const at = instantOf(b.date), row = ((r.data ?? []) as Array<Record<string, unknown>>).find(x => instantOf(String(x.scored_at)) === at)
  if (!row) return 'retry'
  return Number(row.score) === b.score && String(row.grade) === b.grade && Number(row.decisions) === b.decisions ? 'ok' : 'conflict'
}
const sendScore = (db: SupabaseClient, owner: Uid, c: Claim, signal: AbortSignal): Promise<Outcome> => putScore(db, owner, c.body!, signal)

async function sendOne(db: SupabaseClient, owner: Uid, c: Claim, signal: AbortSignal): Promise<Outcome> {
  try {
    if (c.kind === 'session.put' && c.ref) return await sendSession(db, owner, c, signal)
    if (c.kind === 'session.delete' && c.del) return await sendDelete(db, owner, c, signal)
    if (c.kind === 'perf.put' && c.body) return await sendScore(db, owner, c, signal)
    return 'blocked'
  } catch { return 'retry' }                                     // thrown (fetch failure, abort): result unknown
}

// ── the runs ──
interface Run { owner: Uid; stop: AbortController; again: boolean }
let run: Run | null = null
let timer: ReturnType<typeof setTimeout> | null = null
/** Resolves when the current run (and what it chained) is over: for the benches. */
let idle: Promise<void> = Promise.resolve()
export const senderIdle = (): Promise<void> => idle

const mine = (owner: Uid): boolean => currentUid() === owner && spaceOf(owner) !== 'closed'

/** The account's access token, if it is the one signed in here. */
async function tokenOf(owner: Uid): Promise<string | null> {
  try { const { data } = await supabase.auth.getSession(); const s = data?.session; return s?.user?.id === owner && s.access_token ? s.access_token : null } catch { return null }
}

/** For the last-resort direct path (data that got no operation): a client tied to `owner`, or null if it is not the
 *  account signed in here. */
export async function directFor(owner: Uid | null): Promise<SupabaseClient | null> {
  if (owner === null || spaceOf(owner) === 'closed') return null
  const token = await tokenOf(owner)
  return token ? restFor(token) : null
}

/** The last resort (data that got no operation): sent once, as `owner`, insert-if-absent, then READ BACK — true only if
 *  the server's row is this very content (a contradictory version already there → false: not announced as saved). */
export async function directSession(owner: Uid, s: SavedSession): Promise<boolean> {
  const db = await directFor(owner)
  if (!db) return false
  const cut = new AbortController(), t = setTimeout(() => cut.abort(), TIMEOUT_MS)
  try { return await putSession(db, owner, s, projectionPrint(s), cut.signal) === 'ok' } catch { return false } finally { clearTimeout(t) }
}
export async function directScore(owner: Uid, b: PerfBody): Promise<boolean> {
  const db = await directFor(owner)
  if (!db) return false
  const cut = new AbortController(), t = setTimeout(() => cut.abort(), TIMEOUT_MS)
  try { return await putScore(db, owner, b, cut.signal) === 'ok' } catch { return false } finally { clearTimeout(t) }
}

async function drain(r: Run): Promise<void> {
  const { owner, stop } = r
  const token = await tokenOf(owner)
  if (!token || !mine(owner) || stop.signal.aborted) return
  const db = restFor(token)
  for (let n = 0; n < PER_RUN; n++) {
    if (!mine(owner) || stop.signal.aborted) return
    const c = await claim(owner, TAB, LEASE_MS).catch(() => null)
    if (!c) break
    // signed out / another account / account deleted WHILE it was being reserved: nothing leaves, the reservation ends
    if (!mine(owner) || stop.signal.aborted) { await release(owner, c.op, TAB).catch(() => {}); return }
    const cut = new AbortController(), t = setTimeout(() => cut.abort(), TIMEOUT_MS)
    const quit = (): void => cut.abort(); stop.signal.addEventListener('abort', quit)
    const out = await sendOne(db, owner, c, cut.signal)
    clearTimeout(t); stop.signal.removeEventListener('abort', quit)
    const now = Date.now()
    if (out === 'ok') {
      const got = c.kind === 'perf.put' && confirmScore ? await confirmScore(owner, c, TAB).catch(() => 'stale') : await confirm(owner, c, TAB).catch(() => 'stale')
      // changed meanwhile (cancelled by a deletion, replaced by a more complete version): it stays as it is now, and
      // what waits for it goes
      if (got === 'stale') await release(owner, c.op, TAB).catch(() => {})
    } else if (out === 'retry') {
      if (await settle(owner, c, TAB, { retryAt: now + backoff(c.attempts), error: stop.signal.aborted ? 'interrupted' : 'unreachable' }).catch(() => 'stale') === 'stale') await release(owner, c.op, TAB).catch(() => {})
      return                                                     // the timer brings the others back (they are due: at once)
    } else if (await settle(owner, c, TAB, { state: out, error: out }).catch(() => 'stale') === 'stale') await release(owner, c.op, TAB).catch(() => {})
  }
}

/** When the next operation is due: wake up then (at most 10 min ahead; nothing due → no timer). */
async function plan(owner: Uid): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null }
  if (!mine(owner)) return
  const at = await nextDue(owner).catch(() => null)
  if (at === null || !mine(owner)) return
  timer = setTimeout(() => { timer = null; kick(owner) }, Math.min(CAP_MS, Math.max(50, at - Date.now())))
}

/** The benches' switch: the outbox alone, nothing sent (the app never sets it). */
let paused = false
export const pauseSender = (on: boolean): void => { paused = on }

/** Send what waits for `owner` (the signed-in account) now. A run already going does one more round. */
export function kick(owner: Uid | null = currentUid()): void {
  if (paused || owner === null || !hasIdb() || !mine(owner)) return
  if (run && run.owner === owner) { run.again = true; return }
  if (run) run.stop.abort()
  const r: Run = { owner, stop: new AbortController(), again: false }
  run = r
  idle = (async () => {
    do { r.again = false; await drain(r).catch(() => {}) } while (r.again && !r.stop.signal.aborted && mine(owner))
    if (run === r) run = null
    await plan(owner)
  })()
}

// another account, or none: what was on its way is cut (its result stays unknown: the lease runs out, sent again later)
onUserSwitch(() => {
  if (run) run.stop.abort()
  run = null
  if (timer) { clearTimeout(timer); timer = null }
  const u = currentUid()
  if (u !== null && hasIdb()) void hasten(u).catch(() => 0).then(() => kick(u))      // a start, a sign-in: what waited goes now
})

/** The network is back: what waits for a retry goes now. */
export function networkBack(): Promise<void> {
  const u = currentUid()
  if (u === null || !hasIdb()) return Promise.resolve()
  return hasten(u).catch(() => 0).then(() => kick(u))
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { void networkBack() })
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick() })
}
