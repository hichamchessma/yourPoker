// Supabase Auth errors → a clear, translated message (auth.<key>). Pure, so the coach bench (AA)
// pins it: a sign-up must never fail silently or show a raw English server string.
export type AuthErrKey =
  | 'errPwLen' | 'errEmail' | 'errExists' | 'errRate' | 'errMailQuota' | 'errSignupOff'
  | 'errCredentials' | 'errNotConfirmed' | 'errNetwork' | 'errServer'

export interface AuthErr { key: AuthErrKey | null; seconds?: number; raw: string }

export function authErrorOf(err: unknown): AuthErr {
  const e = (err ?? {}) as { code?: string; status?: number; message?: string }
  const raw = String(e.message ?? err ?? '')
  const code = e.code ?? ''
  const wait = /after (\d+) seconds?/i.exec(raw)
  if (code === 'weak_password' || /at least \d+ characters/i.test(raw)) return { key: 'errPwLen', raw }
  if (code === 'email_address_invalid' || code === 'validation_failed' && /email/i.test(raw)) return { key: 'errEmail', raw }
  if (code === 'user_already_exists' || code === 'email_exists' || /already (registered|exists)/i.test(raw)) return { key: 'errExists', raw }
  // project-wide e-mail quota (Supabase's default SMTP: a handful of mails / hour) — no countdown to give
  if (!wait && (code === 'over_email_send_rate_limit' || /email rate limit/i.test(raw))) return { key: 'errMailQuota', raw }
  if (code.startsWith('over_') || e.status === 429 || /rate limit/i.test(raw)) return { key: 'errRate', seconds: wait ? Number(wait[1]) : undefined, raw }
  if (code === 'signup_disabled' || code === 'email_provider_disabled') return { key: 'errSignupOff', raw }
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(raw)) return { key: 'errCredentials', raw }
  if (code === 'email_not_confirmed' || /email not confirmed/i.test(raw)) return { key: 'errNotConfirmed', raw }
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(raw)) return { key: 'errNetwork', raw }
  if ((e.status ?? 0) >= 500 || code === 'unexpected_failure') return { key: 'errServer', raw }
  return { key: null, raw }
}

/** signUp() of an address that already has an account: no error (anti-enumeration), but a user
 *  with NO identity and no session — nothing was sent. Treat it as "e-mail already used". */
export const isExistingAccount = (user: { identities?: unknown[] | null } | null | undefined): boolean =>
  !!user && Array.isArray(user.identities) && user.identities.length === 0
