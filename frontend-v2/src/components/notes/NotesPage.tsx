import { useState, useEffect, Children, isValidElement } from 'react'
import type { ReactNode } from 'react'
import { useParams, useNavigate } from '@tanstack/react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Copy, Share2, Send, ChevronRight, MessageSquare, Sparkles, Trash2, RefreshCw } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { cn } from '@/lib/cn'
import { api, streamText } from '@/lib/api'

interface TranscriptSegment {
  id?: string
  text: string
  timestamp: string
  audio_start_time?: number
}

interface SummaryData {
  MeetingName?: string
  markdown?: string
  MeetingNotes?: Record<string, unknown>
}

interface SummaryResponse {
  status?: string
  meetingName?: string
  meeting_id?: string
  data?: SummaryData
  error?: string
}

interface MeetingDetail {
  id: string
  title: string
  created_at: string
  updated_at: string
  transcripts: TranscriptSegment[]
}

// ── Evidence ⓘ button ─────────────────────────────────────────────────────────

function EvidenceButton({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1 ml-1">
      <button
        onClick={() => setOpen(o => !o)}
        title={open ? 'Hide evidence' : 'Show source evidence'}
        className="inline-flex items-center justify-center rounded-full border-none cursor-pointer font-medium"
        style={{
          fontSize: 11,
          lineHeight: 1,
          padding: '2px 6px',
          background: open ? 'rgba(125,107,255,0.28)' : 'rgba(125,107,255,0.13)',
          color: open ? '#b3a4ff' : '#9b8cff',
          verticalAlign: 'middle',
          transition: 'background 0.15s',
        }}
      >
        ⓘ
      </button>
      {open && (
        <span className="text-[12.5px] italic leading-relaxed" style={{ color: 'rgba(255,255,255,0.38)' }}>
          {children}
        </span>
      )}
    </span>
  )
}

/**
 * Find the index of the **Evidence** bold node inside ReactMarkdown paragraph children.
 * Returns -1 if not present.
 */
function evidenceIndex(children: ReactNode): number {
  return Children.toArray(children).findIndex(
    child =>
      isValidElement(child) &&
      child.type === 'strong' &&
      (child.props as { children?: unknown }).children === 'Evidence',
  )
}

// ─────────────────────────────────────────────────────────────────────────────

const TABS = ['Notes', 'Transcript'] as const
type Tab = typeof TABS[number]

export function NotesPage() {
  const { meetingId } = useParams({ from: '/meeting/$meetingId' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState<Tab>('Notes')
  const [chatInput, setChatInput] = useState('')
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'ai'; text: string }[]>([])
  const [chatOpen, setChatOpen] = useState(true)
  const [pollInterval, setPollInterval] = useState<number | false>(false)

  const deleteMeetingMutation = useMutation({
    mutationFn: () => api.post('/delete-meeting', { meeting_id: meetingId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
      navigate({ to: '/' })
    },
    onError: (err) => {
      alert(`Failed to delete meeting: ${err instanceof Error ? err.message : String(err)}`)
    },
  })

  function handleDelete() {
    if (window.confirm('Are you sure you want to permanently delete this meeting? This action cannot be undone.')) {
      deleteMeetingMutation.mutate()
    }
  }

  const { data: meeting, isLoading } = useQuery({
    queryKey: ['meeting', meetingId],
    queryFn: () => api.get<MeetingDetail>(`/get-meeting/${meetingId}`),
  })

  const { data: summaryResp, isLoading: summaryLoading, failureCount } = useQuery({
    queryKey: ['summary', meetingId],
    queryFn: () => api.get<SummaryResponse>(`/get-summary/${meetingId}`),
    enabled: !!meetingId,
    retry: false,
    refetchInterval: pollInterval as number | false,
  })

  // Stop polling once completed, failed, or backend unreachable
  useEffect(() => {
    const status = summaryResp?.status
    if (status === 'completed' || status === 'failed') {
      setPollInterval(false)
    }
  }, [summaryResp?.status])

  useEffect(() => {
    if (failureCount >= 2) {
      setPollInterval(false)
    }
  }, [failureCount])

  const generateNotesMutation = useMutation({
    mutationFn: () =>
      api.post<{ status: string }>('/generate-detailed-notes', {
        meeting_id: meetingId,
        template_id: 'auto',
        model: 'gemini',
      }),
    onSuccess: () => {
      // Poll every 4 seconds until notes are ready
      setPollInterval(4000)
    },
  })

  const [isAsking, setIsAsking] = useState(false)

  async function handleAsk() {
    if (!chatInput.trim() || isAsking) return
    const q = chatInput.trim()
    setChatMessages(prev => [...prev, { role: 'user', text: q }])
    setChatInput('')
    setIsAsking(true)

    try {
      let answer = ''
      setChatMessages(prev => [...prev, { role: 'ai', text: '' }])
      for await (const chunk of streamText('/chat-meeting', { meeting_id: meetingId, question: q })) {
        answer += chunk
        setChatMessages(prev => {
          const updated = [...prev]
          updated[updated.length - 1] = { role: 'ai', text: answer }
          return updated
        })
      }
    } catch {
      setChatMessages(prev => {
        const updated = [...prev]
        updated[updated.length - 1] = { role: 'ai', text: 'Sorry, I couldn\'t answer that. Try again in a moment.' }
        return updated
      })
    } finally {
      setIsAsking(false)
    }
  }

  function handleCopy() {
    const markdown = summaryResp?.data?.markdown
    if (markdown) { navigator.clipboard.writeText(markdown); return }
    navigator.clipboard.writeText(meeting?.title ?? '')
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full" style={{ background: '#141414' }}>
        <div className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Loading meeting…</div>
      </div>
    )
  }

  const markdown = summaryResp?.data?.markdown
  const notesStatus = summaryResp?.status
  const hasNotes = notesStatus === 'completed' && !!markdown
  const isGenerating = generateNotesMutation.isPending ||
    (pollInterval !== false && (notesStatus === 'pending' || notesStatus === 'processing'))
  const createdAt = meeting?.created_at ? new Date(meeting.created_at) : null
  const dateStr = createdAt?.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  const transcripts = meeting?.transcripts ?? []

  return (
    <div className="flex h-full" style={{ background: '#141414' }}>

      {/* Main document */}
      <div className="flex flex-col flex-1 min-w-0">

        {/* Top bar */}
        <div
          className="flex items-center justify-between px-7 py-[14px] border-b flex-none"
          style={{ borderColor: 'rgba(255,255,255,0.05)' }}
        >
          {/* Left: Delete Button */}
          <button
            onClick={handleDelete}
            disabled={deleteMeetingMutation.isPending}
            className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer transition-colors bg-red-500/10 hover:bg-red-500/20 text-red-400 disabled:opacity-50"
          >
            <Trash2 size={13} /> {deleteMeetingMutation.isPending ? 'Deleting…' : 'Delete'}
          </button>

          {/* Right: Actions */}
          <div className="flex items-center gap-[10px]">
            {hasNotes && (
              <button
                onClick={() => generateNotesMutation.mutate()}
                disabled={isGenerating}
                title="Regenerate notes"
                className="flex items-center justify-center rounded-[9px] border-none cursor-pointer transition-colors hover:bg-white/10 disabled:opacity-40"
                style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)', width: 32, height: 32 }}
              >
                <RefreshCw size={14} className={isGenerating ? 'animate-spin' : ''} />
              </button>
            )}
            <button
              onClick={handleCopy}
              className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer transition-colors hover:bg-white/10"
              style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.75)' }}
            >
              <Copy size={13} /> Copy
            </button>
            <button
              className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer"
              style={{ background: 'rgba(125,107,255,0.14)', color: '#b3a4ff' }}
            >
              <Share2 size={13} /> Share
            </button>
            {!chatOpen && (
              <button
                onClick={() => setChatOpen(true)}
                className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer"
                style={{ background: 'rgba(125,107,255,0.18)', color: '#c5b8ff' }}
              >
                <MessageSquare size={13} /> Ask AI
              </button>
            )}
          </div>
        </div>

        {/* Document */}
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-[760px] mx-auto px-8 pt-10 pb-20">

            <h1 className="text-[30px] font-bold tracking-tight leading-[1.2] m-0">
              {meeting?.title ?? 'Untitled Meeting'}
            </h1>
            <div className="text-[13.5px] mt-2" style={{ color: 'rgba(255,255,255,0.38)' }}>
              {[dateStr, transcripts.length > 0 ? `${transcripts.length} segments` : ''].filter(Boolean).join(' · ')}
            </div>

            {/* Tabs */}
            <div className="flex gap-1 mt-6 border-b" style={{ borderColor: 'rgba(255,255,255,0.07)' }}>
              {TABS.map(tab => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    'text-[13.5px] font-[550] px-[14px] py-[10px] border-none cursor-pointer bg-transparent transition-colors -mb-px border-b-2',
                    activeTab === tab ? 'border-[#7d6bff]' : 'border-transparent'
                  )}
                  style={{ color: activeTab === tab ? '#fff' : 'rgba(255,255,255,0.42)' }}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* NOTES TAB */}
            {activeTab === 'Notes' && (
              <div className="mt-8">
                {summaryLoading ? (
                  <div className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Loading notes…</div>
                ) : isGenerating ? (
                  <div className="flex items-center gap-3 mt-2">
                    <div className="w-4 h-4 rounded-full border-2 border-t-transparent animate-spin" style={{ borderColor: '#7d6bff', borderTopColor: 'transparent' }} />
                    <span className="text-[14px]" style={{ color: 'rgba(255,255,255,0.5)' }}>Generating notes… this takes about 30 seconds.</span>
                  </div>
                ) : hasNotes ? (
                  <div className="prose-dark">
                    <ReactMarkdown
                      components={{
                        h1: ({ children }) => <h1 className="text-[22px] font-bold mt-8 mb-3 tracking-tight" style={{ color: '#fff' }}>{children}</h1>,
                        h2: ({ children }) => <h2 className="text-[17px] font-semibold mt-7 mb-2" style={{ color: 'rgba(255,255,255,0.9)' }}>{children}</h2>,
                        h3: ({ children }) => <h3 className="text-[15px] font-semibold mt-5 mb-2" style={{ color: 'rgba(255,255,255,0.8)' }}>{children}</h3>,
                        p: ({ children }) => {
                          const evIdx = evidenceIndex(children)
                          if (evIdx !== -1) {
                            const arr = Children.toArray(children)
                            const before = arr.slice(0, evIdx)
                            const after = arr.slice(evIdx + 1) // skip the "Evidence" strong node
                            return (
                              <p className="text-[14.5px] leading-[1.7] mb-2 m-0" style={{ color: 'rgba(255,255,255,0.72)' }}>
                                {before}
                                <EvidenceButton>{after}</EvidenceButton>
                              </p>
                            )
                          }
                          return <p className="text-[14.5px] leading-[1.7] mb-3 m-0" style={{ color: 'rgba(255,255,255,0.72)' }}>{children}</p>
                        },
                        ul: ({ children }) => <ul className="pl-5 mb-3 flex flex-col gap-1" style={{ color: 'rgba(255,255,255,0.7)', listStyleType: 'disc' }}>{children}</ul>,
                        ol: ({ children }) => <ol className="pl-5 mb-3 flex flex-col gap-1" style={{ color: 'rgba(255,255,255,0.7)', listStyleType: 'decimal' }}>{children}</ol>,
                        li: ({ children }) => <li className="text-[14px] leading-[1.65]">{children}</li>,
                        strong: ({ children }) => <strong className="font-semibold" style={{ color: '#fff' }}>{children}</strong>,
                        blockquote: ({ children }) => (
                          <blockquote className="pl-4 border-l-2 my-3" style={{ borderColor: '#7d6bff', color: 'rgba(255,255,255,0.55)' }}>{children}</blockquote>
                        ),
                        code: ({ children }) => (
                          <code className="text-[13px] px-[5px] py-[2px] rounded font-mono" style={{ background: 'rgba(255,255,255,0.08)', color: '#c5b8ff' }}>{children}</code>
                        ),
                        hr: () => <hr className="my-6" style={{ borderColor: 'rgba(255,255,255,0.07)' }} />,
                      }}
                    >
                      {markdown!}
                    </ReactMarkdown>
                  </div>
                ) : (
                  <div className="flex flex-col items-start gap-5 mt-2">
                    <p className="text-[15px] leading-relaxed m-0" style={{ color: 'rgba(255,255,255,0.4)' }}>
                      {transcripts.length === 0
                        ? 'This meeting has no transcript yet — start a recording or import an audio file.'
                        : 'No notes generated yet. Click below to generate AI notes from the transcript.'}
                    </p>
                    {transcripts.length > 0 && (
                      <button
                        onClick={() => generateNotesMutation.mutate()}
                        disabled={generateNotesMutation.isPending}
                        className="flex items-center gap-2 text-[14px] font-semibold px-5 py-[10px] rounded-xl border-none cursor-pointer hover:opacity-90 disabled:opacity-50"
                        style={{ background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}
                      >
                        <Sparkles size={15} />
                        Generate Notes
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TRANSCRIPT TAB */}
            {activeTab === 'Transcript' && (
              <div className="mt-7">
                {transcripts.length === 0 ? (
                  <p className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>No transcript recorded for this meeting.</p>
                ) : (
                  <div className="flex flex-col gap-[4px]">
                    {transcripts.map((seg, i) => (
                      <div key={seg.id ?? i} className="flex gap-4 py-[5px]">
                        <span className="text-[11px] font-mono flex-none pt-[3px]" style={{ color: 'rgba(255,255,255,0.2)', minWidth: 56 }}>
                          {seg.timestamp ?? ''}
                        </span>
                        <p className="text-[14px] leading-[1.65] m-0" style={{ color: 'rgba(255,255,255,0.75)' }}>
                          {seg.text}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Ask Pnyx panel */}
      {chatOpen && (
        <aside
          className="flex flex-col flex-none border-l"
          style={{
            width: 300,
            background: 'rgba(20,18,28,0.7)',
            backdropFilter: 'blur(24px)',
            WebkitBackdropFilter: 'blur(24px)',
            borderColor: 'rgba(255,255,255,0.06)',
          }}
        >
          <div className="flex items-center gap-2 px-[18px] py-[13px] border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path d="M12 3l1.9 5.6L19.5 9l-4.5 3.4L16.5 18 12 14.7 7.5 18l1.5-5.6L4.5 9l5.6-.4L12 3z" fill="#7d6bff" />
            </svg>
            <span className="text-[13.5px] font-semibold flex-1">Ask Pnyx</span>
            <button
              onClick={() => setChatOpen(false)}
              className="flex items-center justify-center rounded-lg bg-transparent border-none cursor-pointer hover:bg-white/5"
              style={{ width: 26, height: 26, color: 'rgba(255,255,255,0.35)' }}
            >
              <ChevronRight size={15} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3">
            {chatMessages.length === 0 && (
              <div className="text-center mt-4">
                <p className="text-[12.5px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.28)' }}>
                  Ask anything about this meeting.
                </p>
                <div className="flex flex-col gap-2 mt-4">
                  {['What were the key decisions?', 'List all action items', 'What were the main risks?'].map(q => (
                    <button
                      key={q}
                      onClick={() => setChatInput(q)}
                      className="text-[12px] px-3 py-2 rounded-lg border-none cursor-pointer text-left hover:bg-white/10"
                      style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)' }}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {chatMessages.map((msg, i) => (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className="max-w-[92%] text-[13px] leading-relaxed"
                  style={
                    msg.role === 'user'
                      ? { background: 'rgba(125,107,255,0.2)', color: '#fff', borderRadius: '14px 14px 4px 14px', padding: '9px 12px' }
                      : { color: 'rgba(255,255,255,0.78)', borderRadius: '4px 14px 14px 14px', background: 'rgba(255,255,255,0.04)', padding: '10px 13px' }
                  }
                >
                  {msg.text}
                </div>
              </div>
            ))}
            {isAsking && chatMessages[chatMessages.length - 1]?.text === '' && (
              <div className="flex justify-start">
                <div className="text-[13px] px-3 py-2" style={{ color: 'rgba(255,255,255,0.35)', background: 'rgba(255,255,255,0.04)', borderRadius: '4px 14px 14px 14px' }}>
                  Thinking…
                </div>
              </div>
            )}
          </div>

          <div className="px-4 pb-4 pt-2 border-t" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <div className="flex items-center gap-2 rounded-xl px-3 py-[9px]" style={{ background: 'rgba(255,255,255,0.06)' }}>
              <input
                value={chatInput}
                onChange={e => setChatInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleAsk()}
                placeholder="Ask about this meeting…"
                className="flex-1 bg-transparent border-none outline-none text-[13px]"
                style={{ color: '#fff' }}
              />
              <button
                onClick={handleAsk}
                disabled={!chatInput.trim() || isAsking}
                className="flex items-center justify-center rounded-lg flex-none border-none cursor-pointer hover:opacity-80 disabled:opacity-40"
                style={{ width: 26, height: 26, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)' }}
              >
                <Send size={12} color="#fff" />
              </button>
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
