// The free player's daily Hand Trainer counters + the training-day streak. localStorage is the
// source of truth (instant, offline); Supabase `daily_usage` is a mirror whose counters can only
// go up (DB trigger) — so a cleared browser or a second device never gets a fresh quota.
// PER ACCOUNT (lib/userStorage.ts): one player's hands never count against another's quota.
import { create } from 'zustand'
import { supabase } from '../lib/supabase'
import { signedInAs } from '../lib/cloudOwner'
import { currentEpoch, currentUid, isCurrent, onUserSwitch, readUser, writeUser, type Uid } from '../lib/userStorage'
import { useEntitlements } from '../lib/entitlements'
import { useUpgrade } from './upgradeStore'
import { track } from '../lib/analytics'
import { canStartHand, consumeHand, liveHandUse, dayKey, mergeUsage, usageOn, type DayUsage, type TrainerModule } from '../lib/freemium'

const KEY = 'daily_usage'
const MAX_DAYS = 120

interface Saved { usage: DayUsage; days: string[] }
function load(): Saved {
  const s = readUser<Saved>(currentUid(), KEY)
  if (s?.usage && Array.isArray(s.days)) return s
  return { usage: usageOn(null, dayKey()), days: [] }
}

// funnel event when the free quota stops a hand — once per day × module × reason (not on every click)
const limitSeen = new Set<string>()
function trackLimit(mod: TrainerModule, reason: string, day: string) {
  const k = `${day}|${mod}|${reason}`
  if (limitSeen.has(k)) return
  limitSeen.add(k)
  track('daily_limit_reached', { module: mod, reason })
}

async function push(uid: Uid | null, u: DayUsage): Promise<void> {
  if (!await signedInAs(uid)) return
  try { await supabase.from('daily_usage').upsert({ user_id: uid, day: u.day, hands: u.hands, premium: u.premium }, { onConflict: 'user_id,day' }) } catch { /* offline */ }
}

interface UsageState extends Saved {
  /** Today's counters (rolls over at local midnight). */
  today: () => DayUsage
  /** Deal a hand in a module: consumes the quota and returns true, or opens the upgrade modal. */
  tryStartHand: (mod: TrainerModule) => boolean
  /** Deal a live-table hand (see liveHandUse): false = blocked, the upgrade modal is open. */
  tryLiveHand: (registered: boolean) => boolean
  pullFromCloud: () => Promise<void>
}

export const useUsage = create<UsageState>((set, get) => {
  const commit = (usage: DayUsage) => {
    const days = get().days.includes(usage.day) ? get().days : [...get().days, usage.day].slice(-MAX_DAYS)
    set({ usage, days }); writeUser(currentUid(), KEY, { usage, days })
    void push(currentUid(), usage)
  }
  return {
  ...load(),
  today: () => usageOn(get().usage, dayKey()),
  tryStartHand: (mod) => {
    if (currentUid() === null) return false       // nobody to charge the hand to
    const isPro = useEntitlements.getState().isPro
    const u = get().today()
    const block = canStartHand(isPro, mod, u)
    if (block) { trackLimit(mod, block, u.day); useUpgrade.getState().open({ reason: block }); return false }
    commit(consumeHand(u, mod))
    return true
  },
  tryLiveHand: (registered) => {
    if (currentUid() === null) return false
    const isPro = useEntitlements.getState().isPro
    const u = get().today()
    const { block, next } = liveHandUse(isPro, u, registered)
    if (block) { trackLimit('live', block, u.day); useUpgrade.getState().open({ reason: block }); return false }
    if (next !== u) commit(next)
    return true
  },
  pullFromCloud: async () => {
    const uid = currentUid(), ep = currentEpoch()
    if (!await signedInAs(uid)) return
    try {
      const since = new Date(); since.setDate(since.getDate() - MAX_DAYS)
      const { data, error } = await supabase.from('daily_usage').select('day,hands,premium').eq('user_id', uid).gte('day', dayKey(since))
      if (error || !data || !isCurrent(uid, ep)) return     // the account changed meanwhile → not its counters
      const today = dayKey()
      const row = data.find(r => r.day === today)
      const usage = mergeUsage(get().today(), row ? { day: today, hands: Number(row.hands) || 0, premium: Number(row.premium) || 0 } : null)
      const days = [...new Set([...get().days, ...data.filter(r => Number(r.hands) > 0).map(r => String(r.day))])].sort().slice(-MAX_DAYS)
      set({ usage, days }); writeUser(uid, KEY, { usage, days })
    } catch { /* offline — keep the local counters */ }
  },
  }
})

onUserSwitch(() => { limitSeen.clear(); useUsage.setState(load()) })
