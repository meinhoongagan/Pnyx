import { useState, useRef, useEffect, useCallback } from 'react'
import { Send, X, Columns2, Maximize2, MessageCircle } from 'lucide-react'
import { useRouterState } from '@tanstack/react-router'
import { streamText } from '@/lib/api'
import { useRecording } from '@/contexts/RecordingContext'

type ViewMode = 'floating' | 'sidebar' | 'fullscreen'
interface Message { role: 'user' | 'ai'; text: string }

const QUICK_QUESTIONS = ['Summarize recent decisions', 'What were the key outcomes?', 'Any open questions?']
const MODE_KEY = 'pnyx_ask_ai_mode'
const FLOAT_H = 420
const FLOAT_W = 340
const SIDEBAR_DEFAULT = 340
const EASING = 'cubic-bezier(0.4,0,0.2,1)'
const TRANSITION = `top .38s ${EASING},left .38s ${EASING},width .38s ${EASING},height .38s ${EASING},border-radius .35s ease,box-shadow .3s ease`

// ── Resize hooks ─────────────────────────────────────────────────────────────

function useSidebarResize(onFullscreen: () => void, onDrag: (d: boolean) => void) {
  const [width, setWidth] = useState(SIDEBAR_DEFAULT)
  const active = useRef(false)
  const startX = useRef(0)
  const startW = useRef(SIDEBAR_DEFAULT)

  useEffect(() => {
    const release = () => { active.current = false; onDrag(false); document.body.style.userSelect = ''; document.body.style.cursor = '' }
    const onMove = (e: MouseEvent) => {
      if (!active.current) return
      const newW = Math.max(280, startW.current + (startX.current - e.clientX))
      // only outward (leftward) drag can escalate to fullscreen
      if (e.clientX < startX.current && newW > window.innerWidth * 0.65) { onFullscreen(); release(); return }
      setWidth(newW)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', release)
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', release) }
  }, [onFullscreen, onDrag])

  const onDragStart = useCallback((e: React.MouseEvent) => {
    active.current = true; startX.current = e.clientX; startW.current = width
    onDrag(true); document.body.style.userSelect = 'none'; document.body.style.cursor = 'ew-resize'
  }, [width, onDrag])

  return { width, onDragStart }
}

function useFloatingResize(onSidebar: () => void, onFullscreen: () => void, onDrag: (d: boolean) => void) {
  const [size, setSize] = useState({ h: FLOAT_H, w: FLOAT_W })
  const edge = useRef<'top' | 'left' | null>(null)
  const start = useRef({ x: 0, y: 0, h: FLOAT_H, w: FLOAT_W })

  useEffect(() => {
    const release = () => { edge.current = null; onDrag(false); document.body.style.userSelect = ''; document.body.style.cursor = '' }
    const onMove = (e: MouseEvent) => {
      if (!edge.current) return
      if (edge.current === 'top') {
        const newH = Math.max(280, start.current.h + (start.current.y - e.clientY))
        // only upward (outward) drag triggers sidebar
        if (e.clientY < start.current.y && newH > window.innerHeight * 0.65) { onSidebar(); release(); return }
        setSize(s => ({ ...s, h: newH }))
      } else {
        const newW = Math.max(280, start.current.w + (start.current.x - e.clientX))
        // only leftward (outward) drag triggers fullscreen
        if (e.clientX < start.current.x && newW > window.innerWidth * 0.45) { onFullscreen(); release(); return }
        setSize(s => ({ ...s, w: newW }))
      }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', release)
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', release) }
  }, [onSidebar, onFullscreen, onDrag])

  const onTopDrag = useCallback((e: React.MouseEvent) => {
    edge.current = 'top'; start.current = { x: e.clientX, y: e.clientY, h: size.h, w: size.w }
    onDrag(true); document.body.style.userSelect = 'none'; document.body.style.cursor = 'ns-resize'
  }, [size, onDrag])

  const onLeftDrag = useCallback((e: React.MouseEvent) => {
    edge.current = 'left'; start.current = { x: e.clientX, y: e.clientY, h: size.h, w: size.w }
    onDrag(true); document.body.style.userSelect = 'none'; document.body.style.cursor = 'ew-resize'
  }, [size, onDrag])

  return { size, onTopDrag, onLeftDrag }
}

// ── Panel geometry: all modes expressed as top/left px so CSS can tween ──────

function dims(mode: ViewMode, sw: number, fs: { w: number; h: number }) {
  const vw = window.innerWidth, vh = window.innerHeight
  if (mode === 'sidebar') return { top: 0, left: vw - sw, width: sw, height: vh, br: '14px 0 0 14px' }
  if (mode === 'fullscreen') {
    const w = Math.min(960, vw - 48), h = Math.min(760, Math.floor(vh * 0.9))
    return { top: Math.floor((vh - h) / 2), left: Math.floor((vw - w) / 2), width: w, height: h, br: 24 }
  }
  return { top: vh - 68 - fs.h, left: vw - 20 - fs.w, width: fs.w, height: fs.h, br: 18 }
}

// ── Shared panel content ──────────────────────────────────────────────────────

interface PanelProps { meetingId: string; liveContext?: string; mode: ViewMode; onModeChange: (m: ViewMode) => void; onClose: () => void }

function PanelContent({ meetingId, liveContext, mode, onModeChange, onClose }: PanelProps) {
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [isAsking, setIsAsking] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => { setTimeout(() => inputRef.current?.focus(), 80) }, [])
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages])

  async function handleAsk() {
    if (!input.trim() || isAsking) return
    const q = input.trim()
    setMessages(p => [...p, { role: 'user', text: q }, { role: 'ai', text: '' }])
    setInput(''); setIsAsking(true)
    try {
      let ans = ''
      const payload: Record<string, unknown> = { meeting_id: meetingId, question: q }
      // During live recording the transcript is only in memory — pass it directly
      // so the backend doesn't have to hit the DB (where nothing is saved yet).
      if (liveContext) payload.context_text = liveContext
      for await (const c of streamText('/chat-meeting', payload)) {
        ans += c
        setMessages(p => { const u = [...p]; u[u.length - 1] = { role: 'ai', text: ans }; return u })
      }
    } catch {
      setMessages(p => { const u = [...p]; u[u.length - 1] = { role: 'ai', text: "Couldn't reach AI." }; return u })
    } finally { setIsAsking(false) }
  }

  const MODES: ViewMode[] = ['floating', 'sidebar', 'fullscreen']
  const Icons: Record<ViewMode, React.ReactNode> = { floating: <MessageCircle size={13} />, sidebar: <Columns2 size={13} />, fullscreen: <Maximize2 size={13} /> }

  return (
    <>
      <div className="flex items-center gap-2 px-4 py-3 border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 3l1.9 5.6L19.5 9l-4.5 3.4L16.5 18 12 14.7 7.5 18l1.5-5.6L4.5 9l5.6-.4L12 3z" fill="#7d6bff" /></svg>
        <span className="text-[13px] font-semibold flex-1">Ask Pnyx</span>
        <span className="text-[11px] px-2 py-0.5 rounded-full mr-1" style={{ background: 'rgba(125,107,255,0.12)', color: '#9b8cff' }}>
          {meetingId === 'cross' ? 'All meetings' : 'This meeting'}
        </span>
        <div className="flex items-center gap-0.5 mr-1">
          {MODES.map(m => (
            <button key={m} onClick={() => onModeChange(m)} title={m}
              className="flex items-center justify-center rounded border-none cursor-pointer"
              style={{ width: 24, height: 24, background: mode === m ? 'rgba(125,107,255,0.22)' : 'transparent', color: mode === m ? '#9b8cff' : 'rgba(255,255,255,0.3)' }}>
              {Icons[m]}
            </button>
          ))}
        </div>
        <button onClick={onClose} className="bg-transparent border-none cursor-pointer hover:opacity-60" style={{ color: 'rgba(255,255,255,0.4)' }}><X size={14} /></button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-2">
        {messages.length === 0 ? (
          <div className="flex flex-col gap-2 mt-2">
            <p className="text-[12px] m-0" style={{ color: 'rgba(255,255,255,0.3)' }}>Ask anything about your meetings</p>
            {QUICK_QUESTIONS.map(q => (
              <button key={q} onClick={() => setInput(q)} className="text-[12px] px-3 py-2 rounded-lg border-none cursor-pointer text-left hover:bg-white/10"
                style={{ background: 'rgba(255,255,255,0.04)', color: 'rgba(255,255,255,0.55)' }}>{q}</button>
            ))}
          </div>
        ) : messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className="max-w-[90%] text-[12.5px] leading-relaxed px-3 py-2 rounded-xl"
              style={msg.role === 'user' ? { background: 'rgba(125,107,255,0.22)', color: '#fff' } : { color: 'rgba(255,255,255,0.78)', background: 'rgba(255,255,255,0.04)' }}>
              {msg.text || (isAsking && i === messages.length - 1 ? 'Thinking…' : '')}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="px-3 pb-3 pt-2 border-t flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
        <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'rgba(255,255,255,0.06)' }}>
          <input ref={inputRef} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleAsk()}
            placeholder="Ask a question…" className="flex-1 bg-transparent border-none outline-none text-[12.5px]" style={{ color: '#fff' }} />
          <button onClick={handleAsk} disabled={!input.trim() || isAsking}
            className="flex items-center justify-center rounded-lg border-none cursor-pointer disabled:opacity-30"
            style={{ width: 24, height: 24, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', flexShrink: 0 }}>
            <Send size={11} color="#fff" />
          </button>
        </div>
      </div>
    </>
  )
}

const HSTYLE: React.CSSProperties = { position: 'absolute', zIndex: 10, background: 'transparent' }
const TopHandle = ({ onDrag }: { onDrag: (e: React.MouseEvent) => void }) =>
  <div onMouseDown={onDrag} style={{ ...HSTYLE, top: 0, left: 8, right: 8, height: 6, cursor: 'ns-resize' }} />
const LeftHandle = ({ onDrag }: { onDrag: (e: React.MouseEvent) => void }) =>
  <div onMouseDown={onDrag} style={{ ...HSTYLE, top: 8, left: 0, bottom: 8, width: 6, cursor: 'ew-resize' }} />

function useActiveMeetingId() {
  const loc = useRouterState({ select: s => s.location.pathname })
  const { meetingId } = useRecording()
  return meetingId ?? loc.match(/\/meeting\/([^/]+)/)?.[1] ?? 'cross'
}

function useLiveContext(): string | undefined {
  const { transcript, status } = useRecording()
  if (status !== 'recording' && status !== 'paused') return undefined
  const text = transcript
    .filter(l => !l.partial && l.text.trim())
    .map(l => l.text)
    .join('\n')
  return text || undefined
}

// ── Main export ──────────────────────────────────────────────────────────────

export function FloatingAskAI() {
  const [open, setOpen] = useState(false)
  const [mode, setModeRaw] = useState<ViewMode>(() => (localStorage.getItem(MODE_KEY) as ViewMode) ?? 'floating')
  const [dragging, setDragging] = useState(false)
  const meetingId = useActiveMeetingId()

  const setMode = useCallback((m: ViewMode) => { setModeRaw(m); localStorage.setItem(MODE_KEY, m) }, [])
  const toFull = useCallback(() => setMode('fullscreen'), [setMode])
  const toSide = useCallback(() => setMode('sidebar'), [setMode])

  const liveContext = useLiveContext()
  const { width: sw, onDragStart: sideDrag } = useSidebarResize(toFull, setDragging)
  const { size: fs, onTopDrag, onLeftDrag } = useFloatingResize(toSide, toFull, setDragging)

  const d = dims(mode, sw, fs)

  const panelStyle: React.CSSProperties = {
    display: 'flex', flexDirection: 'column', overflow: 'hidden',
    background: 'rgba(22,20,32,0.97)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)',
    // geometry — all expressed as px so CSS can animate between modes
    position: 'fixed', zIndex: 50,
    top: d.top, left: d.left, width: d.width, height: d.height, borderRadius: d.br,
    border: mode === 'fullscreen' ? '1px solid rgba(125,107,255,0.25)' : '1px solid rgba(125,107,255,0.18)',
    boxShadow: mode === 'sidebar' ? '-8px 0 32px rgba(0,0,0,0.4)' : mode === 'fullscreen' ? '0 48px 120px rgba(0,0,0,0.7)' : '0 20px 60px rgba(0,0,0,0.5)',
    // transitions only fire between mode changes, not during drag
    transition: dragging ? 'none' : TRANSITION,
  }

  return (
    <>
      {open && (
        <div style={panelStyle}>
          {mode === 'floating' && <TopHandle onDrag={onTopDrag} />}
          {mode === 'floating' && <LeftHandle onDrag={onLeftDrag} />}
          {mode === 'sidebar' && <LeftHandle onDrag={sideDrag} />}
          <PanelContent meetingId={meetingId} liveContext={liveContext} mode={mode} onModeChange={setMode} onClose={() => setOpen(false)} />
        </div>
      )}
      <button onClick={() => setOpen(o => !o)}
        className="fixed bottom-5 right-5 z-50 flex items-center gap-2 px-4 py-2.5 rounded-full border-none cursor-pointer shadow-lg hover:brightness-110"
        style={{ background: open ? 'rgba(125,107,255,0.35)' : 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff', transition: 'background .2s ease' }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 3l1.9 5.6L19.5 9l-4.5 3.4L16.5 18 12 14.7 7.5 18l1.5-5.6L4.5 9l5.6-.4L12 3z" fill="#fff" /></svg>
        <span className="text-[13px] font-medium">{open ? 'Close' : 'Ask AI'}</span>
      </button>
    </>
  )
}
