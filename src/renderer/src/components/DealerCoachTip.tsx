import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useTranslation } from 'react-i18next'
import { Sparkles, X } from 'lucide-react'
import { useOnboarding, type TipId } from '../store/onboardingStore'
import { useDevice } from '../lib/useDevice'

// Non-blocking, luxury champagne-gold micro-tip displayed at the right moment during the first hands.
// Automatically adapts copy for desktop (keyboard shortcuts) vs touch/mobile (tap gestures).
export default function DealerCoachTip({ className = '' }: { className?: string }): JSX.Element {
  const { t } = useTranslation()
  const { isTouch } = useDevice()
  const activeTip = useOnboarding(s => s.activeTip)
  const dismissTip = useOnboarding(s => s.dismissTip)

  useEffect(() => {
    if (!activeTip) return
    const tm = setTimeout(() => dismissTip(activeTip), 7500)
    return () => clearTimeout(tm)
  }, [activeTip, dismissTip])

  const textFor = (id: TipId): string => {
    if (isTouch) {
      if (id === 'actions') return t('onb.tipTouch_actions')
      if (id === 'coach') return t('onb.tipTouch_coach')
      if (id === 'speed') return t('onb.tipTouch_speed')
      if (id === 'vision') return t('onb.tipTouch_vision')
      return t('onb.tipTouch_history')
    }
    if (id === 'actions') return t('onb.tip_actions')
    if (id === 'coach') return t('onb.tip_coach')
    if (id === 'speed') return t('onb.tip_speed')
    if (id === 'vision') return t('onb.tip_vision')
    return t('onb.tip_history')
  }

  return (
    <AnimatePresence>
      {activeTip && (
        <motion.div
          key={activeTip}
          initial={{ opacity: 0, y: 10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.96 }}
          transition={{ duration: 0.22, ease: 'easeOut' }}
          role="status"
          aria-live="polite"
          className={`pointer-events-auto flex items-center gap-2.5 max-w-[92vw] sm:max-w-lg px-3.5 py-2 rounded-2xl border shadow-2xl ${className}`}
          style={{
            background: 'linear-gradient(135deg, rgba(16,22,38,0.96), rgba(9,13,24,0.96))',
            borderColor: 'rgba(201,162,39,0.42)',
            boxShadow: '0 12px 32px -10px rgba(0,0,0,0.75), 0 0 22px -10px rgba(201,162,39,0.4)',
          }}
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#c9a227]/15 border border-[#c9a227]/35 text-[#f0d060]">
            <Sparkles size={12} />
          </span>
          <p className="text-[11.5px] sm:text-[12px] text-white/90 leading-snug font-medium">
            {textFor(activeTip)}
          </p>
          <button
            type="button"
            onClick={() => dismissTip(activeTip)}
            aria-label={t('onb.closeTip')}
            className="ml-1 p-1 rounded-lg text-white/40 hover:text-white hover:bg-white/10 transition-colors shrink-0"
          >
            <X size={13} />
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
