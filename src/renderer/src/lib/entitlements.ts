// ─────────────────────────────────────────────────────────────────────────────
// Free vs Pro entitlements. The whole paywall UX is built around `isPro`.
//
// SOURCE OF TRUTH: the server-validated `subscriptions` row (written ONLY by the Stripe
// webhook api/stripe-webhook.ts with the service role — or by the admin SQL grant in supabase/schema.sql).
// localStorage only CACHES the ACCOUNT's last server answer (instant start, offline). There is no
// client-side unlock any more: the beta "free Pro" button is gone. The free-vs-PRO rules
// themselves live in lib/freemium.ts.
// ─────────────────────────────────────────────────────────────────────────────
import { create } from 'zustand'
import { supabase } from './supabase'
import { track } from './analytics'
import { signedInAs } from './cloudOwner'
import { currentEpoch, currentUid, isCurrent, onUserSwitch, readUser, writeUser } from './userStorage'

// `at` = when the check was SENT: answers can come back out of order (two checks, two tabs),
// and the most recently asked one wins.
const KEY = 'pro'
interface ProCache { isPro: boolean; at: number }
const cachedPro = (): boolean => readUser<ProCache>(currentUid(), KEY)?.isPro === true

interface EntitlementsState {
  isPro: boolean
}

export const useEntitlements = create<EntitlementsState>(() => ({ isPro: cachedPro() }))
onUserSwitch(() => useEntitlements.setState({ isPro: cachedPro() }))

export function useIsPro(): boolean {
  return useEntitlements((s) => s.isPro)
}

// Read the REAL Pro status from the server (the subscriptions table). No row → FREE. A
// network / config error keeps the cached answer (offline start). Renewals, cancellations
// and expiries all come through here.
let asked = 0, answered = 0
export async function refreshProFromServer(): Promise<void> {
  const uid = currentUid(), ep = currentEpoch(), n = ++asked, at = Date.now()
  const settle = (isPro: boolean): void => {
    if (!isCurrent(uid, ep) || n < answered) return      // another sign-in, or a fresher answer already applied
    answered = n
    const c = readUser<ProCache>(uid, KEY)
    if (c && c.at > at && c.at <= Date.now()) isPro = c.isPro      // fresher, from another tab
    else writeUser(uid, KEY, { isPro, at } satisfies ProCache)
    useEntitlements.setState({ isPro })
  }
  try {
    if (!await signedInAs(uid)) return
    const { data, error } = await supabase
      .from('subscriptions')
      .select('status,current_period_end')
      .eq('user_id', uid)
      .maybeSingle()
    if (error) return                                   // offline / not configured → keep the cached answer
    if (data == null) { settle(false); return }   // no subscription → free
    // 'active' (no end = admin grant) · 'cancelled' = cancelled at period end → PRO until the
    // already-paid date, never without one · anything else ('expired', 'free'…) → free.
    const endsLater = !!data.current_period_end && new Date(data.current_period_end as string) > new Date()
    const active = (data.status === 'active' && (!data.current_period_end || endsLater)) ||
      (data.status === 'cancelled' && endsLater)
    settle(active)
  } catch { /* ignore — offline / not configured */ }
}

// The Stripe Payment Link of a billing cycle, or null while checkout is closed (not configured).
// client_reference_id = the Supabase user id → the webhook maps the payment back to the account
// (checkout.session.completed); prefilled_email saves the player from typing it again.
export function checkoutUrl(cycle: 'monthly' | 'yearly', email?: string, userId?: string): string | null {
  // a value pasted into the Vercel dashboard easily carries a space / line break (or quotes):
  // strip them so the query string below always lands on the real link
  const base = String((cycle === 'yearly'
    ? import.meta.env.VITE_STRIPE_CHECKOUT_YEARLY
    : import.meta.env.VITE_STRIPE_CHECKOUT_MONTHLY) ?? '').replace(/\s+/g, '').replace(/^["']|["']$/g, '')
  if (!base) return null
  try {
    const url = new URL(base)
    if (userId) url.searchParams.set('client_reference_id', userId)
    if (email) url.searchParams.set('prefilled_email', email)
    return url.toString()
  } catch { return base }
}

/** "S'abonner" from anywhere (landing, Pricing, upgrade modal): a logged-out visitor signs in
 *  FIRST (a payment without client_reference_id could never be linked to an account), then the
 *  browser leaves for Stripe. 'off' = checkout not configured → the caller shows a notice. */
export function startCheckout(cycle: 'monthly' | 'yearly', user: { id: string; email?: string | null } | null): 'auth' | 'redirect' | 'off' {
  if (!user) return 'auth'
  const url = checkoutUrl(cycle, user.email ?? undefined, user.id)
  if (!url) return 'off'
  track('checkout_started', { cycle })
  window.location.href = url
  return 'redirect'
}

// Features reserved for Pro (used for menu badges + page gates). Easy to re-split.
export const PRO_FEATURES = {
  simulation: 'Simulation (banc de test)',
  scenario: 'Scénario sur mesure',
} as const

// What each plan includes — drives the Pricing page comparison.
export const PLAN_FREE = [
  'Hand Trainer (lecture de spot & décisions)',
  'Cash game avec le coach en direct',
  'Tournois MTT (push/fold & ICM de base)',
  'Range Vision animée',
  'Classement & historique récent',
]
export const PLAN_PRO = [
  'Tout le gratuit, sans limite',
  'Simulation — banc de test (EV prouvée sur des milliers de mains)',
  'Scénario sur mesure (recrée n’importe quel spot)',
  'Coach tournoi avancé (ICM, re-shove, bulle)',
  'Historique complet + replay illimité',
  'Support prioritaire',
]

export { PRICE } from './freemium'
