// ─────────────────────────────────────────────────────────────────────────────
// Pure GPU chip-flight layer (Casino Table V2).
// Animates exclusively with transform: translate3d(...) and opacity — ZERO left/top reflow.
// ─────────────────────────────────────────────────────────────────────────────
import { memo } from 'react'
import { motion } from 'framer-motion'
import { ChipStackV2 } from './ChipStackV2'

export interface ChipFlightV2 {
  id: number
  fromX: number // % of table box
  fromY: number
  toX: number
  toY: number
  amount: number
  kind: 'action' | 'collect' | 'payout'
}

interface ChipFlightLayerV2Props {
  flights: ChipFlightV2[]
  tableWidth: number
  tableHeight: number
  denominations: number[]
  compact: boolean
}

export const ChipFlightLayerV2 = memo(function ChipFlightLayerV2({
  flights,
  tableWidth,
  tableHeight,
  denominations,
  compact,
}: ChipFlightLayerV2Props) {
  if (!flights.length || tableWidth <= 0 || tableHeight <= 0) return null
  const sz = compact ? 10 : 16

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden" style={{ zIndex: 50 }}>
      {flights.map(f => {
        const fx = (f.fromX / 100) * tableWidth
        const fy = (f.fromY / 100) * tableHeight
        const tx = (f.toX / 100) * tableWidth
        const ty = (f.toY / 100) * tableHeight
        const dur = f.kind === 'action' ? 0.34 : f.kind === 'payout' ? 0.68 : 0.52

        return (
          <motion.div
            key={f.id}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              willChange: 'transform, opacity',
            }}
            initial={{
              x: fx,
              y: fy,
              translateX: '-50%',
              translateY: '-50%',
              scale: f.kind === 'action' ? 0.92 : 0.96,
              opacity: 0.96,
            }}
            animate={{
              x: tx,
              y: ty,
              translateX: '-50%',
              translateY: '-50%',
              scale: 1,
              opacity: [0.96, 1, 0],
            }}
            transition={{
              duration: dur,
              ease: f.kind === 'payout' ? [0.22, 1, 0.36, 1] : [0.25, 0.8, 0.25, 1],
              opacity: { duration: dur, times: [0, 0.72, 1], ease: 'linear' },
            }}
          >
            <ChipStackV2
              amount={f.amount}
              denominations={denominations}
              sz={sz}
              maxCols={2}
              maxPerCol={5}
            />
          </motion.div>
        )
      })}
    </div>
  )
})
