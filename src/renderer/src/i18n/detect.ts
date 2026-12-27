// Which language to start in. Pure (no i18next, no storage) → covered by the coach bench (AA).

export type LangCode = 'fr' | 'en' | 'es'

export function asLang(raw: string | null | undefined): LangCode | null {
  const code = (raw ?? '').slice(0, 2).toLowerCase()
  return code === 'fr' || code === 'en' || code === 'es' ? code : null
}

/** The saved choice always wins. Without one: English — except for a browser that already used the app
 *  before English became the default (`returning`): it keeps the language it was shown until now. */
export function startLang(saved: string | null, browser: string, returning: boolean): LangCode {
  return asLang(saved) ?? (returning ? asLang(browser) : null) ?? 'en'
}
