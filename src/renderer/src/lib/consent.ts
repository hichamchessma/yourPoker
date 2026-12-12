// The visitor's cookie / tracking consent. localStorage is the record of the choice (no cloud
// mirror: it belongs to the browser, not the account). 'unknown' until the banner is answered.
import { create } from 'zustand'
import type { Consent } from './analyticsCore'

export type { Consent }
const LS_KEY = 'yourpoker_consent_v1'

function load(): Consent {
  try {
    const v = localStorage.getItem(LS_KEY)
    return v === 'granted' || v === 'denied' ? v : 'unknown'
  } catch { return 'unknown' }
}

interface ConsentState {
  consent: Consent
  /** the banner was explicitly reopened (footer "Cookies" link) — shown even if already answered */
  reopened: boolean
}

export const useConsent = create<ConsentState>(() => ({ consent: load(), reopened: false }))

export const getConsent = (): Consent => useConsent.getState().consent

export function setConsent(c: Consent): void {
  try { if (c === 'unknown') localStorage.removeItem(LS_KEY); else localStorage.setItem(LS_KEY, c) } catch { /* private mode */ }
  useConsent.setState({ consent: c, reopened: false })
}

/** Reopen the choice (e.g. a "Cookies" link in a footer). */
export const openConsent = (): void => useConsent.setState({ reopened: true })
export const closeConsent = (): void => useConsent.setState({ reopened: false })

/** Called with the new consent each time it changes. Returns the unsubscribe function. */
export function subscribeConsent(fn: (c: Consent) => void): () => void {
  return useConsent.subscribe((s, prev) => { if (s.consent !== prev.consent) fn(s.consent) })
}
