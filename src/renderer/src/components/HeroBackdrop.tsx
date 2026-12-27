import { useEffect, useState, type CSSProperties } from 'react'
import { motion, AnimatePresence } from 'framer-motion'

// 5 curated, watermark-free poker cinema scenes (1600×900 WebP, excluded from PWA precache).
// Mix of live action (all-in push, riffling chips, final table) + iconic cards, each with slow Ken Burns drift.
export const HERO_SLIDES = [
  { src: '/assets/hero/hero-01.webp', pos: '58% 52%', from: { scale: 1.03, x: '-1.0%', y: '0%' }, to: { scale: 1.12, x: '1.2%', y: '-0.8%' } },
  { src: '/assets/hero/hero-02.webp', pos: '52% 48%', from: { scale: 1.11, x: '1.0%', y: '0.4%' }, to: { scale: 1.03, x: '-1.0%', y: '-0.6%' } },
  { src: '/assets/hero/hero-03.webp', pos: '52% 52%', from: { scale: 1.04, x: '-0.8%', y: '0.6%' }, to: { scale: 1.12, x: '1.0%', y: '-0.8%' } },
  { src: '/assets/hero/hero-04.webp', pos: '50% 42%', from: { scale: 1.10, x: '0.8%', y: '-0.4%' }, to: { scale: 1.03, x: '-0.8%', y: '0.5%' } },
  { src: '/assets/hero/hero-05.webp', pos: '42% 56%', from: { scale: 1.04, x: '1.0%', y: '0%' }, to: { scale: 1.12, x: '-1.0%', y: '-0.6%' } },
] as const

export const HERO_SLIDE_MS = 8000

// Deterministic floating golden dust motes (no Math.random during render → zero flicker).
const MOTES: Array<{ left: string; top: string; size: number; dur: number; delay: number; dx: string }> = [
  { left: '8%', top: '76%', size: 3, dur: 11, delay: 0.0, dx: '16px' },
  { left: '16%', top: '62%', size: 2, dur: 14, delay: 2.3, dx: '-12px' },
  { left: '24%', top: '84%', size: 4, dur: 12, delay: 4.1, dx: '22px' },
  { left: '33%', top: '70%', size: 2, dur: 10, delay: 1.5, dx: '-18px' },
  { left: '44%', top: '88%', size: 3, dur: 13, delay: 6.2, dx: '14px' },
  { left: '53%', top: '68%', size: 2, dur: 15, delay: 3.4, dx: '-10px' },
  { left: '61%', top: '80%', size: 4, dur: 11.5, delay: 0.8, dx: '20px' },
  { left: '69%', top: '64%', size: 2.5, dur: 13.5, delay: 5.0, dx: '-16px' },
  { left: '77%', top: '82%', size: 3, dur: 12.5, delay: 2.9, dx: '12px' },
  { left: '85%', top: '72%', size: 2, dur: 14.5, delay: 7.1, dx: '-20px' },
  { left: '92%', top: '78%', size: 3.5, dur: 11, delay: 4.6, dx: '-14px' },
  { left: '48%', top: '54%', size: 2, dur: 16, delay: 8.0, dx: '18px' },
  { left: '28%', top: '52%', size: 2.5, dur: 14, delay: 9.2, dx: '15px' },
  { left: '73%', top: '50%', size: 2, dur: 13, delay: 1.1, dx: '-14px' },
]

/** Shared reel timer + preload + OS reduced-motion preference. */
export function useHeroReel() {
  const [index, setIndex] = useState(0)
  const [reduced, setReduced] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(mq.matches)
    sync()
    mq.addEventListener?.('change', sync)
    return () => mq.removeEventListener?.('change', sync)
  }, [])

  // Preload the next scene smoothly before the crossfade begins.
  useEffect(() => {
    const next = new Image()
    next.src = HERO_SLIDES[(index + 1) % HERO_SLIDES.length].src
  }, [index])

  // Auto-advance (paused when the OS prefers reduced motion).
  useEffect(() => {
    if (reduced) return
    const id = window.setInterval(() => setIndex(i => (i + 1) % HERO_SLIDES.length), HERO_SLIDE_MS)
    return () => window.clearInterval(id)
  }, [reduced, index])

  return { index, setIndex, reduced }
}

/** Fixed full-viewport animated poker world backdrop that stays alive as you scroll the ENTIRE page.
 *  When `deepened` is true (scrolled below the hero), a smooth subtle tint keeps lower sections ultra-readable
 *  while the moving poker scenes continue breathing behind them. */
export default function HeroBackdrop({
  index,
  reduced,
  deepened,
}: {
  index: number
  reduced: boolean
  deepened: boolean
}) {
  const slide = HERO_SLIDES[index]

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05070e]">
      {/* Slow Ken Burns crossfading photo reel — visible from top to bottom */}
      <AnimatePresence mode="sync" initial={false}>
        <motion.img
          key={slide.src}
          src={slide.src}
          alt=""
          decoding="async"
          loading={index === 0 ? 'eager' : 'lazy'}
          initial={reduced ? { opacity: 0 } : { opacity: 0, ...slide.from }}
          animate={reduced ? { opacity: 0.65 } : { opacity: 0.86, ...slide.to }}
          exit={{ opacity: 0 }}
          transition={{
            opacity: { duration: 1.8, ease: 'easeInOut' },
            scale: { duration: (HERO_SLIDE_MS + 1800) / 1000, ease: 'linear' },
            x: { duration: (HERO_SLIDE_MS + 1800) / 1000, ease: 'linear' },
            y: { duration: (HERO_SLIDE_MS + 1800) / 1000, ease: 'linear' },
          }}
          className="absolute inset-0 w-full h-full object-cover will-change-transform"
          style={{ objectPosition: slide.pos }}
        />
      </AnimatePresence>

      {/* Directional readability scrim: crisp contrast behind headline, letting the poker scene shine right & center */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(95deg, rgba(5,7,14,0.80) 0%, rgba(5,7,14,0.48) 40%, rgba(5,7,14,0.18) 72%, rgba(5,7,14,0.34) 100%)',
        }}
      />
      {/* Gentle top/bottom vignette */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(5,7,14,0.52) 0%, rgba(5,7,14,0.04) 22%, rgba(5,7,14,0.16) 76%, rgba(5,7,14,0.62) 100%)',
        }}
      />
      {/* Smooth extra darkening when scrolled below the hero so lower cards & pricing stay razor-sharp while photos remain visible */}
      <div
        className="absolute inset-0 bg-[#05070e] transition-opacity duration-700"
        style={{ opacity: deepened ? 0.36 : 0 }}
      />
      {/* Slow-drifting brand ambient glows (gold + subtle cyan) */}
      <div
        className="absolute -top-[18%] left-[8%] w-[520px] h-[380px] rounded-full opacity-20 blur-3xl will-change-transform"
        style={{
          background: 'radial-gradient(circle, rgba(240,208,96,0.55) 0%, transparent 70%)',
          animation: reduced ? undefined : 'hero-orb-drift-a 16s ease-in-out infinite',
        }}
      />
      <div
        className="absolute bottom-[4%] right-[6%] w-[460px] h-[340px] rounded-full opacity-[0.14] blur-3xl will-change-transform"
        style={{
          background: 'radial-gradient(circle, rgba(0,212,255,0.45) 0%, transparent 70%)',
          animation: reduced ? undefined : 'hero-orb-drift-b 19s ease-in-out infinite',
        }}
      />
      {/* Periodic diagonal warm spotlight sweep */}
      {!reduced && (
        <div
          className="absolute inset-y-0 left-0 w-[40%] will-change-transform"
          style={{
            background: 'linear-gradient(90deg, transparent 0%, rgba(240,208,96,0.26) 50%, transparent 100%)',
            animation: 'hero-light-sweep 13s ease-in-out infinite',
          }}
        />
      )}
      {/* Delicate floating golden spotlight dust motes */}
      {!reduced && (
        <div className="absolute inset-0">
          {MOTES.map((m, i) => (
            <span
              key={i}
              className="absolute rounded-full bg-[#f5d77a] shadow-[0_0_8px_rgba(240,208,96,0.85)] will-change-transform"
              style={
                {
                  left: m.left,
                  top: m.top,
                  width: m.size,
                  height: m.size,
                  '--drift-x': m.dx,
                  animation: `hero-mote-rise ${m.dur}s linear ${m.delay}s infinite`,
                } as CSSProperties
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}

/** Minimalist clickable progress bars placed at the bottom of the Hero section. */
export function HeroSceneDots({
  index,
  setIndex,
  reduced,
}: {
  index: number
  setIndex: (i: number) => void
  reduced: boolean
}) {
  return (
    <div className="flex items-center justify-center gap-2 mt-6" role="tablist" aria-label="Hero scenes">
      {HERO_SLIDES.map((s, i) => {
        const active = i === index
        return (
          <button
            key={s.src}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={`Scene ${i + 1}`}
            onClick={() => setIndex(i)}
            className="group py-2 px-0.5 cursor-pointer"
          >
            <span className="relative block h-[2.5px] w-8 sm:w-10 overflow-hidden rounded-full bg-white/25 transition-colors group-hover:bg-white/45">
              {active && (
                <span
                  key={`${index}-${reduced}`}
                  className="absolute inset-0 origin-left rounded-full"
                  style={{
                    background: 'linear-gradient(90deg, #f0d060, #f97316)',
                    animation: reduced ? undefined : `hero-progress ${HERO_SLIDE_MS}ms linear forwards`,
                  }}
                />
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}
