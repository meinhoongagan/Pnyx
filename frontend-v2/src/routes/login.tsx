import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { GoogleLogin } from '@react-oauth/google'
import { jwtDecode } from 'jwt-decode'
import { saveAuth, isAuthenticated, type AuthUser } from '@/lib/auth'
import { useEffect, useState } from 'react'

export const Route = createFileRoute('/login')({
  component: LoginPage,
})

interface GoogleJWT {
  email: string
  name?: string
  picture?: string
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

// Tauri OAuth: WKWebView navigates to Google, which redirects back to http://localhost:3118/login.
// The token is captured from the URL hash and stored in localStorage (survives app restarts).
// To use system-browser OAuth instead, create a Desktop app OAuth client in Google Cloud Console
// and add pnyx://auth as a redirect URI — then swap TAURI_REDIRECT_URI to 'pnyx://auth'.
const TAURI_REDIRECT_URI = 'http://localhost:3118/login'

function buildGoogleOAuthUrl() {
  const params = new URLSearchParams({
    client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
    redirect_uri: TAURI_REDIRECT_URI,
    response_type: 'id_token',
    scope: 'openid email profile',
    nonce: Math.random().toString(36).slice(2) + Date.now().toString(36),
    prompt: 'select_account',
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

function extractIdToken(raw: string): string | null {
  try {
    const fragment = raw.includes('#') ? raw.split('#')[1] : raw
    const params = new URLSearchParams(fragment)
    return params.get('id_token')
  } catch {
    return null
  }
}

function applyIdToken(idToken: string, navigate: ReturnType<typeof useNavigate>) {
  const decoded = jwtDecode<GoogleJWT>(idToken)
  const user: AuthUser = { email: decoded.email, name: decoded.name, picture: decoded.picture }
  saveAuth(idToken, user)
  navigate({ to: '/' })
}

function LoginPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  // Already logged in (token persisted in localStorage) → skip to home
  useEffect(() => {
    if (isAuthenticated()) navigate({ to: '/' })
  }, [navigate])

  // Web fallback: id_token arrives in URL hash after redirect
  useEffect(() => {
    if (isTauri) return
    const hash = window.location.hash
    if (!hash) return
    const idToken = extractIdToken(hash)
    if (!idToken) return
    window.history.replaceState(null, '', window.location.pathname)
    try { applyIdToken(idToken, navigate) } catch { setError('Sign-in failed.') }
  }, [navigate])

  function handleTauriSignIn() {
    // Navigate the WKWebView to Google OAuth; Google redirects back to http://localhost:3118/login
    // where the hash handler above picks up the id_token and saves it to localStorage.
    window.location.href = buildGoogleOAuthUrl()
  }

  function handleDevSignIn() {
    const email = 'gagan@appointy.com'
    const user: AuthUser = { email, name: 'Developer User', picture: '' }
    saveAuth(`dev-token-${email}`, user)
    navigate({ to: '/' })
  }

  return (
    <div
      className="flex h-full items-center justify-center"
      style={{ background: 'radial-gradient(120% 90% at 50% 8%, rgba(99,82,237,0.07), rgba(15,15,15,0) 55%), #0f0f0f' }}
    >
      <div className="flex flex-col items-center gap-8 text-center">
        <div className="animate-float" style={{ filter: 'drop-shadow(0 16px 32px rgba(99,82,237,0.4))' }}>
          <img src="/pnyx-logo.svg" alt="Pnyx" className="object-contain" style={{ width: 100, height: 100 }} />
        </div>

        <div>
          <h1 className="text-[28px] font-semibold tracking-tight mb-2">Welcome to Pnyx</h1>
          <p className="text-[15px]" style={{ color: 'rgba(255,255,255,0.45)' }}>
            Sign in to start capturing your meetings
          </p>
        </div>

        <div
          className="flex flex-col items-center gap-4 rounded-2xl px-10 py-8 border"
          style={{ background: 'rgba(255,255,255,0.03)', borderColor: 'rgba(255,255,255,0.06)', width: 320 }}
        >
          {error && <p className="text-[13px] text-red-400">{error}</p>}

          <div className="flex flex-col gap-3 w-full">
            {isTauri ? (
              <button
                onClick={handleTauriSignIn}
                className="flex items-center justify-center gap-3 px-6 py-3 rounded-full font-semibold text-[14px] border-none cursor-pointer transition-opacity hover:opacity-90 w-full"
                style={{ background: '#fff', color: '#1a1a1a' }}
              >
                <GoogleIcon />
                Sign in with Google
              </button>
            ) : (
              <div className="flex justify-center w-full">
                <GoogleLogin
                  onSuccess={(response) => {
                    const idToken = response.credential
                    if (!idToken) return
                    try { applyIdToken(idToken, navigate) } catch { setError('Sign-in failed.') }
                  }}
                  onError={() => setError('Google sign-in failed. Please try again.')}
                  theme="filled_black"
                  shape="pill"
                  text="signin_with"
                  size="large"
                />
              </div>
            )}

            <button
              onClick={handleDevSignIn}
              className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-full font-medium text-[13px] border cursor-pointer transition-colors w-full"
              style={{ background: 'rgba(255,255,255,0.05)', borderColor: 'rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.8)' }}
            >
              Developer Bypass (Local)
            </button>
          </div>

          <p className="text-[11.5px]" style={{ color: 'rgba(255,255,255,0.25)' }}>
            Your meeting data stays on your device
          </p>
        </div>

        {!isTauri && (
          <p className="text-[11px] max-w-[300px]" style={{ color: 'rgba(255,255,255,0.15)' }}>
            Make sure <code style={{ fontFamily: 'monospace' }}>http://localhost:3118</code> is added to Google Cloud Console → Authorized JavaScript Origins
          </p>
        )}
      </div>
    </div>
  )
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.18 1.48-4.97 2.36-8.16 2.36-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
    </svg>
  )
}
