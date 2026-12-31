import { lazy, useEffect, useState } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '../store/authStore'
import { useLiveSession } from '../store/liveSessionStore'
import { resolveGame } from '../lib/gameNav'
import { trackAppEvent } from '../lib/analytics'
import type { Uid } from '../lib/userStorage'
import type { GameConfig } from '../pages/GamePage'

const GamePage = lazy(() => import('../pages/GamePage'))

// Decides whether a /game history entry may be played BEFORE the table mounts (a mounted table
// deals, spends a credit and checkpoints by itself). Resolved once per entry: the table rewrites
// the saved session while it plays.
function Entry({ state, uid }: { state: unknown; uid: Uid }): JSX.Element {
  const [entry] = useState(() => resolveGame(state, uid, useLiveSession.getState()))
  useEffect(() => {
    if (entry.kind === 'play') {
      const cfg = entry.cfg as Partial<GameConfig> | null
      const mode = cfg?.tournament ? 'tournament' : cfg?.scenario ? 'scenario' : 'cash'
      trackAppEvent('game_start', { mode })
    }
  }, [entry])
  if (entry.kind === 'refused') return <Navigate to="/lobby" replace />
  return <GamePage owner={uid} config={entry.kind === 'play' ? entry.cfg as Partial<GameConfig> : null} />
}

export default function GameRoute(): JSX.Element {
  const { key, state } = useLocation()
  const uid = useAuthStore(s => s.user?.id ?? null)
  if (uid === null) return <Navigate to="/welcome" replace />
  return <Entry key={`${uid}|${key}`} state={state} uid={uid} />
}
