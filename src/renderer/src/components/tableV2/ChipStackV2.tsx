// ─────────────────────────────────────────────────────────────────────────────
// Pure CSS 3/4-perspective clay casino chip stacks (Casino Table V2).
// Elliptical discs with visible cylindrical edge stripes, clear vertical step,
// and an optional denomination stamp on the top chip so stacks are countable at a glance.
// Zero per-chip <svg filter="drop-shadow"> → stays silky at 60 fps in 9-max & mobile.
// ─────────────────────────────────────────────────────────────────────────────
import { memo, useMemo } from 'react'
import { buildChipColumns, formatDenomShort, type ChipStyleV2 } from '../../lib/chipsV2'

export const ChipDiscV2 = memo(function ChipDiscV2({
  style,
  sz,
  label,
}: {
  style: ChipStyleV2
  sz: number
  /** Optional short denomination stamp shown only on the top chip of a column. */
  label?: string
}) {
  // 3/4 casino camera angle: elliptical top face + thick visible striped side wall.
  const h = Math.max(8, Math.round(sz * 0.56))
  const edgeH = Math.max(3.5, Math.round(sz * 0.22))
  const stripeBg = `repeating-conic-gradient(from -10deg, ${style.stripe} 0deg 18deg, ${style.face} 18deg 45deg)`

  return (
    <div style={{ position: 'relative', width: sz, height: h + edgeH }}>
      {/* Thick cylindrical side edge with vertical alternating clay stripes */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: h / 2,
          width: sz,
          height: h / 2 + edgeH,
          borderRadius: `0 0 ${sz / 2}px ${sz / 2}px / 0 0 ${h / 2}px ${h / 2}px`,
          background: `repeating-linear-gradient(90deg, ${style.rim} 0px, ${style.face} 2px, ${style.stripe} 4px, ${style.stripe} 6px, ${style.rim} 7px)`,
          boxShadow: 'inset 0 -2px 2px rgba(0,0,0,0.55)',
          borderBottom: '0.5px solid rgba(0,0,0,0.75)',
        }}
      />
      {/* 3/4 elliptical top face */}
      <div
        style={{
          position: 'relative',
          width: sz,
          height: h,
          borderRadius: '50%',
          background: stripeBg,
          boxShadow: 'inset 0 1px 1px rgba(255,255,255,0.34), inset 0 -1px 1.5px rgba(0,0,0,0.45), 0 0.5px 0 rgba(0,0,0,0.65)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Inner inlay disc */}
        <div
          style={{
            width: '68%',
            height: '66%',
            borderRadius: '50%',
            background: `radial-gradient(circle at 35% 28%, ${style.inner} 0%, ${style.face} 75%, ${style.rim} 100%)`,
            border: `0.75px solid ${style.accent}88`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {label && sz >= 20 && (
            <span
              style={{
                fontSize: Math.max(5.5, Math.round(sz * 0.24)),
                fontWeight: 900,
                lineHeight: 1,
                color: style.accent,
                fontFamily: 'ui-monospace, SFMono-Regular, monospace',
                letterSpacing: '-0.04em',
              }}
            >
              {label}
            </span>
          )}
        </div>
      </div>
    </div>
  )
})

interface ChipStackV2Props {
  amount: number
  denominations?: number[]
  /** Disc width in px. */
  sz?: number
  maxCols?: number
  maxPerCol?: number
  /** Horizontal gap between columns in px (positive keeps denomination columns distinct). */
  colGap?: number
  /** Show denomination stamp on top chip of each column (for pot/big stacks). */
  showDenom?: boolean
}

export const ChipStackV2 = memo(function ChipStackV2({
  amount,
  denominations,
  sz = 22,
  maxCols = 3,
  maxPerCol = 10,
  colGap = 2,
  showDenom = false,
}: ChipStackV2Props) {
  const cols = useMemo(
    () => buildChipColumns(amount, { denominations, maxCols, maxPerCol }),
    [amount, denominations, maxCols, maxPerCol],
  )
  if (!cols.length) return null

  const h = Math.max(8, Math.round(sz * 0.56))
  const edgeH = Math.max(3.5, Math.round(sz * 0.22))
  // Generous vertical step so individual stacked chips are unmistakably countable!
  const step = Math.max(3.4, Math.round(edgeH * 0.92))

  return (
    <div
      className="flex items-end pointer-events-none select-none"
      style={{
        gap: colGap,
        filter: 'drop-shadow(0 3px 5px rgba(0,0,0,0.78))',
      }}
    >
      {cols.map((col, ci) => {
        const colH = h + edgeH + (col.visible - 1) * step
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
                <ChipDiscV2
                  style={col.style}
                  sz={sz}
                  label={showDenom && i === col.visible - 1 ? formatDenomShort(col.denom) : undefined}
                />
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
})
