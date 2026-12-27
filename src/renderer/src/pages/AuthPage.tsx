import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Eye, EyeOff, Lock, KeyRound, ArrowLeft, User, MailCheck, RotateCw } from 'lucide-react'
import SocialButton from '../components/auth/SocialButton'
import WindowControls from '../components/layout/WindowControls'
import BrandLogo from '../components/BrandLogo'
import { beginSignIn, supabase } from '../lib/supabase'
import { isElectron } from '../lib/platform'
import { changeRecoveredPassword } from '../lib/passwordRecovery'
import { useAuthStore } from '../store/authStore'
import type { Session } from '@supabase/supabase-js'
import { demoSummary } from '../lib/demoScore'
import { authErrorOf, isExistingAccount } from '../lib/authErrors'
import LegalLinks from '../components/LegalLinks'
import HeroBackdrop, { HeroSceneDots, useHeroReel } from '../components/HeroBackdrop'
import { track } from '../lib/analytics'

type AuthMode = 'login' | 'signup' | 'forgot' | 'reset' | 'verify'   // verify = "check your inbox" after a sign-up

export default function AuthPage(): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const reel = useHeroReel()
  const { setSession, passwordRecovery } = useAuthStore()
  // /auth?mode=signup (every "start free" CTA, the demo report) opens straight on the sign-up form
  const [mode, setMode] = useState<AuthMode>(passwordRecovery ? 'reset' : params.get('mode') === 'signup' ? 'signup' : 'login')
  // the visitor just finished the 3-hand landing demo → greet them with THEIR score
  const demo = useMemo(demoSummary, [])
  const [showPassword, setShowPassword] = useState(false)
  const [rememberMe, setRememberMe] = useState(true)
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pseudo, setPseudo] = useState('')
  const [pendingEmail, setPendingEmail] = useState('')      // the address waiting for its activation link
  const [cooldown, setCooldown] = useState(0)               // resend lock, seconds (Supabase: 1 mail / min)
  useEffect(() => {
    if (cooldown <= 0) return
    const id = setTimeout(() => setCooldown(c => c - 1), 1000)
    return () => clearTimeout(id)
  }, [cooldown])

  // Every Supabase error becomes a clear, translated message — never a silent failure.
  const showError = (err: unknown, fallback: string) => {
    const r = authErrorOf(err)
    if (r.key === 'errRate' && r.seconds) setCooldown(r.seconds)
    // network / server failures can't be reproduced from here (ad-blocker, captive network, ISP…):
    // keep the browser's own words next to the clear message so a screenshot tells the real cause
    const detail = (r.key === 'errNetwork' || r.key === 'errServer') && r.raw ? ` (${r.raw.slice(0, 120)})` : ''
    setError(r.key ? t(`auth.${r.key}`, { s: r.seconds ?? 60 }) + detail : r.raw || fallback)
  }
  // a session exists (no e-mail confirmation, or a login) → straight into the app
  const enterApp = (session: Session) => { setSession(session); navigate('/lobby', { replace: true }) }
  const toVerify = (email: string) => { setPendingEmail(email); setMode('verify'); setError(null); setNotice(null); setCooldown(60) }
  const resend = async () => {
    if (cooldown > 0 || !pendingEmail) return
    setError(null); setNotice(null)
    const { error: rsErr } = await supabase.auth.resend({ type: 'signup', email: pendingEmail, options: { emailRedirectTo: window.location.origin } })
    if (rsErr) { showError(rsErr, t('auth.errServer')); return }
    setNotice(t('auth.resent', { email: pendingEmail })); setCooldown(60)
  }

  // Surface OAuth / recovery errors that providers return in the URL, and force
  // the reset screen when a recovery link is opened.
  useEffect(() => {
    if (passwordRecovery) setMode('reset')
    const raw = window.location.href
    const errMatch = /[?#&]error_description=([^&]+)/.exec(raw) || /[?#&]error=([^&]+)/.exec(raw)
    if (errMatch) {
      try { setError(decodeURIComponent(errMatch[1].replace(/\+/g, ' '))) } catch { setError('Erreur d’authentification') }
    }
  }, [passwordRecovery])

  const switchMode = (m: AuthMode) => {
    setMode(m); setError(null); setNotice(null); setConfirmPassword('')
  }

  const handleSubmit = (e: React.FormEvent) => {
    if (mode === 'signup') return handleSignup(e)
    if (mode === 'forgot') return handleForgot(e)
    if (mode === 'reset') return handleReset(e)
    return handleLogin(e)
  }

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null); setNotice(null)
    if (!identifier.includes('@')) { setError(t('auth.errForgotEmail')); return }
    setIsLoading(true)
    try {
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(identifier.trim(), {
        redirectTo: `${window.location.origin}/?type=recovery`
      })
      if (resetErr) throw resetErr
      setNotice(t('auth.noticeForgot'))
    } catch (err: unknown) {
      showError(err, t('auth.errServer'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null); setNotice(null)
    if (password.length < 6) { setError(t('auth.errPwLen')); return }
    if (password !== confirmPassword) { setError(t('auth.errPwMatch')); return }
    setIsLoading(true)
    try {
      const r = await changeRecoveredPassword(password)
      if ('error' in r) throw r.error
      if (r.done === 'left') return                   // another account is on screen now: not ours to touch
      // Done: the recovery session is dropped, back to a clean login.
      setPassword(''); setConfirmPassword('')
      setNotice(t('auth.noticeReset'))
      setMode('login')
    } catch (err: unknown) {
      showError(err, t('xtra.updateError'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null); setNotice(null)
    const email = identifier.trim()
    const name = pseudo.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setError(t('auth.errEmail')); return }
    if (name.length > 24) { setError(t('auth.errPseudo')); return }
    if (password.length < 6) { setError(t('auth.errPwLen')); return }
    if (password !== confirmPassword) { setError(t('auth.errPwMatch')); return }
    setIsLoading(true)
    try {
      beginSignIn()
      const { data, error: signErr } = await supabase.auth.signUp({
        email,
        password,
        // the pseudo is what the tables, the top bar and the leaderboard show (user_metadata.full_name)
        options: { emailRedirectTo: window.location.origin, data: name ? { full_name: name } : undefined }
      })
      if (signErr) throw signErr
      // an existing address answers "OK" with no identity (anti-enumeration) — and sends nothing
      if (isExistingAccount(data.user)) { setError(t('auth.errExists')); return }
      track('signup_completed', { method: 'email', verify: !data.session })   // no e-mail / id, ever
      if (data.session) enterApp(data.session)          // confirmation off → in the app right away
      else toVerify(email)                              // confirmation on → "check your inbox"
    } catch (err: unknown) {
      showError(err, t('auth.errServer'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    // ── Local admin bypass — DEV ONLY (never on the production web build, else anyone
    //    gets full access for free). In prod this branch is dead-code-eliminated. ──
    if (import.meta.env.DEV && identifier.trim().toLowerCase() === 'admin' && password === 'admin') {
      const adminUser = {
        id: 'admin-local', aud: 'authenticated', role: 'authenticated',
        email: 'admin@local', created_at: new Date().toISOString(),
        app_metadata: { provider: 'local' }, user_metadata: { full_name: 'Admin' },
      } as unknown as Session['user']
      const adminSession = {
        access_token: 'admin-local', refresh_token: 'admin-local',
        token_type: 'bearer', expires_in: 31536000,
        expires_at: Math.floor(Date.now() / 1000) + 31536000, user: adminUser,
      } as unknown as Session
      setSession(adminSession)
      return
    }

    setIsLoading(true)
    try {
      beginSignIn()
      const { data, error: authError } = await supabase.auth.signInWithPassword({ email: identifier.trim(), password })
      if (authError) throw authError
      enterApp(data.session)
    } catch (err: unknown) {
      // account created but never activated → back to the "check your inbox" screen (with resend)
      if (authErrorOf(err).key === 'errNotConfirmed') { toVerify(identifier.trim()); setError(t('auth.errNotConfirmed')); return }
      showError(err, t('auth.errServer'))
    } finally {
      setIsLoading(false)
    }
  }

  const handleGoogleLogin = async () => {
    setError(null)
    beginSignIn()
    console.warn('[google] signInWithOAuth start')
    if (isElectron) {
      // Desktop: open the system browser and catch the deep-link callback (yourpoker://).
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: 'yourpoker://auth/callback', skipBrowserRedirect: true }
      })
      console.warn('[google] result url:', data?.url, 'error:', error?.message)
      if (error) { setError(`Google: ${error.message}`); return }
      if (!data?.url) { setError('URL Google null — activez Google dans Supabase Auth → Providers'); return }
      await window.api.openExternal(data.url)
    } else {
      // Web: standard browser redirect back to the app origin; Supabase parses the callback.
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin }
      })
      if (error) { setError(`Google: ${error.message}`); return }
    }
  }

  const demoCard = demo && (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
      className="rounded-3xl border border-[#f0d060]/40 bg-[#070b15]/78 backdrop-blur-md p-5 shadow-[0_20px_60px_rgba(0,0,0,0.65)]"
      style={{ backgroundImage: 'linear-gradient(160deg, rgba(201,162,39,0.16), transparent 65%)' }}>
      <p className="text-[10px] font-black uppercase tracking-[0.2em] text-[#f0d060]">{t('auth.demoKicker')}</p>
      <p className="text-[24px] lg:text-[28px] font-black text-white mt-1 leading-tight">
        {t('auth.demoScore')} <span style={{ color: demo.score >= 85 ? '#4ade80' : demo.score >= 60 ? '#fbbf24' : '#f87171' }}>{demo.score}/100</span>
      </p>
      {demo.loss > 0.05 && <p className="text-[12.5px] text-red-200/85 mt-1">{t('auth.demoLoss', { bb: demo.loss })}</p>}
      <p className="text-[13px] text-white/75 mt-2 leading-relaxed">{t('auth.demoCta')}</p>
    </motion.div>
  )
  const pitch = demoCard || (
    <>
      <motion.h2 initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }}
        className="text-4xl xl:text-5xl font-black leading-[1.06] tracking-tight text-white drop-shadow-[0_4px_24px_rgba(0,0,0,0.85)]">
        {t('auth.valueTitle1')}<br />
        <span style={{ background: 'linear-gradient(90deg,#f0d060,#f97316)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{t('auth.valueTitle2')}</span>
      </motion.h2>
      <div className="mt-6 space-y-2.5">
        {[t('auth.value1'), t('auth.value2'), t('auth.value3')].map((line, i) => (
          <motion.div key={i} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.15 + i * 0.09 }}
            className="rounded-2xl border border-white/12 bg-[#070b15]/60 backdrop-blur-md px-4 py-3 text-[13.5px] font-medium text-white/85 leading-snug shadow-[0_8px_28px_rgba(0,0,0,0.4)]">
            {line}
          </motion.div>
        ))}
      </div>
    </>
  )

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden bg-[#05070e]">
      {/* No app sidebar on the auth screen — the nav must not show before login. */}
      <div className="flex-1 relative overflow-hidden">
        {/* ── SAME CINEMATIC POKER BACKDROP AS LANDING PAGE ── */}
        <HeroBackdrop index={reel.index} reduced={reel.reduced} deepened={true} />

        {mode !== 'reset' && (
          <button type="button" onClick={() => navigate('/welcome')}
            className="absolute z-40 left-4 sm:left-6 flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#070b15]/60 backdrop-blur-md px-3 py-2 text-[12px] font-bold text-white/80 hover:text-white hover:border-[#f0d060]/40 hover:bg-[#070b15]/80 transition-colors shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
            style={{ top: 'max(14px, env(safe-area-inset-top))' }}>
            <ArrowLeft size={15} /> {t('auth.back')}
          </button>
        )}

        {/* ── LEFT VISUAL — editorial brand story over the moving poker scenes (desktop) ── */}
        <div className="absolute left-0 top-0 bottom-0 w-[47%] hidden lg:flex flex-col justify-center px-12 xl:px-16 z-10 pointer-events-none select-none">
          <div className="max-w-lg">{pitch}</div>
          <div className="absolute bottom-7 left-12 xl:left-16 pointer-events-auto">
            <HeroSceneDots index={reel.index} setIndex={reel.setIndex} reduced={reel.reduced} />
          </div>
        </div>

        {/* ── RIGHT — Title + Glass Auth Card ── */}
        <div className="absolute right-0 top-0 bottom-0 w-full lg:w-[53%] z-10 overflow-y-auto flex flex-col items-center px-4 sm:px-6 pt-16 pb-8 lg:py-6">
          <WindowControls />
          <div className="my-auto w-full flex flex-col items-center">

          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, ease: 'easeOut' }}
            className="w-full max-w-md"
          >
            {/* phone: the pitch / demo score above the form (desktop: left column) */}
            <div className="lg:hidden mb-5">{demoCard || (
              <p className="text-center text-[20px] font-black leading-tight text-white drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]">
                {t('auth.valueTitle1')} <span style={{ background: 'linear-gradient(90deg,#f0d060,#f97316)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>{t('auth.valueTitle2')}</span>
              </p>
            )}</div>

            {/* Title */}
            <div className="text-center mb-5 lg:mb-6">
              <h1>
                <BrandLogo kind="horizontal" className="mx-auto w-[220px] lg:w-[270px] h-auto drop-shadow-[0_4px_20px_rgba(0,0,0,0.85)]" />
              </h1>
              <p className="text-[#f0d060]/90 text-[11px] tracking-[0.32em] uppercase mt-2 font-bold drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
                {mode === 'signup' || mode === 'verify' ? t('auth.subtitleSignup')
                  : mode === 'forgot' ? t('auth.subtitleForgot')
                  : mode === 'reset' ? t('auth.subtitleReset')
                  : t('auth.subtitleLogin')}
              </p>
              <div className="w-28 h-px bg-gradient-to-r from-transparent via-[#f0d060]/60 to-transparent mx-auto mt-3" />
            </div>

            {/* Auth card — frosted obsidian glass with subtle gold rim matching the Landing preview card */}
            <div className="rounded-3xl border border-[#f0d060]/30 bg-[#070b15]/78 backdrop-blur-xl p-5 sm:p-7 shadow-[0_24px_80px_rgba(0,0,0,0.78),0_0_40px_rgba(240,208,96,0.06)]">
              {(mode === 'signup' || mode === 'login') && (
                <div className="grid grid-cols-2 gap-1 p-1 mb-5 rounded-xl bg-black/30 border border-white/10" role="tablist">
                  {(['signup', 'login'] as const).map(m => (
                    <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => switchMode(m)}
                      className={`py-2.5 rounded-lg text-[12px] font-black uppercase tracking-wide transition-all ${mode === m ? 'text-[#0a0a0a] shadow' : 'text-white/55 hover:text-white'}`}
                      style={mode === m ? { background: 'linear-gradient(135deg,#f0d060,#c9a227)' } : undefined}>
                      {m === 'signup' ? t('auth.tabSignup') : t('auth.tabLogin')}
                    </button>
                  ))}
                </div>
              )}
              {mode === 'verify' ? (
                <div className="text-center">
                  <div className="mx-auto w-14 h-14 rounded-2xl flex items-center justify-center mb-3" style={{ background: 'linear-gradient(135deg,#f0d060,#c9a227)' }}>
                    <MailCheck size={26} className="text-[#1a1206]" />
                  </div>
                  <h2 className="text-[19px] font-black text-white">{t('auth.verifyTitle')}</h2>
                  <p className="text-[13px] text-white/70 mt-2 leading-relaxed">{t('auth.verifyBody')}</p>
                  <p className="mt-2 inline-block rounded-lg bg-black/30 border border-white/10 px-3 py-1.5 text-[13px] font-bold text-[#f0d060] break-all">{pendingEmail}</p>
                  <p className="text-[11.5px] text-white/45 mt-3 leading-relaxed">{t('auth.verifySpam')}</p>
                  {error && <p className="mt-3 text-xs text-red-400 bg-red-400/10 border border-red-400/20 rounded-lg px-4 py-2">{error}</p>}
                  {notice && <p className="mt-3 text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/20 rounded-lg px-4 py-2">{notice}</p>}
                  <button type="button" onClick={resend} disabled={cooldown > 0}
                    className="mt-4 w-full flex items-center justify-center gap-2 py-3 rounded-xl border border-[#c9a227]/50 text-[12px] font-black uppercase tracking-wide text-[#f0d060] hover:bg-[#c9a227]/10 disabled:opacity-50 disabled:cursor-not-allowed transition-all">
                    <RotateCw size={14} /> {cooldown > 0 ? t('auth.resendIn', { s: cooldown }) : t('auth.resend')}
                  </button>
                  <button type="button" onClick={() => { setIdentifier(pendingEmail); setPassword(''); switchMode('login') }}
                    className="mt-2 w-full btn-gold py-3 text-sm">{t('auth.verifiedLogin')}</button>
                  <button type="button" onClick={() => switchMode('signup')} className="mt-3 text-[11px] text-white/45 hover:text-white/75 underline underline-offset-2">{t('auth.changeEmail')}</button>
                </div>
              ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Email — hidden in reset mode (recovery session already identifies the user) */}
                {mode !== 'reset' && (
                <div>
                  <label className="block text-[10px] font-bold text-white/50 uppercase tracking-[0.2em] mb-1.5">
                    {t('auth.email')}
                  </label>
                  <div className="relative">
                    <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-poker-teal/60">
                      <KeyRound size={15} />
                    </div>
                    <input
                      type={import.meta.env.DEV ? 'text' : 'email'}
                      inputMode="email"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      className="input-dark pl-10"
                      autoComplete={mode === 'signup' ? 'email' : 'username'}
                      placeholder="you@example.com"
                    />
                  </div>
                </div>
                )}

                {/* Pseudo — sign-up only, optional (shown at the tables / leaderboard) */}
                {mode === 'signup' && (
                <div>
                  <label className="block text-[10px] font-bold text-white/50 uppercase tracking-[0.2em] mb-1.5">
                    {t('auth.pseudo')} <span className="normal-case tracking-normal font-semibold text-white/30">· {t('auth.optional')}</span>
                  </label>
                  <div className="relative">
                    <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-poker-teal/60">
                      <User size={15} />
                    </div>
                    <input type="text" value={pseudo} onChange={(e) => setPseudo(e.target.value)} maxLength={24}
                      className="input-dark pl-10" autoComplete="nickname" placeholder={t('auth.pseudoPh')} />
                  </div>
                </div>
                )}

                {/* Password — hidden in forgot mode (only the e-mail is needed) */}
                {mode !== 'forgot' && (
                <div>
                  <label className="block text-[10px] font-bold text-white/50 uppercase tracking-[0.2em] mb-1.5">
                    {mode === 'reset' ? t('auth.newPassword') : t('auth.password')}
                  </label>
                  <div className="relative">
                    <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-poker-teal/60">
                      <Lock size={15} />
                    </div>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="input-dark pl-10 pr-24"
                      placeholder="••••••••••"
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1 text-white/40 hover:text-white/80 transition-colors text-[10px] font-bold tracking-wider uppercase"
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      <span>{t('auth.show')}</span>
                    </button>
                  </div>
                </div>
                )}

                {/* Confirm password — signup and reset */}
                {(mode === 'signup' || mode === 'reset') && (
                  <div>
                    <label className="block text-[10px] font-bold text-white/50 uppercase tracking-[0.2em] mb-1.5">
                      {t('auth.confirmPassword')}
                    </label>
                    <div className="relative">
                      <div className="absolute left-3.5 top-1/2 -translate-y-1/2 text-poker-teal/60">
                        <Lock size={15} />
                      </div>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className="input-dark pl-10"
                        placeholder="••••••••••"
                        autoComplete="new-password"
                      />
                    </div>
                  </div>
                )}

                {/* Remember + Forgot — login only */}
                {mode === 'login' && (
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 cursor-pointer" onClick={() => setRememberMe(!rememberMe)}>
                    <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all ${rememberMe ? 'bg-poker-teal border-poker-teal' : 'border-white/30'}`}>
                      {rememberMe && (
                        <svg className="w-2.5 h-2.5 text-poker-darker" fill="none" stroke="currentColor" viewBox="0 0 12 12">
                          <path d="M2 6l3 3 5-5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </div>
                    <span className="text-[10px] text-white/50 uppercase tracking-wider select-none">{t('auth.remember')}</span>
                  </label>
                  <button type="button" onClick={() => switchMode('forgot')} className="text-[10px] text-poker-teal hover:text-poker-gold transition-colors uppercase tracking-wider font-semibold">
                    {t('auth.forgot')}
                  </button>
                </div>
                )}

                {error && (
                  <motion.p initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
                    className="text-xs text-red-400 bg-red-400/10 border border-red-400/20 rounded-lg px-4 py-2 text-center">
                    {error}
                  </motion.p>
                )}

                {notice && (
                  <motion.p initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
                    className="text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/20 rounded-lg px-4 py-2 text-center">
                    {notice}
                  </motion.p>
                )}

                {/* Dev shortcut — DEV builds only */}
                {import.meta.env.DEV && mode === 'login' && (
                  <button type="button" onClick={() => { setIdentifier('admin'); setPassword('admin') }}
                    className="text-[10px] text-poker-gold/70 hover:text-poker-gold transition-colors text-center uppercase tracking-wider w-full">
                    Accès dev : admin / admin
                  </button>
                )}

                <motion.button
                  type="submit"
                  disabled={isLoading}
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  className="w-full btn-gold py-3.5 text-sm mt-1"
                >
                  {isLoading ? (
                    <span className="flex items-center justify-center gap-2">
                      <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8z" />
                      </svg>
                      {mode === 'signup' ? t('auth.creating')
                        : mode === 'forgot' ? t('auth.sending')
                        : mode === 'reset' ? t('auth.updating')
                        : t('auth.connecting')}
                    </span>
                  ) : (
                    mode === 'signup' ? t('auth.signUpCta')
                      : mode === 'forgot' ? t('auth.sendLink')
                      : mode === 'reset' ? t('auth.updatePassword')
                      : t('auth.signIn')
                  )}
                </motion.button>
              </form>
              )}

              {/* Divider + social — login/signup only */}
              {(mode === 'login' || mode === 'signup') && (
                <>
                  <div className="flex items-center gap-3 my-5">
                    <div className="flex-1 h-px bg-white/10" />
                    <span className="text-[10px] text-white/30 uppercase tracking-widest">{mode === 'signup' ? t('auth.orSignUpWith') : t('auth.orSignInWith')}</span>
                    <div className="flex-1 h-px bg-white/10" />
                  </div>

                  <SocialButton provider="google" onClick={handleGoogleLogin} wide={t('auth.google')} />
                </>
              )}

              {/* Bottom navigation between modes */}
              {(mode === 'forgot' || mode === 'reset') && <p className="text-center mt-5 text-[10px] text-white/40 uppercase tracking-wider">
                {mode === 'forgot' && (
                  <>{t('auth.remember2')}{' '}
                    <button type="button" onClick={() => switchMode('login')}
                      className="text-poker-teal hover:text-poker-gold transition-colors font-bold underline underline-offset-2">
                      {t('auth.backToLogin')}
                    </button>
                  </>
                )}
                {mode === 'reset' && (
                  <>{t('auth.resetHint')}</>
                )}
              </p>}
            </div>
            <LegalLinks className="mt-4 text-[10.5px] text-white/35" />
          </motion.div>
          </div>
        </div>
      </div>
    </div>
  )
}
