import { BRAND } from '../lib/brand'

/** The logo (SVG, kit v2). Size it by ONE dimension in `className` (w-… h-auto): the proportions follow. */
export default function BrandLogo({ kind, className = '' }: { kind: keyof typeof BRAND.logo; className?: string }): JSX.Element {
  const { src, w, h } = BRAND.logo[kind]
  return <img src={src} width={w} height={h} alt={BRAND.name} draggable={false} className={`select-none ${className}`} />
}
