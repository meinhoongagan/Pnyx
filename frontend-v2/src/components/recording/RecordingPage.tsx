import { useEffect, useReducer, useRef } from 'react'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, Square, Mic, AlertCircle, Pause, Play, Sparkles } from 'lucide-react'
import { cn } from '@/lib/cn'
import { useRecording, type InsightCard } from '@/contexts/RecordingContext'
import { isDesktop } from '@/lib/platform'

const KIND_COLORS: Record<InsightCard['kind'], string> = {
  'Decision': '#7d6bff', 'Risk': '#ff9f0a', 'Action Item': '#3b9eff', 'Open Question': '#8e8e96',
}

const SPEAKER_PALETTE = ['#7d6bff', '#3b9eff', '#ff9f0a', '#30d158', '#ff6b6b', '#bf5af2']
function speakerColor(speaker: string): string {
  const n = parseInt(speaker.replace(/\D/g, '') || '0', 10)
  return SPEAKER_PALETTE[n % SPEAKER_PALETTE.length]
}

function formatElapsed(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  const f = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${f(h)}:${f(m)}:${f(s)}` : `${f(m)}:${f(s)}`
}

export function RecordingPage() {
  const navigate = useNavigate()
  const { status, meetingTitle, reconnecting, startedAt, transcript, insights, error, startRecording, stopRecording, pauseRecording, resumeRecording, clearError } = useRecording()

  // Local UI state
  const [transcriptCollapsed, setTranscriptCollapsed] = useState(true)
  const [insightsCollapsed, setInsightsCollapsed] = useState(true)
  const [scratchpad, setScratchpad] = useState('')
  const transcriptEndRef = useRef<HTMLDivElement>(null)

  // Timer: re-render every second, compute from startedAt so it survives navigation
  const [, tick] = useReducer(x => x + 1, 0)
  useEffect(() => {
    if (!startedAt) return
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [startedAt])
  const elapsed = startedAt ? Math.floor((Date.now() - startedAt) / 1000) : 0

  // Start recording on mount if not already active
  useEffect(() => {
    if (status === 'idle') {
      void startRecording()
    }
    // No cleanup here — recording persists when navigating away
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll transcript
  useEffect(() => {
    if (!transcriptCollapsed) transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [transcript, transcriptCollapsed])

  async function handleStop() {
    const { meetingId: mid, hasSomethingToSave } = await stopRecording(scratchpad || undefined)
    if (mid && hasSomethingToSave) {
      sessionStorage.setItem(`pnyx:justRecorded:${mid}`, '1')
      navigate({ to: '/meeting/$meetingId', params: { meetingId: mid } })
    } else {
      navigate({ to: '/' })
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
              {status === 'connecting' || reconnecting ? (
                <div className="w-[9px] h-[9px] rounded-full animate-pulse" style={{ background: '#febc2e' }} />
              ) : status === 'error' ? (
                <AlertCircle size={16} color="#ff453a" />
              ) : (
                <span className="w-[9px] h-[9px] rounded-full animate-rec-pulse" style={{ background: '#ff453a' }} />
              )}
              <span className="text-[14px] font-medium">
                {status === 'connecting' ? 'Connecting…' : reconnecting ? 'Reconnecting…' : status === 'error' ? 'Error' : meetingTitle}
              </span>
            </div>
            <span className="text-[12px] font-mono" style={{ color: 'rgba(255,255,255,0.35)' }}>{formatElapsed(elapsed)}</span>
          </div>
          <div className="flex items-center gap-2">
            {status === 'paused' ? (
              <button
                onClick={() => void resumeRecording()}
                className="flex items-center gap-[7px] border-none text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer transition-all hover:brightness-110"
                style={{ background: 'rgba(48,209,88,0.14)', color: '#30d158' }}
              >
                <Play size={13} />
                Resume
              </button>
            ) : (
              <button
                onClick={() => void pauseRecording()}
                className="flex items-center gap-[7px] border-none text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer transition-all hover:brightness-110"
                style={{ background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.65)' }}
              >
                <Pause size={13} />
                Pause
              </button>
            )}
            <button
              onClick={handleStop}
              className="flex items-center gap-[7px] text-white border-none text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer transition-all hover:brightness-110"
              style={{ background: 'rgba(255,69,58,0.18)', color: '#ff453a' }}
            >
              <Square size={13} fill="#ff453a" />
              Stop
            </button>
          </div>
        </div>

        {/* Error banner */}
        {error && (
          <div
            className="mx-6 mt-4 px-4 py-3 rounded-xl text-[13px]"
            style={{ background: 'rgba(255,69,58,0.12)', color: '#ff8a7a', border: '1px solid rgba(255,69,58,0.2)' }}
          >
            {error === 'mic_denied' ? (
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col gap-[6px]">
                  <span>Microphone access denied. Allow Pnyx in System Settings → Privacy & Security → Microphone.</span>
                  {isDesktop() && (
                    <button
                      onClick={async () => {
                        try {
                          const { open } = await import('@tauri-apps/plugin-shell')
                          await open('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
                        } catch { /* ignore */ }
                      }}
                      className="text-[12px] underline cursor-pointer bg-transparent border-none p-0 self-start"
                      style={{ color: '#ff8a7a' }}
                    >
                      Open System Settings →
                    </button>
                  )}
                </div>
                <button onClick={clearError} className="opacity-60 hover:opacity-100 bg-transparent border-none cursor-pointer text-inherit text-[12px] flex-shrink-0">✕</button>
              </div>
            ) : (
              <div className="flex items-center justify-between">
                <span>{error}</span>
                <button onClick={clearError} className="ml-3 opacity-60 hover:opacity-100 bg-transparent border-none cursor-pointer text-inherit text-[12px]">✕</button>
              </div>
            )}
          </div>
        )}

        {/* Scratchpad — fills center when transcript is collapsed */}
        {transcriptCollapsed && (
          <div className="flex flex-col flex-1 min-h-0 px-6 pt-6 pb-4">
            <p className="text-[11px] font-semibold tracking-widest uppercase mb-3 flex-none" style={{ color: 'rgba(255,255,255,0.2)' }}>
              Meeting Notes
            </p>
            <textarea
              value={scratchpad}
              onChange={e => setScratchpad(e.target.value)}
              placeholder={"Take notes during the meeting…\n\nWrite anything: key points, decisions, follow-ups."}
              className="flex-1 w-full bg-transparent border-none outline-none resize-none text-[14px] leading-[1.75]"
              style={{ color: 'rgba(255,255,255,0.78)', fontFamily: 'inherit', caretColor: '#7d6bff' }}
            />
          </div>
        )}

        {/* Transcript — expands into center when user opens it */}
        <div className={cn('flex flex-col min-h-0', transcriptCollapsed ? 'flex-none border-t' : 'flex-1')} style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
          <button
            onClick={() => setTranscriptCollapsed(c => !c)}
            className="flex items-center justify-between px-6 py-3 border-b bg-transparent border-none cursor-pointer w-full text-left group hover:bg-white/[0.02] transition-colors flex-none"
            style={{ borderColor: 'rgba(255,255,255,0.05)' }}
          >
            <div className="flex items-center gap-2">
              <div className="flex items-center justify-center rounded-md flex-shrink-0" style={{ width: 20, height: 20, background: transcriptCollapsed ? 'rgba(255,255,255,0.06)' : 'rgba(125,107,255,0.2)' }}>
                <ChevronDown size={12} style={{ color: transcriptCollapsed ? 'rgba(255,255,255,0.5)' : '#9d8eff', transition: 'transform 0.18s', transform: transcriptCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }} />
              </div>
              <span className="text-[12px] font-semibold tracking-widest uppercase" style={{ color: transcriptCollapsed ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.6)' }}>Live Transcript</span>
              {transcript.filter(l => !l.partial).length > 0 && (
                <span className="text-[11px] px-[7px] py-[2px] rounded-full font-medium" style={{ background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.35)' }}>
                  {transcript.filter(l => !l.partial).length}
                </span>
              )}
            </div>
            <span className="text-[11px] opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'rgba(255,255,255,0.25)' }}>
              {transcriptCollapsed ? 'open' : 'close'}
            </span>
          </button>

          {!transcriptCollapsed && (
            <>
              <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col gap-[10px]">
                {transcript.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full gap-3 py-10">
                    <Mic size={28} style={{ color: 'rgba(255,255,255,0.12)' }} />
                    <p className="text-[13px]" style={{ color: 'rgba(255,255,255,0.25)' }}>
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
                      <p className="text-[14px] leading-relaxed m-0">{line.text}</p>
                    </div>
                  ))
                )}
                <div ref={transcriptEndRef} />
              </div>
              {/* Scratchpad at bottom when transcript is open */}
              <div className="flex-none border-t px-6 py-3" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
                <textarea
                  value={scratchpad}
                  onChange={e => setScratchpad(e.target.value)}
                  placeholder="Quick notes…"
                  rows={3}
                  className="w-full bg-transparent border-none outline-none resize-none text-[13.5px] leading-relaxed"
                  style={{ color: 'rgba(255,255,255,0.65)', fontFamily: 'inherit', caretColor: '#7d6bff' }}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* RIGHT — collapsible AI Insights sidebar */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          flexShrink: 0,
          borderLeft: '1px solid rgba(255,255,255,0.05)',
          width: insightsCollapsed ? 40 : 300,
          transition: 'width 0.2s ease',
          overflow: 'hidden',
          background: '#0f0f0f',
        }}
      >
        {insightsCollapsed ? (
          /* Collapsed strip */
          <button
            onClick={() => setInsightsCollapsed(false)}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 14, gap: 10, cursor: 'pointer', height: '100%', background: 'transparent', border: 'none' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 6, background: 'rgba(125,107,255,0.15)' }}>
              <Sparkles size={12} color="#9d8eff" />
            </div>
            {insights.length > 0 && (
              <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 5px', borderRadius: 99, background: 'rgba(125,107,255,0.25)', color: '#9d8eff' }}>
                {insights.length}
              </span>
            )}
            <span style={{ fontSize: 10, fontWeight: 500, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgba(255,255,255,0.3)', writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}>
              AI Insights
            </span>
          </button>
        ) : (
          /* Expanded panel */
          <>
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 14px', borderBottom: '1px solid rgba(255,255,255,0.05)', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sparkles size={13} color="#9d8eff" />
                <span style={{ fontSize: 12, fontWeight: 600, color: 'rgba(255,255,255,0.7)' }}>AI Insights</span>
                {insights.length > 0 && (
                  <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 99, background: 'rgba(125,107,255,0.22)', color: '#9d8eff' }}>
                    {insights.length}
                  </span>
                )}
              </div>
              <button
                onClick={() => setInsightsCollapsed(true)}
                style={{ cursor: 'pointer', padding: '4px 6px', borderRadius: 6, display: 'flex', alignItems: 'center', gap: 4, background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.3)' }}
                title="Collapse"
              >
                <span style={{ fontSize: 11 }}>Hide</span>
                <ChevronDown size={13} style={{ transform: 'rotate(-90deg)' }} />
              </button>
            </div>

            {/* Cards */}
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10, padding: 14 }}>
              {insights.length === 0 ? (
                <p style={{ fontSize: 13, textAlign: 'center', padding: '40px 0', color: 'rgba(255,255,255,0.2)', margin: 0 }}>
                  Insights will appear as you speak
                </p>
              ) : (
                insights.map(card => (
                  <div key={card.id} style={{ borderRadius: 12, padding: 12, background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)' }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: KIND_COLORS[card.kind] }}>{card.kind}</span>
                    <p style={{ fontSize: 13, fontWeight: 500, lineHeight: 1.45, margin: '4px 0 0' }}>{card.title}</p>
                    {card.detail && <p style={{ fontSize: 12, lineHeight: 1.5, color: 'rgba(255,255,255,0.45)', margin: '4px 0 0' }}>{card.detail}</p>}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
