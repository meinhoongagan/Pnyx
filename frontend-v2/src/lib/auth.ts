const TOKEN_KEY = 'google_id_token'
const USER_KEY = 'pnyx_user'

export interface AuthUser {
  email: string
  name?: string
  picture?: string
}

export function saveAuth(idToken: string, user: AuthUser) {
  localStorage.setItem(TOKEN_KEY, idToken)
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function clearAuth() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function getStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function isAuthenticated(): boolean {
  return !!localStorage.getItem(TOKEN_KEY)
}
