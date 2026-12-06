// ─── FREE vs MEMBRE PRO — the access rules (pure, tested in the coach bench) ───────
// FREE: 8 hands a day (reset at local midnight), Hand Trainer AND live table together, of which
// at most 2 in the premium modules (Barrel Mastery / Marrakech Turbo Sim); GTO only (🔥 PRO EXPLOIT
// shows an upgrade modal); the My Ranges editor edits ONE chart (scenario × position). Live table:
// each cash hand costs one; a tournament needs one to register and is never cut once started
// (its hands still count). The Preflop Ranges quiz in GTO, scenarios and replays stay unlimited.
// PRO: everything, unlimited. The counters live in store/usageStore (local + Supabase mirror).

/** MEMBRE PRO — must match the two Stripe Payment Links (VITE_STRIPE_CHECKOUT_MONTHLY / _YEARLY). */
export const PRICE = { monthly: 14.99, yearly: 89, currency: '€' }

export const FREE_DAILY_HANDS = 8
export const FREE_PREMIUM_TRIALS = 2
export const FREE_RANGE_CHARTS = 1

/** The modules that consume the daily quota (Hand Trainer + the live cash / tournament table). */
export type TrainerModule = 'spotread' | 'decision' | 'turnproj' | 'barrel' | 'marrakech' | 'live'
export const PREMIUM_MODULES: TrainerModule[] = ['barrel', 'marrakech']

export interface DayUsage { day: string; hands: number; premium: number }
export type Block = 'quota' | 'premium' | null
export type UpgradeReason = 'quota' | 'premium' | 'proMode' | 'ranges'

/** Local calendar day (YYYY-MM-DD) — the quota resets at the player's own midnight. */
export function dayKey(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** Today's counters (yesterday's row means a fresh day). */
export const usageOn = (u: DayUsage | null | undefined, day: string): DayUsage =>
  u && u.day === day ? u : { day, hands: 0, premium: 0 }

/** Can this player deal a new hand in this module? null = yes, else why not. */
export function canStartHand(isPro: boolean, mod: TrainerModule, u: DayUsage): Block {
  if (isPro) return null
  if (u.hands >= FREE_DAILY_HANDS) return 'quota'
  if (PREMIUM_MODULES.includes(mod) && u.premium >= FREE_PREMIUM_TRIALS) return 'premium'
  return null
}

/** The counters after one more hand (a premium hand counts in BOTH). */
export const consumeHand = (u: DayUsage, mod: TrainerModule): DayUsage =>
  ({ ...u, hands: u.hands + 1, premium: u.premium + (PREMIUM_MODULES.includes(mod) ? 1 : 0) })

/** A live-table hand. `registered` = a tournament already under way: never blocked (a started
 *  MTT is never cut), its hands count while the quota lasts. Otherwise (cash hand, or the first
 *  hand of a tournament = registering) the normal daily quota applies. */
export function liveHandUse(isPro: boolean, u: DayUsage, registered: boolean): { block: Block; next: DayUsage } {
  if (isPro) return { block: null, next: consumeHand(u, 'live') }   // counted (streak), never blocked
  if (registered) return { block: null, next: u.hands < FREE_DAILY_HANDS ? consumeHand(u, 'live') : u }
  const block = canStartHand(false, 'live', u)
  return { block, next: block ? u : consumeHand(u, 'live') }
}

export const handsLeft = (isPro: boolean, u: DayUsage): number => isPro ? Infinity : Math.max(0, FREE_DAILY_HANDS - u.hands)

/** 🔥 PRO EXPLOIT (and its charts) is a PRO feature; GTO and MY RANGES stay free. */
export const canUseMode = (isPro: boolean, mode: string): boolean => isPro || (mode !== 'pro' && mode !== 'exploit')

/** My Ranges editor: a free player customises ONE chart (`scenario:position`); the one he already
 *  changed stays editable, any other needs PRO. `edited` = the charts that differ from standard. */
export const canEditChart = (isPro: boolean, edited: string[], chart: string): boolean =>
  isPro || edited.includes(chart) || edited.length < FREE_RANGE_CHARTS

/** Consecutive training days ending today — or yesterday, while today is still to be played. */
export function streakOf(days: string[], today: string): number {
  const set = new Set(days)
  const d = new Date(today + 'T12:00:00')
  if (!set.has(dayKey(d))) d.setDate(d.getDate() - 1)
  let n = 0
  while (set.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1) }
  return n
}

/** Merge a cloud row into the local one: the counters only ever go up (a cleared browser or a
 *  second device can't hand out a fresh quota). */
export const mergeUsage = (a: DayUsage, b: DayUsage | null): DayUsage =>
  !b || b.day !== a.day ? a : { day: a.day, hands: Math.max(a.hands, b.hands), premium: Math.max(a.premium, b.premium) }
