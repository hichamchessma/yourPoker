// Error monitoring (Sentry). No-op unless VITE_SENTRY_DSN is set. The SDK is NOT bundled: the
// official CDN bundle (pinned + SRI) is injected after the page has started, so the main chunk
// doesn't grow by a byte. Errors thrown before it lands are not captured (acceptable trade-off).
// Legitimate interest (keeping the app working), no ads → runs without the cookie consent, but
// sends NO PII: sendDefaultPii false, no performance tracing, no session replay, URLs stripped of
// their query string / hash (auth callbacks carry codes and tokens), no user context ever set.
const SENTRY_VERSION = '8.55.0'
const SENTRY_SRC = `https://browser.sentry-cdn.com/${SENTRY_VERSION}/bundle.min.js`
const SENTRY_SRI = 'sha384-BlRl+vkcjdIA/AKRb8zWtiqlVVXepUsSv0+vho7ZMUTsNudEyQjGUKo9W86Hc1EC'

interface SentryEvent { request?: { url?: string; headers?: Record<string, string>; cookies?: unknown; query_string?: unknown }; user?: unknown }
interface SentryBreadcrumb { category?: string; data?: { url?: string; to?: string; from?: string } }
interface SentryGlobal {
  init: (o: Record<string, unknown>) => void
}

const stripUrl = (u?: string): string | undefined => (u ? u.split(/[?#]/)[0] : u)

let started = false
export function initMonitoring(): void {
  if (started || typeof window === 'undefined') return
  started = true
  const dsn = String(import.meta.env.VITE_SENTRY_DSN ?? '').trim().replace(/^["']|["']$/g, '')
  if (!dsn) return
  try {
    const s = document.createElement('script')
    s.src = SENTRY_SRC
    s.async = true
    s.crossOrigin = 'anonymous'
    s.integrity = SENTRY_SRI
    s.onload = () => {
      try {
        const Sentry = (window as unknown as { Sentry?: SentryGlobal }).Sentry
        Sentry?.init({
          dsn,
          environment: import.meta.env.MODE,
          release: typeof __APP_VERSION__ !== 'undefined' ? `yourpoker@${__APP_VERSION__}` : undefined,
          tracesSampleRate: 0,
          sendDefaultPii: false,
          beforeSend(event: SentryEvent) {
            if (event.request) {
              event.request.url = stripUrl(event.request.url)
              delete event.request.cookies; delete event.request.query_string
            }
            delete event.user
            return event
          },
          beforeBreadcrumb(b: SentryBreadcrumb) {
            if (b.data) { b.data.url = stripUrl(b.data.url); b.data.to = stripUrl(b.data.to); b.data.from = stripUrl(b.data.from) }
            return b
          },
        })
      } catch { /* monitoring must never break the app */ }
    }
    document.head.appendChild(s)
  } catch { /* ignore */ }
}
