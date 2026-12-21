// ─────────────────────────────────────────────────────────────────────────────
// A verified copy, in IndexedDB, of what the app kept before the accounts had their own space.
// It belongs to NOBODY: never shown, never attributed, never uploaded. The old keys are only READ:
// nothing here empties, changes or removes one. (Freeing their room is a later, separate decision.)
//
// found → copied (one transaction) → read again, apart → same text and same digest → 'verified'.
// Interrupted anywhere, the next run picks up where it was. An old key that changed since is a NEW
// version beside the earlier ones.
// ─────────────────────────────────────────────────────────────────────────────
import { hasIdb, req, tx } from './idb'

/** The only keys ever read here. Nothing about the session (tokens), the PRO cache or the preferences. */
export const ARCHIVED_KEYS = [
  'yourpoker_history_cash', 'yourpoker_history_tournaments', 'yourpoker.perf.cash', 'yourpoker.perf.tournament',
  'yourpoker_live_sessions', 'yourpoker_scenarios', 'yourpoker_scenarios_last', 'yourpoker_handtrainer_ranges',
] as const
export type ArchivedKey = typeof ARCHIVED_KEYS[number]

/** When somebody should look at an archive again. A reminder: nothing is deleted then, or ever, from here. */
export const REVIEW_AFTER_DAYS = 180
const DAY = 86_400_000

export interface ArchiveEntry {
  key: ArchivedKey; sha: string; chars: number
  /** 'verified' is HISTORY (it was read back once). Whether the copy is still whole: checkArchives. */
  state: 'copied' | 'verified'
  copiedAt: number; verifiedAt?: number; reviewAfterDays: number
  /** Times the copy was found missing or damaged and made again from the unchanged source. */
  repairs?: number
}

/** SHA-256 of the text exactly as stored (UTF-16 units: no character can be silently replaced). */
async function digest(text: string): Promise<string> {
  const units = new Uint16Array(text.length)
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', units))].map(b => b.toString(16).padStart(2, '0')).join('')
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
/** A journal line the code can trust (an old or broken one is treated as missing). */
function sound(e: unknown): e is ArchiveEntry {
  const x = e as Partial<ArchiveEntry> | undefined
  return !!x && (ARCHIVED_KEYS as readonly string[]).includes(x.key ?? '') && /^[0-9a-f]{64}$/.test(x.sha ?? '') && Number.isInteger(x.chars) && num(x.chars) &&
    (x.state === 'copied' || x.state === 'verified') && num(x.copiedAt) && num(x.reviewAfterDays) && (x.state === 'copied' || num(x.verifiedAt))
}

const rawOf = (key: ArchivedKey, sha: string): Promise<string | undefined> =>
  tx(['archives'], 'readonly', async store => { const r = await req<{ raw?: unknown } | undefined>(store('archives').get([key, sha])); return typeof r?.raw === 'string' ? r.raw : undefined })
/** The journal as it is: only sound lines (see checkArchives for the others). */
export const listArchives = async (): Promise<ArchiveEntry[]> => (await tx(['archiveLog'], 'readonly', store => req<unknown[]>(store('archiveLog').getAll()))).filter(sound)

async function archiveOne(key: ArchivedKey, raw: string): Promise<void> {
  const sha = await digest(raw), at = [key, sha]
  const entryIn = async (store: (n: string) => IDBObjectStore): Promise<ArchiveEntry | undefined> => { const e = await req<unknown>(store('archiveLog').get(at)); return sound(e) ? e : undefined }
  const state = async (): Promise<{ entry?: ArchiveEntry; back?: string }> => ({ entry: await tx(['archiveLog'], 'readonly', entryIn), back: await rawOf(key, sha) })
  const { entry, back } = await state()
  // `raw` has digest `sha`, so a copy equal to it is whole: a string comparison, no second digest
  if (entry?.state === 'verified' && entry.chars === raw.length && back === raw) return
  // the copy is missing or damaged, or its journal line is: made again from the source, which is that very version
  await tx(['archives', 'archiveLog'], 'readwrite', async store => {
    const e = await entryIn(store), now = await req<{ raw?: unknown } | undefined>(store('archives').get(at))
    const whole = now?.raw === raw
    if (!whole) await req(store('archives').put({ key, sha, raw }))
    const line: ArchiveEntry = { key, sha, chars: raw.length, state: 'copied', copiedAt: e?.copiedAt ?? Date.now(), reviewAfterDays: e?.reviewAfterDays ?? REVIEW_AFTER_DAYS, repairs: (e?.repairs ?? 0) + (e && !whole ? 1 : 0), ...(e?.verifiedAt ? { verifiedAt: e.verifiedAt } : {}) }
    await req(store('archiveLog').put(line))
  })
  // read back once the transaction is complete, apart from it
  const again = await rawOf(key, sha)
  if (again !== raw || await digest(again) !== sha) throw new Error('archive: what was read back is not what was written')
  await tx(['archiveLog'], 'readwrite', async store => {
    const e = await entryIn(store)
    if (e?.state === 'copied') await req(store('archiveLog').put({ ...e, state: 'verified', verifiedAt: Date.now() }))
  })
}

/** Safe to run at any time, as often as wanted, in several tabs. False = something is left for the next run.
 *  It mends what it can from the old keys as they are now; a version whose key has changed or gone
 *  can't be mended (checkArchives tells). */
export async function archiveLegacy(): Promise<boolean> {
  if (!hasIdb() || !globalThis.crypto?.subtle) return false
  let all = true
  for (const key of ARCHIVED_KEYS) {
    try {
      const raw = localStorage.getItem(key)
      if (raw !== null) await archiveOne(key, raw)
    } catch { all = false }
  }
  return all
}

/** 'intact' = journal sound, copy there, same size and digest · 'unverified' = intact but never read
 *  back · 'missing' / 'damaged' = the copy · 'badLog' = journal line unusable · 'unlogged' = a copy without journal. */
export type Integrity = 'intact' | 'unverified' | 'missing' | 'damaged' | 'badLog' | 'unlogged'
export interface ArchiveCheck { key: ArchivedKey; sha: string; integrity: Integrity; chars?: number; verifiedAt?: number }
/** The FULL check: every copy read and its digest computed again. Slow on purpose; required before any
 *  old key is ever freed (lib/legacyRelease.ts). Changes nothing. */
export async function checkArchives(): Promise<ArchiveCheck[]> {
  const [lines, keys] = await tx(['archiveLog', 'archives'], 'readonly', store => Promise.all([req<unknown[]>(store('archiveLog').getAll()), req(store('archives').getAllKeys())]))
  const out: ArchiveCheck[] = [], seen = new Set<string>()
  for (const l of lines) {
    const x = l as { key: ArchivedKey; sha: string }
    seen.add(`${x.key}|${x.sha}`)
    if (!sound(l)) { out.push({ key: x.key, sha: x.sha, integrity: 'badLog' }); continue }
    const raw = await rawOf(l.key, l.sha)
    const integrity: Integrity = raw === undefined ? 'missing' : raw.length !== l.chars || await digest(raw) !== l.sha ? 'damaged' : l.state === 'verified' ? 'intact' : 'unverified'
    out.push({ key: l.key, sha: l.sha, integrity, chars: l.chars, verifiedAt: l.verifiedAt })
  }
  for (const k of keys as [ArchivedKey, string][]) if (!seen.has(`${k[0]}|${k[1]}`)) out.push({ key: k[0], sha: k[1], integrity: 'unlogged' })
  return out
}

/** The archived text, or null unless it is verified AND still matches its size and digest. */
export async function readArchive(key: ArchivedKey, sha: string): Promise<string | null> {
  const entry = (await listArchives()).find(e => e.key === key && e.sha === sha)
  const raw = entry?.state === 'verified' ? await rawOf(key, sha) : undefined
  return raw !== undefined && raw.length === entry?.chars && await digest(raw) === sha ? raw : null
}

/** Put an archive back under its old key, ONLY if that key is gone: existing data is never replaced.
 *  Nothing in the app calls it: it proves that the archives can be used. */
export async function restoreArchive(key: ArchivedKey, sha: string): Promise<'restored' | 'occupied' | 'unusable' | 'failed'> {
  const raw = await readArchive(key, sha)
  if (raw === null) return 'unusable'
  try {
    if (localStorage.getItem(key) !== null) return 'occupied'
    localStorage.setItem(key, raw)
    return localStorage.getItem(key) === raw ? 'restored' : 'failed'
  } catch { return 'failed' }
}

/** The verified archives somebody should look at again. Lists them, touches nothing. */
export const archivesToReview = async (now = Date.now(), days?: number): Promise<ArchiveEntry[]> =>
  (await listArchives()).filter(e => e.verifiedAt !== undefined && now - e.verifiedAt >= (days ?? e.reviewAfterDays) * DAY)
