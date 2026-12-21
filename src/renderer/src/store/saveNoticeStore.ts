// What to tell the player when this device could not store what was just played. Nothing is said
// when the local save works: then everything is safe, cloud or not.
// One incident per item (session, score), closed when that very item gets stored after all: the
// notice is always the worst of those still open, for the account on screen.
import { create } from 'zustand'
import { currentUid, onUserPurge, onUserSwitch, type Uid } from '../lib/userStorage'

/** 'cloud' = all of it is in the account, online · 'partial' = only its last hands are · 'lost' =
 *  neither: it lives in this tab until it closes. */
export type SaveNotice = 'cloud' | 'partial' | 'lost'
export const useSaveNotice = create<{ notice: SaveNotice | null }>(() => ({ notice: null }))

const RANK: Record<SaveNotice, number> = { cloud: 0, partial: 1, lost: 2 }
interface Incident { owner: Uid; notice: SaveNotice; seen: boolean }
const incidents = new Map<string, Incident>()
const idOf = (owner: Uid, item: string): string => `${owner}|${item}`

function refresh(): void {
  const open = [...incidents.values()].filter(i => i.owner === currentUid() && !i.seen).map(i => i.notice)
  useSaveNotice.setState({ notice: open.sort((a, b) => RANK[b] - RANK[a])[0] ?? null })
}
onUserSwitch(refresh)
onUserPurge(owner => { for (const [k, i] of [...incidents]) if (i.owner === owner) incidents.delete(k); refresh() })

export function tellSave(owner: Uid, item: string, notice: SaveNotice): void { incidents.set(idOf(owner, item), { owner, notice, seen: false }); refresh() }
/** The item is safe on this device, or was deleted: nothing left to say about it. */
export function settleSave(owner: Uid, item: string): void { if (incidents.delete(idOf(owner, item))) refresh() }
/** Closed by the player: what is open now is not shown again. A new failure is. */
export function dismissSave(): void { for (const i of incidents.values()) if (i.owner === currentUid()) i.seen = true; refresh() }
