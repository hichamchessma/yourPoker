// Per-account Play-Money Bankroll store (localStorage source of truth + Supabase `wallets` mirror).
// Strictly isolated per account via userStorage.ts.
import { create } from 'zustand'
import { supabase } from '../lib/supabase'
import { signedInAs } from '../lib/cloudOwner'
import { currentEpoch, currentUid, isCurrent, onUserSwitch, readUser, writeUser, type Uid } from '../lib/userStorage'
import { dayKey } from '../lib/freemium'
import {
  initialWallet, claimDailyBonus, claimRescue, applyWalletDelta, type WalletData,
} from '../lib/walletCore'

const KEY = 'wallet_v1'

function load(owner: Uid | null): WalletData {
  const raw = readUser<Partial<WalletData>>(owner, KEY)
  if (!raw || typeof raw.balance !== 'number' || !Number.isFinite(raw.balance)) return initialWallet()
  return {
    balance: Math.max(0, Math.round(raw.balance)),
    lifetimeProfit: typeof raw.lifetimeProfit === 'number' && Number.isFinite(raw.lifetimeProfit) ? Math.round(raw.lifetimeProfit) : 0,
    lastBonusDay: typeof raw.lastBonusDay === 'string' ? raw.lastBonusDay : null,
    bonusStreak: typeof raw.bonusStreak === 'number' ? raw.bonusStreak : 0,
    lastRescueDay: typeof raw.lastRescueDay === 'string' ? raw.lastRescueDay : null,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
  }
}

async function pushCloud(uid: Uid | null, w: WalletData, ep: number): Promise<void> {
  if (uid === null || uid === 'admin-local' || !await signedInAs(uid) || !isCurrent(uid, ep)) return
  try {
    await supabase.from('wallets').upsert({
      user_id: uid,
      balance: w.balance,
      lifetime_profit: w.lifetimeProfit,
      last_bonus_day: w.lastBonusDay,
      bonus_streak: w.bonusStreak,
      last_rescue_day: w.lastRescueDay,
      updated_at: new Date(w.updatedAt).toISOString(),
    }, { onConflict: 'user_id' })
  } catch { /* offline or table not yet provisioned */ }
}

interface WalletState extends WalletData {
  claimBonus: () => number
  claimRescueChips: () => number
  /** Apply cash hand net delta (can be negative or positive). */
  applyCashDelta: (delta: number) => void
  /** Debit a tournament buy-in (returns false if insufficient funds). */
  debitBuyIn: (amount: number) => boolean
  /** Credit a tournament prize payout (only called when ITM). */
  creditPrize: (amount: number) => void
  /** Transfer positive guest winnings into the newly signed-in account. */
  creditGuestWinnings: (amount: number) => void
  pullFromCloud: () => Promise<void>
}

export const useWallet = create<WalletState>((set, get) => {
  const commit = (next: WalletData, owner: Uid | null = currentUid()) => {
    if (owner === null) return
    const ep = currentEpoch()
    writeUser(owner, KEY, next)
    if (owner === currentUid()) set(next)
    void pushCloud(owner, next, ep)
  }

  return {
    ...load(currentUid()),

    claimBonus: () => {
      const uid = currentUid()
      if (!uid) return 0
      const { claimed, next } = claimDailyBonus(get(), dayKey())
      if (claimed > 0) commit(next, uid)
      return claimed
    },

    claimRescueChips: () => {
      const uid = currentUid()
      if (!uid) return 0
      const { claimed, next } = claimRescue(get(), dayKey())
      if (claimed > 0) commit(next, uid)
      return claimed
    },

    applyCashDelta: (delta) => {
      const uid = currentUid()
      if (!uid) return
      const next = applyWalletDelta(get(), delta, true)
      if (next !== get()) commit(next, uid)
    },

    debitBuyIn: (amount) => {
      const uid = currentUid()
      const a = Math.max(0, Math.round(amount))
      if (!uid || a <= 0) return true
      if (get().balance < a) return false
      commit(applyWalletDelta(get(), -a, true), uid)
      return true
    },

    creditPrize: (amount) => {
      const uid = currentUid()
      const a = Math.max(0, Math.round(amount))
      if (!uid || a <= 0) return
      commit(applyWalletDelta(get(), a, true), uid)
    },

    creditGuestWinnings: (amount) => {
      const uid = currentUid()
      const a = Math.max(0, Math.round(amount))
      if (!uid || a <= 0) return
      commit(applyWalletDelta(get(), a, true), uid)
    },

    pullFromCloud: async () => {
      const uid = currentUid(), ep = currentEpoch()
      if (uid === null || uid === 'admin-local' || !await signedInAs(uid) || !isCurrent(uid, ep)) return
      try {
        const { data, error } = await supabase
          .from('wallets')
          .select('balance,lifetime_profit,last_bonus_day,bonus_streak,last_rescue_day,updated_at')
          .eq('user_id', uid)
          .maybeSingle()
        if (error || !data || !isCurrent(uid, ep)) return
        const cloudTs = data.updated_at ? +new Date(data.updated_at) : 0
        if (cloudTs > get().updatedAt) {
          const merged: WalletData = {
            balance: Math.max(0, Math.round(Number(data.balance) || 0)),
            lifetimeProfit: Math.round(Number(data.lifetime_profit) || 0),
            lastBonusDay: data.last_bonus_day ?? null,
            bonusStreak: Number(data.bonus_streak) || 0,
            lastRescueDay: data.last_rescue_day ?? null,
            updatedAt: cloudTs,
          }
          writeUser(uid, KEY, merged)
          set(merged)
        }
      } catch { /* offline or table not yet provisioned */ }
    },
  }
})

onUserSwitch(() => useWallet.setState(load(currentUid())))
