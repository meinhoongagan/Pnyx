import { useState, useRef, useEffect, useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, ChevronUp, Send, Square, Mic, AlertCircle } from 'lucide-react'
import { cn } from '@/lib/cn'
import { api, streamText, WS_URL } from '@/lib/api'
import { AudioStreamClient, type StreamingCallbacks } from '@/lib/AudioStreamClient'
import { setTrayState } from '@/lib/desktopBridge'

interface TranscriptLine {
  text: string
  partial: boolean
  timestamp: number
  speaker?: string
  audio_start_time?: number
  audio_end_time?: number
  duration?: number
}

interface InsightCard {
  id: string
  kind: 'Decision' | 'Risk' | 'Action Item' | 'Open Question'
  title: string
  detail?: string
  severity?: 'low' | 'medium' | 'high' | 'critical'
}

const KIND_COLORS: Record<InsightCard['kind'], string> = {
  'Decision': '#7d6bff', 'Risk': '#ff9f0a', 'Action Item': '#3b9eff', 'Open Question': '#8e8e96',
}

function useTimer() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setSeconds(s => s + 1), 1000)
    return () => clearInterval(id)
  }, [])
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60
  const f = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${f(h)}:${f(m)}:${f(s)}` : `${f(m)}:${f(s)}`
}

function mapEventType(t: string): InsightCard['kind'] {
  if (/decision/i.test(t)) return 'Decision'
  if (/risk|blocker/i.test(t)) return 'Risk'
  if (/action|task/i.test(t)) return 'Action Item'
  return 'Open Question'
}

function mapPriority(p: string): InsightCard['kind'] {
  if (p === 'high') return 'Risk'
  if (p === 'medium') return 'Action Item'
  return 'Open Question'
}

const SPEAKER_PALETTE = ['#7d6bff', '#3b9eff', '#ff9f0a', '#30d158', '#ff6b6b', '#bf5af2']
function speakerColor(speaker: string): string {
  const n = parseInt(speaker.replace(/\D/g, '') || '0', 10)
  return SPEAKER_PALETTE[n % SPEAKER_PALETTE.length]
}

export function RecordingPage() {
  const navigate = useNavigate()
  const timer = useTimer()

  // The meeting ID is set by the WebSocket server on connect — we don't need to pre-create it
  const [meetingId, setMeetingId] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptLine[]>([])
  const [insights, setInsights] = useState<InsightCard[]>([])
  const [transcriptCollapsed, setTranscriptCollapsed] = useState(false)
  const [scratchpad, setScratchpad] = useState('')
  const [askInput, setAskInput] = useState('')
  const [askMessages, setAskMessages] = useState<{ role: 'user' | 'ai'; text: string }[]>([])
  const [isAsking, setIsAsking] = useState(false)
  const [status, setStatus] = useState<'connecting' | 'recording' | 'error'>('connecting')
  const [error, setError] = useState<string | null>(null)
  const transcriptEndRef = useRef<HTMLDivElement>(null)
  const clientRef = useRef<AudioStreamClient | null>(null)
  const meetingIdRef = useRef<string | null>(null)

  const buildCallbacks = useCallback((): StreamingCallbacks => ({
    onConnected: (sid) => {
      console.log('[RecordingPage] Connected, session:', sid)
      // The server uses session_id as meeting_id when no meeting_id is provided
      if (!meetingIdRef.current) {
        meetingIdRef.current = sid
        setMeetingId(sid)
      }
      setStatus('recording')
      setTrayState('recording')
    },
    onPartial: (text) => {
      setTranscript(prev => {
        const withoutPartial = prev.filter(l => !l.partial)
        return [...withoutPartial, { text, partial: true, timestamp: Date.now() }]
      })
    },
    onFinal: (text, _confidence, _reason, timing, metadata) => {
      setTranscript(prev => {
        const withoutPartial = prev.filter(l => !l.partial)
        return [...withoutPartial, {
          text,
          partial: false,
          timestamp: Date.now(),
          speaker: metadata?.speaker,
          audio_start_time: timing?.start,
          audio_end_time: timing?.end,
          duration: timing?.duration,
        }]
      })
    },
    onHostSuggestion: (s) => {
      setInsights(prev => {
        if (prev.find(c => c.id === s.id)) return prev
        return [...prev, { id: s.id, kind: mapEventType(s.event_type), title: s.title, detail: s.content }]
      })
    },
    onHostIntervention: (iv) => {
      setInsights(prev => {
        if (prev.find(c => c.id === iv.id)) return prev
        return [...prev, { id: iv.id, kind: mapPriority(iv.priority), title: iv.headline, detail: iv.body }]
      })
    },
    onError: (err, code) => {
      console.error('[RecordingPage] Audio stream error:', err, code)
      setStatus('error')
      setError(err.message)
      setTrayState('idle')
    },
    onDisconnected: () => {
      console.log('[RecordingPage] Disconnected')
    },
  }), [])

  // Start recording on mount — NO pre-create call needed.
  // The WebSocket backend auto-creates the meeting when it receives a new connection.
  // The session_id returned in the "connected" message is the meeting_id.
  useEffect(() => {
    let destroyed = false

    async function start() {
      try {
        const token = localStorage.getItem("google_id_token") ?? undefined
        if (!token) {
          setError('Not authenticated. Please sign in again.')
          setStatus('error')
          return
        }

        const client = new AudioStreamClient(WS_URL)
        clientRef.current = client

        // No meetingId pre-created — backend will assign one on connect
        await client.start(buildCallbacks(), undefined, undefined, token)

        if (!destroyed) {
          setStatus('recording')
        }
      } catch (e: unknown) {
        if (!destroyed) {
          const msg = e instanceof Error ? e.message : String(e)
          setError('Failed to start recording: ' + msg)
          setStatus('error')
        }
      }
    }

    start()
    return () => {
      destroyed = true
      clientRef.current?.stop()
      clientRef.current = null
      setTrayState('idle')
    }
  }, [buildCallbacks])

  useEffect(() => {
    if (!transcriptCollapsed) transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [transcript, transcriptCollapsed])

  async function handleStop() {
    setTrayState('processing')
    await clientRef.current?.stop()
    clientRef.current = null
    const mid = meetingIdRef.current
    const finalTranscript = transcript.filter(l => !l.partial && l.text.trim())
    if (mid && finalTranscript.length > 0) {
      try {
        await api.post('/save-transcript', {
          meeting_id: mid,
          session_id: mid,
          meeting_title: 'Live Meeting',
          transcripts: finalTranscript.map((line, index) => ({
            id: `${mid}-${index}-${line.timestamp}`,
            text: line.text,
            timestamp: new Date(line.timestamp).toISOString(),
            audio_start_time: line.audio_start_time,
            audio_end_time: line.audio_end_time,
            duration: line.duration,
          })),
        })
      } catch (saveError) {
        console.warn('[RecordingPage] Failed to save transcript before navigation:', saveError)
      }
    }
    setTrayState('idle')
    if (mid) {
      navigate({ to: '/meeting/$meetingId', params: { meetingId: mid } })
    } else {
      navigate({ to: '/' })
    }
  }

  async function handleAsk() {
    const mid = meetingIdRef.current
    if (!askInput.trim() || isAsking || !mid) return
    const q = askInput.trim()
    setAskMessages(prev => [...prev, { role: 'user', text: q }])
    setAskInput('')
    setIsAsking(true)

    try {
      let answer = ''
      setAskMessages(prev => [...prev, { role: 'ai', text: '' }])
      const context = transcript.filter(l => !l.partial).map(l => l.text).join('\n')
      for await (const chunk of streamText('/chat-meeting', {
        meeting_id: mid,
        question: q,
        context_text: context,
      })) {
        answer += chunk
        setAskMessages(prev => {
          const updated = [...prev]
          updated[updated.length - 1] = { role: 'ai', text: answer }
          return updated
        })
      }
    } catch {
      setAskMessages(prev => {
        const u = [...prev]
        u[u.length - 1] = { role: 'ai', text: 'Could not answer. Try again.' }
        return u
      })
    } finally {
      setIsAsking(false)
    }
  }

  return (
    <div className="flex h-full" style={{ background: '#0f0f0f' }}>

      {/* CENTER — transcript + scratchpad */}
      <div className="flex flex-col flex-1 min-w-0">

        {/* Header */}
        <div className="flex items-center justify-between px-6 py-[18px] border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
          <div className="flex flex-col gap-[6px]">
            <div className="flex items-center gap-[9px]">
              {status === 'connecting' ? (
                <div className="w-[9px] h-[9px] rounded-full animate-pulse" style={{ background: '#febc2e' }} />
              ) : status === 'error' ? (
                <AlertCircle size={16} color="#ff453a" />
              ) : (
                <span className="w-[9px] h-[9px] rounded-full animate-rec-pulse" style={{ background: '#ff453a' }} />
              )}
              <span className="text-[14px] font-medium">
                {status === 'connecting' ? 'Connecting…' : status === 'error' ? 'Error' : 'Live'}
              </span>
            </div>
            <span className="text-[12px] font-mono" style={{ color: 'rgba(255,255,255,0.35)' }}>{timer}</span>
          </div>
          <button
            onClick={handleStop}
            className="flex items-center gap-[7px] text-white border-none text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer transition-all hover:brightness-110"
            style={{ background: 'rgba(255,69,58,0.18)', color: '#ff453a' }}
          >
            <Square size={13} fill="#ff453a" />
            Stop Recording
          </button>
        </div>

        {/* Error banner */}
        {error && (
          <div className="mx-6 mt-4 px-4 py-3 rounded-xl text-[13px]" style={{ background: 'rgba(255,69,58,0.12)', color: '#ff8a7a', border: '1px solid rgba(255,69,58,0.2)' }}>
            {error}
          </div>
        )}

        {/* Transcript */}
        <div className="flex flex-col flex-1 min-h-0">
          <button
            onClick={() => setTranscriptCollapsed(c => !c)}
            className="flex items-center justify-between px-6 py-3 border-b bg-transparent border-none cursor-pointer w-full text-left"
            style={{ borderColor: 'rgba(255,255,255,0.05)' }}
          >
            <span className="text-[12px] font-medium tracking-widest uppercase" style={{ color: 'rgba(255,255,255,0.35)' }}>Live Transcript</span>
            {transcriptCollapsed ? <ChevronDown size={14} style={{ color: 'rgba(255,255,255,0.4)' }} /> : <ChevronUp size={14} style={{ color: 'rgba(255,255,255,0.4)' }} />}
          </button>

          {!transcriptCollapsed && (
            <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col gap-[10px]">
              {transcript.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full gap-3 py-10">
                  <Mic size={28} style={{ color: 'rgba(255,255,255,0.15)' }} />
                  <p className="text-[13px]" style={{ color: 'rgba(255,255,255,0.3)' }}>
                    {status === 'connecting' ? 'Connecting to microphone…' : 'Start speaking to see live transcript'}
                  </p>
                </div>
              ) : (
                transcript.map((line, i) => (
                  <div key={i} className={cn('flex flex-col gap-[2px]', line.partial && 'opacity-40')}>
                    {line.speaker && (
                      <span className="text-[11px] font-medium uppercase tracking-wide" style={{ color: speakerColor(line.speaker) }}>
                        {line.speaker}
                      </span>
                    )}
                    <p className="text-[14px] leading-relaxed">{line.text}</p>
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>
          )}
        </div>

        {/* Scratchpad */}
        <div className="border-t flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
          <textarea
            value={scratchpad}
            onChange={e => setScratchpad(e.target.value)}
            placeholder="Scratchpad — jot down quick notes…"
            rows={3}
            className="w-full bg-transparent border-none outline-none resize-none text-[13.5px] leading-relaxed px-6 py-4"
            style={{ color: 'rgba(255,255,255,0.7)', fontFamily: 'inherit' }}
          />
        </div>
      </div>

      {/* RIGHT — insights + ask AI */}
      <div className="flex flex-col w-[320px] flex-none border-l" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>

        {/* AI Insights */}
        <div className="flex-1 overflow-y-auto">
          <div className="px-5 py-4 border-b" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <span className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'rgba(255,255,255,0.35)' }}>AI Insights</span>
          </div>
          <div className="flex flex-col gap-3 px-4 py-4">
            {insights.length === 0 ? (
              <p className="text-[13px] text-center py-8" style={{ color: 'rgba(255,255,255,0.2)' }}>
                Insights will appear as you speak
              </p>
            ) : (
              insights.map(card => (
                <div key={card.id} className="rounded-xl p-3" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-[11px] font-semibold" style={{ color: KIND_COLORS[card.kind] }}>{card.kind}</span>
                  </div>
                  <p className="text-[13px] font-medium leading-snug">{card.title}</p>
                  {card.detail && <p className="text-[12px] mt-1 leading-relaxed" style={{ color: 'rgba(255,255,255,0.45)' }}>{card.detail}</p>}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Ask AI */}
        <div className="border-t flex flex-col" style={{ borderColor: 'rgba(255,255,255,0.05)', maxHeight: 320 }}>
          <div className="px-5 py-3 border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <span className="text-[11px] font-medium tracking-widest uppercase" style={{ color: 'rgba(255,255,255,0.35)' }}>Ask AI</span>
          </div>
          <div className="overflow-y-auto flex-1 px-4 py-3 flex flex-col gap-2">
            {askMessages.map((msg, i) => (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className="max-w-[90%] text-[12.5px] leading-relaxed px-3 py-2 rounded-xl"
                  style={msg.role === 'user'
                    ? { background: 'rgba(125,107,255,0.2)', color: '#fff' }
                    : { color: 'rgba(255,255,255,0.75)' }
                  }
                >
                  {msg.text || (isAsking && i === askMessages.length - 1 ? '…' : '')}
                </div>
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 px-4 py-3 border-t flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <input
              value={askInput}
              onChange={e => setAskInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleAsk()}
              placeholder={meetingId ? 'Ask about this meeting…' : 'Connecting…'}
              disabled={!meetingId}
              className="flex-1 bg-transparent border-none outline-none text-[12.5px]"
              style={{ color: '#fff' }}
            />
            <button
              onClick={handleAsk}
              disabled={!askInput.trim() || isAsking || !meetingId}
              className="flex items-center justify-center rounded-lg flex-none cursor-pointer border-none disabled:opacity-30"
              style={{ width: 26, height: 26, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)' }}
            >
              <Send size={12} color="#fff" />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
