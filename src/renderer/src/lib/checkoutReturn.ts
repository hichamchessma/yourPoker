// Back from a Stripe payment (pure: tested in the coach bench, AA). The Payment Links send the player back to
// `…?checkout=success`; lib/entitlements.ts watchCheckoutReturn reads the PRO status again until it shows.
export const CHECKOUT_PARAM = 'checkout'
export const RETURN_POLL = { everyMs: 3000, tries: 20 }

/** The URL (path + query + hash) without the return marker, or null if it is not a return from the payment. */
export function checkoutReturn(href: string): string | null {
  try {
    const u = new URL(href)
    if (u.searchParams.get(CHECKOUT_PARAM) !== 'success') return null
    u.searchParams.delete(CHECKOUT_PARAM)
    return u.pathname + u.search + u.hash
  } catch { return null }
}
