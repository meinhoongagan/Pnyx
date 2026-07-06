import { createRootRoute, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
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
  const [notifDenied, setNotifDenied] = useState(false)
  const notifChecked = useRef(false)
  const { startRecording, status } = useRecording()

  // Update state
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateProgress, setUpdateProgress] = useState(0) // 0–100
  const updateRef = useRef<{ downloadAndInstall: (cb: (e: { event: string; data: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void> } | null>(null)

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

  // Listen for tray "Connect your calendar →" click
  useEffect(() => {
    if (!isDesktop()) return
    let unlisten: (() => void) | undefined
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<string>('tray://open-settings', (event) => {
        const tab = event.payload === 'calendar' ? 'Calendar' : undefined
        openSettings(tab)
      }).then(fn => { unlisten = fn })
    })
    return () => { unlisten?.() }
  }, [openSettings])

  // Check for updates via JS plugin so we keep the Update object for in-app install
  useEffect(() => {
    if (!isDesktop() || !authed) return
    import('@tauri-apps/plugin-updater').then(async ({ check }) => {
      const update = await check()
      if (update) {
        updateRef.current = update as typeof updateRef.current
        setUpdateVersion(update.version)
      }
    }).catch(() => {})
  }, [authed])

  // Notification permission — run at most ONCE per installation.
  // 'pnyx:notif_asked' is written in every exit path so subsequent launches
  // skip this block entirely, regardless of what the Rust commands return.
  // This prevents the modal from re-appearing when the ObjC channel closes
  // early and the Rust commands fall back to "not_determined" / false.
  useEffect(() => {
    if (!isDesktop() || !authed || notifChecked.current) return
    notifChecked.current = true
    // Already ran on a previous launch — never ask again.
    if (
      localStorage.getItem('pnyx:notif_asked') === '1' ||
      localStorage.getItem('pnyx:notif_granted') === '1'
    ) return
    const done = () => localStorage.setItem('pnyx:notif_asked', '1')
    setTimeout(() => {
      import('@tauri-apps/api/core').then(async ({ invoke }) => {
        try {
          const permStatus = await invoke<string>('check_notification_permission_native')
          if (permStatus === 'authorized') { done(); return }
          if (permStatus === 'denied')     { done(); setNotifDenied(true); return }
          // 'not_determined' — try to show macOS system dialog
          const granted = await invoke<boolean>('request_notification_permission_native')
          done()
          if (!granted) setNotifDenied(true)
        } catch { done() }
      }).catch(done)
    }, 2000)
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

  const [updateError, setUpdateError] = useState<string | null>(null)

  const handleInstallUpdate = async () => {
    if (!updateRef.current) return
    setUpdating(true)
    setUpdateProgress(0)
    setUpdateError(null)
    let downloaded = 0
    let total = 0
    try {
      await updateRef.current.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength ?? 0
          if (total > 0) setUpdateProgress(Math.round((downloaded / total) * 100))
        } else if (event.event === 'Finished') {
          setUpdateProgress(100)
        }
      })
      // Relaunch after install — invoke may throw since the process is replaced;
      // that's expected on success, so don't show that as an error.
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('relaunch_app')
      } catch {
        // Process replaced — normal for a successful restart
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[updater] install failed:', msg)
      setUpdating(false)
      setUpdateProgress(0)
      setUpdateError(msg)
    }
  }

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: '#0f0f0f' }}>
      {detectedMeeting && (
        <MeetingDetectedBanner
          onStartRecording={() => {
            setDetectedMeeting(null)
            void startRecording(detectedMeeting.window_title || detectedMeeting.source || undefined)
            navigate({ to: '/recording' })
          }}
        />
      )}

      {/* Notification permission modal */}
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

      {/* In-app update modal */}
      {updateVersion && (
        <div
          className="fixed inset-0 z-[9998] flex items-center justify-center"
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
              <h2 className="text-[16px] font-semibold m-0">Update Available</h2>
              <p className="text-[13px] m-0 leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>
                Pnyx {updateVersion} is ready to install. The app will restart automatically after updating.
              </p>
            </div>

            {updating && (
              <div className="flex flex-col gap-2">
                <div
                  className="rounded-full overflow-hidden"
                  style={{ height: 4, background: 'rgba(255,255,255,0.1)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${updateProgress}%`, background: '#a78bfa' }}
                  />
                </div>
                <span className="text-[12px]" style={{ color: 'rgba(255,255,255,0.35)' }}>
                  {updateProgress < 100 ? `Downloading… ${updateProgress}%` : 'Installing…'}
                </span>
              </div>
            )}

            {updateError && (
              <div className="flex flex-col gap-2">
                <p className="text-[12px] m-0" style={{ color: '#ff453a' }}>
                  Auto-update failed. Download and install manually instead.
                </p>
                <a
                  href={`https://github.com/gagan-a11y/Pnyx-release/releases/latest`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[12px] underline"
                  style={{ color: '#a78bfa' }}
                  onClick={async () => {
                    try {
                      const { open } = await import('@tauri-apps/plugin-shell')
                      await open(`https://github.com/gagan-a11y/Pnyx-release/releases/latest`)
                    } catch { /* ignore */ }
                  }}
                >
                  Open download page →
                </a>
              </div>
            )}

            <div className="flex gap-3 justify-end">
              {!updating && (
                <button
                  onClick={() => { setUpdateVersion(null); setUpdateError(null) }}
                  className="px-4 py-[9px] rounded-xl text-[13px] font-medium cursor-pointer border-none transition-all hover:brightness-110"
                  style={{ background: 'rgba(255,255,255,0.09)', color: 'rgba(255,255,255,0.75)' }}
                >
                  Later
                </button>
              )}
              {!updateError && (
                <button
                  onClick={handleInstallUpdate}
                  disabled={updating}
                  className="px-4 py-[9px] rounded-xl text-[13px] font-semibold border-none transition-all"
                  style={{
                    background: updating ? 'rgba(167,139,250,0.1)' : 'rgba(167,139,250,0.18)',
                    color: updating ? 'rgba(167,139,250,0.4)' : '#a78bfa',
                    cursor: updating ? 'default' : 'pointer',
                  }}
                >
                  {updating ? 'Updating…' : 'Update Now'}
                </button>
              )}
            </div>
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
