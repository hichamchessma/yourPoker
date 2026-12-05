import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useIsPro } from '../lib/entitlements'
import { useUsage } from '../store/usageStore'
import { FREE_DAILY_HANDS, dayKey, handsLeft, streakOf, usageOn } from '../lib/freemium'

// The player's REAL status in the top bar: 👑 MEMBRE PRO, or the free hands left today
// (→ Pricing), + the training-day streak.
export default function UserStatusBadge() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const isPro = useIsPro()
  const usage = useUsage(s => s.usage)
  const days = useUsage(s => s.days)
  const today = dayKey()
  const left = handsLeft(isPro, usageOn(usage, today))
  const streak = streakOf(days, today)
  return (
    <div className="app-drag-none flex items-center gap-1.5">
      {isPro ? (
        <span className="px-2.5 py-1 rounded-lg text-[10.5px] font-black tracking-wide text-[#1a1206] whitespace-nowrap" style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)' }}>👑 {t('status.pro')}</span>
      ) : (
        <button onClick={() => navigate('/pricing')} title={t('status.freeTip')}
          className={`px-2.5 py-1 rounded-lg border text-[10.5px] font-bold whitespace-nowrap transition-colors ${left === 0 ? 'border-red-400/40 bg-red-500/10 text-red-200' : 'border-white/15 bg-white/[0.05] text-white/80 hover:bg-white/10'}`}>
          <span className="sm:hidden">{left}/{FREE_DAILY_HANDS}</span>
          <span className="hidden sm:inline">{t('status.free', { left, n: FREE_DAILY_HANDS })}</span>
        </button>
      )}
      {streak > 0 && <span className="px-2 py-1 rounded-lg border border-orange-400/30 bg-orange-500/10 text-[10.5px] font-black text-orange-200 whitespace-nowrap">🔥 {t('status.streak', { count: streak })}</span>}
    </div>
  )
}
