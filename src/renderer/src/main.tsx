import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router-dom'
import App from './App'
import { i18nReady } from './i18n'
import './assets/styles/globals.css'
import { beginSignIn, supabase } from './lib/supabase'
import { watchOtherTabs } from './lib/leaveAccount'
import { isWeb, isElectron } from './lib/platform'

import { useAuthStore } from './store/authStore'
import { applyAuth, recoveryLink } from './lib/passwordRecovery'
import { refreshProFromServer, watchCheckoutReturn } from './lib/entitlements'
import { pullSessionsFromCloud } from './lib/historyStore'
import { pullPerfsFromCloud } from './lib/perfStore'
import { useUsage } from './store/usageStore'
import { initMonitoring } from './lib/monitoring'
import { initAnalytics, track } from './lib/analytics'
import CookieConsent from './components/CookieConsent'

// Error monitoring + analytics first: both are no-ops without their env vars, both load their
// scripts asynchronously (nothing added to the main bundle, nothing blocks the first paint).
initMonitoring()
initAnalytics()

/** Google (OAuth) sign-up: the only sign-up AuthPage can't see. A brand-new account comes back
 *  from the provider with created_at ≈ now; tracked once per browser, no id / e-mail sent. */
function trackOAuthSignup(user: { created_at?: string; app_metadata?: { provider?: string } } | undefined): void {
  try {
    if (!user?.created_at || (user.app_metadata?.provider ?? 'email') === 'email') return
    if (Date.now() - new Date(user.created_at).getTime() > 10 * 60_000) return
    if (localStorage.getItem('yourpoker_signup_tracked') === '1') return
    localStorage.setItem('yourpoker_signup_tracked', '1')
    track('signup_completed', { method: user.app_metadata?.provider ?? 'oauth' })
  } catch { /* never block the sign-in */ }
}
// Clean URLs on the WEB (/welcome, not /#/welcome): shareable, canonical-able and
// prerender-able later — vercel.json already rewrites every non-/api path to
// index.html. Electron loads from file:// where only the hash router works.
// Every OAuth redirect targets the ORIGIN (never a hash path), so both are safe.
const Router = isElectron ? HashRouter : BrowserRouter


// Read before anything rewrites the URL. A link that fails (expired, offline) must end on the sign-in
// page, where its error is shown and a new one can be asked for; React isn't mounted yet.
const link = isWeb ? recoveryLink(window.location.href) : null
if (link) window.history.replaceState({}, document.title, '/auth' + window.location.search + window.location.hash)

// Register the auth listener FIRST so no event is missed during the callback exchange.
supabase.auth.onAuthStateChange((event, session) => {
  // A recovery link opens a temporary session AND fires PASSWORD_RECOVERY — flag it so
  // the app shows the "new password" screen instead of the lobby.
  applyAuth(event, session, link)
  // Sync the real Pro status from the server whenever a session is present, and pull
  // back the account's progression (history + perf scores) so a fresh device / cleared
  // browser recovers everything instead of starting from zero.
  if (session) {
    refreshProFromServer()
    // …then what this browser kept from before the accounts had their own space, if it can be proven theirs
    void Promise.allSettled([pullSessionsFromCloud(), pullPerfsFromCloud()])
      .then(() => import('./lib/legacyMigration')).then(m => m.startLegacyMigration()).catch(() => { /* next sign-in */ })
      // …and a verified copy of it, shown to nobody (the old keys are only read)
      .then(() => import('./lib/legacyArchive')).then(m => m.archiveLegacy()).catch(() => { /* next sign-in */ })
    void useUsage.getState().pullFromCloud()       // the free quota can't be reset by clearing the browser
  }
})

// Other tabs signing in or out, a tab coming back from the background or the back/forward cache
watchOtherTabs()
// back from a Stripe payment: the PRO status is read again until the webhook has landed
watchCheckoutReturn()

// Safety: never get stuck on the loading spinner if no auth event ever arrives.
setTimeout(() => useAuthStore.getState().setLoading(false), 2500)

// ── Web auth callback (OAuth / magic link / password recovery) ──────────────────
// In a HashRouter SPA, Supabase's automatic detectSessionInUrl can race with the router
// rewriting the URL and silently miss the code. So on web we DISABLE it (see supabase.ts)
// and exchange the callback ourselves here, deterministically, before React mounts. We
// read the session from the exchange result directly (not just the event) so it's applied
// regardless of timing. Handles PKCE (?code=) and implicit (#access_token=) returns.
if (isWeb) {
  const href = window.location.href

  const search = new URLSearchParams(window.location.search)
  const code = search.get('code')
  // The hash is either a router path (#/route) or implicit tokens (#access_token=...).
  const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : ''
  const hashParams = new URLSearchParams(rawHash.includes('=') ? rawHash : '')
  const access_token = hashParams.get('access_token')
  const refresh_token = hashParams.get('refresh_token')
  // Errors (e.g. provider denied) are left in the URL for AuthPage to surface.
  const hasError = /[?#&]error(?:_description)?=/.test(href)

  if (!hasError && (code || (access_token && refresh_token))) {
    beginSignIn()            // a link the visitor opened: a sign-in on purpose
    useAuthStore.getState().setLoading(true)
    ;(async () => {
      try {
        if (code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(code)
          if (error) throw error
          if (data.session) applyAuth(link ? 'PASSWORD_RECOVERY' : 'SIGNED_IN', data.session, link)
          trackOAuthSignup(data.session?.user)
        } else if (access_token && refresh_token) {
          const { data, error } = await supabase.auth.setSession({ access_token, refresh_token })
          if (error) throw error
          if (data.session) applyAuth(link ? 'PASSWORD_RECOVERY' : 'SIGNED_IN', data.session, link)
          trackOAuthSignup(data.session?.user)
        }
        // Strip callback params so a refresh doesn't re-trigger, and hand a clean hash
        // route to the router.
        const recovery = useAuthStore.getState().passwordRecovery
        window.history.replaceState({}, document.title, window.location.origin + (recovery ? '/auth' : '/'))
      } catch (err) {
        console.error('[auth] web callback exchange failed:', err)
      } finally {
        useAuthStore.getState().setLoading(false)
      }
    })()
  }
}

// Handle OAuth deep link (desktop): yourpoker://auth/callback?code=... (PKCE)
//                                or yourpoker://auth/callback#access_token=... (implicit)
window.api?.onAuthDeepLink?.(async (deepLinkUrl: string) => {
  try {
    beginSignIn()
    const normalized = deepLinkUrl.replace(/\\/g, '/')
    const hashIdx = normalized.indexOf('#')
    const queryIdx = normalized.indexOf('?')

    if (hashIdx !== -1) {
      // Implicit flow — Supabase returns tokens directly in hash
      const params = new URLSearchParams(normalized.slice(hashIdx + 1))
      const access_token = params.get('access_token')
      const refresh_token = params.get('refresh_token')
      if (access_token && refresh_token) {
        const { data, error } = await supabase.auth.setSession({ access_token, refresh_token })
        if (error) console.error('[auth] setSession:', error.message)
        else if (data.session) useAuthStore.getState().setSession(data.session)
      }
    } else if (queryIdx !== -1) {
      // PKCE flow — exchange code for session
      const params = new URLSearchParams(normalized.slice(queryIdx + 1))
      const code = params.get('code')
      if (code) {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code)
        if (error) console.error('[auth] exchangeCodeForSession:', error.message)
        else if (data.session) useAuthStore.getState().setSession(data.session)
      }
    }
  } catch (err) {
    console.error('[auth] deep link error:', err)
  }
})

// Mount only once the visitor's locale bundle has landed (see i18n/index.ts): the
// locales are fetched on demand now, so rendering earlier would flash raw keys.
void i18nReady.then(() => {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <React.StrictMode>
      <Router>
        <App />
        <CookieConsent />
      </Router>
    </React.StrictMode>
  )
})
