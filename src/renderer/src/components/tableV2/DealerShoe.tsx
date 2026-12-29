// ─────────────────────────────────────────────────────────────────────────────
// Minimalist Dealer Shoe + Shuffle riffle animation + visible Burn-Card pile.
// Uses GPU-only transform / opacity animations.
// ─────────────────────────────────────────────────────────────────────────────
import { motion, AnimatePresence } from 'framer-motion'
import { FaceDown } from '../tableVisuals'
import { getShoePosPct, getBurnPosPct } from '../../lib/dealerQueue'

interface DealerShoeProps {
  /** Incremented whenever a new hand triggers the riffle shuffle animation. */
  shuffleNonce: number
  /** Shuffle animation duration in seconds (0 = instant / off). */
  shuffleSec: number
  /** Number of cards currently burned on this hand (0..3: flop, turn, river). */
  burnCount: number
  /** Card size scaled to table compactness. */
  compact: boolean
  portrait: boolean
  /** True on even-seat tables (e.g. 6-max) where a player sits dead-center at top. */
  topSeatCentered?: boolean
}

export function DealerShoe({ shuffleNonce, shuffleSec, burnCount, compact, portrait, topSeatCentered = false }: DealerShoeProps) {
  const shoePos = getShoePosPct(portrait, topSeatCentered)
  const burnPos = getBurnPosPct(portrait, topSeatCentered)
  const cw = compact ? 18 : portrait ? 22 : 28
  const ch = Math.round(cw * 1.4)
  const deckLayers = 4

  return (
    <>
      {/* ── Dealer Shoe / Card Deck ── */}
      <div
        className="absolute pointer-events-none select-none"
        style={{
          left: `${shoePos.x}%`,
          top: `${shoePos.y}%`,
          transform: 'translate(-50%, -50%)',
          zIndex: 8,
        }}
      >
        {/* Minimalist obsidian & champagne-gold tray */}
        <div
          className="relative flex items-center justify-center rounded-lg"
          style={{
            width: cw + 14,
            height: ch + 10,
            background: 'linear-gradient(180deg, rgba(16,18,26,0.92), rgba(7,9,14,0.96))',
            border: '1px solid rgba(212,175,55,0.42)',
            boxShadow: '0 6px 18px rgba(0,0,0,0.75), inset 0 1px 0 rgba(245,227,163,0.18)',
          }}
        >
          {/* Stacked deck thickness */}
          {Array.from({ length: deckLayers }, (_, i) => (
            <div
              key={i}
              style={{
                position: 'absolute',
                transform: `translate3d(0, ${-i * 1.6}px, 0)`,
                opacity: i === deckLayers - 1 ? 1 : 0.72,
              }}
            >
              <FaceDown w={cw} h={ch} />
            </div>
          ))}

          {/* Riffle shuffle halves — GPU transform/opacity only */}
          <AnimatePresence>
            {shuffleNonce > 0 && shuffleSec > 0 && (
              <>
                <motion.div
                  key={`shL-${shuffleNonce}`}
                  className="absolute"
                  initial={{ x: 0, y: -4, rotate: 0, opacity: 1 }}
                  animate={{
                    x: [0, -cw * 0.72, -cw * 0.35, 0],
                    y: [-4, -10, -6, -4],
                    rotate: [0, -14, -5, 0],
                    opacity: [1, 1, 1, 0],
                  }}
                  transition={{ duration: shuffleSec, ease: 'easeInOut' }}
                  style={{ zIndex: 12 }}
                >
                  <FaceDown w={cw} h={ch} />
                </motion.div>
                <motion.div
                  key={`shR-${shuffleNonce}`}
                  className="absolute"
                  initial={{ x: 0, y: -4, rotate: 0, opacity: 1 }}
                  animate={{
                    x: [0, cw * 0.72, cw * 0.35, 0],
                    y: [-4, -10, -6, -4],
                    rotate: [0, 14, 5, 0],
                    opacity: [1, 1, 1, 0],
                  }}
                  transition={{ duration: shuffleSec, ease: 'easeInOut' }}
                  style={{ zIndex: 13 }}
                >
                  <FaceDown w={cw} h={ch} />
                </motion.div>
              </>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* ── Visible Burn-Card Pile (cards slide here face-down before flop/turn/river) ── */}
      {burnCount > 0 && (
        <div
          className="absolute pointer-events-none select-none"
          style={{
            left: `${burnPos.x}%`,
            top: `${burnPos.y}%`,
            transform: 'translate(-50%, -50%)',
            zIndex: 8,
          }}
        >
          <div className="relative" style={{ width: cw + 12, height: ch + 6 }}>
            <AnimatePresence>
              {Array.from({ length: burnCount }, (_, idx) => {
                // Start offset from the shoe toward the burn slot (pure GPU translate3d).
                const dxFromShoe = compact ? 38 : portrait ? 48 : 88
                return (
                  <motion.div
                    key={`burn-${idx}`}
                    className="absolute top-0 left-0"
                    initial={{
                      x: dxFromShoe,
                      y: -8,
                      rotate: 8,
                      scale: 0.92,
                      opacity: 0.25,
                    }}
                    animate={{
                      x: idx * 5,
                      y: idx * 1.5,
                      rotate: -10 + idx * 7,
                      scale: 0.96,
                      opacity: 0.92,
                    }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={{ type: 'spring', stiffness: 280, damping: 24 }}
                    style={{
                      filter: 'brightness(0.82)',
                      boxShadow: '0 4px 10px rgba(0,0,0,0.65)',
                      borderRadius: 4,
                    }}
                  >
                    <FaceDown w={cw} h={ch} />
                  </motion.div>
                )
              })}
            </AnimatePresence>
            {!compact && (
              <span
                className="absolute -bottom-3.5 left-1/2 -translate-x-1/2 text-[7.5px] font-bold uppercase tracking-[0.16em] whitespace-nowrap"
                style={{ color: 'rgba(232,203,120,0.5)' }}
              >
                Burn
              </span>
            )}
          </div>
        </div>
      )}
    </>
  )
}
