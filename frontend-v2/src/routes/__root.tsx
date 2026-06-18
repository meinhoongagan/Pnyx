import { createRootRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Sidebar } from '@/components/sidebar/Sidebar'
import { isAuthenticated } from '@/lib/auth'
import { SettingsProvider, useSettings } from '@/contexts/SettingsContext'
import { SettingsModal } from '@/components/settings/SettingsModal'
import { initDesktopBridge, cleanupDesktopBridge, type DetectedMeeting } from '@/lib/desktopBridge'
import { MeetingDetectedBanner } from '@/components/layout/MeetingDetectedBanner'

export const Route = createRootRoute({
  component: AppShell,
})

function AppShell() {
  const location = useRouterState({ select: s => s.location.pathname })
  const isLoginPage = location === '/login'

  if (isLoginPage) {
    return <Outlet />
  }

  return (
    <SettingsProvider>
      <AppShellInner />
    </SettingsProvider>
  )
}

function AppShellInner() {
  const { openSettings } = useSettings()
  const navigate = useNavigate()
  const authed = isAuthenticated()
  const [detectedMeeting, setDetectedMeeting] = useState<DetectedMeeting | null>(null)

  useEffect(() => {
    if (!authed) {
      navigate({ to: '/login' })
    }
  }, [authed, navigate])

  useEffect(() => {
    if (authed) {
      initDesktopBridge(
        () => openSettings('Calendar'),
        (meeting) => setDetectedMeeting(meeting),
      )
      return () => {
        cleanupDesktopBridge()
      }
    }
  }, [authed, openSettings])

  if (!authed) return null

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: '#0f0f0f' }}>
      {detectedMeeting && (
        <MeetingDetectedBanner
          onStartRecording={() => {
            setDetectedMeeting(null)
            navigate({ to: '/recording' })
          }}
        />
      )}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar />
        <main className="flex-1 min-w-0 overflow-hidden">
          <Outlet />
        </main>
      </div>
      <SettingsModal />
    </div>
  )
}
