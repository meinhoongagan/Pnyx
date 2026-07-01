import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { jwtDecode } from 'jwt-decode'
import { saveAuth, type AuthUser } from '@/lib/auth'
import { useEffect, useState } from 'react'

export const Route = createFileRoute('/api/auth/callback/google')({
  component: GoogleCallbackPage,
})

interface GoogleJWT {
  email: string
  name?: string
  picture?: string
  sub?: string
}

function GoogleCallbackPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Google OAuth 2.0 Redirect Flow passes response parameters in the URL hash fragment
    const hash = window.location.hash
    if (!hash) {
      setError('No authentication token received.')
      return
    }

    const params = new URLSearchParams(hash.replace('#', ''))
    const idToken = params.get('id_token')
    if (!idToken) {
      setError('Authentication token is missing.')
      return
    }

    try {
      const decoded = jwtDecode<GoogleJWT>(idToken)
      const user: AuthUser = {
        email: decoded.email,
        name: decoded.name,
        picture: decoded.picture,
      }
      saveAuth(idToken, user)

      // Clear the hash from URL then navigate home
      window.history.replaceState(null, '', window.location.pathname)
      navigate({ to: '/' })
    } catch (err) {
      console.error('Callback error:', err)
      setError('Failed to process Google sign-in. Please try again.')
    }
  }, [navigate])

  return (
    <div
      className="flex h-full items-center justify-center"
      style={{
        background: 'radial-gradient(120% 90% at 50% 8%, rgba(99,82,237,0.07), rgba(15,15,15,0) 55%), #0f0f0f',
        color: '#fff',
      }}
    >
      <div className="flex flex-col items-center gap-4 text-center max-w-[340px] px-6">
        {error ? (
          <>
            <h1 className="text-[20px] font-semibold text-red-400">Sign-in Error</h1>
            <p className="text-[13.5px]" style={{ color: 'rgba(255,255,255,0.45)' }}>
              {error}
            </p>
            <button
              onClick={() => navigate({ to: '/login' })}
              className="mt-2 px-5 py-2 rounded-full font-semibold text-[13px] cursor-pointer border-none"
              style={{ background: '#7d6bff', color: '#fff' }}
            >
              Back to Sign-in
            </button>
          </>
        ) : (
          <>
            <div className="animate-spin rounded-full h-8 w-8 border-2 border-t-transparent border-[#7d6bff]" />
            <h1 className="text-[18px] font-medium mt-2">Completing Sign-in...</h1>
            <p className="text-[12.5px]" style={{ color: 'rgba(255,255,255,0.35)' }}>
              Verifying credentials and setting up your workspace.
            </p>
          </>
        )}
      </div>
    </div>
  )
}
