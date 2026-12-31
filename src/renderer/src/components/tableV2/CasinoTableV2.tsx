// ─────────────────────────────────────────────────────────────────────────────
// Luxury Casino Table V2 — Obsidian Black, Midnight Blue & Champagne Gold.
// Pure SVG + layered CSS gradients (zero raster assets, razor-sharp at every DPR).
// ─────────────────────────────────────────────────────────────────────────────
import { useId } from 'react'
import type { RoomVariant } from '../tableVisuals'

const FELT_V2: Record<RoomVariant, { core: string; mid: string; edge: string; deep: string; glow: string; line: string }> = {
  // Signature high-roller palette: midnight sapphire felt bleeding into obsidian.
  default: {
    core: '#13314d',
    mid:  '#0b2036',
    edge: '#061221',
    deep: '#030811',
    glow: 'rgba(212,175,55,0.16)',
    line: 'rgba(232,203,120,0.22)',
  },
  // Setup Position studio: dark garnet obsidian + champagne gold.
  scenario: {
    core: '#4a1b26',
    mid:  '#2e1018',
    edge: '#19080c',
    deep: '#0a0305',
    glow: 'rgba(232,190,104,0.16)',
    line: 'rgba(240,204,132,0.22)',
  },
  // Revive simulation sandbox: deep royal indigo obsidian + champagne gold.
  sim: {
    core: '#281f54',
    mid:  '#181236',
    edge: '#0d0920',
    deep: '#05040d',
    glow: 'rgba(182,162,255,0.16)',
    line: 'rgba(212,196,255,0.22)',
  },
}

export function TableSVGV2({ variant = 'default' }: { variant?: RoomVariant }) {
  const f = FELT_V2[variant]
  const uid = useId().replace(/:/g, '')
  const feltId = `${uid}-felt`, weaveId = `${uid}-weave`, rimId = `${uid}-rim`, leatherId = `${uid}-leather`
  const shadeId = `${uid}-shade`, spotId = `${uid}-spot`, haloId = `${uid}-halo`, dropId = `${uid}-drop`
  return (
    <svg viewBox="0 0 840 450" width="100%" style={{ display: 'block' }}>
      <defs>
        {/* Midnight felt base */}
        <radialGradient id={feltId} cx="50%" cy="40%" r="58%">
          <stop offset="0%" stopColor={f.core} />
          <stop offset="46%" stopColor={f.mid} />
          <stop offset="82%" stopColor={f.edge} />
          <stop offset="100%" stopColor={f.deep} />
        </radialGradient>
        {/* Subtle baize micro-weave */}
        <pattern id={weaveId} width="6" height="6" patternUnits="userSpaceOnUse">
          <path d="M0 3H6M3 0V6" stroke="rgba(255,255,255,0.022)" strokeWidth="0.6" />
        </pattern>
        {/* Champagne gold outer brushed metal rim */}
        <linearGradient id={rimId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f5e3a3" />
          <stop offset="16%" stopColor="#d4af37" />
          <stop offset="48%" stopColor="#8c6d1f" />
          <stop offset="78%" stopColor="#c9a227" />
          <stop offset="100%" stopColor="#3c2b07" />
        </linearGradient>
        {/* Stitched obsidian leather armrest */}
        <linearGradient id={leatherId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#262933" />
          <stop offset="22%" stopColor="#12141a" />
          <stop offset="68%" stopColor="#08090d" />
          <stop offset="100%" stopColor="#171920" />
        </linearGradient>
        {/* Soft recessed shadow along inner lip */}
        <radialGradient id={shadeId} cx="50%" cy="50%" r="50%">
          <stop offset="84%" stopColor="transparent" />
          <stop offset="100%" stopColor="rgba(0,0,0,0.68)" />
        </radialGradient>
        {/* Overhead spotlight bloom */}
        <radialGradient id={spotId} cx="50%" cy="32%" r="48%">
          <stop offset="0%" stopColor="rgba(248,229,165,0.10)" />
          <stop offset="55%" stopColor="rgba(248,229,165,0.02)" />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
        <radialGradient id={haloId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={f.glow} />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
        <filter id={dropId} x="-10%" y="-10%" width="120%" height="135%">
          <feDropShadow dx="0" dy="18" stdDeviation="24" floodColor="#000" floodOpacity="0.92" />
        </filter>
      </defs>

      {/* Ambient table glow */}
      <ellipse cx="420" cy="232" rx="432" ry="244" fill={`url(#${haloId})`} />
      {/* Grounded contact shadow */}
      <ellipse cx="420" cy="248" rx="394" ry="210" fill="#000" opacity="0.82" filter={`url(#${dropId})`} />

      {/* Outer champagne-gold trim */}
      <ellipse cx="420" cy="226" rx="394" ry="210" fill={`url(#${rimId})`} />
      {/* Thin dark bevel separator */}
      <ellipse cx="420" cy="226" rx="389" ry="205" fill="#0a0b10" />
      {/* Padded obsidian leather rail */}
      <ellipse cx="420" cy="226" rx="387" ry="203" fill={`url(#${leatherId})`} />
      {/* Specular top glint along leather rail */}
      <ellipse cx="420" cy="224" rx="383" ry="199" fill="none" stroke="rgba(255,244,204,0.12)" strokeWidth="1.5" />
      {/* Delicate gold stitching inside rail */}
      <ellipse cx="420" cy="226" rx="371" ry="187" fill="none" stroke="rgba(212,175,55,0.20)" strokeWidth="1" strokeDasharray="3 5" />

      {/* Inner champagne-gold racing lip */}
      <ellipse cx="420" cy="226" rx="360" ry="178" fill={`url(#${rimId})`} opacity="0.88" />
      <ellipse cx="420" cy="226" rx="356" ry="174" fill={`url(#${feltId})`} />
      <ellipse cx="420" cy="226" rx="356" ry="174" fill={`url(#${weaveId})`} />
      <ellipse cx="420" cy="226" rx="356" ry="174" fill={`url(#${shadeId})`} />
      <ellipse cx="420" cy="226" rx="356" ry="174" fill={`url(#${spotId})`} />

      {/* Luxury betting line (double fine gold arc) */}
      <ellipse cx="420" cy="226" rx="304" ry="132" fill="none" stroke={f.line} strokeWidth="1.15" />
      <ellipse cx="420" cy="226" rx="299" ry="128" fill="none" stroke="rgba(255,255,255,0.045)" strokeWidth="0.8" strokeDasharray="10 8" />

      {/* Subtle PokerBrio center monogram watermark */}
      <g transform="translate(420,226)" opacity="0.11">
        <polygon points="0,-54 38,0 0,54 -38,0" fill="none" stroke="#e8cb78" strokeWidth="1.2" />
        <polygon points="0,-42 29,0 0,42 -29,0" fill="rgba(212,175,55,0.14)" />
        <text x="0" y="6" textAnchor="middle" fontSize="18" fill="#f5e3a3" fontFamily="Georgia, serif">♠</text>
        <text x="0" y="25" textAnchor="middle" fontSize="7.2" letterSpacing="4.5" fontWeight="700" fill="#f5e3a3" fontFamily="sans-serif">POKERBRIO</text>
      </g>

      {variant !== 'default' && (
        <text x="420" y="302" textAnchor="middle" fontSize="18" letterSpacing="10" fontWeight="700"
          fill={variant === 'scenario' ? '#f5d48a' : '#c8b8ff'} opacity="0.18" fontFamily="sans-serif">
          {variant === 'scenario' ? 'SETUP POSITION' : 'SIMULATION'}
        </text>
      )}
    </svg>
  )
}

export function RoomV2({ variant = 'default' }: { variant?: RoomVariant }) {
  const glow =
    variant === 'scenario' ? 'rgba(212,150,70,0.22)'
      : variant === 'sim' ? 'rgba(130,108,235,0.22)'
      : 'rgba(212,175,55,0.18)'
  const core =
    variant === 'scenario' ? '#16090c'
      : variant === 'sim' ? '#0d0b1d'
      : '#08111f'
  const edge =
    variant === 'scenario' ? '#060304'
      : variant === 'sim' ? '#040309'
      : '#03050a'

  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden">
      {/* Deep obsidian & midnight blue base */}
      <div className="absolute inset-0" style={{ background: `radial-gradient(115% 92% at 50% 34%, ${core} 0%, #05080f 52%, ${edge} 100%)` }} />
      {/* Overhead warm champagne chandelier pool */}
      <div className="absolute inset-x-0 top-0" style={{ height: '76%', background: `radial-gradient(ellipse 64% 58% at 50% -6%, ${glow} 0%, rgba(160,122,40,0.06) 44%, transparent 74%)` }} />
      {/* Subtle bottom rim reflection */}
      <div className="absolute inset-x-0 bottom-0" style={{ height: '48%', background: 'radial-gradient(ellipse 60% 55% at 50% 108%, rgba(20,58,92,0.18) 0%, transparent 70%)' }} />
      {/* Soft cinematic vignette */}
      <div className="absolute inset-0" style={{ background: 'radial-gradient(125% 105% at 50% 46%, transparent 50%, rgba(0,0,0,0.72) 100%)' }} />
      {/* Subtle overhead pendant pinpoint */}
      <div className="absolute top-2.5 left-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full"
        style={{ background: 'rgba(255,236,184,0.9)', boxShadow: '0 0 22px 10px rgba(212,175,55,0.28), 0 0 70px 32px rgba(212,175,55,0.12)' }} />
    </div>
  )
}
