// ─────────────────────────────────────────────────────────────────────────────
// The ONE place for the public brand. Pure constants: no React, no i18n.
// The technical identifiers keep the former name ON PURPOSE (storage keys `yourpoker…`, IndexedDB
// `yourpoker`, protocol `yourpoker://`, appId `com.yourpoker.app`, package name = Electron's data
// folder): renaming one of them would lose the players' data, their updates or the desktop sign-in.
//
// LOGO — final identity, copied unchanged from the kit "PokerBrio-kit-v2". Shown through components/BrandLogo.tsx.
//   public/assets/brand/*.svg (interface) · public/favicon.{svg,ico,png} (svg = the version simplified for small sizes) ·
//   apple-touch-icon.png · pwa-*.png (pwa-512x512 is also the desktop icon) · og-image{,-fr,-es}.png (share previews).
// ─────────────────────────────────────────────────────────────────────────────

export const BRAND = {
  name: 'PokerBrio',
  email: 'contact@pokerbrio.com',
  /** Transparent artwork for DARK backgrounds, with its intrinsic size. Keep the literal '/assets/…':
   *  the desktop build rewrites it. */
  logo: {
    stacked: { src: '/assets/brand/pokerbrio-logo.svg', w: 1000, h: 872 },
    horizontal: { src: '/assets/brand/pokerbrio-horizontal.svg', w: 1220, h: 260 },
    mark: { src: '/assets/brand/pokerbrio-pb.svg', w: 663, h: 612 },
  },
} as const
