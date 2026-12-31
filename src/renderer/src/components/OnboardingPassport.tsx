import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Check, ChevronDown, ChevronUp, Crown, X, ArrowRight } from 'lucide-react'
import { PASSPORT_KEYS, useOnboarding, type PassportKey } from '../store/onboardingStore'
import { useDevice } from '../lib/useDevice'

// Compact, collapsible 5-step "Passeport PokerBrio" card on the Lobby.
// Disappears permanently when dismissed or after celebrating 5/5 completion.
export default function OnboardingPassport(): JSX.Element | null {
  const navigate = useNavigate()
  const { t } = useTranslation()
  const { isTouch } = useDevice()
  const passport = useOnboarding(s => s.passport)
  const trainerCorrect = useOnboarding(s => s.trainerCorrect)
  const dismissed = useOnboarding(s => s.passportDismissed)
  const dismissPassport = useOnboarding(s => s.dismissPassport)
  const [collapsed, setCollapsed] = useState(false)

  if (dismissed) return null

  const doneCount = PASSPORT_KEYS.filter(k => passport[k]).length
  const allDone = doneCount === PASSPORT_KEYS.length

  const goFor = (k: PassportKey) => {
    if (k === 'trainer') navigate('/handtrainer')
    else navigate('/training')
  }

  return (
    <div
      className="flex-shrink-0 rounded-2xl border overflow-hidden"
      style={{
        background: allDone
          ? 'linear-gradient(120deg, rgba(201,162,39,0.16) 0%, rgba(12,18,32,0.95) 60%)'
          : 'linear-gradient(120deg, rgba(0,212,255,0.06) 0%, rgba(12,18,32,0.92) 55%, rgba(8,12,22,0.96) 100%)',
        borderColor: allDone ? 'rgba(240,208,96,0.45)' : 'rgba(201,162,39,0.22)',
      }}
    >
      <div className="flex items-center gap-2.5 px-4 py-2.5">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#c9a227]/15 border border-[#c9a227]/35 text-[#f0d060]">
          <Crown size={12} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-[12px] font-black text-white tracking-wide truncate">
              {allDone ? t('onb.passportDoneTitle') : t('onb.passportTitle')}
            </p>
            <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-[#c9a227]/15 text-[#f0d060] border border-[#c9a227]/30">
              {doneCount}/5
            </span>
          </div>
          {allDone && <p className="text-[11px] text-white/60 truncate">{t('onb.passportDoneDesc')}</p>}
        </div>
        {!allDone && (
          <button
            type="button"
            onClick={() => setCollapsed(c => !c)}
            aria-label={collapsed ? 'Expand' : 'Collapse'}
            className="p-1.5 rounded-lg text-white/45 hover:text-white hover:bg-white/10 transition-colors"
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
        )}
        <button
          type="button"
          onClick={dismissPassport}
          aria-label={t('onb.closeTip')}
          title={t('onb.hidePassport')}
          className="p-1.5 rounded-lg text-white/35 hover:text-white hover:bg-white/10 transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      {/* Slim progress bar */}
      <div className="h-1 bg-white/5">
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${Math.round((doneCount / PASSPORT_KEYS.length) * 100)}%`,
            background: 'linear-gradient(90deg, #00d4ff, #f0d060)',
          }}
        />
      </div>

      {!allDone && !collapsed && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-1.5 p-3">
          {PASSPORT_KEYS.map(k => {
            const done = passport[k]
            const label = isTouch
              ? (k === 'shortcut' ? t('onb.passTouch_shortcut') : k === 'coach' ? t('onb.passTouch_coach') : k === 'speed' ? t('onb.passTouch_speed') : k === 'history' ? t('onb.passTouch_history') : t('onb.passTouch_trainer'))
              : (k === 'shortcut' ? t('onb.pass_shortcut') : k === 'coach' ? t('onb.pass_coach') : k === 'speed' ? t('onb.pass_speed') : k === 'history' ? t('onb.pass_history') : t('onb.pass_trainer'))
            const suffix = k === 'trainer' && !done && trainerCorrect > 0 ? ` (${trainerCorrect}/3)` : ''
            return (
              <button
                key={k}
                type="button"
                disabled={done}
                onClick={() => goFor(k)}
                className={`group flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-all ${
                  done
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300/90 cursor-default'
                    : 'border-white/10 bg-white/[0.03] text-white/75 hover:border-[#c9a227]/40 hover:bg-white/[0.06]'
                }`}
              >
                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                  done ? 'border-emerald-400 bg-emerald-500/25 text-emerald-300' : 'border-white/25'
                }`}>
                  {done && <Check size={10} strokeWidth={3} />}
                </span>
                <span className={`text-[11px] font-semibold leading-tight flex-1 ${done ? 'line-through opacity-75' : ''}`}>
                  {label}{suffix}
                </span>
                {!done && <ArrowRight size={11} className="text-white/25 group-hover:text-[#f0d060] shrink-0" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
