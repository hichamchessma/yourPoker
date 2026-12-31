import { create } from 'zustand'
import { currentUid, onUserSwitch, readUser, writeUser, type Uid } from '../lib/userStorage'

// Per-account progressive onboarding ("Initiation du Croupier" — Option A):
// · Just-in-time micro-tips (never blocking, never shown twice, auto-retired once mastered)
// · 5-step "Passeport PokerBrio" progress card on the Lobby
// Stored strictly per account via userStorage.ts (no raw localStorage).

export type TipId = 'actions' | 'coach' | 'speed' | 'vision' | 'history'
export type PassportKey = 'shortcut' | 'coach' | 'speed' | 'history' | 'trainer'

export const PASSPORT_KEYS: readonly PassportKey[] = ['shortcut', 'coach', 'speed', 'history', 'trainer']

interface StoredOnboarding {
  passport: Record<PassportKey, boolean>
  seenTips: Partial<Record<TipId, boolean>>
  passportDismissed: boolean
  trainerCorrect: number
}

const KEY = 'onboarding_v1'
const EMPTY: StoredOnboarding = {
  passport: { shortcut: false, coach: false, speed: false, history: false, trainer: false },
  seenTips: {},
  passportDismissed: false,
  trainerCorrect: 0,
}

function readStored(owner: Uid | null): StoredOnboarding {
  const raw = readUser<Partial<StoredOnboarding>>(owner, KEY)
  if (!raw) return { ...EMPTY, passport: { ...EMPTY.passport }, seenTips: {} }
  return {
    passport: { ...EMPTY.passport, ...(raw.passport ?? {}) },
    seenTips: { ...(raw.seenTips ?? {}) },
    passportDismissed: !!raw.passportDismissed,
    trainerCorrect: typeof raw.trainerCorrect === 'number' ? raw.trainerCorrect : 0,
  }
}

interface OnboardingState extends StoredOnboarding {
  activeTip: TipId | null
  markPassport: (key: PassportKey) => void
  recordTrainerCorrect: () => void
  maybeShowTip: (id: TipId) => void
  dismissTip: (id: TipId) => void
  dismissPassport: () => void
  resetOnboarding: () => void
}

const TIP_TO_PASSPORT: Partial<Record<TipId, PassportKey>> = {
  actions: 'shortcut',
  coach: 'coach',
  speed: 'speed',
  history: 'history',
}

export const useOnboarding = create<OnboardingState>((set, get) => {
  const persist = (next: StoredOnboarding) => {
    const uid = currentUid()
    if (uid) writeUser(uid, KEY, next)
    set({
      passport: next.passport,
      seenTips: next.seenTips,
      passportDismissed: next.passportDismissed,
      trainerCorrect: next.trainerCorrect,
    })
  }

  return {
    ...readStored(currentUid()),
    activeTip: null,

    markPassport: (key) => {
      const s = get()
      const alreadyDone = s.passport[key]
      const tipMatch = (Object.entries(TIP_TO_PASSPORT).find(([, v]) => v === key)?.[0] as TipId | undefined)
      const clearActive = tipMatch && s.activeTip === tipMatch
      if (alreadyDone && !clearActive) return
      const nextSeen = tipMatch ? { ...s.seenTips, [tipMatch]: true } : s.seenTips
      persist({
        passport: { ...s.passport, [key]: true },
        seenTips: nextSeen,
        passportDismissed: s.passportDismissed,
        trainerCorrect: s.trainerCorrect,
      })
      if (clearActive) set({ activeTip: null })
    },

    recordTrainerCorrect: () => {
      const s = get()
      if (s.passport.trainer) return
      const count = s.trainerCorrect + 1
      persist({
        passport: count >= 3 ? { ...s.passport, trainer: true } : s.passport,
        seenTips: s.seenTips,
        passportDismissed: s.passportDismissed,
        trainerCorrect: count,
      })
    },

    maybeShowTip: (id) => {
      const s = get()
      if (s.activeTip || s.seenTips[id] || s.passportDismissed) return
      const pk = TIP_TO_PASSPORT[id]
      if (pk && s.passport[pk]) return
      set({ activeTip: id })
    },

    dismissTip: (id) => {
      const s = get()
      persist({
        passport: s.passport,
        seenTips: { ...s.seenTips, [id]: true },
        passportDismissed: s.passportDismissed,
        trainerCorrect: s.trainerCorrect,
      })
      if (s.activeTip === id) set({ activeTip: null })
    },

    dismissPassport: () => {
      const s = get()
      persist({
        passport: s.passport,
        seenTips: s.seenTips,
        passportDismissed: true,
        trainerCorrect: s.trainerCorrect,
      })
      set({ activeTip: null })
    },

    resetOnboarding: () => {
      const fresh: StoredOnboarding = {
        passport: { shortcut: false, coach: false, speed: false, history: false, trainer: false },
        seenTips: {},
        passportDismissed: false,
        trainerCorrect: 0,
      }
      persist(fresh)
      set({ activeTip: null })
    },
  }
})

onUserSwitch(() => useOnboarding.setState({ ...readStored(currentUid()), activeTip: null }))
