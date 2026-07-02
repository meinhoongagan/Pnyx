import { createContext, useContext, useRef, useState, useCallback, useEffect } from 'react'
import { AudioStreamClient, type StreamingCallbacks } from '@/lib/AudioStreamClient'
import { setTrayState } from '@/lib/desktopBridge'
import { isDesktop } from '@/lib/platform'
import { api } from '@/lib/api'
import { getToken } from '@/lib/auth'

async function showOverlay() {
  if (!isDesktop()) return
  try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('show_overlay') } catch { /* ignore */ }
}
async function hideOverlay() {
  if (!isDesktop()) return
  try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('hide_overlay') } catch { /* ignore */ }
}
async function emitOverlayState(payload: object) {
  if (!isDesktop()) return
  try { const { emit } = await import('@tauri-apps/api/event'); await emit('overlay://state', payload) } catch { /* ignore */ }
}

export interface TranscriptLine {
  text: string
  partial: boolean
  timestamp: number
  speaker?: string
  audio_start_time?: number
  audio_end_time?: number
  duration?: number
}

export interface InsightCard {
  id: string
  kind: 'Decision' | 'Risk' | 'Action Item' | 'Open Question'
  title: string
  detail?: string
}

interface RecordingContextValue {
  meetingId: string | null
  meetingTitle: string
  status: 'idle' | 'connecting' | 'recording' | 'paused' | 'error'
  reconnecting: boolean
  startedAt: number | null
  transcript: TranscriptLine[]
  insights: InsightCard[]
  error: string | null
  startRecording: (title?: string) => Promise<void>
  stopRecording: (userNotes?: string) => Promise<{ meetingId: string | null; hasSomethingToSave: boolean }>
  pauseRecording: () => Promise<void>
  resumeRecording: () => Promise<void>
  updateTitle: (title: string) => void
  clearError: () => void
}

const RecordingContext = createContext<RecordingContextValue | null>(null)

export function useRecording(): RecordingContextValue {
  const ctx = useContext(RecordingContext)
  if (!ctx) throw new Error('useRecording must be used inside RecordingProvider')
  return ctx
}

function makeDefaultTitle(): string {
  const now = new Date()
  const date = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `Meeting · ${date}, ${time}`
}

function mapEventType(t: string): InsightCard['kind'] {
  if (/decision/i.test(t)) return 'Decision'
  if (/risk|blocker/i.test(t)) return 'Risk'
  if (/follow_up|action|task/i.test(t)) return 'Action Item'
  if (/recommendation/i.test(t)) return 'Action Item'
  return 'Open Question'
}

function snapshotToInsights(state: Record<string, unknown>): InsightCard[] | null {
  const suggested = (state.suggested_items as unknown[]) || []
  const pinned = (state.pinned_items as unknown[]) || []
  if (suggested.length === 0 && pinned.length === 0) return null
  const toCard = (s: unknown): InsightCard => {
    const item = s as Record<string, string>
    return { id: item.id, kind: mapEventType(item.event_type), title: item.title, detail: item.content }
  }
  // Pinned items (action items) first, then ranked suggestions
  return [...pinned.map(toCard), ...suggested.map(toCard)]
}

function mapPriority(p: string): InsightCard['kind'] {
  if (p === 'high') return 'Risk'
  if (p === 'medium') return 'Action Item'
  return 'Open Question'
}

export function RecordingProvider({ children }: { children: React.ReactNode }) {
  const [meetingId, setMeetingId] = useState<string | null>(null)
  const [meetingTitle, setMeetingTitle] = useState<string>('Live Meeting')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'recording' | 'paused' | 'error'>('idle')
  const [reconnecting, setReconnecting] = useState(false)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [transcript, setTranscript] = useState<TranscriptLine[]>([])
  const [insights, setInsights] = useState<InsightCard[]>([])
  const [error, setError] = useState<string | null>(null)

  const clientRef = useRef<AudioStreamClient | null>(null)
  const meetingIdRef = useRef<string | null>(null)
  const meetingTitleRef = useRef<string>('Live Meeting')
  const transcriptRef = useRef<TranscriptLine[]>([])
  const startedAtRef = useRef<number | null>(null)
  const statusRef = useRef<'idle' | 'connecting' | 'recording' | 'paused' | 'error'>('idle')

  // Keep ref in sync for stable reads in callbacks/stopRecording
  const updateTranscript = useCallback((updater: (prev: TranscriptLine[]) => TranscriptLine[]) => {
    setTranscript(prev => {
      const next = updater(prev)
      transcriptRef.current = next
      return next
    })
  }, [])

  const buildCallbacks = useCallback((): StreamingCallbacks => ({
    onConnected: (sid) => {
      meetingIdRef.current = sid
      setMeetingId(sid)
      statusRef.current = 'recording'
      setStatus('recording')
      setReconnecting(false)
      const now = Date.now()
      startedAtRef.current = now
      setStartedAt(now)
      void setTrayState('recording')
      void showOverlay()
      void emitOverlayState({ status: 'recording', startedAt: now, title: meetingTitleRef.current })
    },
    onPartial: (text) => {
      updateTranscript(prev => [
        ...prev.filter(l => !l.partial),
        { text, partial: true, timestamp: Date.now() },
      ])
    },
    onFinal: (text, _c, _r, timing, metadata) => {
      updateTranscript(prev => [
        ...prev.filter(l => !l.partial),
        {
          text, partial: false, timestamp: Date.now(),
          speaker: metadata?.speaker,
          audio_start_time: timing?.start,
          audio_end_time: timing?.end,
          duration: timing?.duration,
        },
      ])
    },
    onHostSuggestion: (s) => {
      // Optimistic render — state delta will replace with ranked snapshot shortly after
      setInsights(prev =>
        prev.find(c => c.id === s.id) ? prev
          : [...prev, { id: s.id, kind: mapEventType(s.event_type), title: s.title, detail: s.content }]
      )
    },
    onHostStateDelta: (state) => {
      // Authoritative ranked snapshot from backend pipeline — replaces optimistic list
      const cards = snapshotToInsights(state as Record<string, unknown>)
      if (cards !== null) setInsights(cards)
    },
    onHostIntervention: (iv) => {
      setInsights(prev =>
        prev.find(c => c.id === iv.id) ? prev
          : [...prev, { id: iv.id, kind: mapPriority(iv.priority), title: iv.headline, detail: iv.body }]
      )
    },
    onReconnecting: () => {
      setReconnecting(true)
    },
    onError: (err) => {
      setReconnecting(false)
      setStatus('error')
      setError(err.message)
      void setTrayState('idle')
    },
    onDisconnected: () => {},
  }), [updateTranscript])

  const updateTitle = useCallback((title: string) => {
    const clean = title.trim() || 'Live Meeting'
    meetingTitleRef.current = clean
    setMeetingTitle(clean)
  }, [])

  const startRecording = useCallback(async (title?: string) => {
    if (clientRef.current) return
    const token = getToken() ?? undefined
    if (!token) {
      setError('Not authenticated. Please sign in again.')
      setStatus('error')
      return
    }
    const resolvedTitle = title || makeDefaultTitle()
    meetingTitleRef.current = resolvedTitle
    setMeetingTitle(resolvedTitle)
    setStatus('connecting')
    setError(null)
    const client = new AudioStreamClient()
    clientRef.current = client
    try {
      await client.start(buildCallbacks(), undefined, undefined, token)
    } catch (e: unknown) {
      clientRef.current = null
      const isMicDenied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError')
      setError(isMicDenied ? 'mic_denied' : 'Failed to start: ' + (e instanceof Error ? e.message : String(e)))
      setStatus('error')
    }
  }, [buildCallbacks])

  const pauseRecording = useCallback(async () => {
    if (clientRef.current && status === 'recording') {
      await clientRef.current.pause()
      setStatus('paused')
      void emitOverlayState({ status: 'paused' })
    }
  }, [status])

  const resumeRecording = useCallback(async () => {
    if (clientRef.current && status === 'paused') {
      await clientRef.current.resume()
      setStatus('recording')
      void emitOverlayState({ status: 'recording' })
    }
  }, [status])

  const stopRecording = useCallback(async (userNotes?: string): Promise<{ meetingId: string | null; hasSomethingToSave: boolean }> => {
    const mid = meetingIdRef.current
    const client = clientRef.current
    if (!client) return { meetingId: mid, hasSomethingToSave: false }

    // Snapshot before clearing so background task has the data
    const snap = transcriptRef.current.filter(l => !l.partial && l.text.trim())
    const hasSomethingToSave = snap.length > 0 || !!userNotes?.trim()
    // Capture title now — ref is reset to 'Live Meeting' below before the background task runs
    const savedTitle = meetingTitleRef.current || 'Live Meeting'

    // Immediate UI reset — mic will be released inside client.stop()
    setStatus('idle')
    setReconnecting(false)
    setStartedAt(null)
    void setTrayState('idle')
    void emitOverlayState({ status: 'idle' })
    void hideOverlay()
    clientRef.current = null

    // Stop handshake + save run in background so UI is unblocked
    ;(async () => {
      try {
        await client.stop()
        if (mid && hasSomethingToSave) {
          // Save transcript segments (may be empty) and any user notes
          await api.post('/save-transcript', {
            meeting_id: mid,
            session_id: mid,
            meeting_title: savedTitle,
            transcripts: snap.map((line, i) => ({
              id: `${mid}-${i}-${line.timestamp}`,
              text: line.text,
              timestamp: new Date(line.timestamp).toISOString(),
              audio_start_time: line.audio_start_time,
              audio_end_time: line.audio_end_time,
              duration: line.duration,
            })),
            ...(userNotes?.trim() ? { user_notes: userNotes.trim() } : {}),
          })
        } else if (mid) {
          // No transcript and no notes — delete the empty meeting immediately
          await api.post('/delete-meeting', { meeting_id: mid }).catch(() => {})
        }
      } catch (e) {
        console.warn('[RecordingContext] Background stop/save failed:', e)
      }
    })()

    // Clear for next session after handing mid back to caller
    setMeetingId(null)
    meetingIdRef.current = null
    meetingTitleRef.current = ''
    setMeetingTitle('')
    setTranscript([])
    transcriptRef.current = []
    setInsights([])
    setError(null)

    return { meetingId: mid, hasSomethingToSave }
  }, [])

  // Re-send state when overlay window signals it's ready (handles race on first show)
  // Also handle button actions from the overlay widget
  useEffect(() => {
    if (!isDesktop()) return
    let unlistenReady: (() => void) | null = null
    let unlistenAction: (() => void) | null = null
    import('@tauri-apps/api/event').then(({ listen }) => {
      listen('overlay://ready', () => {
        // Overlay just mounted — re-send current state so it's never blank
        if (clientRef.current) {
          const startedAt = startedAtRef.current
          void emitOverlayState({ status: statusRef.current, startedAt, title: meetingTitleRef.current })
        }
      }).then(u => { unlistenReady = u })

      listen<{ type: string }>('overlay://action', async (e) => {
        const type = e.payload.type
        if (type === 'pause' && clientRef.current) {
          await clientRef.current.pause()
          setStatus('paused')
          void emitOverlayState({ status: 'paused' })
        } else if (type === 'resume' && clientRef.current) {
          await clientRef.current.resume()
          setStatus('recording')
          void emitOverlayState({ status: 'recording' })
        } else if (type === 'stop') {
          void stopRecording()
        }
      }).then(u => { unlistenAction = u })
    })
    return () => { unlistenReady?.(); unlistenAction?.() }
  }, [stopRecording])

  // Release mic if provider unmounts (e.g. HMR in dev, app close)
  useEffect(() => {
    return () => {
      if (clientRef.current) {
        void clientRef.current.stop()
        clientRef.current = null
      }
    }
  }, [])

  return (
    <RecordingContext.Provider value={{
      meetingId, meetingTitle, status, reconnecting, startedAt, transcript, insights, error,
      startRecording, stopRecording, pauseRecording, resumeRecording, updateTitle,
      clearError: () => setError(null),
    }}>
      {children}
    </RecordingContext.Provider>
  )
}
