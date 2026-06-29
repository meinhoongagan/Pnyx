import { createRootRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { Sidebar } from '@/components/sidebar/Sidebar'
import { isAuthenticated } from '@/lib/auth'
import { SettingsProvider, useSettings } from '@/contexts/SettingsContext'
import { SettingsModal } from '@/components/settings/SettingsModal'
import { initDesktopBridge, cleanupDesktopBridge, type DetectedMeeting } from '@/lib/desktopBridge'
import { MeetingDetectedBanner } from '@/components/layout/MeetingDetectedBanner'
import { RecordingProvider, useRecording } from '@/contexts/RecordingContext'
import { RecordingBanner } from '@/components/layout/RecordingBanner'
import { FloatingAskAI } from '@/components/layout/FloatingAskAI'

export const Route = createRootRoute({
  component: AppShell,
})

function AppShell() {
  const location = useRouterState({ select: s => s.location.pathname })

  // Overlay window: bare component, no layout, no providers
  if (location === '/overlay' || location === '/login') {
    return <Outlet />
  }

  return (
    <SettingsProvider>
      <RecordingProvider>
        <AppShellInner />
      </RecordingProvider>
    </SettingsProvider>
  )
}

function AppShellInner() {
  const { openSettings } = useSettings()
  const navigate = useNavigate()
  const authed = isAuthenticated()
  const [detectedMeeting, setDetectedMeeting] = useState<DetectedMeeting | null>(null)
  const { startRecording, status } = useRecording()

  useEffect(() => {
    if (!authed) {
      navigate({ to: '/login' })
    }
  }, [authed, navigate])

  useEffect(() => {
    if (authed) {
      initDesktopBridge(
        // Tray meeting block click → start recording with calendar title
        (title) => {
          void startRecording(title || undefined)
          navigate({ to: '/recording' })
        },
        (meeting) => setDetectedMeeting(meeting),
        // Notification "Take Notes" click → start recording with calendar title
        (title) => {
          void startRecording(title || undefined)
          navigate({ to: '/recording' })
        },
        // "Open Pnyx" tray item → go home unless actively recording
        () => {
          if (status !== 'recording' && status !== 'paused') {
            navigate({ to: '/' })
          }
        },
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
      <RecordingBanner />
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar />
        <main className="flex-1 min-w-0 overflow-hidden">
          <Outlet />
        </main>
      </div>
      <SettingsModal />
      <FloatingAskAI />
    </div>
  )
}
