// The PURE half of api/create-portal-session.ts (Stripe customer portal): bearer parsing, who is
// eligible, where Stripe sends the player back. No I/O → covered by the coach bench (AA).
// The leading "_" keeps Vercel from exposing this file as an endpoint.

export const DEFAULT_APP_URL = 'https://pokerbrio.com'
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

const TRUSTED_REQ_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*(pokerbrio\.com|vercel\.app)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i

/** Where the portal's "back" link lands: APP_URL if set (http(s)), else the request Origin ONLY if
 *  it belongs to pokerbrio.com / vercel.app / localhost dev, else the production app + /profile. */
export function portalReturnUrl(appUrl: unknown, requestOrigin: unknown): string {
  return appOrigin(appUrl, requestOrigin) + PORTAL_RETURN_PATH
}

/** The app's origin for a Stripe return link: APP_URL, else a trusted request Origin, else production. */
export function appOrigin(appUrl: unknown, requestOrigin: unknown): string {
  const explicit = originOf(appUrl, true)
  if (explicit) return explicit
  const reqOrig = originOf(requestOrigin, true)
  if (reqOrig && TRUSTED_REQ_ORIGIN_RE.test(reqOrig)) return reqOrig
  return DEFAULT_APP_URL
}

/** Stripe subscription JSON → its customer id (string, or an expanded object). */
export function customerOf(sub: any): string | null {
  const c = typeof sub?.customer === 'string' ? sub.customer : sub?.customer?.id
  return typeof c === 'string' && /^cus_[A-Za-z0-9]+$/.test(c) ? c : null
}
