import { useTranslation } from 'react-i18next'
import { AlertTriangle, X } from 'lucide-react'
import { CLOUD_MAX_HANDS } from '../lib/historyStore'
import { dismissSave, useSaveNotice } from '../store/saveNoticeStore'
import { AuthPersistenceNotice } from './AuthPersistenceNotice'

/** Discreet: only when this device could not store what was just played (see saveNoticeStore) — the
 *  incidents of the account on screen only, so nothing is left once it is signed out. */
function GameSaveNotice(): JSX.Element | null {
  const { t } = useTranslation()
  const notice = useSaveNotice(s => s.notice)
  if (!notice) return null
  return (
    <div role="status" className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-white/15 bg-[#0d1322] p-4 text-[12px] leading-relaxed text-white/75">
      <AlertTriangle size={15} className="text-[#c9a227] mt-0.5 shrink-0" />
      <p className="flex-1">{t(`save.${notice}`, { n: CLOUD_MAX_HANDS })}</p>
      <button onClick={dismissSave} aria-label={t('save.close')} className="text-white/40 hover:text-white/80 p-1"><X size={14} /></button>
    </div>
  )
}

/** The device's storage warnings, stacked in one place (never on top of each other): the sign-in / sign-out
 *  one and the game-save one. Mounted ONCE, above the routes (App), so that it stays through a sign-out. */
export default function SaveNotice(): JSX.Element {
  return (
    <div style={{ bottom: 'max(12px, env(safe-area-inset-bottom))' }} className="pointer-events-none fixed left-3 right-3 sm:left-auto sm:max-w-sm z-[150] flex flex-col gap-2">
      <AuthPersistenceNotice />
      <GameSaveNotice />
    </div>
  )
}
