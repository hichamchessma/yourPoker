// ─────────────────────────────────────────────────────────────────────────────
// DIAGNOSIS ONLY: which old keys could one day be freed, and why the others can't. It reads; it never
// writes, removes or clears anything, and nothing in the app calls it (no button). Freeing a key is a
// later, separate decision.
//
// A key is eligible only if ALL hold: on the closed list · its source still there · an archive of
// exactly that text, transaction complete, read back (journal 'verified') · intact NOW (full check:
// size + digest) · no storage error · and so restorable (readArchive gives back the very text).
// ─────────────────────────────────────────────────────────────────────────────
import { ARCHIVED_KEYS, checkArchives, readArchive, type ArchiveCheck, type ArchivedKey } from './legacyArchive'

export type Blocker = 'noSource' | 'notArchived' | 'changedSinceArchive' | 'unverified' | 'damaged' | 'notRestorable' | 'storage'
export interface KeyDiagnosis {
  key: ArchivedKey
  present: boolean
  /** Every archived version of the key, with its integrity as checked just now. */
  versions: ArchiveCheck[]
  eligible: boolean
  blockers: Blocker[]
  /** What freeing it might give back: UTF-16 characters × 2. An estimate, not what the browser counts. */
  estimatedBytes: number
}
export interface ReleaseDiagnosis { at: number; estimate: 'utf16-chars×2'; keys: KeyDiagnosis[]; eligibleBytes: number }

async function digest(text: string): Promise<string> {
  const units = new Uint16Array(text.length)
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', units))].map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function diagnoseRelease(): Promise<ReleaseDiagnosis> {
  let checks: ArchiveCheck[] = [], broken = false
  try { checks = await checkArchives() } catch { broken = true }
  const keys: KeyDiagnosis[] = []
  for (const key of ARCHIVED_KEYS) {
    const blockers = new Set<Blocker>(), versions = checks.filter(c => c.key === key)
    let raw: string | null = null
    try { raw = localStorage.getItem(key) } catch { blockers.add('storage') }
    if (broken) blockers.add('storage')
    if (raw === null && !blockers.has('storage')) blockers.add('noSource')
    if (raw !== null) {
      const sha = await digest(raw).catch(() => null)
      const mine = sha ? versions.find(v => v.sha === sha) : undefined
      if (!sha) blockers.add('storage')
      else if (!mine) blockers.add(versions.length ? 'changedSinceArchive' : 'notArchived')
      else if (mine.integrity === 'unverified') blockers.add('unverified')
      else if (mine.integrity !== 'intact') blockers.add('damaged')
      else if (await readArchive(key, sha).catch(() => null) !== raw) blockers.add('notRestorable')
    }
    keys.push({ key, present: raw !== null, versions, eligible: blockers.size === 0, blockers: [...blockers], estimatedBytes: (raw?.length ?? 0) * 2 })
  }
  return { at: Date.now(), estimate: 'utf16-chars×2', keys, eligibleBytes: keys.filter(k => k.eligible).reduce((n, k) => n + k.estimatedBytes, 0) }
}
