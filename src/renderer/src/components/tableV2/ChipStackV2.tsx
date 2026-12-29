// ─────────────────────────────────────────────────────────────────────────────
// Pure CSS clay chip stacks (multi-column, edge stripes, contact shadow).
// Zero per-chip <svg filter="drop-shadow"> → stays silky at 60 fps in 9-max & mobile.
// ─────────────────────────────────────────────────────────────────────────────
import { memo, useMemo } from 'react'
import { buildChipColumns, type ChipStyleV2 } from '../../lib/chipsV2'

export const ChipDiscV2 = memo(function ChipDiscV2({
  style,
  sz,
  showSide = true,
}: {
  style: ChipStyleV2
  sz: number
  showSide?: boolean
}) {
  const thickness = Math.max(2.5, Math.round(sz * 0.16))
  // Edge stripes via repeating-conic-gradient (pure GPU-friendly CSS).
  const stripeBg = `repeating-conic-gradient(from -8deg, ${style.stripe} 0deg 16deg, ${style.face} 16deg 45deg)`
  return (
    <div style={{ position: 'relative', width: sz, height: sz + (showSide ? thickness : 0) }}>
      {showSide && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: thickness,
            width: sz,
            height: sz,
            borderRadius: '50%',
            background: `linear-gradient(90deg, ${style.rim} 0%, ${style.face} 28%, ${style.rim} 52%, ${style.stripe} 68%, ${style.rim} 100%)`,
          }}
        />
      )}
      <div
        style={{
          position: 'relative',
          width: sz,
          height: sz,
          borderRadius: '50%',
          background: stripeBg,
          boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.28), inset 0 -1px 2px rgba(0,0,0,0.45)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Inner face disc */}
        <div
          style={{
            width: '74%',
            height: '74%',
            borderRadius: '50%',
            background: `radial-gradient(circle at 32% 28%, ${style.inner} 0%, ${style.face} 72%, ${style.rim} 100%)`,
            border: `1px solid ${style.accent}66`,
            boxShadow: 'inset 0 0.5px 1px rgba(255,255,255,0.22)',
          }}
        />
      </div>
    </div>
  )
})

interface ChipStackV2Props {
  amount: number
  denominations?: number[]
  /** Disc diameter in px. */
  sz?: number
  maxCols?: number
  maxPerCol?: number
  /** Horizontal gap between columns in px (negative overlaps tightly). */
  colGap?: number
}

export const ChipStackV2 = memo(function ChipStackV2({
  amount,
  denominations,
  sz = 20,
  maxCols = 3,
  maxPerCol = 10,
  colGap = -2,
}: ChipStackV2Props) {
  const cols = useMemo(
    () => buildChipColumns(amount, { denominations, maxCols, maxPerCol }),
    [amount, denominations, maxCols, maxPerCol],
  )
  if (!cols.length) return null

  const step = Math.max(2.6, sz * 0.17)
  const thickness = Math.max(2.5, Math.round(sz * 0.16))

  return (
    <div
      className="flex items-end pointer-events-none select-none"
      style={{
        gap: colGap,
        // Single lightweight contact shadow for the whole cluster instead of per-chip SVG filters.
        filter: 'drop-shadow(0 3px 5px rgba(0,0,0,0.72))',
      }}
    >
      {cols.map((col, ci) => {
        const colH = sz + thickness + (col.visible - 1) * step
        return (
          <div
            key={`${col.denom}-${ci}`}
            style={{
              position: 'relative',
              width: sz,
              height: colH,
              zIndex: ci + 1,
              flexShrink: 0,
            }}
          >
            {Array.from({ length: col.visible }, (_, i) => (
              <div
                key={i}
                style={{
                  position: 'absolute',
                  left: 0,
                  bottom: 0,
                  transform: `translate3d(0, ${-i * step}px, 0)`,
                }}
              >
                <ChipDiscV2 style={col.style} sz={sz} showSide={i === 0} />
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
})
