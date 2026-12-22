// ─────────────────────────────────────────────────────────────────────────────
// Data saved before accounts had their own space (`yourpoker_history_cash`…) has no known owner.
// This gives back to the signed-in account what can be PROVEN to be its own, and leaves the rest.
//
// THE PROOF is the account's own cloud row: the old app uploaded each session / score as the account
// signed in at that moment, and RLS only ever shows an account its own rows. The local item must
// match that row on everything they share (see judgeSession / judgePerf): an id, a date, a pseudo or
// a click on "it's mine" prove nothing. No row, the least difference, any doubt → quarantine: the
// item stays where it is, untouched, invisible and never uploaded.
//
// The old keys are READ ONLY here, always. The cloud is only read too.
//
// WHAT IS GIVEN BACK: exactly what that row holds, so at most the last 20 hands of a session. The
// earlier hands of an old session only exist here, and NOTHING available proves whose they are: not
// the name at the table, not the matching last hands, not being the only version, not a claim, not
// being the first to sign in (a row may have been filed under two accounts). They stay in
// quarantine for everybody. Sessions saved since the accounts have their own space are not concerned:
// they are complete there, and this never shortens or replaces what a space already has.
//
// CLAIMS: one key per ITEM, `yourpoker:legacy:v1:<hash of its identity>` → { o: hash of the owner,
// c: fingerprint of the version seen, conflict? }. The identity is what the old app and the cloud
// know it by (session id; format + instant for a score), so changing the content never makes it a
// new item. `conflict` = contradictory versions, or two accounts with the row: recorded for good.
// One key each, not a shared list: a damaged entry only blocks its own item. A claim says WHO, not
// "done": after an interruption the next run finds the claim is its own and finishes the copy.
// A claim is a TRACE (for the disputes, and what must not be announced to others). It is not a proof,
// it never widens what is given, and it never keeps an account from its own cloud rows: who signs in
// first must not matter.
//
// Reading then writing localStorage is NOT atomic between tabs: a claim is only exclusive under
// navigator.locks. Without them two accounts could both claim an item, and each would only get what
// its own cloud row holds.
//
// Never migrated: quotas, PRO, saved tables, ranges, scenarios, bankroll, coach mode (no cloud copy → no proof).
// ─────────────────────────────────────────────────────────────────────────────
import { canonical } from './canonical'
import { covers, wholeVersion } from './sessionVersions'
import { supabase } from './supabase'
import { storedSession } from './leaveAccount'
import { CLOUD_MAX_HANDS, HISTORY_SYNCED_EVENT, restoreSessions, storedSessions, type SavedSession, type SessionKind } from './historyStore'
import { PERF_SYNCED_EVENT, restorePerfs, type PerfEntry } from './perfStore'
import { sameInstant } from './instant'
import { currentEpoch, currentUid, isCurrent, isOpen, readUser, writeUser, type RestoreResult, type Uid } from './userStorage'

const KINDS: SessionKind[] = ['tournament', 'cash']
const HISTORY: Record<SessionKind, string> = { tournament: 'yourpoker_history_tournaments', cash: 'yourpoker_history_cash' }
const PERF: Record<SessionKind, string> = { tournament: 'yourpoker.perf.tournament', cash: 'yourpoker.perf.cash' }
/** Personal, but unprovable: only their presence is looked at, for the notice. */
const UNPROVABLE = ['yourpoker_handtrainer_ranges', 'yourpoker_scenarios', 'yourpoker_live_sessions']
const CLAIM = 'yourpoker:legacy:v1:'
const REPORT = 'legacy'
const RECHECK_MS = 24 * 3600_000
/** A device clock a little behind the server's must not disown the first session after signing up. */
const CLOCK_SKEW_MS = 10 * 60_000

/** Fired on `window` when a run ends, for the notice. */
export const LEGACY_EVENT = 'yourpoker:legacy'

export type Verdict = 'proven' | 'corrupt' | 'noRow' | 'noHands' | 'mismatch' | 'beforeAccount'
export type Row = Record<string, unknown>

/** What a run leaves in the account's space. Counts and fingerprints only, nothing personal. */
export interface LegacyReport {
  v: 1; at: number
  /** 'retry' = not finished (offline, storage full, account changed…): the next sign-in tries again. */
  state: 'done' | 'retry'
  why?: 'network' | 'storage' | 'stopped' | 'noProof'
  /** Digest of the old keys as they were. */
  source: string
  /** Items settled for this account. One that has gone since was deleted: never brought back. */
  settled: string[]
  restored: number
  /** Something on this device could not be linked to this account. */
  kept: boolean
  dismissed?: boolean
}

// ── pure part ───────────────────────────────────────────────────────────────
const ms = (d: unknown): number => (typeof d === 'string' ? Date.parse(d) : NaN)
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const heroOf = (h: unknown): string | null => {
  if (!isObj(h) || !Array.isArray(h.players) || !Array.isArray(h.actions)) return null
  const hero = h.players.find(p => isObj(p) && p.isHero === true) as Record<string, unknown> | undefined
  return hero ? String(hero.name ?? '') : null
}
export function isSession(s: unknown): s is SavedSession {
  return isObj(s) && Number.isSafeInteger(s.id) && !Number.isNaN(ms(s.date)) && typeof s.title === 'string' && typeof s.subtitle === 'string' &&
    Number.isFinite(s.resultBB) && (s.currency == null || typeof s.currency === 'string') && Array.isArray(s.hands) && s.hands.every(h => heroOf(h) !== null)
}
export function isPerf(p: unknown): p is PerfEntry {
  return isObj(p) && !Number.isNaN(ms(p.date)) && Number.isFinite(p.score) && typeof p.grade === 'string' && Number.isFinite(p.decisions)
}

export interface Account { uid: Uid; createdAt: number }
const tooOld = (date: string, a: Account): boolean => !(ms(date) >= a.createdAt - CLOCK_SKEW_MS)     // unknown creation date → true

/** The old app wrote the format in every session. Missing: the key and the row must agree instead. */
const formatOk = (s: { kind?: unknown }, kind: SessionKind): boolean => s.kind == null || s.kind === kind

/** Is this old local session the one this account uploaded? */
export function judgeSession(s: unknown, kind: SessionKind, row: Row | undefined, a: Account): Verdict {
  if (!isSession(s)) return 'corrupt'
  if (!row || row.user_id !== a.uid) return 'noRow'
  const cloud = row.hands
  if (!Array.isArray(cloud) || cloud.length === 0) return 'noHands'
  const same = Number(row.id) === s.id && row.kind === kind && formatOk(s, kind) && ms(row.played_at) === ms(s.date) &&
    row.title === s.title && row.subtitle === s.subtitle && Number(row.result_bb) === s.resultBB && (row.currency ?? null) === (s.currency ?? null) &&
    cloud.length === Math.min(CLOUD_MAX_HANDS, s.hands.length) && canonical(cloud) === canonical(s.hands.slice(-cloud.length)) &&
    new Set(s.hands.map(heroOf)).size === 1         // the hands the cloud doesn't have: same player all along
  if (!same) return 'mismatch'
  return tooOld(s.date, a) ? 'beforeAccount' : 'proven'
}

export function judgePerf(p: unknown, kind: SessionKind, rows: Row[], a: Account): Verdict {
  if (!isPerf(p)) return 'corrupt'
  // the instant to the microsecond, whatever the writing (lib/instant.ts) — the proof is otherwise unchanged
  const row = rows.find(r => r.user_id === a.uid && r.kind === kind && sameInstant(r.scored_at, p.date))
  if (!row) return 'noRow'
  if (Number(row.score) !== p.score || row.grade !== p.grade || Number(row.decisions) !== p.decisions) return 'mismatch'
  return tooOld(p.date, a) ? 'beforeAccount' : 'proven'
}

// ── reading the old keys ────────────────────────────────────────────────────
function raw(key: string): string | null { try { return localStorage.getItem(key) } catch { return null } }
/** null = there is something, but not the list we expect. */
function listOf(key: string): unknown[] | null {
  const text = raw(key)
  if (text === null) return []
  try { const v = JSON.parse(text) as unknown; return Array.isArray(v) ? v : null } catch { return null }
}
function hasUnprovable(): boolean {
  return UNPROVABLE.some(k => {
    const text = raw(k)
    if (!text) return false
    try { const v = JSON.parse(text) as unknown; return Array.isArray(v) ? v.length > 0 : isObj(v) && Object.values(v).some(x => x != null) } catch { return true }
  })
}
async function sha(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')
}

// ── claims ──────────────────────────────────────────────────────────────────
interface Claim { o: string; c?: string; conflict?: true }
type ClaimResult = 'mine' | 'other' | 'full'
/** Null = none. 'damaged' = unreadable: nobody gets that item any more. */
function claimOf(id: string): Claim | 'damaged' | null {
  const text = localStorage.getItem(CLAIM + id)
  if (text === null) return null
  try { const c = JSON.parse(text) as unknown; return isObj(c) && typeof c.o === 'string' ? c as unknown as Claim : 'damaged' } catch { return 'damaged' }
}
/** Take item `id`, in version `content`, for `owner`. `long` = it has more hands than the proof covers.
 *  Synchronous: nothing in this tab slips in
 *  between the check and the write; other tabs are kept out by the lock around the run. */
function claim(id: string, content: string, owner: string, long: boolean): ClaimResult {
  const key = CLAIM + id
  try {
    const now = claimOf(id)
    if (now === null) {
      const text = JSON.stringify({ o: owner, c: content } satisfies Claim)
      try { localStorage.setItem(key, text) } catch { return 'full' }
      return localStorage.getItem(key) === text ? 'mine' : 'other'
    }
    if (now === 'damaged' || now.conflict) return 'other'
    if (now.o === owner && (now.c === content || !long)) return 'mine'
    freeze(id, owner)            // two accounts have the row, or it changed since it was reserved
    return 'other'
  } catch { return 'full' }
}
/** Put an item on hold for everybody. What an account already has is left alone. */
function freeze(id: string, owner: string): void {
  const key = CLAIM + id
  try {
    const now = claimOf(id)
    if (now === 'damaged' || now?.conflict) return
    localStorage.setItem(key, JSON.stringify({ o: now?.o ?? owner, c: now?.c, conflict: true } satisfies Claim))
  } catch { /* full: judged again, the same way, next time */ }
}
function claimedByOther(id: string, owner: string): boolean {
  try { const c = claimOf(id); return c !== null && c !== 'damaged' && c.o !== owner } catch { return false }
}

// ── the run ─────────────────────────────────────────────────────────────────
/** One session or score, with every version of it found in the old keys. */
interface Item<T> {
  id: string                    // hash of its identity
  at: number | string           // what the cloud is asked for: session id, or instant
  kind: SessionKind
  versions: Map<string, T>      // by content
  broken: boolean               // one of them is unreadable, or of another format
}
interface Pick<T> { id: string; content: string; value: T; kind: SessionKind; long: boolean }
let last: { owner: Uid; report: LegacyReport } | null = null

const isReport = (r: unknown): r is LegacyReport => isObj(r) && r.v === 1 && Array.isArray(r.settled) && typeof r.source === 'string'
function stored(owner: Uid | null): LegacyReport | null { const r = readUser<unknown>(owner, REPORT); return isReport(r) ? r : null }

/** For the notice: the outcome for the account on screen, or null when there is nothing to say. */
export function legacyReport(): LegacyReport | null {
  const owner = currentUid()
  const r = last && last.owner === owner ? last.report : stored(owner)
  return r && !r.dismissed && (r.kept || r.restored > 0) ? r : null
}
export function dismissLegacy(): void {
  const owner = currentUid(), r = legacyReport()
  if (owner && r) publish(owner, { ...r, dismissed: true })
}
function publish(owner: Uid, report: LegacyReport): boolean {
  last = { owner, report }
  const ok = writeUser(owner, REPORT, report)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LEGACY_EVENT))
  return ok
}

/** One run for the signed-in account. Null = nothing to do. Safe to repeat and to interrupt. */
export async function migrateLegacy(): Promise<LegacyReport | null> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  return locks ? locks.request('yourpoker-legacy', run) : run()      // one tab at a time
}

async function run(): Promise<LegacyReport | null> {
  const owner = currentUid(), ep = currentEpoch()
  if (!isOpen(owner)) return null
  const read = (): Array<string | null> => [...KINDS.map(k => raw(HISTORY[k])), ...KINDS.map(k => raw(PERF[k]))]
  const texts = read()
  const kept = hasUnprovable()
  if (texts.every(t => t === null) && !kept) return null
  const before = stored(owner)
  const base: LegacyReport = { v: 1, at: Date.now(), state: 'retry', source: before?.source ?? '', settled: before?.settled ?? [], restored: before?.restored ?? 0, kept: before?.kept ?? (kept || texts.some(t => t !== null && t !== '[]')), dismissed: before?.dismissed }
  const stop = (why: LegacyReport['why']): LegacyReport => {
    const r: LegacyReport = { ...base, why }
    if (isCurrent(owner, ep)) publish(owner, r)
    return r
  }
  try {
    const source = await sha(canonical([texts, kept]))
    if (!isCurrent(owner, ep)) return stop('stopped')
    const settledFor = before?.state === 'done' || before?.why === 'storage'       // storage full: don't download it all again at each start
    if (before && settledFor && before.source === source && Math.abs(Date.now() - before.at) < RECHECK_MS) return before
    if (!writeUser(owner, REPORT, base)) return stop('storage')                     // no room even for this: nothing can be restored

    // No cloud identity (signed out of Supabase, admin-local…) → nothing can be proven.
    const session = await storedSession()
    if (!isCurrent(owner, ep)) return stop('stopped')
    if (session?.user?.id !== owner) return stop('noProof')
    const account: Account = { uid: owner, createdAt: ms(session.user.created_at) }
    const me = await sha(`owner|${owner}`)

    let unsure = kept, full = false, offline = false
    const settled = new Set(base.settled)
    const sessions = new Map<string, Item<SavedSession>>(), perfs = new Map<string, Item<PerfEntry>>()
    const add = async <T,>(to: Map<string, Item<T>>, identity: string, at: number | string, kind: SessionKind, content: string, value: T | null): Promise<void> => {
      const item = to.get(identity) ?? { id: await sha(identity), at, kind, versions: new Map<string, T>(), broken: false }
      to.set(identity, item)
      if (item.kind !== kind || value === null) item.broken = true
      if (value !== null) item.versions.set(await sha(content), value)
    }
    for (const kind of KINDS) {
      const oldSessions = listOf(HISTORY[kind]), oldPerfs = listOf(PERF[kind])
      if (!oldSessions || !oldPerfs) unsure = true
      for (const s of oldSessions ?? []) {
        const good = isSession(s) && formatOk(s, kind)
        if (!good) unsure = true
        if (isObj(s) && Number.isSafeInteger(s.id)) await add(sessions, `session|${s.id}`, s.id as number, kind, good ? canonical({ ...pick(s as unknown as SavedSession), date: ms(s.date) }) : '', good ? s as unknown as SavedSession : null)
      }
      for (const p of oldPerfs ?? []) {
        if (!isPerf(p)) { unsure = true; continue }
        await add(perfs, `perf|${kind}|${ms(p.date)}`, new Date(p.date).toISOString(), kind, canonical([p.score, p.grade, p.decisions]), p)
      }
    }
    if (!isCurrent(owner, ep)) return stop('stopped')

    // Already settled: only look whether the old keys now tell another story than what was given.
    const longer = (i: Item<unknown>): boolean => [...i.versions.values()].some(v => isObj(v) && Array.isArray(v.hands) && v.hands.length > CLOUD_MAX_HANDS)
    const open = <T,>(items: Map<string, Item<T>>, known: (i: Item<T>) => boolean): Item<T>[] => [...items.values()].filter(i => {
      if (!settled.has(i.id)) return true
      const c = claimOf(i.id)
      const asGiven = c && c !== 'damaged' && i.versions.size === 1 && i.versions.has(c.c ?? '') && !longer(i)
      if (i.broken || !(asGiven || known(i))) unsure = true
      return false
    })
    const own = new Map(KINDS.flatMap(k => storedSessions(owner, k).map(s => [s.id, s] as const)))
    const todoS = open(sessions, i => { const have = own.get(Number(i.at)); return !!have && [...i.versions.values()].every(v => covers([have], v)) })
    const todoP = open(perfs, () => false)

    const picks: { s: Pick<SavedSession>[]; p: Pick<PerfEntry>[] } = { s: [], p: [] }, hold: string[] = []
    const keep = (id: string): void => { if (!claimedByOther(id, me)) unsure = true }
    /** Several versions that don't agree: nobody chooses. Recorded by an account that can prove one,
     *  so that an old tab dropping one of them later doesn't make the other look certain. */
    const disagree = (id: string, proven: boolean): void => { keep(id); if (proven) hold.push(id) }

    for (let n = 0; n < todoS.length; n += 40) {
      const part = todoS.slice(n, n + 40)
      const { data, error } = await supabase.from('sessions').select('user_id,kind,id,played_at,title,subtitle,result_bb,currency,hands')
        .eq('user_id', owner).in('id', part.map(i => i.at))
      if (!isCurrent(owner, ep)) return stop('stopped')
      if (error || !Array.isArray(data)) { offline = true; continue }
      for (const i of part) {
        const row = (data as Row[]).find(r => Number(r.id) === i.at), all = [...i.versions]
        const proven = (v: SavedSession): boolean => judgeSession(v, (v.kind ?? i.kind), row, account) === 'proven'
        const whole = i.broken ? null : wholeVersion(all.map(([, v]) => v))
        if (!whole) { disagree(i.id, all.some(([, v]) => proven(v))); continue }
        if (!proven(whole)) { keep(i.id); continue }
        const long = whole.hands.length > CLOUD_MAX_HANDS
        if (long) unsure = true                         // its earlier hands stay in quarantine
        picks.s.push({ id: i.id, content: all.find(([, v]) => v === whole)![0], value: { ...whole, hands: whole.hands.slice(-CLOUD_MAX_HANDS) }, kind: i.kind, long })
      }
    }
    for (const kind of KINDS) {
      const part = todoP.filter(i => i.kind === kind)
      if (!part.length) continue
      const { data, error } = await supabase.from('perf_scores').select('user_id,kind,scored_at,score,grade,decisions')
        .eq('user_id', owner).eq('kind', kind).in('scored_at', part.map(i => i.at))
      if (!isCurrent(owner, ep)) return stop('stopped')
      if (error || !Array.isArray(data)) { offline = true; continue }
      for (const i of part) {
        const all = [...i.versions], good = all.filter(([, v]) => judgePerf(v, kind, data as Row[], account) === 'proven')
        if (all.length > 1) disagree(i.id, good.length > 0)
        else if (good.length) picks.p.push({ id: i.id, content: all[0][0], value: all[0][1], kind, long: false })
        else keep(i.id)
      }
    }
    // an old tab wrote meanwhile → judge again on what is there now
    if (canonical(read()) !== canonical(texts)) return stop('stopped')

    // ── from here on, no await: the account can't change under the writes ──
    hold.forEach(id => freeze(id, me))
    let restored = 0
    const settle = <T,>(items: Pick<T>[], restore: (list: T[]) => RestoreResult[]): boolean => {
      const mine = items.filter(i => { const c = claim(i.id, i.content, me, i.long); if (c === 'full') full = true; if (c === 'other') unsure = true; return c !== 'full' })
      let added = 0
      restore(mine.map(i => i.value)).forEach((r, n) => {
        if (r === 'failed') full = true
        else if (r === 'noRoom') unsure = true         // the list is at its limit: the original stays, nothing is pushed out
        else { settled.add(mine[n].id); if (r === 'restored') added++ }
      })
      restored += added
      return added > 0
    }
    const news = KINDS.map(k => settle(picks.s.filter(i => i.kind === k), list => restoreSessions(owner, k, list))).some(Boolean)
    const newPerfs = KINDS.map(k => settle(picks.p.filter(i => i.kind === k), list => restorePerfs(owner, k, list))).some(Boolean)
    const done = !offline && !full
    const report: LegacyReport = {
      v: 1, at: Date.now(), state: done ? 'done' : 'retry', why: full ? 'storage' : offline ? 'network' : undefined,
      source, settled: [...settled], restored: base.restored + restored, kept: unsure || !done,
      dismissed: restored > 0 ? false : base.dismissed,
    }
    if (!publish(owner, report)) { report.state = 'retry'; report.why = 'storage' }
    if (typeof window !== 'undefined') {
      if (news) window.dispatchEvent(new Event(HISTORY_SYNCED_EVENT))
      if (newPerfs) window.dispatchEvent(new Event(PERF_SYNCED_EVENT))
    }
    return report
  } catch { return stop('network') }
}

function pick(s: SavedSession): Omit<SavedSession, 'kind'> {
  return { id: s.id, date: s.date, title: s.title, subtitle: s.subtitle, resultBB: s.resultBB, currency: s.currency ?? undefined, hands: s.hands }
}

// ── app entry: once per sign-in, again only if it could not finish ──
let finished = -1
export async function startLegacyMigration(): Promise<void> {
  const ep = currentEpoch()
  if (finished === ep) return
  const r = await migrateLegacy()
  if (r?.state !== 'retry' || r.why === 'storage' || r.why === 'noProof') finished = ep
}
