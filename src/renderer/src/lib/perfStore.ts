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

export interface PerfEntry { date: string; score: number; grade: string; decisions: number }

const KEY = (k: SessionKind) => `perf_${k}`   // per account (lib/userStorage.ts)
const MAX = 60   // keep the last 60 sessions per format — well under any storage worry

/** Fired on `window` once a cloud pull merged new scores in. */
export const PERF_SYNCED_EVENT = 'yourpoker:perf-synced'

const isSame = (a: PerfEntry, b: PerfEntry): boolean => a === b || (Date.parse(a.date) === Date.parse(b.date) && a.score === b.score && a.grade === b.grade && a.decisions === b.decisions)
const itemOf = (kind: SessionKind, p: PerfEntry): string => `perf|${kind}|${p.date}`

export function loadPerfs(kind: SessionKind, owner: Uid | null = currentUid()): PerfEntry[] {
  const raw = readUser<PerfEntry[]>(owner, KEY(kind)), disk = Array.isArray(raw) ? raw : []
  // plus what the storage refused and this tab still holds
  const extra = heldFor<PerfEntry>(owner, KEY(kind)).filter(h => !disk.some(p => isSame(p, h)))
  return extra.length ? [...disk, ...extra].sort((a, b) => Date.parse(a.date) - Date.parse(b.date)) : disk
}

/** `list` comes from loadPerfs, so it has what was held: what got written needs no memory, no warning. */
function write(owner: Uid, kind: SessionKind, list: PerfEntry[]): boolean {
  const kept = list.slice(-MAX), held = heldFor<PerfEntry>(owner, KEY(kind))
  if (!writeUser(owner, KEY(kind), kept)) return false
  const safe = (p: PerfEntry): boolean => kept.some(k => isSame(k, p))
  hold(owner, KEY(kind), held.filter(p => !safe(p)))
  held.filter(safe).forEach(p => settleSave(owner, itemOf(kind, p)))
  return true
}

/** `owner`: the report runs for seconds — pass the account it was started by. */
export function savePerf(kind: SessionKind, entry: PerfEntry, owner: Uid | null = currentUid()): PerfEntry[] {
  if (owner === null || spaceOf(owner) === 'closed') return []      // no known owner, or an account deleted meanwhile
  const list = [...loadPerfs(kind, owner), entry]
  const local = write(owner, kind, list)
  if (!local) hold(owner, KEY(kind), [...heldFor(owner, KEY(kind)), entry])
  void pushPerf(owner, kind, entry).then(sent => { if (heldFor(owner, KEY(kind)).includes(entry)) tellSave(owner, itemOf(kind, entry), sent ? 'cloud' : 'lost') })
  return list.slice(-MAX)
}

/** Give proven old scores back (lib/legacyMigration.ts): same rules as historyStore.restoreSessions. */
export function restorePerfs(owner: Uid, kind: SessionKind, old: PerfEntry[]): RestoreResult[] {
  const list = [...loadPerfs(kind, owner)], known = new Set(list.map(p => Date.parse(p.date)))
  const out = old.map((p): RestoreResult => {
    if (known.has(Date.parse(p.date))) return 'present'
    if (list.length >= MAX) return 'noRoom'
    known.add(Date.parse(p.date)); list.push({ date: p.date, score: p.score, grade: p.grade, decisions: p.decisions })
    return 'restored'
  })
  if (!out.includes('restored')) return out
  list.sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
  return write(owner, kind, list) ? out : out.map(r => (r === 'restored' ? 'failed' : r))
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

/** Merge the account's cloud scores into the local log (union by timestamp). */
export async function pullPerfsFromCloud(): Promise<void> {
  const uid = currentUid(), ep = currentEpoch()
  if (uid !== null) for (const k of ['tournament', 'cash'] as SessionKind[]) if (heldFor(uid, KEY(k)).length) write(uid, k, loadPerfs(k, uid))      // room again?
  if (!await signedInAs(uid)) return
  let changed = false
  for (const kind of ['tournament', 'cash'] as SessionKind[]) {
    try {
      const { data, error } = await supabase.from('perf_scores')
        .select('scored_at,score,grade,decisions')
        .eq('user_id', uid).eq('kind', kind)
        .order('scored_at', { ascending: true })
        .limit(MAX)
      if (!isCurrent(uid, ep)) return            // the account changed: the new sign-in runs its own pull
      if (error || !data) continue
      const local = loadPerfs(kind, uid)
      const known = new Set(local.map(p => p.date))
      const incoming = data
        .filter(r => !known.has(r.scored_at as string))
        .map((r): PerfEntry => ({
          date: r.scored_at as string, score: Number(r.score) || 0,
          grade: (r.grade as string) ?? '—', decisions: Number(r.decisions) || 0,
        }))
      if (incoming.length === 0) continue
      if (write(uid, kind, [...local, ...incoming].sort((a, b) => a.date.localeCompare(b.date)))) changed = true
    } catch { /* offline — keep the local log as-is */ }
  }
  if (changed && typeof window !== 'undefined') window.dispatchEvent(new Event(PERF_SYNCED_EVENT))
}
