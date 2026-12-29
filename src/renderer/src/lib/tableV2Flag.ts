// Feature flag & device preferences for the luxury Casino Table V2.
// Flip ENABLE_CASINO_TABLE_V2 = false (or visit ?table=v1) to revert instantly to the legacy table.
export const ENABLE_CASINO_TABLE_V2 = true

export type DealerSpeed = 'normal' | 'fast' | 'instant'

const FLAG_KEY = 'yp_casino_v2'
const SPEED_KEY = 'yp_dealer_speed'
const BURN_KEY = 'yp_burn_cards'

/** Checks URL override (?table=v1|v2), localStorage override ('0'|'1'), then compile-time default. */
export function isCasinoTableV2(): boolean {
  if (typeof window !== 'undefined') {
    try {
      const p = new URLSearchParams(window.location.search).get('table')
      if (p === 'v1' || p === '0') return false
      if (p === 'v2' || p === '1') return true
      const stored = window.localStorage.getItem(FLAG_KEY)
      if (stored === '0') return false
      if (stored === '1') return true
    } catch { /* ignore storage errors */ }
  }
  return ENABLE_CASINO_TABLE_V2
}

export function setCasinoTableV2(enabled: boolean): void {
  try { window.localStorage.setItem(FLAG_KEY, enabled ? '1' : '0') } catch { /* ignore */ }
}

export function getDealerSpeed(): DealerSpeed {
  if (typeof window !== 'undefined') {
    try {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'instant'
      const v = window.localStorage.getItem(SPEED_KEY)
      if (v === 'normal' || v === 'fast' || v === 'instant') return v
    } catch { /* ignore */ }
  }
  return 'normal'
}

export function setDealerSpeed(speed: DealerSpeed): void {
  try { window.localStorage.setItem(SPEED_KEY, speed) } catch { /* ignore */ }
}

export function speedMultiplier(speed: DealerSpeed): number {
  return speed === 'instant' ? 0 : speed === 'fast' ? 0.45 : 1
}

export function isBurnCardEnabled(): boolean {
  if (typeof window !== 'undefined') {
    try {
      const v = window.localStorage.getItem(BURN_KEY)
      if (v === '0') return false
      if (v === '1') return true
    } catch { /* ignore */ }
  }
  return true
}

export function setBurnCardEnabled(enabled: boolean): void {
  try { window.localStorage.setItem(BURN_KEY, enabled ? '1' : '0') } catch { /* ignore */ }
}
