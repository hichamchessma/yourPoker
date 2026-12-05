import { Outlet, useLocation } from 'react-router-dom'
import { useState, useEffect, Suspense } from 'react'
import Sidebar from '../components/layout/Sidebar'
import TopBar from '../components/layout/TopBar'
import { useDevice } from '../lib/useDevice'
import UpgradeModal from '../components/UpgradeModal'
import { useIsPro } from '../lib/entitlements'
import { useFxStore } from '../store/fxStore'

// The lazy pages suspend INSIDE the layout: with the boundary above it (around <Routes>),
// opening a not-yet-loaded page hid the whole layout mid-transition — the phone drawer's
// exit animation never finished on the hidden tree, so it stayed frozen open over the new
// page (backdrop + the old "Home" highlight).
function Page(): JSX.Element {
  return (
    <Suspense fallback={
      <div className="flex h-full w-full items-center justify-center bg-poker-darker">
        <div className="w-8 h-8 border-2 border-poker-teal border-t-transparent rounded-full animate-spin" />
      </div>
    }>
      <Outlet />
    </Suspense>
  )
}

export default function AppLayout(): JSX.Element {
  const path = useLocation().pathname
  const { isPhone } = useDevice()
  // The live table is the only immersive surface that hides the menu behind the
  // left-edge crochet for maximum space. The Hand Trainer keeps the normal docked
  // menu (it's a study screen, not the table) so navigation stays visible on web.
  const immersiveSurface = path === '/game'

  // Phone menu pages: the sidebar collapses into a hamburger drawer (auto-closes on nav).
  const [drawerOpen, setDrawerOpen] = useState(false)
  useEffect(() => { setDrawerOpen(false) }, [path])
  // 🔥 PRO EXPLOIT is a PRO feature: a free account (or an expired subscription) is back to GTO
  const isPro = useIsPro()
  const coachMode = useFxStore(s => s.coachMode)
  useEffect(() => { if (!isPro && coachMode === 'exploit') useFxStore.getState().setCoachMode('gto') }, [isPro, coachMode])

  if (immersiveSurface) {
    return (
      <div className="flex h-dvh w-screen overflow-hidden bg-poker-darker">
        <Sidebar autoHide />
        <main className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-hidden"><Page /></div>
        </main>
        <UpgradeModal />
      </div>
    )
  }

  if (isPhone) {
    return (
      <div className="flex flex-col h-dvh w-screen overflow-hidden bg-poker-darker">
        <TopBar onMenu={() => setDrawerOpen(true)} />
        <div className="flex-1 overflow-hidden"><Page /></div>
        <Sidebar drawer drawerOpen={drawerOpen} onCloseDrawer={() => setDrawerOpen(false)} />
        <UpgradeModal />
      </div>
    )
  }

  // Desktop menu pages (lobby, setups, leaderboard, profile, history): docked menu.
  return (
    <div className="flex h-dvh w-screen overflow-hidden bg-poker-darker">
      <Sidebar />
      <main className="flex-1 flex flex-col overflow-hidden">
        <TopBar />
        <div className="flex-1 overflow-hidden"><Page /></div>
      </main>
      <UpgradeModal />
    </div>
  )
}
