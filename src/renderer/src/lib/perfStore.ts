// ─────────────────────────────────────────────────────────────────────────────
// Log of session perf SCORES (numbers only — a few bytes each) so the report can
// show a trend vs your average. The hands themselves live in historyStore; this
// never duplicates them.
//
// This IS the progression record that justifies a subscription, and it's tiny, so
// unlike the hand replays it is mirrored to the cloud IN FULL: a player must be
// able to see six months of improvement after switching phone.
// ─────────────────────────────────────────────────────────────────────────────
import { DIRECT_SEND, historyReady, type SessionKind } from './historyStore'
import { directScore, kick, onScoreConfirm } from './cloudSender'
import { supabase } from './supabase'
import { signedInAs } from './cloudOwner'
import { settleSave, tellSave } from '../store/saveNoticeStore'
import { currentEpoch, currentUid, heldFor, hold, isCurrent, onUserPurge, onUserSwitch, readUser, spaceOf, writeUser, type RestoreResult, type Uid } from './userStorage'
import { instantOf } from './instant'
import { canonical } from './canonical'
import { hasIdb } from './idb'
import { confirm, dropPerf, enqueue, isOpId, newOpId, opsOf, type Claim, type OpSpec, type OpState } from './outboxDb'

/** `o`: a score the player produced, meant for the cloud — the id of its outbox operation, written WITH the score
 *  (same localStorage write), so the operation can be rebuilt if it was never stored. Never sent. */
export interface PerfEntry { date: string; score: number; grade: string; decisions: number; o?: string }

const KEY = (k: SessionKind) => `perf_${k}`   // per account (lib/userStorage.ts)
const MAX = 60   // keep the last 60 sessions per format — well under any storage worry
const KINDS: SessionKind[] = ['tournament', 'cash']

/** Fired on `window` once a cloud pull merged new scores in. */
export const PERF_SYNCED_EVENT = 'yourpoker:perf-synced'

// ── Identity ────────────────────────────────────────────────────────────────
// A score is its account (the list it is in), its format (the list too), its INSTANT (lib/instant.ts: to the
// microsecond, whatever the writing — the cloud gives "+00:00" back for the "Z" that was sent) and its values.
// Same instant AND same values: one score. Same instant, other values: two VERSIONS, both kept side by side —
// nothing here chooses, merges, or moves a date (the server keeps one row per instant: the other version lives
// on the device that has it). A date that is not an instant equals nothing: it never makes two scores one.
const valuesOf = (p: PerfEntry): string => canonical([p.score, p.grade, p.decisions])
const isEntry = (p: unknown): p is PerfEntry => !!p && typeof p === 'object'
const identity = (p: unknown): string | null => { if (!isEntry(p)) return null; const t = instantOf(p.date); return t === null ? null : `${t}|${valuesOf(p)}` }
const isSame = (a: PerfEntry, b: PerfEntry): boolean => a === b || (identity(a) !== null && identity(a) === identity(b))
const itemOf = (kind: SessionKind, p: PerfEntry): string => `perf|${kind}|${p.date}`

/** Versions of one instant: by their values (numbers as numbers), never by where they came from. */
function byValues(a: PerfEntry, b: PerfEntry): number {
  for (const k of ['score', 'decisions'] as const) {
    const x = a[k], y = b[k]
    if (typeof x === 'number' && typeof y === 'number' && x !== y) return x - y
  }
  const g = valuesOf(a), h = valuesOf(b)
  return g < h ? -1 : g > h ? 1 : 0
}

/** Each score once, oldest first, versions of one instant side by side; dates that are not instants first, in
 *  the order they were found. The first text of a score wins (what is already here). Same array when nothing changes. */
export function orderPerfs(list: PerfEntry[]): PerfEntry[] {
  const seen = new Set<string>(), items: Array<{ p: PerfEntry; i: number; t: number | null }> = []
  list.forEach((p, i) => {
    const id = identity(p)
    if (id !== null) { if (seen.has(id)) return; seen.add(id) }
    items.push({ p, i, t: isEntry(p) ? instantOf(p.date) : null })
  })
  items.sort((x, y) => (x.t === null || y.t === null
    ? (x.t === null ? (y.t === null ? x.i - y.i : -1) : 1)
    : x.t !== y.t ? x.t - y.t : byValues(x.p, y.p) || x.i - y.i))
  const out = items.map(x => x.p)
  return out.length === list.length && out.every((p, i) => p === list[i]) ? list : out
}

/** The newest `max` PLACES of an ordered list: all the versions of an instant take one place together (the limit
 *  never keeps one and drops the other); a date that is not an instant takes one of its own. */
function newest(list: PerfEntry[], max: number): PerfEntry[] {
  const place = list.map((p, i) => { const t = isEntry(p) ? instantOf(p.date) : null; return t === null ? `#${i}` : String(t) })
  const keep = new Set<string>()
  for (let i = list.length - 1; i >= 0; i--) { if (keep.has(place[i])) continue; if (keep.size >= max) break; keep.add(place[i]) }
  return keep.size === new Set(place).size ? list : list.filter((_, i) => keep.has(place[i]))
}

// ── Keeping vs showing ──────────────────────────────────────────────────────
// What the device KEEPS (the disk list, plus this tab's memory when the disk refuses): every score whose only known
// copy is here. Nothing in this file cuts it to 60: saving, restoring, tidying up never remove a score. Only a pull
// lets a score go, and only one the cloud was shown to have, same instant AND same values (another version at that
// instant proves nothing), outside the newest 60 instants.
// What the product SHOWS (the report's average and trend, see GamePage): the newest 60 instants — recentPerfs.

// ── The outbox's copies (IndexedDB) ─────────────────────────────────────────
// Every score the player produces also gets an operation in the outbox (lib/outboxDb.ts) that carries its OWN copy.
// That copy is a durable place of the score on this device, like the disk list: when localStorage refused the score,
// or lost it (another tab wrote its list from an older read, a browser stopped before writing it down), the copy keeps
// it and puts it back in the list as soon as there is room. A score the cloud confirmed while it is in no list stays in
// the outbox as 'kept' until then: a delivery never costs the device its copy. Putting a copy back sends nothing.
interface Copy { entry: PerfEntry; state: OpState; target: string; print: string }
const copies = new Map<string, Copy[]>()      // `${owner}|${kind}`, loaded at the account's sign-in
const copyKey = (owner: Uid, kind: SessionKind): string => `${owner}|${kind}`
const copiesOf = (owner: Uid | null, kind: SessionKind): Copy[] => (owner === null || spaceOf(owner) === 'closed' ? [] : copies.get(copyKey(owner, kind)) ?? [])
const targetOf = (kind: SessionKind, p: PerfEntry): string | null => { const t = instantOf(p.date); return t === null ? null : `p:${kind}:${t}` }
const printOf = (p: PerfEntry): string => valuesOf(p)
/** The fields of a score, and its marker when it is still to be sent. */
const plain = (p: PerfEntry, o?: string): PerfEntry => ({ date: p.date, score: p.score, grade: p.grade, decisions: p.decisions, ...(o ? { o } : {}) })
const specOf = (kind: SessionKind, p: PerfEntry, op: string, shadow = DIRECT_SEND): OpSpec | null => {
  const target = targetOf(kind, p)
  return target === null ? null : { op, kind: 'perf.put', target, print: printOf(p), shadow, body: { kind, date: p.date, score: p.score, grade: p.grade, decisions: p.decisions } }
}
const alive = (owner: Uid) => (): boolean => spaceOf(owner) !== 'closed'

/** Read the account's copies again from IndexedDB; a score whose marker has no operation (it was never stored) gets it
 *  back, under the same id. True when the account now shows more than its disk list. */
async function loadCopies(owner: Uid): Promise<boolean> {
  if (!hasIdb()) return false
  await historyReady(owner)
  const ops = (await opsOf(owner)).filter(o => o.kind === 'perf.put' && o.body)
  const have = new Set(ops.map(o => o.op))
  const lost: OpSpec[] = []
  for (const kind of KINDS) for (const p of onDisk(owner, kind)) if (isOpId(p.o) && !have.has(p.o)) { const sp = specOf(kind, p, p.o, true); if (sp) lost.push(sp) }      // may have gone the direct way
  if (lost.length) { try { ops.push(...await enqueue(owner, lost, alive(owner))); kick(owner) } catch { /* no account row yet: next time */ } }
  if (spaceOf(owner) === 'closed') return false
  let more = false
  for (const kind of KINDS) {
    const mine = ops.filter(o => o.body!.kind === kind).map((o): Copy => ({ entry: plain(o.body!, o.state === 'kept' ? undefined : o.op), state: o.state, target: o.target, print: o.print }))
    copies.set(copyKey(owner, kind), mine)
    const disk = onDisk(owner, kind)
    if (mine.some(c => !disk.some(q => isSame(q, c.entry)))) more = true
  }
  return more
}
const loading = new Map<Uid, Promise<boolean>>()
function reloadCopies(owner: Uid): Promise<boolean> {
  const p = loadCopies(owner).catch(() => false)
  loading.set(owner, p)
  return p
}
onUserSwitch(() => { const u = currentUid(); if (u !== null) void reloadCopies(u).then(more => { if (more && currentUid() === u && typeof window !== 'undefined') window.dispatchEvent(new Event(PERF_SYNCED_EVENT)) }) })
onUserPurge(owner => { for (const k of KINDS) copies.delete(copyKey(owner, k)); loading.delete(owner) })

const onDisk = (owner: Uid | null, kind: SessionKind): PerfEntry[] => { const raw = readUser<PerfEntry[]>(owner, KEY(kind)); return Array.isArray(raw) ? raw : [] }

/** A delivered score ('kept') is back in its list for good once it is there WITHOUT its marker (else the marker would
 *  rebuild an operation the cloud no longer needs). */
const keptOnDisk = (c: Copy, disk: PerfEntry[]): boolean => c.state === 'kept' && disk.some(q => isSame(q, c.entry) && q.o === undefined)
const keptMarked = (c: Copy, disk: PerfEntry[]): boolean => c.state === 'kept' && disk.some(q => isSame(q, c.entry) && q.o !== undefined)
/** Copies that are on the disk now and only waited for that ('kept'): their rows go. */
function releaseKept(owner: Uid, kind: SessionKind, disk: PerfEntry[]): void {
  const done = copiesOf(owner, kind).filter(c => keptOnDisk(c, disk))
  if (!done.length || !hasIdb()) return
  void dropPerf(owner, done.map(c => ({ target: c.target, print: c.print })), Date.now(), ['kept']).then(() => {
    copies.set(copyKey(owner, kind), copiesOf(owner, kind).filter(c => !done.includes(c)))
  }, () => { /* next time */ })
}

/** Everything kept for the account: the disk's list plus what this tab still holds; each score once, oldest first. */
export function loadPerfs(kind: SessionKind, owner: Uid | null = currentUid()): PerfEntry[] {
  const disk = onDisk(owner, kind)
  // plus what the storage refused and this tab still holds, and the outbox's copies; duplicates an older version
  // left on the disk are not shown
  const held = heldFor<PerfEntry>(owner, KEY(kind)), more = copiesOf(owner, kind)
  return orderPerfs(held.length || more.length ? [...disk, ...held, ...more.map(c => c.entry)] : disk)
}

/** The progression window the product uses (the report's average): the newest MAX instants of what is kept. */
export const recentPerfs = (kind: SessionKind, owner: Uid | null = currentUid()): PerfEntry[] => newest(loadPerfs(kind, owner), MAX)

/** Writes the WHOLE list (in order, each score once; nothing is cut here) and returns what is now on the disk, or null.
 *  What this tab held and is on the disk now leaves the memory, its warning closed. `proven`: what a pull let go of
 *  because the cloud has it — it leaves the memory too. */
function store(owner: Uid, kind: SessionKind, list: PerfEntry[], proven: PerfEntry[] = []): PerfEntry[] | null {
  const delivered = copiesOf(owner, kind).filter(c => c.state === 'kept')
  const kept = orderPerfs(list).map(p => (p.o !== undefined && delivered.some(c => isSame(c.entry, p)) ? plain(p) : p)), held = heldFor<PerfEntry>(owner, KEY(kind))
  if (!writeUser(owner, KEY(kind), kept)) return null
  const safe = (p: PerfEntry): boolean => kept.some(k => isSame(k, p))
  const done = (p: PerfEntry): boolean => safe(p) || proven.some(q => isSame(q, p))      // on the disk, or proven in the cloud
  hold(owner, KEY(kind), held.filter(p => !done(p)))
  held.filter(done).forEach(p => settleSave(owner, itemOf(kind, p)))
  releaseKept(owner, kind, kept)
  return kept
}
/** Is that very score (or the same score, otherwise written) on the disk? A write that succeeded is not enough. */
const holds = (disk: PerfEntry[] | null, p: PerfEntry): boolean => !!disk && disk.some(q => isSame(q, p))

/** `owner`: the report runs for seconds — pass the account it was started by. Saved here only if THIS score is on the
 *  disk; else held in this tab and the player is told. Returns the window (the newest MAX instants). */
export function savePerf(kind: SessionKind, given: PerfEntry, owner: Uid | null = currentUid()): PerfEntry[] {
  if (owner === null || spaceOf(owner) === 'closed') return []      // no known owner, or an account deleted meanwhile
  const entry = plain(given, newOpId())                              // its marker goes in the same write as the score
  const list = [...loadPerfs(kind, owner), entry]
  const local = holds(store(owner, kind, list), entry)
  if (!local) hold(owner, KEY(kind), [...heldFor(owner, KEY(kind)), entry])
  // in the outbox: the sender sends it. No operation (no IndexedDB, or it refused): once, directly
  void keepCopy(owner, kind, entry).then(queued => (queued ? true : pushPerf(owner, kind, entry))).then(sent => { if (heldFor(owner, KEY(kind)).includes(entry)) tellSave(owner, itemOf(kind, entry), sent ? 'cloud' : 'lost') })
  return newest(orderPerfs(list), MAX)
}

/** The score's operation, with its copy, into the outbox. Once it is there the score is safe on this device: it
 *  leaves this tab's memory (and its warning), the copy shows it. */
async function keepCopy(owner: Uid, kind: SessionKind, entry: PerfEntry): Promise<boolean> {
  const sp = hasIdb() ? specOf(kind, entry, entry.o!) : null
  if (!sp) return false
  try { await historyReady(owner); await enqueue(owner, [sp], alive(owner)) } catch { return false }      // the marker is enough to rebuild it
  if (spaceOf(owner) === 'closed') return true
  kick(owner)
  const k = copyKey(owner, kind)
  copies.set(k, [...(copies.get(k) ?? []).filter(c => c.entry.o !== entry.o), { entry, state: 'ready', target: sp.target, print: sp.print }])
  const held = heldFor<PerfEntry>(owner, KEY(kind))
  if (held.includes(entry)) { hold(owner, KEY(kind), held.filter(p => p !== entry)); settleSave(owner, itemOf(kind, entry)) }
  return true
}

/** The cloud has the score `c` reserved (called by the sender, lot 2.2.2). The operation is settled only for that very
 *  reservation; if the score is in no list on the disk, its row stays as the device's copy ('kept'). Its marker leaves
 *  the disk first, so nothing rebuilds the operation later. Nothing is sent from here. */
export async function confirmPerf(owner: Uid, c: Claim, tab: string, now = Date.now()): Promise<'done' | 'kept' | 'stale'> {
  if (c.kind !== 'perf.put' || !c.body) return 'stale'
  const kind = c.body.kind, body = plain(c.body), target = `p:${kind}:${instantOf(body.date)}`
  // 1. the reservation decides, nothing is touched before: a stale answer leaves the marker and the operation as they are
  if (await confirm(owner, c, tab, { keep: true }, now) === 'stale') return 'stale'
  const k = copyKey(owner, kind), rest = (copies.get(k) ?? []).filter(x => x.entry.o !== c.op)
  copies.set(k, [...rest, { entry: body, state: 'kept', target, print: c.print }])
  // 2. its marker leaves the disk; 3. on the disk without it → the kept row is not needed any more
  const disk = onDisk(owner, kind)
  if (disk.some(q => isSame(q, body) && q.o !== undefined)) writeUser(owner, KEY(kind), disk.map(q => (isSame(q, body) ? plain(q) : q)))
  if (!onDisk(owner, kind).some(q => isSame(q, body) && q.o === undefined)) return 'kept'
  try { await dropPerf(owner, [{ target, print: c.print }], now, ['kept']) } catch { return 'kept' }      // else releaseKept, later
  copies.set(k, rest)
  return 'done'
}
onScoreConfirm((owner, c, tab) => confirmPerf(owner, c, tab))

/** Give proven old scores back (lib/legacyMigration.ts). 'present' only for a score already ON THE DISK (same instant,
 *  same values) — this tab's memory is not a durable copy: such a score is written like the others. 'restored' only once
 *  that very score is on the disk, else 'failed' (tried again later; what was there is untouched). Another version of an
 *  instant is restored beside it. Never 'noRoom': nothing is cut to make room. Nothing is sent. */
export function restorePerfs(owner: Uid, kind: SessionKind, old: PerfEntry[]): RestoreResult[] {
  const raw = readUser<PerfEntry[]>(owner, KEY(kind)), disk = Array.isArray(raw) ? raw : []
  const back = old.map(p => (disk.some(q => isSame(q, p)) ? null : { date: p.date, score: p.score, grade: p.grade, decisions: p.decisions }))
  if (back.every(e => e === null)) return old.map(() => 'present')
  const written = store(owner, kind, [...loadPerfs(kind, owner), ...back.filter((e): e is PerfEntry => e !== null)])
  return back.map(e => (e === null ? 'present' : holds(written, e) ? 'restored' : 'failed'))
}

// ── Cloud mirror ────────────────────────────────────────────────────────────
/** The last resort: a score that got no operation. Insert-if-absent: another version of that instant is never overwritten. */
async function pushPerf(uid: Uid, kind: SessionKind, e: PerfEntry): Promise<boolean> {
  return directScore(uid, { kind, date: e.date, score: e.score, grade: e.grade, decisions: e.decisions })
}

const fromRow = (r: Record<string, unknown>): PerfEntry => ({
  date: String(r.scored_at), score: Number(r.score) || 0, grade: (r.grade as string) ?? '—', decisions: Number(r.decisions) || 0,
})

/** Without network: what this tab held goes to the disk if there is room again (with everything else: no score is
 *  assumed to be in the cloud), and the duplicates an older version of the app wrote leave the disk. Nothing is sent. */
function tidy(owner: Uid, kind: SessionKind): void {
  const disk = onDisk(owner, kind), out = copiesOf(owner, kind).some(c => !disk.some(q => isSame(q, c.entry)) || keptMarked(c, disk))
  if (heldFor(owner, KEY(kind)).length || out) { store(owner, kind, loadPerfs(kind, owner)); return }      // a copy comes back: nothing is sent for it
  releaseKept(owner, kind, disk)
  const raw = readUser<PerfEntry[]>(owner, KEY(kind))
  if (!Array.isArray(raw)) return
  const clean = orderPerfs(raw)
  if (clean !== raw) writeUser(owner, KEY(kind), clean)          // refused: the disk stays as it was, the view is clean anyway
}

/** Scores asked at once to prove they are in the cloud: the URL stays short. */
const PROOF_BATCH = 50
const SELECT = 'scored_at,score,grade,decisions'

/**
 * Merge the account's cloud scores into the local log: the cloud's NEWEST 60 per format, each score once (by instant
 * and values), oldest first. What falls outside the newest 60 instants leaves only if the cloud is shown to have it
 * (a score never sent stays). Writes, and tells the screens, only when something changed, and only for the account
 * still signed in: after EVERY answer — success, error or exception — a pull whose account changed stops.
 * Never sends anything.
 */
export async function pullPerfsFromCloud(): Promise<void> {
  const uid = currentUid(), ep = currentEpoch()
  if (uid !== null) await (loading.get(uid) ?? reloadCopies(uid))
  if (uid !== null && !isCurrent(uid, ep)) return
  if (uid !== null) KINDS.forEach(k => tidy(uid, k))
  if (!await signedInAs(uid) || !isCurrent(uid, ep)) return
  let changed = false
  for (const kind of KINDS) {
    const r = await pullKind(uid, kind, ep)
    if (r === 'stale') return                  // the account changed: the new sign-in runs its own pull
    if (r === 'changed') changed = true
  }
  if (changed && isCurrent(uid, ep) && typeof window !== 'undefined') window.dispatchEvent(new Event(PERF_SYNCED_EVENT))
}

async function pullKind(uid: Uid, kind: SessionKind, ep: number): Promise<'stale' | 'changed' | 'same'> {
  let data: unknown = null
  try {
    const r = await supabase.from('perf_scores').select(SELECT)
      .eq('user_id', uid).eq('kind', kind)
      .order('scored_at', { ascending: false })            // the newest ones (the limit applies after the sort)
      .limit(MAX)
    data = r.error ? null : r.data
  } catch { /* offline */ }
  if (!isCurrent(uid, ep)) return 'stale'
  if (!Array.isArray(data)) return 'same'
  const cloud = (data as Array<Record<string, unknown>>).map(fromRow)
  const proven = new Set(cloud.map(identity).filter((id): id is string => id !== null))
  const arrange = (here: PerfEntry[]): { merged: PerfEntry[]; top: Set<PerfEntry> } => {
    const merged = orderPerfs([...here, ...cloud])          // what is here first: its writing of a date stays
    return { merged, top: new Set(newest(merged, MAX)) }
  }
  // outside the newest 60 and not in this answer: does the cloud have them? Asked in bounded batches, only then.
  const { merged: m0, top: t0 } = arrange(loadPerfs(kind, uid))
  const ask = m0.filter(p => !t0.has(p) && identity(p) !== null && !proven.has(identity(p)!))
  for (let i = 0; i < ask.length; i += PROOF_BATCH) {
    let rows: unknown = null
    try {
      const r = await supabase.from('perf_scores').select(SELECT)
        .eq('user_id', uid).eq('kind', kind).in('scored_at', ask.slice(i, i + PROOF_BATCH).map(p => p.date))
      rows = r.error ? null : r.data
    } catch { /* not proven: they stay */ }
    if (!isCurrent(uid, ep)) return 'stale'
    if (Array.isArray(rows)) (rows as Array<Record<string, unknown>>).map(fromRow).forEach(p => { const id = identity(p); if (id !== null) proven.add(id) })
  }
  // read again after the answers: a score saved meanwhile is in there. From here on, no await.
  const here = loadPerfs(kind, uid), { merged, top } = arrange(here)
  const kept = merged.filter(p => top.has(p) || !proven.has(identity(p) ?? ''))
  if (kept.length === here.length && kept.every((p, i) => p === here[i])) return 'same'      // nothing new
  const letGo = merged.filter(p => !kept.includes(p))
  if (!store(uid, kind, kept, letGo)) return 'same'
  // what the cloud was shown to have and the limit let go: its outbox copy goes too (nothing to send, nothing to keep)
  const gone = copiesOf(uid, kind).filter(c => letGo.some(p => isSame(p, c.entry)))
  if (gone.length) {
    copies.set(copyKey(uid, kind), copiesOf(uid, kind).filter(c => !gone.includes(c)))
    if (hasIdb()) void dropPerf(uid, gone.map(c => ({ target: c.target, print: c.print }))).catch(() => { /* reloaded next time */ })
  }
  return 'changed'
}
