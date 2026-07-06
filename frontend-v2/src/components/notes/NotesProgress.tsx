import { useEffect, useRef, useState } from 'react'
import { getToken } from '@/lib/auth'

const BASE = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:5167'
const MAX_RETRIES = 4
const RETRY_DELAY_MS = 3000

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

interface Props { meetingId: string; onDone: () => void; onError?: () => void; onCancel?: () => void }

export function NotesProgress({ meetingId, onDone, onError, onCancel }: Props) {
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const retriesRef = useRef(0)

  useEffect(() => {
    let cancelled = false

    async function run() {
      while (!cancelled) {
        try {
          for await (const event of sseStream(meetingId)) {
            if (cancelled) return
            if (event.stage === 'done') { onDone(); return }
            if (event.stage === 'error') {
              setErrorMsg(event.message ?? 'Notes generation failed')
              onError?.()
              return
            }
            if (event.stage === 'timeout') {
              setErrorMsg('Still processing — refresh to check')
              onError?.()
              return
            }
          }
          // Stream ended without 'done' — trigger a status re-check then retry
          onError?.()
          if (retriesRef.current >= MAX_RETRIES) {
            setErrorMsg('Connection lost — please refresh')
            return
          }
        } catch {
          if (cancelled) return
          // Network error — trigger status re-check; notes may already be done
          onError?.()
          if (retriesRef.current >= MAX_RETRIES) {
            setErrorMsg('Could not reach server — please refresh')
            return
          }
        }
        retriesRef.current += 1
        // Wait before reconnecting; parent's onError may have already shown notes
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS))
      }
    }

    void run()
    return () => { cancelled = true }
  }, [meetingId, onDone, onError])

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
      {onCancel && (
        <button
          onClick={onCancel}
          title="Cancel generation"
          className="flex items-center gap-[5px] text-[12px] px-[10px] py-[4px] rounded-lg border-none cursor-pointer hover:bg-white/5 transition-colors"
          style={{ background: 'transparent', color: 'rgba(255,255,255,0.25)' }}
        >
          Cancel
        </button>
      )}
    </div>
  )
}
