import { useReducer, useEffect } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { ExternalLink, Pause, Play, Square } from 'lucide-react'
import { useRecording } from '@/contexts/RecordingContext'
import { getActiveCalendarEvent, getUpcomingCalendarEvent } from '@/lib/desktopBridge'
import { isDesktop } from '@/lib/platform'

function formatElapsed(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  const f = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${f(h)}:${f(m)}:${f(s)}` : `${f(m)}:${f(s)}`
}

function IconBtn({ onClick, title, children, tint }: { onClick: () => void; title: string; children: React.ReactNode; tint?: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="flex items-center justify-center rounded-lg border-none cursor-pointer hover:bg-white/10 transition-colors"
      style={{ width: 28, height: 28, background: 'transparent', color: tint ?? 'rgba(255,255,255,0.55)' }}
    >
      {children}
    </button>
  )
}

export function RecordingBanner() {
  const { status, startedAt, stopRecording, pauseRecording, resumeRecording } = useRecording()
  const navigate = useNavigate()
  const location = useRouterState({ select: s => s.location.pathname })

  const [, tick] = useReducer(x => x + 1, 0)
  useEffect(() => {
    if (!startedAt) return
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [startedAt])

  const isActive = status === 'recording' || status === 'connecting' || status === 'paused'
  const isOnRecordingPage = location === '/recording'
  if (!isActive || isOnRecordingPage) return null

  const elapsed = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0
  const paused = status === 'paused'

  // Calendar time label — ticks every second via the existing interval
  let calLabel = ''
  if (isDesktop()) {
    const active = getActiveCalendarEvent()
    if (active?.end_time) {
      const hasMultiple = (active.attendee_emails?.length ?? 0) > 1
      const minsLeft = Math.ceil((new Date(active.end_time).getTime() - Date.now()) / 60_000)
      if (hasMultiple && minsLeft > 0) calLabel = `${minsLeft}m left`
    }
    if (!calLabel) {
      const upcoming = getUpcomingCalendarEvent()
      if (upcoming) {
        const minsUntil = Math.ceil((new Date(upcoming.start_time).getTime() - Date.now()) / 60_000)
        if (minsUntil > 0 && minsUntil < 120) calLabel = `in ${minsUntil}m`
      }
    }
  }

  async function handleStop() {
    const { meetingId: mid, hasSomethingToSave } = await stopRecording()
    if (mid && hasSomethingToSave) navigate({ to: '/meeting/$meetingId', params: { meetingId: mid } })
    else navigate({ to: '/' })
  }

  return (
    <div
      className="flex items-center gap-2.5"
      style={{
        position: 'fixed',
        top: 14,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 60,
        padding: '5px 8px 5px 12px',
        borderRadius: 999,
        background: 'rgba(16,14,24,0.96)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        border: `1px solid ${paused ? 'rgba(254,188,46,0.25)' : 'rgba(255,69,58,0.22)'}`,
        boxShadow: '0 4px 28px rgba(0,0,0,0.45)',
      }}
    >
      {/* Indicator dot */}
      {paused ? (
        <span style={{ width: 8, height: 8, borderRadius: 4, background: '#febc2e', flexShrink: 0 }} />
      ) : (
        <span className="animate-rec-pulse" style={{ width: 8, height: 8, borderRadius: 4, background: '#ff453a', flexShrink: 0 }} />
      )}

      {/* Timer */}
      <span className="font-mono text-[13px]" style={{ color: 'rgba(255,255,255,0.82)', minWidth: 44 }}>
        {formatElapsed(elapsed)}
      </span>

      {/* Calendar time label */}
      {calLabel && (
        <span className="text-[11px] font-medium px-[7px] py-[2px] rounded-full"
          style={{ background: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.45)', flexShrink: 0 }}>
          {calLabel}
        </span>
      )}

      {/* Divider */}
      <span style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />

      {/* Action icons */}
      <div className="flex items-center gap-0.5">
        <IconBtn onClick={() => navigate({ to: '/recording' })} title="Open recording">
          <ExternalLink size={13} />
        </IconBtn>

        {paused ? (
          <IconBtn onClick={() => void resumeRecording()} title="Resume" tint="#30d158">
            <Play size={13} />
          </IconBtn>
        ) : (
          <IconBtn onClick={() => void pauseRecording()} title="Pause">
            <Pause size={13} />
          </IconBtn>
        )}

        <IconBtn onClick={() => void handleStop()} title="Stop recording" tint="#ff453a">
          <Square size={13} fill="#ff453a" />
        </IconBtn>
      </div>
    </div>
  )
}
