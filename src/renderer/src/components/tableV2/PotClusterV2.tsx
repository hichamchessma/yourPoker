// ─────────────────────────────────────────────────────────────────────────────
// Central Pot & Side-Pots display (Casino Table V2).
// Renders proportional ChipStackV2 clusters for the main pot and each side pot.
// ─────────────────────────────────────────────────────────────────────────────
import { memo } from 'react'
import { motion } from 'framer-motion'
import { ChipStackV2 } from './ChipStackV2'
import { money, bbLabel } from '../../lib/money'

export interface VisualPot {
  label: string
  amount: number
}

interface PotClusterV2Props {
  /** Total pot (main + side pots + live bets) shown in the obsidian/gold headline pill. */
  totalPot: number
  /** Collected pot breakdown (1 entry for standard pot, 2+ when all-in side pots exist). */
  pots: VisualPot[]
  bbAmt: number
  showBB: boolean
  denominations: number[]
  compact: boolean
  portrait: boolean
}

export const PotClusterV2 = memo(function PotClusterV2({
  totalPot,
  pots,
  bbAmt,
  showBB,
  denominations,
  compact,
  portrait,
}: PotClusterV2Props) {
  if (totalPot <= 0) return null
  const sz = compact ? 14 : portrait ? 18 : 24
  const showMultiple = pots.length > 1

  return (
    <div className="flex flex-col items-center gap-1.5 pointer-events-none select-none">
      {/* Main / total pot obsidian & champagne-gold pill */}
      <motion.div
        layout="position"
        className="flex items-center gap-2 rounded-full px-3 py-1 backdrop-blur-sm"
        style={{
          background: 'linear-gradient(180deg, rgba(10,14,24,0.88), rgba(4,7,14,0.94))',
          border: '1px solid rgba(212,175,55,0.48)',
          boxShadow: '0 4px 16px rgba(0,0,0,0.68), inset 0 1px 0 rgba(245,227,163,0.14)',
          transform: compact ? 'scale(0.76)' : portrait ? 'scale(0.86)' : undefined,
        }}
      >
        <span className="text-[8.5px] font-bold uppercase tracking-[0.18em] text-[#e8cb78]/70">
          {showMultiple ? 'Pot total' : 'Pot'}
        </span>
        <span className="font-mono text-[13px] font-black text-[#f5e19a] whitespace-nowrap">
          {money(totalPot)}
          {showBB && (
            <span className="text-[10.5px] font-semibold text-white/55"> · {bbLabel(totalPot, bbAmt)}</span>
          )}
        </span>
      </motion.div>

      {/* Proportional chip piles — main pot + any side pots */}
      {pots.length > 0 && (
        <div
          className="flex items-end justify-center"
          style={{
            gap: compact ? 8 : 14,
            transform: compact ? 'scale(0.78)' : portrait ? 'scale(0.88)' : undefined,
          }}
        >
          {pots.map((p, i) => (
            <div key={i} className="flex flex-col items-center gap-0.5">
              <ChipStackV2
                amount={p.amount}
                denominations={denominations}
                sz={sz}
                maxCols={showMultiple ? 3 : 4}
                maxPerCol={compact ? 6 : 10}
                colGap={2}
                showDenom={!compact}
              />
              {showMultiple && (
                <span
                  className="font-mono text-[9.5px] font-bold px-1.5 py-px rounded-full whitespace-nowrap"
                  style={{
                    background: 'rgba(6,10,18,0.86)',
                    border: '1px solid rgba(212,175,55,0.34)',
                    color: '#f5e19a',
                  }}
                >
                  {p.label} · {money(p.amount)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
