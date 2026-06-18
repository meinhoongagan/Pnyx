import { useEffect, useState } from 'react'
import type { DetectedMeeting } from '@/lib/desktopBridge'
import { isDesktop } from '@/lib/platform'

interface Props {
  onStartRecording: () => void
}

export function MeetingDetectedBanner({ onStartRecording }: Props) {
  const [meeting, setMeeting] = useState<DetectedMeeting | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!isDesktop()) return
    let unlisten: (() => void) | null = null

    import('@tauri-apps/api/event').then(({ listen }) => {
      listen<DetectedMeeting>('meeting://detected', event => {
        setDismissed(false)
        setMeeting(event.payload)
      }).then(fn => { unlisten = fn })
    }).catch(() => {})

    // Also check on mount for already-running meeting apps
    import('@tauri-apps/api/core').then(({ invoke }) => {
      invoke<DetectedMeeting[]>('check_active_meetings').then(active => {
        if (active.length > 0) {
          setMeeting(active[0])
        }
      }).catch(() => {})
    }).catch(() => {})

    return () => { unlisten?.() }
  }, [])

  if (!meeting || dismissed) return null

  return (
    <div
      className="flex items-center justify-between px-4 py-2.5 text-[13px]"
      style={{
        background: 'rgba(99,82,237,0.12)',
        borderBottom: '1px solid rgba(99,82,237,0.2)',
      }}
    >
      <div className="flex items-center gap-2.5">
        <MeetingIcon source={meeting.source} />
        <span style={{ color: 'rgba(255,255,255,0.85)' }}>
          Looks like you're in a <strong>{meeting.source}</strong> meeting
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={() => {
            setDismissed(true)
            onStartRecording()
          }}
          className="px-3 py-1 rounded-full text-[12px] font-medium border-none cursor-pointer"
          style={{ background: 'rgba(99,82,237,0.8)', color: '#fff' }}
        >
          Start recording
        </button>
        <button
          onClick={() => setDismissed(true)}
          className="px-2 py-1 rounded text-[12px] cursor-pointer border-none"
          style={{ background: 'transparent', color: 'rgba(255,255,255,0.4)' }}
        >
          Dismiss
        </button>
      </div>
    </div>
  )
}

function MeetingIcon({ source }: { source: string }) {
  const s = source.toLowerCase()
  if (s.includes('zoom')) return <span>🎥</span>
  if (s.includes('teams')) return <span>🟦</span>
  if (s.includes('meet')) return <span>📹</span>
  if (s.includes('webex')) return <span>🌐</span>
  return <span>📞</span>
}
