// ─────────────────────────────────────────────────────────────────────────────
// Luxury 3-layer Poker Dealer (Casino Table V2).
// Layer 1: Bust / Shoulders (static PNG derived from PokerBrio character + gentle idle breathing)
// Layer 2: Left white-gloved hand resting near the shoe (stabilizes on shuffle)
// Layer 3: Articulated right white-gloved hand (executes shuffle, burn, hole, flop, turn, river gestures)
// GPU-only transform / opacity animations — 60 fps on desktop & mobile.
// On compact/portrait viewports, the bust hides automatically, leaving hands + shoe only.
// ─────────────────────────────────────────────────────────────────────────────
import { memo, useId } from 'react'
import { motion } from 'framer-motion'
import { getShoePosPct } from '../../lib/dealerQueue'

export type DealerGesture =
  | 'idle'
  | 'shuffle'
  | 'burn'
  | 'dealHole'
  | 'dealFlop'
  | 'dealTurn'
  | 'dealRiver'

interface DealerFigureV2Props {
  gesture: DealerGesture
  /** Incremented each time a gesture fires so Framer Motion cleanly replays it. */
  gestureNonce: number
  /** Duration hint (seconds) matching the current dealerSpeed setting. */
  gestureSec: number
  compact: boolean
  portrait: boolean
  /** True on even-seat tables (e.g. 6-max) where a player sits dead-center at top. */
  topSeatCentered?: boolean
  /** Normalized horizontal aim (-1 left .. +1 right) while pitching hole cards clockwise. */
  aimX?: number
  /** Incremented on each pitched hole card so the right hand flicks cleanly per player. */
  pitchNonce?: number
}

/** Crisp 3D-shaded white dealer glove (matching the tuxedo cuff & gold cufflink). */
function GlovedHand({ side, sz }: { side: 'left' | 'right'; sz: number }) {
  const uid = useId().replace(/:/g, '')
  const dgId = `${uid}-dg-${side}`
  const dcId = `${uid}-dc-${side}`
  const flip = side === 'left' ? 'scaleX(-1)' : undefined
  return (
    <svg
      width={sz}
      height={sz}
      viewBox="0 0 64 64"
      style={{
        display: 'block',
        transform: flip,
        filter: 'drop-shadow(0 5px 10px rgba(0,0,0,0.75))',
      }}
    >
      <defs>
        <linearGradient id={dgId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="55%" stopColor="#e6eaf0" />
          <stop offset="100%" stopColor="#b9c2cf" />
        </linearGradient>
        <linearGradient id={dcId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#262933" />
          <stop offset="100%" stopColor="#0b0d12" />
        </linearGradient>
      </defs>
      {/* Tailored tuxedo sleeve cuff peeking out */}
      <path d="M18 4 C24 2, 40 2, 46 4 L48 16 L16 16 Z" fill={`url(#${dcId})`} stroke="#1a1d24" strokeWidth="1" />
      {/* Crisp white shirt cuff edge */}
      <rect x="17" y="14" width="30" height="4.5" rx="2" fill="#f1f5f9" />
      {/* Tiny champagne-gold cufflink */}
      <circle cx="43" cy="11" r="2.2" fill="#d4af37" stroke="#fef3c7" strokeWidth="0.6" />
      {/* Rounded Pixar-style white dealer glove pointing downward toward the felt */}
      <path
        d="M17 18
           C16 26, 13 33, 15 41
           C16 44, 20 44, 21 40
           L22 33
           L22 46 C22 50, 27 50, 27 46 L27 36
           L28 49 C28 53, 33 53, 33 49 L33 36
           L34 48 C34 52, 39 52, 39 48 L39 36
           L40 44 C40 47.5, 45 47.5, 45 43
           C46 35, 46 25, 45 18 Z"
        fill={`url(#${dgId})`}
        stroke="#9aa5b5"
        strokeWidth="0.9"
      />
      {/* Soft knuckle creases */}
      <path d="M23 28 Q32 30 41 28" fill="none" stroke="rgba(120,130,150,0.32)" strokeWidth="1.2" strokeLinecap="round" />
      {/* Top glossy highlight */}
      <ellipse cx="29" cy="24" rx="7" ry="3.2" fill="white" opacity="0.45" />
    </svg>
  )
}

export const DealerBustV2 = memo(function DealerBustV2({
  visible,
  topSeatCentered = false,
  aimX = 0,
}: {
  visible: boolean
  topSeatCentered?: boolean
  /** Normalized horizontal gaze/turn (-1 left .. +1 right) as the dealer pitches to each seat. */
  aimX?: number
}) {
  if (!visible) return null
  const shoe = getShoePosPct(false, topSeatCentered)
  const w = topSeatCentered ? 72 : 84
  return (
    <div
      className="absolute pointer-events-none select-none"
      style={{
        left: `${shoe.x}%`,
        // Anchor directly above the shoe tray so the head, champagne-gold bow tie, tuxedo
        // shoulders AND gloved hands read as ONE seamless character (never severed behind the rail).
        top: `${shoe.y}%`,
        transform: `translate(-50%, ${topSeatCentered ? '-98%' : '-94%'})`,
        perspective: 420,
        zIndex: 9,
      }}
    >
      <div
        className="absolute inset-x-0 bottom-3 h-20 rounded-full blur-2xl"
        style={{ background: 'radial-gradient(ellipse at center, rgba(212,175,55,0.28), transparent 72%)' }}
      />
      <motion.div
        animate={{
          x: aimX * 5,
          rotate: aimX * 5.5,
          rotateY: aimX * 20,
        }}
        transition={{ type: 'spring', stiffness: 260, damping: 20 }}
        style={{ transformOrigin: 'bottom center', willChange: 'transform' }}
      >
        <motion.img
          src="/assets/dealer-bust.png"
          alt=""
          draggable={false}
          decoding="async"
          initial={{ opacity: 0.98, scaleY: 1, y: 0 }}
          animate={{ scaleY: [1, 1.016, 1], y: [0, -1.6, 0] }}
          transition={{ duration: 4.4, repeat: Infinity, ease: 'easeInOut' }}
          style={{
            width: w,
            height: 'auto',
            display: 'block',
            transformOrigin: 'bottom center',
            maskImage: 'linear-gradient(to bottom, #000 84%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to bottom, #000 84%, transparent 100%)',
            filter: 'drop-shadow(0 8px 18px rgba(0,0,0,0.85)) drop-shadow(0 0 12px rgba(212,175,55,0.22))',
            willChange: 'transform',
          }}
        />
      </motion.div>
    </div>
  )
})

export const DealerFigureV2 = memo(function DealerFigureV2({
  gesture,
  gestureNonce,
  gestureSec,
  compact,
  portrait,
  topSeatCentered = false,
  aimX = 0,
  pitchNonce = 0,
}: DealerFigureV2Props) {
  const shoe = getShoePosPct(portrait, topSeatCentered)
  const handSz = compact ? 22 : portrait ? 26 : 36
  const dur = Math.max(0.18, gestureSec)

  // Right-hand GPU keyframes per dealer action
  // Flop mimics the classic pro dealer: pull pack to slot 0 → flip together → ribbon-spread left→right → return.
  const rightAnim =
    gesture === 'shuffle'
      ? { x: [0, -14, -8, 0], y: [0, 8, 4, 0], rotate: [0, -18, 8, 0] }
      : gesture === 'burn'
      ? { x: [0, -18, -58, 0], y: [0, 12, 16, 0], rotate: [0, -8, -22, 0] }
      : gesture === 'dealHole'
      ? {
          // Flick straight toward the player receiving the current card
          x: [0, aimX * 38, aimX * 8, 0],
          y: [0, 26, 10, 0],
          rotate: [0, aimX * 26, aimX * 6, 0],
        }
      : gesture === 'dealFlop'
      ? (topSeatCentered
          ? {
              x: [0, -160, -160, -30, 0],
              y: [0, 68, 62, 68, 0],
              rotate: [0, -18, -8, 12, 0],
            }
          : {
              x: [0, -92, -92, 42, 0],
              y: [0, 68, 60, 68, 0],
              rotate: [0, -18, -6, 14, 0],
            })
      : gesture === 'dealTurn'
      ? (topSeatCentered
          ? { x: [0, -48, -36, 0], y: [0, 62, 68, 0], rotate: [0, -6, 8, 0] }
          : { x: [0, 24, 34, 0], y: [0, 58, 66, 0], rotate: [0, 8, 14, 0] })
      : gesture === 'dealRiver'
      ? (topSeatCentered
          ? { x: [0, -6, 6, 0], y: [0, 62, 68, 0], rotate: [0, 8, 14, 0] }
          : { x: [0, 50, 62, 0], y: [0, 58, 66, 0], rotate: [0, 14, 18, 0] })
      : { x: 0, y: [0, 1.5, 0], rotate: 0 }

  const leftAnim =
    gesture === 'shuffle'
      ? { x: [0, 10, 6, 0], y: [0, 6, 3, 0], rotate: [0, 12, -4, 0] }
      : { x: 0, y: [0, 1, 0], rotate: 0 }

  return (
    <>
      {/* ── Layer 2: Left white-gloved hand (stabilizes near shoe) ── */}
      <motion.div
        key={`dl-${gesture === 'shuffle' ? gestureNonce : 'idle'}`}
        className="absolute pointer-events-none select-none"
        style={{
          left: `calc(${shoe.x}% - ${compact ? 24 : portrait ? 30 : 42}px)`,
          top: `calc(${shoe.y}% - ${compact ? 14 : portrait ? 18 : 26}px)`,
          zIndex: 10,
          willChange: 'transform',
        }}
        animate={leftAnim}
        transition={
          gesture === 'shuffle'
            ? { duration: dur, ease: 'easeInOut' }
            : { duration: 4.4, repeat: Infinity, ease: 'easeInOut' }
        }
      >
        <GlovedHand side="left" sz={handSz} />
      </motion.div>

      {/* ── Layer 3: Articulated right white-gloved hand (deals, burns, flips) ── */}
      <motion.div
        key={`dr-${gesture}-${gesture === 'dealHole' ? pitchNonce : gestureNonce}`}
        className="absolute pointer-events-none select-none"
        style={{
          left: `calc(${shoe.x}% + ${compact ? 2 : portrait ? 4 : 6}px)`,
          top: `calc(${shoe.y}% - ${compact ? 14 : portrait ? 18 : 26}px)`,
          zIndex: 11,
          willChange: 'transform',
        }}
        animate={rightAnim}
        transition={
          gesture === 'idle'
            ? { duration: 4.4, repeat: Infinity, ease: 'easeInOut' }
            : gesture === 'dealHole'
            ? { duration: 0.16, ease: [0.22, 1, 0.36, 1] }
            : gesture === 'dealFlop'
            ? { duration: dur, times: [0, 0.28, 0.48, 0.84, 1], ease: [0.25, 0.85, 0.3, 1] }
            : { duration: dur, ease: [0.25, 0.85, 0.3, 1] }
        }
      >
        <GlovedHand side="right" sz={handSz} />
      </motion.div>
    </>
  )
})
