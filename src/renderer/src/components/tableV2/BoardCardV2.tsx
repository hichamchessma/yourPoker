// ─────────────────────────────────────────────────────────────────────────────
// Board Card V2 — authentic WSOP / EPT Pro Dealer choreography (100% GPU).
//
// FLOP (slotIndex 0..2):
//   1. After optional burn, all 3 cards slide FACE-DOWN from the shoe and gather
//      into a neat stacked pack at slot 0.
//   2. The gathered pack flips face-up together (rotateY: 180 → 0, crisp snap).
//   3. The cards ribbon-spread horizontally left → right into slots 0, 1, 2
//      in lockstep with the dealer's white-gloved right hand.
//
// TURN & RIVER (slotIndex 3..4):
//   1. After optional burn, the card glides straight from the shoe to its slot.
//   2. Sharp 3D Y-flip with damped spring settle.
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
  /** Horizontal flex gap (px) between board slots so flop cards stack pixel-exactly at slot 0. */
  slotGap: number
  /** Current table box size in px so shoe→slot delta uses pure GPU translate3d (no layout reflow). */
  tableWidth: number
  tableHeight: number
  portrait: boolean
  /** True on even-seat tables (e.g. 6-max) where a player sits dead-center at top. */
  topSeatCentered?: boolean
  /** Delay before leaving the shoe (e.g. wait for the burn card slide). */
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
  slotGap,
  tableWidth,
  tableHeight,
  portrait,
  topSeatCentered = false,
  delaySec,
  slideSec,
  flipSec,
  onFlip,
}: BoardCardV2Props) {
  const isFlop = slotIndex < 3
  const instant = slideSec <= 0 && flipSec <= 0

  // Total flop sequence length = pull pack (slideSec) + flip together (flipSec) + spread (slideSec * 1.15)
  const pullSec = isFlop ? slideSec * 1.05 : slideSec
  const flipDur = isFlop ? flipSec * 0.92 : flipSec
  const spreadSec = isFlop ? slideSec * 1.15 : 0
  const totalFlopSec = pullSec + flipDur + spreadSec

  // Trigger sound cue once at the exact visual flip moment (for flop, only card 0 fires the pack flip sound).
  const flippedRef = useRef(false)
  useEffect(() => {
    flippedRef.current = false
    if (!onFlip || instant) return
    if (isFlop && slotIndex !== 0) return
    const ms = Math.max(
      0,
      Math.round((delaySec + (isFlop ? pullSec + flipDur * 0.25 : slideSec * 0.6)) * 1000),
    )
    const id = setTimeout(() => {
      if (!flippedRef.current) { flippedRef.current = true; onFlip() }
    }, ms)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handNum, slotIndex, rank, suit])

  const shoe = getShoePosPct(portrait, topSeatCentered)
  const slot = getBoardSlotPct(slotIndex, portrait)
  const shoeX = tableWidth > 0 ? ((shoe.x - slot.x) / 100) * tableWidth : 0
  const shoeY = tableHeight > 0 ? ((shoe.y - slot.y) / 100) * tableHeight : -80

  // Exact X offset placing flop cards 1 & 2 stacked cleanly on top of card 0 before the spread.
  const packX = -slotIndex * (w + slotGap) + (slotIndex * 2) // tiny 2px fan so pack thickness reads clearly
  const packY = -slotIndex * 1.5

  if (isFlop) {
    const tPullEnd = totalFlopSec > 0 ? pullSec / totalFlopSec : 0.4
    const tFlipEnd = totalFlopSec > 0 ? (pullSec + flipDur) / totalFlopSec : 0.65

    return (
      <motion.div
        className="relative"
        style={{
          width: w,
          height: h,
          perspective: 780,
          zIndex: 3 - slotIndex, // Card 0 on top of the gathered pack while flipping, cleanly uncovered on spread
          willChange: 'transform, opacity',
        }}
        initial={instant ? { x: 0, y: 0, scale: 1, opacity: 1, rotate: 0 } : {
          x: shoeX,
          y: shoeY,
          scale: 0.56,
          opacity: 0.9,
          rotate: -6 + slotIndex * 3,
        }}
        animate={instant ? { x: 0, y: 0, scale: 1, opacity: 1, rotate: 0 } : {
          x: [shoeX, packX, packX, 0],
          y: [shoeY, packY, packY, 0],
          scale: [0.56, 0.98, 1.02, 1],
          opacity: [0.9, 1, 1, 1],
          rotate: [-6 + slotIndex * 3, -2 + slotIndex * 1.5, 0, 0],
        }}
        transition={instant ? { duration: 0 } : {
          duration: totalFlopSec,
          delay: delaySec,
          times: [0, tPullEnd, tFlipEnd, 1],
          ease: [0.22, 1, 0.36, 1],
        }}
      >
        {/* Two-sided 3D flip wrapper: stays face-down during pull, flips cleanly together, stays face-up during spread */}
        <motion.div
          style={{
            position: 'relative',
            width: w,
            height: h,
            transformStyle: 'preserve-3d',
            willChange: 'transform',
          }}
          initial={instant ? { rotateY: 0 } : { rotateY: 180 }}
          animate={instant ? { rotateY: 0 } : { rotateY: [180, 180, 0, 0] }}
          transition={instant ? { duration: 0 } : {
            duration: totalFlopSec,
            delay: delaySec,
            times: [0, tPullEnd, tFlipEnd, 1],
            ease: [0.25, 0.9, 0.32, 1.06],
          }}
        >
          <div style={{ position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
            <PlayingCard rank={rank} suit={suit} w={w} h={h} />
          </div>
          <div style={{ position: 'absolute', inset: 0, transform: 'rotateY(180deg)', backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
            <FaceDown w={w} h={h} />
          </div>
        </motion.div>
      </motion.div>
    )
  }

  // Turn & River: sleek glide straight from shoe + crisp 3D Y-flip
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
        x: shoeX,
        y: shoeY,
        scale: 0.56,
        opacity: 0.85,
        rotate: 8,
      }}
      animate={{ x: 0, y: 0, scale: 1, opacity: 1, rotate: 0 }}
      transition={instant ? { duration: 0 } : {
        duration: slideSec,
        delay: delaySec,
        ease: [0.22, 1, 0.36, 1],
      }}
    >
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
            ease: [0.25, 0.9, 0.32, 1.08],
          },
          scale: {
            type: 'spring',
            stiffness: 360,
            damping: 22,
            delay: delaySec + slideSec * 0.72,
          },
        }}
      >
        <div style={{ position: 'absolute', inset: 0, backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
          <PlayingCard rank={rank} suit={suit} w={w} h={h} />
        </div>
        <div style={{ position: 'absolute', inset: 0, transform: 'rotateY(180deg)', backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
          <FaceDown w={w} h={h} />
        </div>
      </motion.div>
    </motion.div>
  )
}
