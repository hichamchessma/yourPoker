// Pure bankroll economy core (no I/O, no React).
// Starting capital, 7-day daily bonus ladder, anti-broke rescue, referral bonus & 4 Stakes Salons.
import { dayKey } from './freemium'

export const STARTING_BALANCE = 10_000
export const DAILY_BONUS_LADDER = [1_000, 1_500, 2_000, 2_500, 3_000, 4_000, 5_000] as const
export const RESCUE_THRESHOLD = 500
export const RESCUE_AMOUNT = 2_000
export const REFERRAL_BONUS = 5_000

export type SalonId = 'bronze' | 'argent' | 'or' | 'macao'

export interface Salon {
  id: SalonId
  sb: number
  bb: number
  buyIn: number       // 50 BB standard buy-in
  unlockAt: number    // minimum wallet balance required to unlock this salon
  accent: string
}

export const SALONS: readonly Salon[] = [
  { id: 'bronze', sb: 50,  bb: 100,   buyIn: 5_000,  unlockAt: 0,       accent: '#cd8a54' },
  { id: 'argent', sb: 100, bb: 200,   buyIn: 10_000, unlockAt: 20_000,  accent: '#cbd5e1' },
  { id: 'or',     sb: 250, bb: 500,   buyIn: 25_000, unlockAt: 50_000,  accent: '#f0d060' },
  { id: 'macao',  sb: 500, bb: 1_000, buyIn: 50_000, unlockAt: 100_000, accent: '#a855f7' },
]

export interface WalletData {
  balance: number
  lifetimeProfit: number
  lastBonusDay: string | null
  bonusStreak: number          // 1..7
  lastRescueDay: string | null
  updatedAt: number
}

export const initialWallet = (now = Date.now()): WalletData => ({
  balance: STARTING_BALANCE,
  lifetimeProfit: 0,
  lastBonusDay: null,
  bonusStreak: 0,
  lastRescueDay: null,
  updatedAt: now,
})

function yesterdayOf(today: string): string {
  const d = new Date(`${today}T12:00:00`)
  d.setDate(d.getDate() - 1)
  return dayKey(d)
}

export function canClaimDailyBonus(w: WalletData, today = dayKey()): boolean {
  return w.lastBonusDay !== today
}

export function nextDailyBonusInfo(w: WalletData, today = dayKey()): { dayNum: number; amount: number; canClaim: boolean } {
  const canClaim = canClaimDailyBonus(w, today)
  const continues = w.lastBonusDay === yesterdayOf(today)
  const nextStreak = canClaim
    ? (continues ? Math.min(7, (w.bonusStreak % 7) + 1) : 1)
    : Math.max(1, Math.min(7, w.bonusStreak || 1))
  const idx = Math.max(0, Math.min(DAILY_BONUS_LADDER.length - 1, nextStreak - 1))
  return { dayNum: nextStreak, amount: DAILY_BONUS_LADDER[idx], canClaim }
}

export function claimDailyBonus(w: WalletData, today = dayKey(), now = Date.now()): { claimed: number; next: WalletData } {
  if (!canClaimDailyBonus(w, today)) return { claimed: 0, next: w }
  const info = nextDailyBonusInfo(w, today)
  return {
    claimed: info.amount,
    next: {
      ...w,
      balance: w.balance + info.amount,
      lastBonusDay: today,
      bonusStreak: info.dayNum,
      updatedAt: now,
    },
  }
}

export function canClaimRescue(w: WalletData, today = dayKey()): boolean {
  return w.balance < RESCUE_THRESHOLD && w.lastRescueDay !== today
}

export function claimRescue(w: WalletData, today = dayKey(), now = Date.now()): { claimed: number; next: WalletData } {
  if (!canClaimRescue(w, today)) return { claimed: 0, next: w }
  return {
    claimed: RESCUE_AMOUNT,
    next: {
      ...w,
      balance: w.balance + RESCUE_AMOUNT,
      lastRescueDay: today,
      updatedAt: now,
    },
  }
}

export function applyWalletDelta(w: WalletData, delta: number, trackProfit = true, now = Date.now()): WalletData {
  const d = Math.round(delta)
  if (!Number.isFinite(d) || d === 0) return w
  const nextBal = Math.max(0, w.balance + d)
  return {
    ...w,
    balance: nextBal,
    lifetimeProfit: trackProfit ? w.lifetimeProfit + d : w.lifetimeProfit,
    updatedAt: now,
  }
}

export function nextSalonOf(balance: number): { current: Salon; next: Salon | null; pct: number; missing: number } {
  let current: Salon = SALONS[0]
  let next: Salon | null = null
  for (const s of SALONS) {
    if (balance >= s.unlockAt) current = s
    else { next = s; break }
  }
  if (!next) return { current, next: null, pct: 100, missing: 0 }
  const span = Math.max(1, next.unlockAt - current.unlockAt)
  const pct = Math.max(0, Math.min(100, Math.round(((balance - current.unlockAt) / span) * 100)))
  return { current, next, pct, missing: Math.max(0, next.unlockAt - balance) }
}
