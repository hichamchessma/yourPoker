import { Component, lazy, Suspense, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { MotionConfig } from 'framer-motion'
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import AppLayout from './layouts/AppLayout'
import SaveNotice from './components/SaveNotice'
import ProGate from './components/ProGate'
import GameRoute from './components/GameRoute'
import { useAuthStore } from './store/authStore'
import { useSoundStore } from './store/soundStore'
import { useIsPro } from './lib/entitlements'
import { trackPageView } from './lib/analytics'
import { captureReferralFromUrl } from './lib/referral'

// ─── Route-level code splitting ──────────────────────────────────────────────
// EAGER: the three surfaces a first-time visitor actually sees (landing → auth →
// lobby). Everything else is a separate chunk fetched on navigation, so arriving
// on a shared link no longer downloads the game engine, the simulation lab and
// the trainers before painting anything.
import LandingPage from './pages/LandingPage'
import AuthPage from './pages/AuthPage'
import LobbyPage from './pages/LobbyPage'

// LAZY: the heavy surfaces. GamePage is by far the biggest module and is also
// pulled in by History/Simulation (they reuse its replay modal), so Rollup emits
// it as a shared chunk loaded only when one of those routes is opened (see GameRoute).
const GamePage = lazy(() => import('./pages/GamePage'))
const HistoryPage = lazy(() => import('./pages/HistoryPage'))
const SimulationPage = lazy(() => import('./pages/SimulationPage'))
const HandTrainerPage = lazy(() => import('./pages/HandTrainerPage'))
const TrainingSetupPage = lazy(() => import('./pages/TrainingSetupPage'))
const TournamentSetupPage = lazy(() => import('./pages/TournamentSetupPage'))
const SetupPositionPage = lazy(() => import('./pages/SetupPositionPage'))
const LeaderboardPage = lazy(() => import('./pages/LeaderboardPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const PricingPage = lazy(() => import('./pages/PricingPage'))
// Public legal documents (mentions légales, CGV, privacy, contact) — readable with or without a session.
const LegalPage = lazy(() => import('./pages/LegalPage'))
// Owner back office — the page hides itself; /api/admin enforces ADMIN_EMAIL server side.
const AdminPage = lazy(() => import('./pages/AdminPage'))

// Shown while a route chunk is in flight — same spinner as the auth boot screen,
// so a navigation never flashes a blank page.
function RouteFallback(): JSX.Element {
  return (
    <div className="flex h-full w-full items-center justify-center bg-poker-darker">
      <div className="w-8 h-8 border-2 border-poker-teal border-t-transparent rounded-full animate-spin" />
    </div>
  )
}

// ─── Stale-deploy guard ──────────────────────────────────────────────────────
// Route chunks are fetched on demand, and the PWA service worker deletes the old
// ones as soon as a new version is deployed (cleanupOutdatedCaches + skipWaiting).
// So a tab left open across a deploy can ask for a chunk filename that no longer
// exists — the dynamic import rejects and, without this, the screen goes blank.
//
// A failed chunk load just means "this tab is running stale code": reload once to
// pick up the new build. The sessionStorage flag makes it strictly once, so a real
// network outage can never turn into a reload loop.
const RELOADED_FLAG = 'yourpoker_chunk_reload'

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  return /ChunkLoadError|Loading chunk|dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)
}

class ChunkErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    if (!isChunkLoadError(error)) return
    let already = false
    try { already = sessionStorage.getItem(RELOADED_FLAG) === '1' } catch { /* ignore */ }
    if (already) return
    try { sessionStorage.setItem(RELOADED_FLAG, '1') } catch { /* ignore */ }
    window.location.reload()
  }

  render(): ReactNode {
    if (this.state.failed) return <RouteFallback />
    return this.props.children
  }
}

// Gates a Pro-only page: the wrapped page only mounts when the user is Pro (keeps the
// page's own hooks isolated), otherwise the upgrade wall is shown.
function Gated({ titleKey, descKey, children }: { titleKey: string; descKey: string; children: JSX.Element }): JSX.Element {
  const { t } = useTranslation()
  return useIsPro() ? children : <ProGate title={t(titleKey)} desc={t(descKey)} />
}

function RouteTracker(): null {
  const { pathname } = useLocation()
  useEffect(() => { captureReferralFromUrl() }, [])
  useEffect(() => { trackPageView(pathname) }, [pathname])
  return null
}

// Global shortcuts: Escape → /lobby from any app page (overlays close first); M → toggle audio mute.
function GlobalEscapeToLobby(): null {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const session = useAuthStore(s => s.session)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return
      if (e.key.toLowerCase() === 'm') {
        e.preventDefault()
        useSoundStore.getState().toggleMute()
        return
      }
      if (e.key !== 'Escape' || !session) return
      if (pathname === '/lobby' || pathname === '/game' || pathname.startsWith('/admin') || pathname.startsWith('/legal') || pathname === '/welcome' || pathname === '/auth') return
      if (document.querySelector('[role="dialog"], [role="tooltip"]')) return
      e.preventDefault()
      navigate('/lobby')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pathname, navigate, session])
  return null
}

function App(): JSX.Element {
  const { session, loading, passwordRecovery } = useAuthStore()

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-poker-darker">
        <div className="w-8 h-8 border-2 border-poker-teal border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  // Password-recovery flow: show the reset screen exclusively, even though the
  // recovery link created an active session.
  if (passwordRecovery) {
    return <><AuthPage key={session?.user.id} /><SaveNotice /></>      // another account → a blank form
  }

  // the storage warnings sit above the routes: a sign-out the browser refused to record is said on /auth too
  return (
    <MotionConfig reducedMotion="user">
    <RouteTracker />
    <GlobalEscapeToLobby />
    <SaveNotice />
    <ChunkErrorBoundary>
    <Suspense fallback={<RouteFallback />}>
    <Routes>
      {/* Public marketing landing — the first thing a logged-out visitor sees. */}
      <Route path="/welcome" element={session ? <Navigate to="/lobby" replace /> : <LandingPage />} />
      <Route path="/auth" element={session ? <Navigate to="/lobby" replace /> : <AuthPage />} />
      {/* Public Guest trial table (20 hands max, pending winnings escrow transferred on signup) */}
      <Route path="/guest" element={session ? <Navigate to="/lobby" replace /> : (
        <div className="h-screen w-screen overflow-hidden">
          <GamePage
            owner={null}
            guestMode
            config={{
              numPlayers: 6,
              selectedSeat: 0,
              stackBB: 50,
              sb: 50,
              bb: 100,
              ante: 0,
              decisionTimer: 25,
              displayName: 'Invité',
              currency: '$',
              slots: Array.from({ length: 5 }, (_, i) => ({ type: 'bot', level: i < 2 ? 1 : 2 })),
            }}
          />
        </div>
      )} />
      {/* Public legal pages (no session needed, outside AppLayout): /legal/mentions · cgv · privacy · contact */}
      <Route path="/legal" element={<Navigate to="/legal/mentions" replace />} />
      <Route path="/legal/:doc" element={<LegalPage />} />
      <Route path="/pricing" element={session ? <AppLayout key={session.user.id} /> : <div className="h-screen w-screen overflow-hidden"><PricingPage /></div>}>
        {session && <Route index element={<PricingPage />} />}
      </Route>
      <Route path="/admin" element={session ? <AdminPage key={session.user.id} /> : <Navigate to="/welcome" replace />} />
      {/* key = the account: switching user rebuilds every page (a token refresh keeps the id → no remount) */}
      <Route
        path="/"
        element={session ? <AppLayout key={session.user.id} /> : <Navigate to="/welcome" replace />}
      >
        <Route index element={<Navigate to="/lobby" replace />} />
        <Route path="lobby" element={<LobbyPage />} />
        <Route path="handtrainer" element={<HandTrainerPage />} />
        <Route path="training" element={<TrainingSetupPage />} />
        <Route path="tournament" element={<TournamentSetupPage />} />
        <Route path="simulation" element={<Gated titleKey="pricing.gateSimTitle" descKey="pricing.gateSimDesc"><SimulationPage /></Gated>} />
        <Route path="leaderboard" element={<LeaderboardPage />} />
        <Route path="setup" element={<Gated titleKey="pricing.gateScenTitle" descKey="pricing.gateScenDesc"><SetupPositionPage /></Gated>} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="game" element={<GameRoute />} />
      </Route>
      <Route path="*" element={<Navigate to={session ? '/lobby' : '/welcome'} replace />} />
    </Routes>
    </Suspense>
    </ChunkErrorBoundary>
    </MotionConfig>
  )
}

export default App
