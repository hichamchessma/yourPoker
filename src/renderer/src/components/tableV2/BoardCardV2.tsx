// ─────────────────────────────────────────────────────────────────────────────
// Board Card V2 — slides from the dealer shoe via GPU translate3d, performs a
// crisp two-sided 3D Y-flip (FaceDown → PlayingCard) with damped spring easing.
// ─────────────────────────────────────────────────────────────────────────────
import { useEffect, useRef } from 'react'
import { motion } from 'framer-motion'
import { FaceDown, PlayingCard } from '../tableVisuals'
import { getShoePosPct, getBoardSlotPct } from '../../lib/dealerQueue'

interface BoardCardV2Props {
  rank: string
  suit: string
  slotIndex: number
  handNum: number
  w: number
  h: number
  /** Current table box size in px so shoe→slot delta uses pure GPU translate3d (no layout reflow). */
  tableWidth: number
  tableHeight: number
  portrait: boolean
  /** True on even-seat tables (e.g. 6-max) where a player sits dead-center at top. */
  topSeatCentered?: boolean
  /** Start delay in seconds (flop stagger / burn wait). */
  delaySec: number
  slideSec: number
  flipSec: number
  onFlip?: () => void
}

export function BoardCardV2({
  rank,
  suit,
  slotIndex,
  handNum,
  w,
  h,
  tableWidth,
  tableHeight,
  portrait,
  topSeatCentered = false,
  delaySec,
  slideSec,
  flipSec,
  onFlip,
}: BoardCardV2Props) {
  const flippedRef = useRef(false)
  useEffect(() => {
    flippedRef.current = false
    if (!onFlip || (slideSec <= 0 && flipSec <= 0)) return
    const ms = Math.max(0, Math.round((delaySec + slideSec * 0.65) * 1000))
    const id = setTimeout(() => {
      if (!flippedRef.current) { flippedRef.current = true; onFlip() }
    }, ms)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handNum, slotIndex, rank, suit])

  const shoe = getShoePosPct(portrait, topSeatCentered)
  const slot = getBoardSlotPct(slotIndex, portrait)
  const startX = tableWidth > 0 ? ((shoe.x - slot.x) / 100) * tableWidth : 0
  const startY = tableHeight > 0 ? ((shoe.y - slot.y) / 100) * tableHeight : -80
  const instant = slideSec <= 0 && flipSec <= 0

  return (
    <motion.div
      className="relative"
      style={{
        width: w,
        height: h,
        perspective: 720,
        willChange: 'transform, opacity',
      }}
      initial={instant ? { x: 0, y: 0, scale: 1, opacity: 1, rotate: 0 } : {
        x: startX,
        y: startY,
        scale: 0.56,
        opacity: 0.85,
        rotate: slotIndex < 3 ? -12 + slotIndex * 6 : 8,
      }}
      animate={{ x: 0, y: 0, scale: 1, opacity: 1, rotate: 0 }}
      transition={instant ? { duration: 0 } : {
        duration: slideSec,
        delay: delaySec,
        ease: [0.22, 1, 0.36, 1],
      }}
    >
      {/* Two-sided 3D flip wrapper */}
      <motion.div
        style={{
          position: 'relative',
          width: w,
          height: h,
          transformStyle: 'preserve-3d',
          willChange: 'transform',
        }}
        initial={instant ? { rotateY: 0, scale: 1 } : { rotateY: 180, scale: 1.03 }}
        animate={{ rotateY: 0, scale: 1 }}
        transition={instant ? { duration: 0 } : {
          rotateY: {
            duration: flipSec,
            delay: delaySec + slideSec * 0.55,
            ease: [0.25, 0.9, 0.32, 1.08], // subtle spring settle
          },
          scale: {
            type: 'spring',
            stiffness: 360,
            damping: 22,
            delay: delaySec + slideSec * 0.72,
          },
        }}
      >
        {/* Front face (PlayingCard) */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
          }}
        >
          <PlayingCard rank={rank} suit={suit} w={w} h={h} />
        </div>
        {/* Back face (FaceDown rotated 180deg) */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            transform: 'rotateY(180deg)',
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
          }}
        >
          <FaceDown w={w} h={h} />
        </div>
      </motion.div>
    </motion.div>
  )
}
