// The single "Upgrade PRO" modal (mounted once in AppLayout): any screen opens it with the
// reason — and, for 🔥 PRO EXPLOIT, what that mode would have played on the current spot.
import { create } from 'zustand'
import type { ReactNode } from 'react'
import type { UpgradeReason } from '../lib/freemium'

export interface UpgradeRequest { reason: UpgradeReason; detail?: ReactNode }
interface UpgradeState {
  req: UpgradeRequest | null
  open: (r: UpgradeRequest) => void
  close: () => void
}
export const useUpgrade = create<UpgradeState>((set) => ({
  req: null,
  open: (req) => set({ req }),
  close: () => set({ req: null }),
}))
