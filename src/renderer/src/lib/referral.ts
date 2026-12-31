// Device-wide referral code capture (survives Google OAuth redirect).
// Captures ?ref=<8-hex> on arrival and submits it once to POST /api/referral after signup/login.
const KEY = 'yp_ref_v1'
const CODE_RE = /^[a-f0-9]{8}$/i

export function captureReferralFromUrl(): void {
  if (typeof window === 'undefined') return
  try {
    const raw = new URLSearchParams(window.location.search).get('ref')?.trim().toLowerCase() ?? ''
    if (!CODE_RE.test(raw)) return
    // Keep first-touch referral code if already present.
    if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, raw)
  } catch { /* private mode / blocked storage */ }
}

export function getPendingReferral(): string | null {
  try {
    const v = localStorage.getItem(KEY)?.trim().toLowerCase() ?? ''
    return CODE_RE.test(v) ? v : null
  } catch { return null }
}

export function clearPendingReferral(): void {
  try { localStorage.removeItem(KEY) } catch { /* ignore */ }
}

export async function submitPendingReferral(accessToken: string | null | undefined, userId: string): Promise<void> {
  if (!accessToken || userId === 'admin-local' || typeof window === 'undefined') return
  const code = getPendingReferral()
  if (!code) return
  // Self-referral short-circuit client-side too.
  if (userId.toLowerCase().startsWith(code)) { clearPendingReferral(); return }
  try {
    const res = await fetch('/api/referral', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ code }),
    })
    // Clear on any definitive server answer (200 or 400); keep only on network / 5xx error.
    if (res.ok || res.status === 400) clearPendingReferral()
  } catch { /* retry next login */ }
}
