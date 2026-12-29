// ─────────────────────────────────────────────────────────────────────────────
// Dynamic chip breakdown & luxury obsidian/champagne-gold palette (Casino Table V2).
// Pure TypeScript — zero React / DOM imports so it is directly unit-testable.
// ─────────────────────────────────────────────────────────────────────────────

export interface ChipStyleV2 {
  face: string
  rim: string
  stripe: string
  inner: string
  /** High-contrast accent ring / text tone. */
  accent: string
}

export interface ChipBreakdownEntry {
  denom: number
  count: number
}

export interface ChipColumn {
  denom: number
  count: number
  /** Number of rendered discs in this column (clamped by maxPerCol). */
  visible: number
  style: ChipStyleV2
}

// Base palette mapped by denomination tier (low → high) so any blind level keeps
// clear visual hierarchy on midnight-blue / obsidian felt.
const TIER_STYLES: ChipStyleV2[] = [
  { face: '#e5e7eb', rim: '#6b7280', stripe: '#334155', inner: '#f8fafc', accent: '#1e293b' }, // Ivory / Platinum
  { face: '#b91c1c', rim: '#450a0a', stripe: '#f8fafc', inner: '#dc2626', accent: '#fecaca' }, // Deep Ruby
  { face: '#047857', rim: '#022c22', stripe: '#f0fdf4', inner: '#059669', accent: '#a7f3d0' }, // Casino Emerald
  { face: '#1d4ed8', rim: '#172554', stripe: '#e0f2fe', inner: '#2563eb', accent: '#bfdbfe' }, // Midnight Sapphire
  { face: '#18181b', rim: '#09090b', stripe: '#d4af37', inner: '#27272a', accent: '#f5e19a' }, // Obsidian & Gold
  { face: '#d4af37', rim: '#5c4308', stripe: '#1c1917', inner: '#e8c84a', accent: '#fef3c7' }, // Champagne Gold
  { face: '#6d28d9', rim: '#2e1065', stripe: '#f5e19a', inner: '#7c3aed', accent: '#ddd6fe' }, // Royal Amethyst
]

const BASE_DENOMS_MICRO = [1, 5, 25, 100, 500]
const BASE_DENOMS_MID   = [5, 25, 100, 500, 2500, 10000]
const BASE_DENOMS_HIGH  = [25, 100, 500, 2500, 10000, 25000, 100000]

/**
 * Selects realistic casino denominations adapted to the current big blind (and optional
 * reference stack / pot size so high-roller tables scale cleanly without towering stacks).
 * Returned in descending order (highest first).
 */
export function getTableDenominations(bb: number, referenceAmount = 0): number[] {
  const safeBB = Math.max(1, bb || 1)
  let base = safeBB <= 2 ? BASE_DENOMS_MICRO : safeBB <= 50 ? BASE_DENOMS_MID : BASE_DENOMS_HIGH
  let maxD = base[base.length - 1]
  // Scale up by factors of 10 whenever a stack/pot would overwhelm the largest denom (> 200×).
  let scale = 1
  while (referenceAmount > maxD * scale * 200 && scale < 1e6) {
    scale *= 10
  }
  const scaled = scale === 1 ? base : base.map(d => d * scale)
  return [...scaled].sort((a, b) => b - a)
}

/**
 * Exact greedy decomposition of `amount` into `denominations` (integer units).
 * Guarantees: Σ(entry.denom * entry.count) === Math.max(0, Math.round(amount))
 * when denominations includes 1 (or the smallest divisible unit).
 */
export function getChipBreakdown(amount: number, denominations?: number[]): ChipBreakdownEntry[] {
  const target = Math.max(0, Math.round(amount))
  if (target <= 0) return []
  const denoms = (denominations?.length ? [...denominations] : [...BASE_DENOMS_MID, 1])
    .filter(d => d > 0 && Number.isFinite(d))
    .sort((a, b) => b - a)
  // Always append 1 as a safety remainder unit so no chip value is silently lost.
  if (denoms[denoms.length - 1] > 1) denoms.push(1)

  const out: ChipBreakdownEntry[] = []
  let rem = target
  for (const d of denoms) {
    if (rem >= d) {
      const count = Math.floor(rem / d)
      out.push({ denom: d, count })
      rem -= count * d
    }
  }
  return out
}

/** Maps a denomination value consistently to one of the 7 luxury obsidian/gold chip styles. */
export function getChipStyleV2(denom: number, denominations?: number[]): ChipStyleV2 {
  if (denominations?.length) {
    const asc = [...denominations].sort((a, b) => a - b)
    const idx = asc.indexOf(denom)
    if (idx >= 0) return TIER_STYLES[Math.min(TIER_STYLES.length - 1, idx)]
  }
  if (denom >= 100000) return TIER_STYLES[6]
  if (denom >= 25000)  return TIER_STYLES[5]
  if (denom >= 5000)   return TIER_STYLES[4]
  if (denom >= 500)    return TIER_STYLES[6]
  if (denom >= 100)    return TIER_STYLES[4]
  if (denom >= 25)     return TIER_STYLES[2]
  if (denom >= 5)      return TIER_STYLES[1]
  return TIER_STYLES[0]
}

/**
 * Converts a chip amount into clamped visual columns ready to render.
 * - Guarantees at most `maxCols` columns and at most `maxPerCol` discs per column.
 * - Always keeps the highest denominations so visual mass stays proportional to the real value.
 */
export function buildChipColumns(
  amount: number,
  opts: { denominations?: number[]; maxCols?: number; maxPerCol?: number } = {},
): ChipColumn[] {
  const maxCols = Math.max(1, opts.maxCols ?? 3)
  const maxPerCol = Math.max(1, opts.maxPerCol ?? 10)
  const denoms = opts.denominations ?? getTableDenominations(1, amount)
  const raw = getChipBreakdown(amount, denoms)
  if (!raw.length) return []

  return raw.slice(0, maxCols).map(entry => ({
    denom: entry.denom,
    count: entry.count,
    visible: Math.max(1, Math.min(maxPerCol, entry.count)),
    style: getChipStyleV2(entry.denom, denoms),
  }))
}

/** Compact chip label formatter (e.g. 25000 → "25k", 500 → "500"). */
export function formatDenomShort(denom: number): string {
  if (denom >= 1_000_000) return `${Math.round(denom / 100_000) / 10}M`
  if (denom >= 10_000)    return `${Math.round(denom / 1000)}k`
  if (denom >= 1_000)     return `${Math.round(denom / 100) / 10}k`
  return String(denom)
}
