import { useState, useCallback, useRef, useEffect } from 'react'
import { useParams, useNavigate } from '@tanstack/react-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Copy, Share2, Sparkles, Trash2, RefreshCw, Pencil, Search, X, ChevronDown, Square } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import { cn } from '@/lib/cn'
import { api } from '@/lib/api'
import { EvidenceButton } from './EvidenceButton'
import { NotesProgress } from './NotesProgress'

interface TranscriptSegment { id?: string; text: string; timestamp: string; audio_start_time?: number }
interface SummaryData { MeetingName?: string; markdown?: string; MeetingNotes?: Record<string, unknown>; _meta?: { meeting_type: string; subtype: string; confidence: number } }
interface SummaryResponse { status?: string; data?: SummaryData; error?: string }
interface MeetingDetail { id: string; title: string; created_at: string; transcripts: TranscriptSegment[]; user_notes?: string | null }

const TABS = ['Notes', 'Transcript'] as const
type Tab = typeof TABS[number]

/** "2026-06-26T08:10:09.868Z" → "08:10"  |  "00:12:34" → "00:12" */
function fmtTimestamp(ts: string): string {
  if (!ts) return ''
  const tIdx = ts.indexOf('T')
  const base = tIdx !== -1 ? ts.slice(tIdx + 1) : ts   // "08:10:09.868Z"
  return base.slice(0, 5)                               // "08:10"
}

function separateObservations(md: string) {
  return md.replace(/([^\n])\n([ \t]*\*{0,2}Observation\*{0,2}:)/gi, (_m, p, o) => `${p}\n\n${o}`)
}
// Inline evidence lines onto the preceding bullet instead of leaving them as
// separate list items. Handles any form the LLM produces:
//   "  - **Evidence**: text", "  Evidence: text", "Evidence: text"
function inlineEvidence(md: string): string {
  const lines = md.split('\n')
  const out: string[] = []
  for (const line of lines) {
    const m = line.match(/^[ \t]*[-*]?[ \t]*\*{0,2}Evidence\*{0,2}:\s*"?(.+?)"?\s*$/)
    if (m) {
      // Find the last non-blank line in out and append the evidence token inline
      let i = out.length - 1
      while (i >= 0 && out[i].trim() === '') i--
      if (i >= 0) {
        out[i] = out[i].trimEnd() + ' `__EV:' + m[1].trim() + '`'
      }
      // Drop the evidence line itself — it is now inlined above
    } else {
      out.push(line)
    }
  }
  return out.join('\n')
}
const preprocess = (md: string) => inlineEvidence(separateObservations(md))

const mdComponents = {
  h1: ({ children }: { children?: React.ReactNode }) => <h1 className="text-[22px] font-bold mt-8 mb-3 tracking-tight" style={{ color: '#fff' }}>{children}</h1>,
  h2: ({ children }: { children?: React.ReactNode }) => <h2 className="text-[17px] font-semibold mt-7 mb-2" style={{ color: 'rgba(255,255,255,0.9)' }}>{children}</h2>,
  h3: ({ children }: { children?: React.ReactNode }) => <h3 className="text-[15px] font-semibold mt-5 mb-2" style={{ color: 'rgba(255,255,255,0.8)' }}>{children}</h3>,
  p: ({ children }: { children?: React.ReactNode }) => <p className="text-[14.5px] leading-[1.7] mb-3 m-0" style={{ color: 'rgba(255,255,255,0.72)' }}>{children}</p>,
  ul: ({ children }: { children?: React.ReactNode }) => <ul className="pl-5 mb-3 flex flex-col gap-1" style={{ color: 'rgba(255,255,255,0.7)', listStyleType: 'disc' }}>{children}</ul>,
  ol: ({ children }: { children?: React.ReactNode }) => <ol className="pl-5 mb-3 flex flex-col gap-1" style={{ color: 'rgba(255,255,255,0.7)', listStyleType: 'decimal' }}>{children}</ol>,
  li: ({ children }: { children?: React.ReactNode }) => <li className="text-[14px] leading-[1.65]">{children}</li>,
  strong: ({ children }: { children?: React.ReactNode }) => <strong className="font-semibold" style={{ color: '#fff' }}>{children}</strong>,
  blockquote: ({ children }: { children?: React.ReactNode }) => <blockquote className="pl-4 border-l-2 my-3" style={{ borderColor: '#7d6bff', color: 'rgba(255,255,255,0.55)' }}>{children}</blockquote>,
  code: ({ children }: { children?: React.ReactNode }) => {
    const text = String(children ?? '')
    if (text.startsWith('__EV:')) return <EvidenceButton>{text.slice(5)}</EvidenceButton>
    return <code className="text-[13px] px-[5px] py-[2px] rounded font-mono" style={{ background: 'rgba(255,255,255,0.08)', color: '#c5b8ff' }}>{children}</code>
  },
  hr: () => <hr className="my-6" style={{ borderColor: 'rgba(255,255,255,0.07)' }} />,
}

// ── Section splitting for collapsible sections ────────────────────────────────

interface Section { title: string; body: string; key: string }

function splitSections(md: string): Section[] {
  const lines = md.split('\n')
  const sections: Section[] = []
  let preamble = ''
  let current: Section | null = null
  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (current) sections.push(current)
      const title = line.slice(3).trim()
      current = { title, body: '', key: title }
    } else if (line.startsWith('# ')) {
      // H1 is the meeting title shown in the page header — skip it
    } else {
      if (current) current.body += line + '\n'
      else preamble += line + '\n'
    }
  }
  if (current) sections.push(current)
  const result = sections.filter(s => s.body.trim())
  if (preamble.trim()) result.unshift({ title: '', body: preamble, key: '__preamble__' })
  return result
}

function CollapsibleSection({ title, collapsed, onToggle, children }: {
  title: string; collapsed: boolean; onToggle: () => void; children: React.ReactNode
}) {
  if (!title) return <div className="mb-5">{children}</div>
  return (
    <div className="mb-1">
      <button
        onClick={onToggle}
        className="group flex items-center gap-3 w-full text-left py-3 rounded-lg transition-colors hover:bg-white/[0.04]"
        style={{ border: 'none', background: 'transparent', cursor: 'pointer', marginLeft: -6, paddingLeft: 6, paddingRight: 6 }}
      >
        {/* Chevron icon in a small pill — clearly interactive */}
        <div
          className="flex items-center justify-center rounded-md flex-shrink-0 group-hover:bg-white/10 transition-colors"
          style={{ width: 22, height: 22, background: collapsed ? 'rgba(125,107,255,0.18)' : 'rgba(255,255,255,0.07)' }}
        >
          <ChevronDown
            size={14}
            style={{
              color: collapsed ? '#9d8eff' : 'rgba(255,255,255,0.55)',
              transition: 'transform 0.2s',
              transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
            }}
          />
        </div>
        <h2
          className="text-[16px] font-semibold m-0 flex-1"
          style={{ color: collapsed ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.9)' }}
        >
          {title}
        </h2>
        {collapsed && (
          <span className="text-[11px] font-medium opacity-0 group-hover:opacity-100 transition-opacity" style={{ color: 'rgba(255,255,255,0.3)' }}>
            expand
          </span>
        )}
      </button>
      {!collapsed && (
        <div className="pb-4" style={{ paddingLeft: 34 }}>
          {children}
        </div>
      )}
      <div style={{ height: 1, background: 'rgba(255,255,255,0.05)', marginBottom: 4 }} />
    </div>
  )
}

// ── Delete confirm popover ────────────────────────────────────────────────────

function DeleteConfirm({ onConfirm, onCancel }: { onConfirm: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onCancel()
    }
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onCancel() }
    document.addEventListener('mousedown', handler)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', handler); document.removeEventListener('keydown', onKey) }
  }, [onCancel])

  return (
    <div ref={ref} className="absolute left-0 top-full mt-2 z-50 rounded-[14px] p-4 flex flex-col gap-3"
      style={{ width: 224, background: '#1e1b2e', border: '1px solid rgba(255,255,255,0.1)', boxShadow: '0 12px 40px rgba(0,0,0,0.5)' }}>
      <div>
        <p className="text-[13.5px] font-semibold m-0" style={{ color: '#fff' }}>Delete meeting?</p>
        <p className="text-[12px] mt-1 m-0" style={{ color: 'rgba(255,255,255,0.38)' }}>This cannot be undone.</p>
      </div>
      <div className="flex gap-2">
        <button onClick={onConfirm}
          className="flex-1 text-[13px] font-medium py-[7px] rounded-[9px] border-none cursor-pointer"
          style={{ background: 'rgba(255,69,58,0.2)', color: '#ff453a' }}>
          Delete
        </button>
        <button onClick={onCancel}
          className="flex-1 text-[13px] font-medium py-[7px] rounded-[9px] border-none cursor-pointer hover:bg-white/10"
          style={{ background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.65)' }}>
          Cancel
        </button>
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

export function NotesPage() {
  const { meetingId } = useParams({ from: '/meeting/$meetingId' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState<Tab>('Notes')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [transcriptSearch, setTranscriptSearch] = useState('')
  const [editDraft, setEditDraft] = useState('')
  const editRef = useRef<HTMLTextAreaElement>(null)
  const [titleEditing, setTitleEditing] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set())
  const [displayedMarkdown, setDisplayedMarkdown] = useState<string>('')
  const animRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const justGenerated = useRef(false)
  const lastMarkdown = useRef<string>('')

  // Detect "just stopped a recording" to show skeleton while transcript saves
  const [likelyProcessing, setLikelyProcessing] = useState(() => {
    const key = `pnyx:justRecorded:${meetingId}`
    const val = sessionStorage.getItem(key)
    if (val) { sessionStorage.removeItem(key); return true }
    return false
  })

  const [generationCancelled, setGenerationCancelled] = useState(false)

  const generateMutation = useMutation({
    mutationFn: () => {
      setGenerationCancelled(false)
      return api.post<{ status: string }>('/generate-detailed-notes', { meeting_id: meetingId, template_id: 'auto', model: 'gemini' })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['summary', meetingId] }),
  })

  const saveMutation = useMutation({
    mutationFn: (newMarkdown: string) =>
      api.post('/save-summary', {
        meeting_id: meetingId,
        summary: { ...(summaryResp?.data ?? {}), markdown: newMarkdown },
      }),
    onSuccess: (_data, newMarkdown) => {
      queryClient.setQueryData<SummaryResponse>(['summary', meetingId], old => ({
        ...old,
        status: 'completed',
        data: { ...(old?.data ?? {}), markdown: newMarkdown },
      }))
      setDisplayedMarkdown(newMarkdown)
      setIsEditing(false)
    },
  })

  const saveTitleMutation = useMutation({
    mutationFn: (newTitle: string) =>
      api.post('/save-meeting-title', { meeting_id: meetingId, title: newTitle }),
    onSuccess: (_data, newTitle) => {
      queryClient.setQueryData<MeetingDetail>(['meeting', meetingId], old =>
        old ? { ...old, title: newTitle } : old
      )
      setTitleEditing(false)
    },
  })

  function commitTitle() {
    const clean = titleDraft.trim()
    if (clean && clean !== meeting?.title) saveTitleMutation.mutate(clean)
    else setTitleEditing(false)
  }

  const { data: meeting, isLoading } = useQuery({
    queryKey: ['meeting', meetingId],
    queryFn: () => api.get<MeetingDetail>(`/get-meeting/${meetingId}`),
    refetchInterval: likelyProcessing ? 2000 : false,
  })

  const { data: summaryResp, isLoading: summaryLoading } = useQuery({
    queryKey: ['summary', meetingId],
    queryFn: () => api.get<SummaryResponse>(`/get-summary/${meetingId}`),
    enabled: !!meetingId,
    retry: false,
  })

  const handleProgressDone = useCallback(() => {
    justGenerated.current = true
    queryClient.invalidateQueries({ queryKey: ['summary', meetingId] })
  }, [queryClient, meetingId])

  const handleProgressError = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['summary', meetingId] })
  }, [queryClient, meetingId])

  const notesStatus = summaryResp?.status
  const markdown = summaryResp?.data?.markdown
  const hasNotes = notesStatus === 'completed' && !!markdown
  const hasTranscript = (meeting?.transcripts?.length ?? 0) > 0
  // Exclude 'completed' to break the loop where status=completed but markdown is missing.
  // Also hide progress when user explicitly cancelled the generation.
  const showProgress = !generationCancelled && !hasNotes && notesStatus !== 'failed' && notesStatus !== 'completed' && (hasTranscript || (notesStatus && notesStatus !== 'unknown'))

  // Once transcript lands, stop the aggressive poll
  useEffect(() => {
    if (likelyProcessing && hasTranscript) setLikelyProcessing(false)
  }, [likelyProcessing, hasTranscript])

  useEffect(() => {
    if (!markdown || markdown === lastMarkdown.current) return
    lastMarkdown.current = markdown

    if (animRef.current) { clearInterval(animRef.current); animRef.current = null }

    if (justGenerated.current) {
      justGenerated.current = false
      const lines = markdown.split('\n')
      let idx = 0
      setDisplayedMarkdown('')
      animRef.current = setInterval(() => {
        idx += 1
        setDisplayedMarkdown(lines.slice(0, idx).join('\n'))
        if (idx >= lines.length) {
          clearInterval(animRef.current!); animRef.current = null
          setDisplayedMarkdown(markdown)
        }
      }, 28)
    } else {
      setDisplayedMarkdown(markdown)
    }

    return () => { if (animRef.current) { clearInterval(animRef.current); animRef.current = null } }
  }, [markdown])

  useEffect(() => {
    if (!editRef.current) return
    editRef.current.style.height = 'auto'
    editRef.current.style.height = editRef.current.scrollHeight + 'px'
  }, [editDraft])

  function handleEdit() {
    setEditDraft(markdown ?? '')
    setIsEditing(true)
    setTimeout(() => editRef.current?.focus(), 50)
  }

  function handleCancelEdit() {
    setIsEditing(false)
    setEditDraft('')
  }

  function handleSave() {
    saveMutation.mutate(editDraft)
  }

  function handleDeleteConfirm() {
    setShowDeleteConfirm(false)
    queryClient.setQueryData<{ id: string }[]>(['meetings'], old => (old ?? []).filter(m => m.id !== meetingId))
    navigate({ to: '/' })
    api.post('/delete-meeting', { meeting_id: meetingId }).catch(() => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
    })
  }

  if (isLoading) {
    return <div className="flex items-center justify-center h-full" style={{ background: '#141414' }}><div className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Loading…</div></div>
  }

  const createdAt = meeting?.created_at ? new Date(meeting.created_at) : null
  const dateStr = createdAt?.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

  return (
    <div className="flex h-full" style={{ background: '#141414' }}>
      <div className="flex flex-col flex-1 min-w-0">

        {/* Top bar */}
        <div className="flex items-center justify-between px-7 py-[14px] border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
          <div className="relative">
            <button
              onClick={() => setShowDeleteConfirm(v => !v)}
              className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer transition-colors"
              style={{ background: showDeleteConfirm ? 'rgba(255,69,58,0.16)' : 'rgba(255,69,58,0.08)', color: '#ff8a7a' }}
            >
              <Trash2 size={13} /> Delete
            </button>
            {showDeleteConfirm && (
              <DeleteConfirm onConfirm={handleDeleteConfirm} onCancel={() => setShowDeleteConfirm(false)} />
            )}
          </div>

          <div className="flex items-center gap-[10px]">
            {isEditing ? (
              <>
                <button
                  onClick={handleCancelEdit}
                  className="text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer hover:bg-white/10"
                  style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)' }}
                >
                  Cancel
                </button>
                <button
                  onClick={handleSave}
                  disabled={saveMutation.isPending}
                  className="text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer disabled:opacity-50"
                  style={{ background: 'rgba(125,107,255,0.85)', color: '#fff' }}
                >
                  {saveMutation.isPending ? 'Saving…' : 'Save'}
                </button>
              </>
            ) : (
              <>
                {hasNotes && (
                  <>
                    {generateMutation.isPending ? (
                      <button
                        onClick={() => generateMutation.reset()}
                        title="Stop regenerating"
                        className="flex items-center justify-center rounded-[9px] border-none cursor-pointer hover:bg-white/10"
                        style={{ background: 'rgba(255,69,58,0.08)', color: '#ff453a', width: 32, height: 32 }}
                      >
                        <Square size={12} fill="#ff453a" />
                      </button>
                    ) : (
                      <button
                        onClick={() => { justGenerated.current = true; generateMutation.mutate() }}
                        title="Regenerate notes"
                        className="flex items-center justify-center rounded-[9px] border-none cursor-pointer hover:bg-white/10"
                        style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.55)', width: 32, height: 32 }}
                      >
                        <RefreshCw size={14} />
                      </button>
                    )}
                    <button
                      onClick={handleEdit}
                      className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer hover:bg-white/10"
                      style={{ background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.75)' }}
                    >
                      <Pencil size={13} /> Edit
                    </button>
                  </>
                )}
                <button
                  onClick={() => navigator.clipboard.writeText(markdown ?? meeting?.title ?? '')}
                  className="flex items-center gap-[7px] text-[13px] font-medium px-[14px] py-[7px] rounded-[9px] border-none cursor-pointer hover:bg-white/10"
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
              </>
            )}
          </div>
        </div>

        {/* Document body */}
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-[760px] mx-auto px-8 pt-10 pb-20">
            {titleEditing ? (
              <input
                autoFocus
                value={titleDraft}
                onChange={e => setTitleDraft(e.target.value)}
                onBlur={commitTitle}
                onKeyDown={e => { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') setTitleEditing(false) }}
                className="text-[30px] font-bold tracking-tight leading-[1.2] bg-transparent border-none outline-none w-full"
                style={{ color: '#fff', borderBottom: '1px solid rgba(255,255,255,0.2)', padding: '0 0 2px' }}
              />
            ) : (
              <h1
                className="text-[30px] font-bold tracking-tight leading-[1.2] m-0 cursor-text group"
                title="Click to rename"
                onClick={() => { setTitleDraft(meeting?.title ?? ''); setTitleEditing(true) }}
              >
                {meeting?.title ?? 'Untitled Meeting'}
                <Pencil size={14} className="inline-block ml-2 opacity-0 group-hover:opacity-30 transition-opacity align-middle" />
              </h1>
            )}
            <div className="text-[13.5px] mt-2" style={{ color: 'rgba(255,255,255,0.38)' }}>
              {[dateStr, hasTranscript ? `${meeting!.transcripts.length} segments` : ''].filter(Boolean).join(' · ')}
            </div>

            {/* Tabs */}
            <div className="flex gap-1 mt-6 border-b" style={{ borderColor: 'rgba(255,255,255,0.07)' }}>
              {TABS.map(tab => (
                <button key={tab} onClick={() => setActiveTab(tab)}
                  className={cn('text-[13.5px] font-[550] px-[14px] py-[10px] border-none cursor-pointer bg-transparent transition-colors -mb-px border-b-2', activeTab === tab ? 'border-[#7d6bff]' : 'border-transparent')}
                  style={{ color: activeTab === tab ? '#fff' : 'rgba(255,255,255,0.42)' }}>
                  {tab}
                </button>
              ))}
            </div>

            {/* Notes tab */}
            {activeTab === 'Notes' && (
              <div className="mt-8">
                {summaryLoading ? (
                  <div className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Loading…</div>
                ) : hasNotes ? (
                  isEditing ? (
                    <textarea
                      ref={editRef}
                      value={editDraft}
                      onChange={e => setEditDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Escape') handleCancelEdit()
                        if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleSave() }
                      }}
                      className="w-full resize-none outline-none border-none text-[14px] leading-[1.75]"
                      style={{
                        background: 'transparent',
                        color: 'rgba(255,255,255,0.78)',
                        fontFamily: "'SF Mono', 'Menlo', 'Monaco', 'Consolas', monospace",
                        minHeight: 400,
                        caretColor: '#7d6bff',
                      }}
                      spellCheck={false}
                    />
                  ) : (
                    <div className="prose-dark flex flex-col gap-1">
                      {splitSections(preprocess(displayedMarkdown || markdown!)).map(section => (
                        <CollapsibleSection
                          key={section.key}
                          title={section.title}
                          collapsed={collapsedSections.has(section.key)}
                          onToggle={() => setCollapsedSections(prev => {
                            const next = new Set(prev)
                            if (next.has(section.key)) next.delete(section.key)
                            else next.add(section.key)
                            return next
                          })}
                        >
                          <ReactMarkdown components={mdComponents}>{section.body}</ReactMarkdown>
                        </CollapsibleSection>
                      ))}
                    </div>
                  )
                ) : showProgress ? (
                  <NotesProgress
                    meetingId={meetingId}
                    onDone={handleProgressDone}
                    onError={handleProgressError}
                    onCancel={() => { setGenerationCancelled(true); generateMutation.reset() }}
                  />
                ) : likelyProcessing ? (
                  <div className="mt-10 flex flex-col gap-3 animate-pulse">
                    <div className="h-4 rounded-md" style={{ width: '58%', background: 'rgba(255,255,255,0.07)' }} />
                    <div className="h-3 rounded-md" style={{ width: '82%', background: 'rgba(255,255,255,0.04)' }} />
                    <div className="h-3 rounded-md" style={{ width: '73%', background: 'rgba(255,255,255,0.04)' }} />
                    <div className="h-3 rounded-md mt-2" style={{ width: '88%', background: 'rgba(255,255,255,0.04)' }} />
                    <div className="h-3 rounded-md" style={{ width: '65%', background: 'rgba(255,255,255,0.04)' }} />
                    <div className="h-3 rounded-md" style={{ width: '77%', background: 'rgba(255,255,255,0.04)' }} />
                    <div className="mt-4 flex items-center gap-2">
                      <div className="w-[7px] h-[7px] rounded-full animate-bounce" style={{ background: '#7d6bff', animationDelay: '0s', animationDuration: '0.85s' }} />
                      <div className="w-[7px] h-[7px] rounded-full animate-bounce" style={{ background: '#7d6bff', animationDelay: '0.18s', animationDuration: '0.85s' }} />
                      <div className="w-[7px] h-[7px] rounded-full animate-bounce" style={{ background: '#7d6bff', animationDelay: '0.36s', animationDuration: '0.85s' }} />
                      <span className="text-[13px] ml-1" style={{ color: 'rgba(255,255,255,0.3)' }}>Saving transcript…</span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col items-start gap-5 mt-2">
                    <p className="text-[15px] leading-relaxed m-0" style={{ color: 'rgba(255,255,255,0.4)' }}>
                      {!hasTranscript ? 'No transcript yet — start a recording or import an audio file.'
                        : notesStatus === 'failed' ? 'Notes generation failed.'
                        : notesStatus === 'completed' ? 'Notes were generated but could not be loaded. Please regenerate.'
                        : 'No notes yet.'}
                    </p>
                    {hasTranscript && (
                      <button onClick={() => { justGenerated.current = true; generateMutation.mutate() }} disabled={generateMutation.isPending}
                        className="flex items-center gap-2 text-[14px] font-semibold px-5 py-[10px] rounded-xl border-none cursor-pointer hover:opacity-90 disabled:opacity-50"
                        style={{ background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}>
                        <Sparkles size={15} />
                        {generateMutation.isPending ? 'Generating…' : 'Generate Notes'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Your Notes — verbatim, always shown if non-empty */}
            {activeTab === 'Notes' && meeting?.user_notes?.trim() && (
              <div className="mt-10">
                <div className="flex items-center gap-3 mb-4">
                  <div className="flex-1 h-px" style={{ background: 'rgba(255,255,255,0.07)' }} />
                  <span className="text-[11px] font-semibold tracking-widest uppercase flex-shrink-0" style={{ color: 'rgba(255,255,255,0.25)' }}>
                    Your Notes
                  </span>
                  <div className="flex-1 h-px" style={{ background: 'rgba(255,255,255,0.07)' }} />
                </div>
                <pre
                  className="text-[13.5px] leading-[1.8] m-0 whitespace-pre-wrap break-words"
                  style={{
                    fontFamily: 'inherit',
                    color: 'rgba(255,255,255,0.6)',
                    background: 'rgba(255,255,255,0.03)',
                    borderRadius: 12,
                    padding: '14px 18px',
                    border: '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  {meeting.user_notes.trim()}
                </pre>
              </div>
            )}

            {/* Transcript tab */}
            {activeTab === 'Transcript' && (
              <div className="mt-6">
                {!hasTranscript && likelyProcessing ? (
                  <div className="flex flex-col animate-pulse">
                    <div className="flex items-center gap-2 mb-5">
                      <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: '#7d6bff' }} />
                      <span className="text-[13px]" style={{ color: 'rgba(255,255,255,0.35)' }}>Saving transcript…</span>
                    </div>
                    {[72, 91, 58, 84, 67, 79].map((w, i) => (
                      <div key={i} className="flex gap-5 py-[14px] border-b" style={{ borderColor: 'rgba(255,255,255,0.04)' }}>
                        <div className="h-3 rounded flex-none" style={{ width: 48, background: 'rgba(255,255,255,0.06)' }} />
                        <div className="h-3 rounded" style={{ width: `${w}%`, background: 'rgba(255,255,255,0.05)' }} />
                      </div>
                    ))}
                  </div>
                ) : !hasTranscript ? (
                  <p className="text-[14px]" style={{ color: 'rgba(255,255,255,0.35)' }}>No transcript recorded.</p>
                ) : (() => {
                  const q = transcriptSearch.trim().toLowerCase()
                  const segments = meeting!.transcripts
                  const filtered = q
                    ? segments.filter(s => s.text.toLowerCase().includes(q))
                    : segments

                  function highlight(text: string) {
                    if (!q) return <>{text}</>
                    const idx = text.toLowerCase().indexOf(q)
                    if (idx === -1) return <>{text}</>
                    return (
                      <>
                        {text.slice(0, idx)}
                        <mark style={{ background: 'rgba(125,107,255,0.35)', color: '#fff', borderRadius: 3, padding: '0 2px' }}>
                          {text.slice(idx, idx + q.length)}
                        </mark>
                        {text.slice(idx + q.length)}
                      </>
                    )
                  }

                  return (
                    <>
                      {/* Search bar */}
                      <div className="relative mb-5">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'rgba(255,255,255,0.3)' }} />
                        <input
                          type="text"
                          value={transcriptSearch}
                          onChange={e => setTranscriptSearch(e.target.value)}
                          placeholder="Search transcript…"
                          className="w-full text-[13.5px] pl-9 pr-9 py-[9px] rounded-[10px] border-none outline-none"
                          style={{ background: 'rgba(255,255,255,0.05)', color: '#fff', caretColor: '#7d6bff' }}
                        />
                        {transcriptSearch && (
                          <button
                            onClick={() => setTranscriptSearch('')}
                            className="absolute right-3 top-1/2 -translate-y-1/2 border-none bg-transparent cursor-pointer p-0"
                            style={{ color: 'rgba(255,255,255,0.35)' }}
                          >
                            <X size={13} />
                          </button>
                        )}
                      </div>

                      {/* Segment count */}
                      <div className="text-[11.5px] mb-4" style={{ color: 'rgba(255,255,255,0.28)' }}>
                        {q ? `${filtered.length} of ${segments.length} segments` : `${segments.length} segments`}
                      </div>

                      {/* Segments */}
                      <div className="flex flex-col">
                        {filtered.length === 0 ? (
                          <p className="text-[13.5px] py-4" style={{ color: 'rgba(255,255,255,0.3)' }}>
                            No results for &ldquo;{transcriptSearch}&rdquo;
                          </p>
                        ) : filtered.map((seg, i) => (
                          <div
                            key={seg.id ?? i}
                            className="flex gap-5 py-[14px] border-b"
                            style={{ borderColor: 'rgba(255,255,255,0.04)' }}
                          >
                            <span
                              className="text-[11px] font-mono tabular-nums flex-none mt-[3px] select-none"
                              style={{ color: 'rgba(255,255,255,0.32)', minWidth: 62 }}
                            >
                              {fmtTimestamp(seg.timestamp ?? '')}
                            </span>
                            <p className="text-[14px] leading-[1.7] m-0 flex-1" style={{ color: 'rgba(255,255,255,0.82)' }}>
                              {highlight(seg.text)}
                            </p>
                          </div>
                        ))}
                      </div>
                    </>
                  )
                })()}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
