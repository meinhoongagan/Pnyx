import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { GoogleLogin } from '@react-oauth/google'
import { jwtDecode } from 'jwt-decode'
import { saveAuth, isAuthenticated, type AuthUser } from '@/lib/auth'
import { api } from '@/lib/api'
import { useEffect, useRef, useState } from 'react'

export const Route = createFileRoute('/login')({
  component: LoginPage,
})

interface GoogleJWT {
  email: string
  name?: string
  picture?: string
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

// ── PKCE + loopback OAuth ────────────────────────────────────────────────────
// Desktop OAuth flow:
//   1. Start a temporary HTTP server on 127.0.0.1:<random-port> (Rust command)
//   2. Open system browser: Google OAuth with redirect_uri=http://127.0.0.1:<port>
//   3. User logs in → Google GETs http://127.0.0.1:<port>?code=...
//   4. Rust server captures code, emits "oauth://callback" Tauri event, closes
//   5. Frontend exchanges code for id_token via Google token endpoint
//
// Google auto-approves ALL loopback redirect URIs for Desktop app OAuth clients.
// No Google Cloud Console configuration needed for the redirect URI.

function generateCodeVerifier(): string {
  const arr = new Uint8Array(32)
  crypto.getRandomValues(arr)
  return btoa(String.fromCharCode(...arr)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier)
  const hash = await crypto.subtle.digest('SHA-256', data)
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

function buildOAuthUrl(redirectUri: string, codeChallenge: string, state: string): string {
  const params = new URLSearchParams({
    client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile https://www.googleapis.com/auth/calendar.readonly',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`
}

interface TokenResponse {
  id_token: string
  access_token: string
  refresh_token?: string
  expires_in?: number
}

async function exchangeCodeForTokens(code: string, verifier: string, redirectUri: string): Promise<TokenResponse> {
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '',
      client_secret: import.meta.env.VITE_GOOGLE_CLIENT_SECRET ?? '',
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    }),
  })
  if (!resp.ok) {
    const body = await resp.text().catch(() => '')
    throw new Error(`${resp.status}: ${body}`)
  }
  const data = await resp.json()
  if (!data.id_token) throw new Error('No id_token in token response')
  return data as TokenResponse
}

async function syncCalendarTokens(tokens: TokenResponse, email: string): Promise<void> {
  try {
    const expiresAt = tokens.expires_in
      ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      : undefined
    await api.post('/api/calendar/sync-oauth', {
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_expires_at: expiresAt,
      scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
      external_account_email: email,
    })
  } catch (err) {
    // Non-fatal — user can connect calendar manually in settings
    console.warn('[login] calendar sync-oauth failed:', err)
  }
}

function applyIdToken(idToken: string, navigate: ReturnType<typeof useNavigate>) {
  const decoded = jwtDecode<GoogleJWT>(idToken)
  const user: AuthUser = { email: decoded.email, name: decoded.name, picture: decoded.picture }
  saveAuth(idToken, user)
  navigate({ to: '/' })
}

function applyTokens(tokens: TokenResponse, navigate: ReturnType<typeof useNavigate>) {
  const decoded = jwtDecode<GoogleJWT>(tokens.id_token)
  const user: AuthUser = { email: decoded.email, name: decoded.name, picture: decoded.picture }
  saveAuth(tokens.id_token, user)
  // Sync calendar tokens in the background — non-blocking
  void syncCalendarTokens(tokens, decoded.email)
  navigate({ to: '/' })
}

// ── Component ─────────────────────────────────────────────────────────────────

function LoginPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const unlistenOAuthRef = useRef<(() => void) | null>(null)

  // Already logged in → skip to home
  useEffect(() => {
    if (isAuthenticated()) navigate({ to: '/' })
  }, [navigate])

  // Web fallback: GSI delivers id_token in the URL hash after redirect
  useEffect(() => {
    if (isTauri) return
    const hash = window.location.hash
    if (!hash) return
    const params = new URLSearchParams(hash.slice(1))
    const idToken = params.get('id_token')
    if (!idToken) return
    window.history.replaceState(null, '', window.location.pathname)
    try { applyIdToken(idToken, navigate) } catch { setError('Sign-in failed.') }
  }, [navigate])

  // Tauri: listen for the auth code emitted by the loopback server
  useEffect(() => {
    if (!isTauri) return
    let unlisten: (() => void) | null = null
    let unlistenError: (() => void) | null = null

    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('oauth://callback', async (event) => {
        const code = event.payload
        const verifier = localStorage.getItem('pnyx_oauth_verifier')
        const redirectUri = localStorage.getItem('pnyx_oauth_redirect_uri') ?? ''

        if (!verifier || !redirectUri) {
          setError('Session expired — please try again')
          setLoading(false)
          return
        }

        localStorage.removeItem('pnyx_oauth_verifier')
        localStorage.removeItem('pnyx_oauth_redirect_uri')

        // Bring the Pnyx window to front (user is now in their browser)
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window')
          await getCurrentWindow().setFocus()
        } catch { /* ignore */ }

        try {
          const tokens = await exchangeCodeForTokens(code, verifier, redirectUri)
          applyTokens(tokens, navigate)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          console.error('[login] token exchange failed:', msg)
          setError(`Sign-in failed: ${msg}`)
          setLoading(false)
        }
      }).then(fn => { unlisten = fn; unlistenOAuthRef.current = fn })

      listen<string>('oauth://callback-error', (event) => {
        setError(`Sign-in cancelled: ${event.payload}`)
        setLoading(false)
      }).then(fn => { unlistenError = fn })
    })

    return () => { unlisten?.(); unlistenError?.(); unlistenOAuthRef.current = null }
  }, [navigate])

  // Tray "Quit" on the login page — no confirmation needed, just quit
  useEffect(() => {
    if (!isTauri) return
    let unlisten: (() => void) | undefined
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen('tray://quit-requested', async () => {
        try {
          const { invoke } = await import('@tauri-apps/api/core')
          await invoke('really_quit')
        } catch { /* ignore */ }
      }).then(fn => { unlisten = fn })
    })
    return () => { unlisten?.() }
  }, [])

  async function handleTauriSignIn() {
    try {
      setError(null)
      setLoading(true)

      const verifier = generateCodeVerifier()
      const challenge = await generateCodeChallenge(verifier)
      const state = generateCodeVerifier()

      // Start the loopback callback server
      const { invoke } = await import('@tauri-apps/api/core')
      const port = await invoke<number>('start_oauth_listener')
      const redirectUri = `http://127.0.0.1:${port}`

      // Persist for the token exchange after callback
      localStorage.setItem('pnyx_oauth_verifier', verifier)
      localStorage.setItem('pnyx_oauth_redirect_uri', redirectUri)

      const { open } = await import('@tauri-apps/plugin-shell')
      await open(buildOAuthUrl(redirectUri, challenge, state))
      // Loading stays true until oauth://callback fires
    } catch (err) {
      console.error('[login] OAuth setup failed:', err)
      setError('Could not start sign-in. Please try again.')
      setLoading(false)
    }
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
              <>
                <button
                  onClick={handleTauriSignIn}
                  disabled={loading}
                  className="flex items-center justify-center gap-3 px-6 py-3 rounded-full font-semibold text-[14px] border-none cursor-pointer transition-opacity hover:opacity-90 w-full disabled:opacity-50"
                  style={{ background: '#fff', color: '#1a1a1a' }}
                >
                  {loading ? (
                    <span style={{ color: '#1a1a1a' }}>Waiting for sign-in…</span>
                  ) : (
                    <><GoogleIcon />Sign in with Google</>
                  )}
                </button>
                {loading && (
                  <button
                    onClick={() => {
                      unlistenOAuthRef.current?.()
                      unlistenOAuthRef.current = null
                      localStorage.removeItem('pnyx_oauth_verifier')
                      localStorage.removeItem('pnyx_oauth_redirect_uri')
                      setLoading(false)
                      setError(null)
                    }}
                    className="text-[13px] cursor-pointer border-none bg-transparent transition-opacity hover:opacity-80"
                    style={{ color: 'rgba(255,255,255,0.4)' }}
                  >
                    Cancel
                  </button>
                )}
              </>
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

          </div>

          <p className="text-[11.5px]" style={{ color: 'rgba(255,255,255,0.25)' }}>
            Your meeting data stays on your device
          </p>
        </div>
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
