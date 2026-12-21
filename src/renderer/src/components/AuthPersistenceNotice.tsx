import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, X } from 'lucide-react'
import { authPersistence, onAuthPersistence, readStoredSession } from '../lib/authStorage'

/** The browser refused to keep the sign-in ('volatile'), or to record a sign-out ('unsealed'). Mounted
 *  for the whole app, with or without a session: an 'unsealed' sign-out is said AFTER the account is left.
 *  Closing it hides that state only — another state is said again. */
export function AuthPersistenceNotice(): JSX.Element | null {
  const { t } = useTranslation()
  const state = useSyncExternalStore(onAuthPersistence, authPersistence)
  const [closed, setClosed] = useState<string | null>(null)
  useEffect(() => { if (state === 'durable') setClosed(null) }, [state])
  // a sign-out not recorded yet: tried again while (and only while) it is pending — reading the session
  // writes what this tab kept and finishes the removal as soon as the storage takes it
  useEffect(() => {
    if (state !== 'unsealed') return
    const id = window.setInterval(() => { readStoredSession() }, 3000)
    return () => window.clearInterval(id)
  }, [state])
  if (state === 'durable' || closed === state) return null
  return (
    <div role="status" className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-white/15 bg-[#0d1322] p-4 text-[12px] leading-relaxed text-white/75">
      <AlertTriangle size={15} className="text-[#c9a227] mt-0.5 shrink-0" />
      <p className="flex-1">{t(state === 'unsealed' ? 'save.authUnsealed' : 'save.authVolatile')}</p>
      <button onClick={() => setClosed(state)} aria-label={t('save.close')} className="text-white/40 hover:text-white/80 p-1"><X size={14} /></button>
    </div>
  )
}
