// The PURE half of api/create-portal-session.ts (Stripe customer portal): bearer parsing, who is
// eligible, where Stripe sends the player back. No I/O → covered by the coach bench (AA).
// The leading "_" keeps Vercel from exposing this file as an endpoint.

export const DEFAULT_APP_URL = 'https://your-poker.vercel.app'
export const PORTAL_RETURN_PATH = '/profile'

/** "Authorization: Bearer <token>" → the token, or null. */
export function bearerOf(header: unknown): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(header ?? '').trim())
  return m ? m[1] : null
}

export type PortalEligibility = { ok: true; subscriptionId: string } | { ok: false; reason: 'no_subscription' }

/** The `subscriptions` row → the Stripe subscription to open the portal for. No row, an admin grant
 *  (PRO given by SQL, nothing to manage at Stripe) or no `sub_…` id → 'no_subscription'. An ended
 *  subscription stays eligible: the portal still shows the invoices and lets the player resubscribe. */
export function portalEligibility(row: { plan?: string | null; ls_subscription_id?: string | null } | null | undefined): PortalEligibility {
  const id = String(row?.ls_subscription_id ?? '').trim()
  if (!row || row.plan === 'admin' || !/^sub_[A-Za-z0-9]+$/.test(id)) return { ok: false, reason: 'no_subscription' }
  return { ok: true, subscriptionId: id }
}

function originOf(raw: unknown, allowHttpLocalhost: boolean): string | null {
  const s = String(raw ?? '').trim().replace(/^["']|["']$/g, '')
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol === 'https:') return u.origin
    if (allowHttpLocalhost && u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.origin
    return null
  } catch { return null }
}

/** Where the portal's "back" link lands: APP_URL if set (http(s)), else the request Origin if it is
 *  https (or a local dev server), else the production app — always + /profile. Never a path or
 *  query taken from the request. */
export function portalReturnUrl(appUrl: unknown, requestOrigin: unknown): string {
  return appOrigin(appUrl, requestOrigin) + PORTAL_RETURN_PATH
}

/** The app's origin for a Stripe return link: APP_URL, else an https (or local dev) request Origin, else production. */
export function appOrigin(appUrl: unknown, requestOrigin: unknown): string {
  return originOf(appUrl, true) ?? originOf(requestOrigin, true) ?? DEFAULT_APP_URL
}

/** Stripe subscription JSON → its customer id (string, or an expanded object). */
export function customerOf(sub: any): string | null {
  const c = typeof sub?.customer === 'string' ? sub.customer : sub?.customer?.id
  return typeof c === 'string' && /^cus_[A-Za-z0-9]+$/.test(c) ? c : null
}
