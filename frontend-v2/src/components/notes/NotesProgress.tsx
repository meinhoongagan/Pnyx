import { useEffect, useState } from 'react'
import { getToken } from '@/lib/auth'

const BASE = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:5167'

interface SseEvent {
  stage: 'waiting' | 'saved' | 'analyzing' | 'done' | 'error' | 'timeout'
  message?: string
}

async function* sseStream(meetingId: string): AsyncGenerator<SseEvent> {
  const token = getToken()
  const res = await fetch(`${BASE}/meetings/${meetingId}/notes/events`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (!res.ok || !res.body) return
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.trim()
      if (line.startsWith('data: ')) {
        try { yield JSON.parse(line.slice(6)) as SseEvent } catch { /* skip */ }
      }
    }
  }
}

interface Props { meetingId: string; onDone: () => void }

export function NotesProgress({ meetingId, onDone }: Props) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        for await (const event of sseStream(meetingId)) {
          if (cancelled) return
          if (event.stage === 'done') { onDone(); return }
          if (event.stage === 'error') { setErrorMsg(event.message ?? 'Notes generation failed'); return }
          if (event.stage === 'timeout') { setErrorMsg('Still processing — refresh to check'); return }
        }
      } catch {
        if (!cancelled) setErrorMsg('Could not connect to server')
      }
    })()
    return () => { cancelled = true }
  }, [meetingId, onDone])

  if (errorMsg) return <p className="mt-8 text-[14px]" style={{ color: '#ff8a7a' }}>{errorMsg}</p>

  return (
    <div className="mt-10 flex items-center gap-3">
      <div className="flex gap-[5px]">
        {[0, 1, 2].map(i => (
          <div key={i} className="w-[7px] h-[7px] rounded-full animate-bounce"
            style={{ background: '#7d6bff', animationDelay: `${i * 0.18}s`, animationDuration: '0.85s' }} />
        ))}
      </div>
      <span className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Generating notes…</span>
    </div>
  )
}
