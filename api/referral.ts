// Server-side Referral Bonus endpoint (Vercel serverless function).
//   POST /api/referral  { code: "<8-hex>" }
// Requires verified Supabase JWT. Delegates atomically to public.claim_referral() (service_role only):
//   - only newly created accounts (< 48h) can claim once
//   - no self-referral, no double-credit
//   - credits +5 000 play-money chips to the referrer's public.wallets row
import { createClient } from '@supabase/supabase-js'
import { bearerOf } from './_account'
import { sendTelegramAlert } from './_analytics'

const ALLOWED_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*(pokerbrio\.com|vercel\.app)$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i
const CODE_RE = /^[a-f0-9]{8}$/i
const REFERRAL_BONUS = 5000

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.status(405).json({ error: 'method_not_allowed' }); return }
  res.setHeader('Cache-Control', 'no-store')

  const origin = String(req.headers?.origin ?? '').trim()
  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) { res.status(403).json({ error: 'forbidden_origin' }); return }

  const supabaseUrl = process.env.SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceKey) { res.status(503).json({ error: 'not_configured' }); return }

  const token = bearerOf(req.headers?.authorization)
  if (!token) { res.status(401).json({ error: 'unauthorized' }); return }

  let body: any = {}
  try {
    if (typeof req.body === 'string') body = JSON.parse(req.body)
    else if (req.body && typeof req.body === 'object') body = req.body
  } catch { res.status(400).json({ error: 'bad_json' }); return }

  const code = String(body?.code ?? '').trim().toLowerCase()
  if (!CODE_RE.test(code)) { res.status(400).json({ error: 'bad_code' }); return }

  try {
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data: userData, error: userErr } = await db.auth.getUser(token)
    if (userErr || !userData?.user) { res.status(401).json({ error: 'unauthorized' }); return }

    const referee = userData.user
    const { data, error } = await db.rpc('claim_referral', {
      p_referee: referee.id,
      p_code: code,
      p_bonus: REFERRAL_BONUS,
    })
    if (error) {
      console.error('[referral] rpc failed:', error.message)
      res.status(502).json({ error: 'rpc_failed' })
      return
    }

    const status = String(data ?? 'not_found')
    if (status === 'credited') {
      void sendTelegramAlert(
        `🎁 <b>Parrainage validé !</b>\nParrain : <code>${code}</code> (+${REFERRAL_BONUS.toLocaleString('fr-FR')} jetons)\nFilleul : ${referee.email ?? referee.id.slice(0, 8)}`
      )
    }
    res.status(200).json({ status, bonus: status === 'credited' ? REFERRAL_BONUS : 0 })
  } catch (e: any) {
    console.error('[referral] error:', e?.message ?? e)
    res.status(502).json({ error: 'server_error' })
  }
}
