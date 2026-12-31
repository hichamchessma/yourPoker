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
import { checkoutReturn, RETURN_POLL } from './checkoutReturn'

// `at` = when the check was SENT: answers can come back out of order (two checks, two tabs),
// and the most recently asked one wins.
const KEY = 'pro'
interface ProCache { isPro: boolean; at: number }
const isDevAdmin = (uid: string | null | undefined): boolean => !!import.meta.env?.DEV && uid === 'admin-local'
const cachedPro = (): boolean => isDevAdmin(currentUid()) || readUser<ProCache>(currentUid(), KEY)?.isPro === true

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

// ── Back from the payment ──
// The Payment Links send the player back to `…?checkout=success` (Stripe → Payment Link → after payment). The
// webhook may land a few seconds AFTER that: the status is read again every few seconds until PRO shows, for
// about a minute (then the usual moments take over: sign-in, token refresh, next start).
export function watchCheckoutReturn(): void {
  if (typeof window === 'undefined') return
  const clean = checkoutReturn(window.location.href)
  if (clean === null) return
  window.history.replaceState(window.history.state, '', clean)      // a reload doesn't start it again
  let n = 0
  const tick = (): void => {
    if (useEntitlements.getState().isPro || ++n > RETURN_POLL.tries) return
    void refreshProFromServer().finally(() => { if (!useEntitlements.getState().isPro) setTimeout(tick, RETURN_POLL.everyMs) })
  }
  tick()
}

/** "S'abonner" from anywhere (landing, Pricing, upgrade modal). A logged-out visitor signs in FIRST;
 *  then api/create-checkout-session.ts creates the Stripe Checkout Session SERVER-SIDE for the account
 *  of the access token (never an id from the URL) and the browser leaves for Stripe.
 *  'pro' = already PRO (here, or the server sees a subscription that still bills → status re-read);
 *  'off' = checkout not configured / unreachable → the caller shows a notice. */
export async function startCheckout(cycle: 'monthly' | 'yearly', user: { id: string; email?: string | null } | null): Promise<'auth' | 'redirect' | 'off' | 'pro'> {
  if (!user) return 'auth'
  if (useEntitlements.getState().isPro) return 'pro'
  try {
    const { data } = await supabase.auth.getSession()
    const token = data?.session?.access_token
    if (!token || data.session?.user?.id !== user.id) return 'auth'
    const r = await fetch('/api/create-checkout-session', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cycle }),
    })
    if (r.status === 401) return 'auth'
    if (r.status === 409) { await refreshProFromServer(); return 'pro' }
    const body = r.ok ? await r.json().catch(() => null) : null
    if (typeof body?.url !== 'string') return 'off'
    try {
      const target = new URL(body.url)
      if (target.protocol !== 'https:' || target.hostname !== 'checkout.stripe.com') return 'off'
    } catch { return 'off' }
    track('checkout_started', { cycle })
    window.location.href = body.url
    return 'redirect'
  } catch { return 'off' }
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
