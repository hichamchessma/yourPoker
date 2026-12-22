// ─────────────────────────────────────────────────────────────────────────────
// Log of session perf SCORES (numbers only — a few bytes each) so the report can
// show a trend vs your average. The hands themselves live in historyStore; this
// never duplicates them.
//
// This IS the progression record that justifies a subscription, and it's tiny, so
// unlike the hand replays it is mirrored to the cloud IN FULL: a player must be
// able to see six months of improvement after switching phone.
// ─────────────────────────────────────────────────────────────────────────────
import type { SessionKind } from './historyStore'
import { supabase } from './supabase'
import { signedInAs } from './cloudOwner'
import { settleSave, tellSave } from '../store/saveNoticeStore'
import { currentEpoch, currentUid, heldFor, hold, isCurrent, readUser, spaceOf, writeUser, type RestoreResult, type Uid } from './userStorage'
import { instantOf } from './instant'
import { canonical } from './canonical'

export interface PerfEntry { date: string; score: number; grade: string; decisions: number }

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

/** Everything kept for the account: the disk's list plus what this tab still holds; each score once, oldest first. */
export function loadPerfs(kind: SessionKind, owner: Uid | null = currentUid()): PerfEntry[] {
  const raw = readUser<PerfEntry[]>(owner, KEY(kind)), disk = Array.isArray(raw) ? raw : []
  // plus what the storage refused and this tab still holds; duplicates an older version left on the disk are not shown
  const held = heldFor<PerfEntry>(owner, KEY(kind))
  return orderPerfs(held.length ? [...disk, ...held] : disk)
}

/** The progression window the product uses (the report's average): the newest MAX instants of what is kept. */
export const recentPerfs = (kind: SessionKind, owner: Uid | null = currentUid()): PerfEntry[] => newest(loadPerfs(kind, owner), MAX)

/** Writes the WHOLE list (in order, each score once; nothing is cut here) and returns what is now on the disk, or null.
 *  What this tab held and is on the disk now leaves the memory, its warning closed. `proven`: what a pull let go of
 *  because the cloud has it — it leaves the memory too. */
function store(owner: Uid, kind: SessionKind, list: PerfEntry[], proven: PerfEntry[] = []): PerfEntry[] | null {
  const kept = orderPerfs(list), held = heldFor<PerfEntry>(owner, KEY(kind))
  if (!writeUser(owner, KEY(kind), kept)) return null
  const safe = (p: PerfEntry): boolean => kept.some(k => isSame(k, p))
  const done = (p: PerfEntry): boolean => safe(p) || proven.some(q => isSame(q, p))      // on the disk, or proven in the cloud
  hold(owner, KEY(kind), held.filter(p => !done(p)))
  held.filter(done).forEach(p => settleSave(owner, itemOf(kind, p)))
  return kept
}
/** Is that very score (or the same score, otherwise written) on the disk? A write that succeeded is not enough. */
const holds = (disk: PerfEntry[] | null, p: PerfEntry): boolean => !!disk && disk.some(q => isSame(q, p))

/** `owner`: the report runs for seconds — pass the account it was started by. Saved here only if THIS score is on the
 *  disk; else held in this tab and the player is told. Returns the window (the newest MAX instants). */
export function savePerf(kind: SessionKind, entry: PerfEntry, owner: Uid | null = currentUid()): PerfEntry[] {
  if (owner === null || spaceOf(owner) === 'closed') return []      // no known owner, or an account deleted meanwhile
  const list = [...loadPerfs(kind, owner), entry]
  const local = holds(store(owner, kind, list), entry)
  if (!local) hold(owner, KEY(kind), [...heldFor(owner, KEY(kind)), entry])
  void pushPerf(owner, kind, entry).then(sent => { if (heldFor(owner, KEY(kind)).includes(entry)) tellSave(owner, itemOf(kind, entry), sent ? 'cloud' : 'lost') })
  return newest(orderPerfs(list), MAX)
}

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
async function pushPerf(uid: Uid, kind: SessionKind, e: PerfEntry): Promise<boolean> {
  if (!await signedInAs(uid) || spaceOf(uid) === 'closed') return false
  try {
    // (user_id, kind, scored_at) is the primary key → replaying a push is harmless.
    const { error } = await supabase.from('perf_scores').upsert({
      user_id: uid, kind, scored_at: e.date,
      score: e.score, grade: e.grade, decisions: e.decisions,
    }, { onConflict: 'user_id,kind,scored_at' })
    return !error
  } catch { return false }
}

const fromRow = (r: Record<string, unknown>): PerfEntry => ({
  date: String(r.scored_at), score: Number(r.score) || 0, grade: (r.grade as string) ?? '—', decisions: Number(r.decisions) || 0,
})

/** Without network: what this tab held goes to the disk if there is room again (with everything else: no score is
 *  assumed to be in the cloud), and the duplicates an older version of the app wrote leave the disk. Nothing is sent. */
function tidy(owner: Uid, kind: SessionKind): void {
  if (heldFor(owner, KEY(kind)).length) { store(owner, kind, loadPerfs(kind, owner)); return }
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
  return store(uid, kind, kept, merged.filter(p => !kept.includes(p))) ? 'changed' : 'same'
}
