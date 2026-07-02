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
import { isDesktop } from '@/lib/platform'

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
  const [showQuitConfirm, setShowQuitConfirm] = useState(false)
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [notifDenied, setNotifDenied] = useState(false)
  const { startRecording, status } = useRecording()

  // Listen for tray "Quit" — show confirmation before actually exiting
  useEffect(() => {
    if (!isDesktop()) return
    let unlisten: (() => void) | undefined
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen('tray://quit-requested', () => setShowQuitConfirm(true))
        .then(fn => { unlisten = fn })
    })
    return () => { unlisten?.() }
  }, [])

  // Listen for update-available from the Rust updater check
  useEffect(() => {
    if (!isDesktop()) return
    let unlisten: (() => void) | undefined
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('update-available', (e) => setUpdateVersion(e.payload))
        .then(fn => { unlisten = fn })
    })
    return () => { unlisten?.() }
  }, [])

  // Request notification permission via native Rust command which calls
  // UNUserNotificationCenter directly. The plugin JS API reads WKWebView's
  // web-notification state (always "granted") and never touches macOS TCC.
  useEffect(() => {
    if (!isDesktop() || !authed) return
    import('@tauri-apps/api/core').then(async ({ invoke }) => {
      const granted = await invoke<boolean>('request_notification_permission_native')
      if (!granted) setNotifDenied(true)
    }).catch(() => {})
  }, [authed])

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
      {notifDenied && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)' }}
        >
          <div
            className="rounded-2xl p-6 flex flex-col gap-4"
            style={{
              background: '#1c1c1e',
              border: '1px solid rgba(255,255,255,0.1)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
              maxWidth: 340,
              width: '100%',
              margin: '0 16px',
            }}
          >
            <div className="flex flex-col gap-[6px]">
              <h2 className="text-[16px] font-semibold m-0">Enable Notifications</h2>
              <p className="text-[13px] m-0 leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>
                Pnyx needs notification permission to alert you before upcoming meetings. Open System Settings to enable it.
              </p>
            </div>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setNotifDenied(false)}
                className="px-4 py-[9px] rounded-xl text-[13px] font-medium cursor-pointer border-none transition-all hover:brightness-110"
                style={{ background: 'rgba(255,255,255,0.09)', color: 'rgba(255,255,255,0.75)' }}
              >
                Later
              </button>
              <button
                onClick={async () => {
                  const { invoke } = await import('@tauri-apps/api/core')
                  await invoke('open_notification_settings')
                  setNotifDenied(false)
                }}
                className="px-4 py-[9px] rounded-xl text-[13px] font-semibold cursor-pointer border-none transition-all hover:brightness-110"
                style={{ background: 'rgba(251,146,60,0.18)', color: '#fb923c' }}
              >
                Open Settings
              </button>
            </div>
          </div>
        </div>
      )}
      {updateVersion && (
        <div
          className="flex items-center justify-between px-4 py-2 text-[13px]"
          style={{ background: '#2a1f6e', borderBottom: '1px solid rgba(99,82,237,0.3)', color: '#e8e4ff' }}
        >
          <span>Pnyx {updateVersion} is available</span>
          <div className="flex items-center gap-3">
            <a
              href="https://github.com/gagan-a11y/Pnyx-release/releases/latest"
              target="_blank"
              rel="noreferrer"
              onClick={async () => {
                const { open } = await import('@tauri-apps/plugin-shell')
                open('https://github.com/gagan-a11y/Pnyx-release/releases/latest')
              }}
              className="font-semibold cursor-pointer"
              style={{ color: '#a78bfa', textDecoration: 'none' }}
            >
              Download
            </a>
            <button
              onClick={() => setUpdateVersion(null)}
              className="border-none bg-transparent cursor-pointer text-[16px] leading-none"
              style={{ color: 'rgba(255,255,255,0.35)', padding: 0 }}
            >
              ×
            </button>
          </div>
        </div>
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

      {/* Quit confirmation — shown when user clicks Quit from tray menu */}
      {showQuitConfirm && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center"
          style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(6px)' }}
          onClick={() => setShowQuitConfirm(false)}
        >
          <div
            className="rounded-2xl p-6 flex flex-col gap-4"
            style={{
              background: '#1c1c1e',
              border: '1px solid rgba(255,255,255,0.1)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
              maxWidth: 340,
              width: '100%',
              margin: '0 16px',
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex flex-col gap-[6px]">
              <h2 className="text-[16px] font-semibold m-0">Quit Pnyx?</h2>
              <p className="text-[13px] m-0 leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>
                This will stop meeting notifications and reminders. Pnyx will no longer alert you before upcoming meetings.
              </p>
            </div>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowQuitConfirm(false)}
                className="px-4 py-[9px] rounded-xl text-[13px] font-medium cursor-pointer border-none transition-all hover:brightness-110"
                style={{ background: 'rgba(255,255,255,0.09)', color: 'rgba(255,255,255,0.75)' }}
              >
                Keep Running
              </button>
              <button
                onClick={async () => {
                  try {
                    const { invoke } = await import('@tauri-apps/api/core')
                    await invoke('really_quit')
                  } catch { /* ignore */ }
                }}
                className="px-4 py-[9px] rounded-xl text-[13px] font-semibold cursor-pointer border-none transition-all hover:brightness-110"
                style={{ background: 'rgba(255,69,58,0.18)', color: '#ff453a' }}
              >
                Quit Pnyx
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
