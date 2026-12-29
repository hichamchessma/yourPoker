// ─────────────────────────────────────────────────────────────────────────────
// Pure GPU hole-card pitch layer (Casino Table V2).
// Launches face-down cards from the dealer shoe to each player seat clockwise
// across 2 full rounds, using translate3d + rotate + opacity (60 fps, 0 reflow).
// ─────────────────────────────────────────────────────────────────────────────
import { memo } from 'react'
import { motion } from 'framer-motion'
import { FaceDown } from '../tableVisuals'

export interface HoleCardFlightV2 {
  id: number
  fromX: number // % of table box
  fromY: number
  toX: number
  toY: number
  durationSec: number
  /** Final slight fan tilt (-6..+6 deg) matching left/right hole card. */
  tilt: number
}

interface HoleCardFlightLayerV2Props {
  flights: HoleCardFlightV2[]
  tableWidth: number
  tableHeight: number
  compact: boolean
  portrait: boolean
}

export const HoleCardFlightLayerV2 = memo(function HoleCardFlightLayerV2({
  flights,
  tableWidth,
  tableHeight,
  compact,
  portrait,
}: HoleCardFlightLayerV2Props) {
  if (!flights.length || tableWidth <= 0 || tableHeight <= 0) return null
  const cw = compact ? 18 : portrait ? 22 : 28
  const ch = Math.round(cw * 1.4)

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden" style={{ zIndex: 42 }}>
      {flights.map(f => {
        const fx = (f.fromX / 100) * tableWidth
        const fy = (f.fromY / 100) * tableHeight
        const tx = (f.toX / 100) * tableWidth
        const ty = (f.toY / 100) * tableHeight
        const spin = fx < tx ? 160 : -160

        return (
          <motion.div
            key={f.id}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              willChange: 'transform, opacity',
              filter: 'drop-shadow(0 6px 10px rgba(0,0,0,0.65))',
            }}
            initial={{
              x: fx,
              y: fy,
              translateX: '-50%',
              translateY: '-50%',
              rotate: 0,
              scale: 0.72,
              opacity: 0.96,
            }}
            animate={{
              x: tx,
              y: ty,
              translateX: '-50%',
              translateY: '-50%',
              rotate: spin + f.tilt,
              scale: 1,
              opacity: [0.96, 1, 0],
            }}
            transition={{
              duration: f.durationSec,
              ease: [0.22, 1, 0.36, 1],
              opacity: { duration: f.durationSec, times: [0, 0.76, 1], ease: 'linear' },
            }}
          >
            <FaceDown w={cw} h={ch} />
          </motion.div>
        )
      })}
    </div>
  )
})
