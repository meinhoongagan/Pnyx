import { useState, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Upload, Send, X, FileAudio } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, streamText } from '@/lib/api'

function useNextCalendarEvent() {
  return useQuery({
    queryKey: ['calendar-next'],
    queryFn: () => api.get<{ title: string; start_time: string } | null>('/api/calendar/next-event'),
    retry: false,
    staleTime: 60_000,
  })
}

export function HomePage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [chatInput, setChatInput] = useState('')
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'ai'; text: string }[]>([])
  const [isAsking, setIsAsking] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const { data: nextEvent } = useNextCalendarEvent()

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })

  async function handleAsk() {
    if (!chatInput.trim() || isAsking) return
    const q = chatInput.trim()
    setChatMessages(prev => [...prev, { role: 'user', text: q }, { role: 'ai', text: '' }])
    setChatInput('')
    setIsAsking(true)
    try {
      let answer = ''
      for await (const chunk of streamText('/chat-meeting', { meeting_id: 'cross', question: q })) {
        answer += chunk
        setChatMessages(prev => { const u = [...prev]; u[u.length - 1] = { role: 'ai', text: answer }; return u })
      }
    } catch {
      setChatMessages(prev => { const u = [...prev]; u[u.length - 1] = { role: 'ai', text: 'Could not answer. Try again.' }; return u })
    } finally {
      setIsAsking(false)
    }
  }

  return (
    <div
      className="flex flex-col h-full items-center justify-center relative"
      style={{ background: 'radial-gradient(120% 90% at 50% 8%, rgba(99,82,237,0.07), rgba(15,15,15,0) 55%), #0f0f0f' }}
    >
      {/* Date + next event */}
      <div className="flex flex-col items-center gap-3 mb-10">
        <span className="text-[13px] font-medium tracking-wide" style={{ color: 'rgba(255,255,255,0.5)' }}>{today}</span>
        {nextEvent && (
          <div className="flex items-center gap-2 rounded-full px-[14px] py-[7px] border" style={{ background: 'rgba(255,255,255,0.04)', borderColor: 'rgba(255,255,255,0.05)' }}>
            <span className="w-[7px] h-[7px] rounded-full flex-none" style={{ background: '#febc2e' }} />
            <span className="text-[12.5px]" style={{ color: 'rgba(255,255,255,0.6)' }}>
              <span style={{ color: 'rgba(255,255,255,0.42)' }}>Next: </span>
              {nextEvent.title} at {new Date(nextEvent.start_time).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
            </span>
          </div>
        )}
      </div>

      {/* Logo */}
      <div className="mb-[30px] animate-float" style={{ filter: 'drop-shadow(0 20px 40px rgba(99,82,237,0.35))' }}>
        <img src="/pnyx-logo.svg" alt="Pnyx" className="object-contain" style={{ width: 120, height: 120 }} />
      </div>

      <h1 className="text-[27px] font-semibold tracking-tight mb-[10px]">Ready when you are</h1>
      <p className="text-[15px] leading-relaxed mb-9 text-center max-w-[340px]" style={{ color: 'rgba(255,255,255,0.45)' }}>
        Pnyx listens, transcribes, and turns your conversations into clean notes and action items.
      </p>

      {/* Start meeting */}
      <button
        onClick={() => navigate({ to: '/recording' })}
        className="flex items-center gap-[10px] text-white border-none font-semibold text-[16px] tracking-tight px-[38px] py-[16px] rounded-full cursor-pointer animate-pulse-glow transition-all hover:brightness-110 hover:-translate-y-px"
        style={{ background: 'linear-gradient(145deg,#7d6bff,#5b46e0)' }}
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
          <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" fill="#fff" />
          <path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
        </svg>
        Start Meeting
      </button>

      <button
        onClick={() => setShowImport(true)}
        className="flex items-center gap-[6px] mt-5 cursor-pointer transition-opacity hover:opacity-80 bg-transparent border-none"
        style={{ color: 'rgba(255,255,255,0.5)' }}
      >
        <Upload size={14} />
        <span className="text-[13.5px]">Import Recording</span>
      </button>

      {/* Past meetings AI chat */}
      <div className="absolute bottom-0 left-0 right-0 border-t" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
        {chatMessages.length > 0 && (
          <div className="max-h-[180px] overflow-y-auto px-6 py-4 flex flex-col gap-3">
            {chatMessages.map((msg, i) => (
              <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className="max-w-[70%] text-[13px] leading-relaxed px-[13px] py-[9px]"
                  style={msg.role === 'user'
                    ? { background: 'rgba(125,107,255,0.18)', color: '#fff', borderRadius: '14px 14px 4px 14px' }
                    : { color: 'rgba(255,255,255,0.82)' }
                  }
                >
                  {msg.text || (isAsking && i === chatMessages.length - 1 ? '…' : '')}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-3 px-6 py-4">
          <div className="flex items-center gap-2 flex-1 rounded-xl px-[14px] py-[11px]" style={{ background: 'rgba(255,255,255,0.05)' }}>
            <input
              value={chatInput}
              onChange={e => setChatInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleAsk()}
              placeholder="Ask about your past meetings…"
              className="flex-1 bg-transparent border-none outline-none text-[13.5px]"
              style={{ color: '#fff' }}
            />
            <button
              onClick={handleAsk}
              disabled={!chatInput.trim() || isAsking}
              className="flex items-center justify-center rounded-lg flex-none cursor-pointer border-none transition-opacity hover:opacity-80 disabled:opacity-40"
              style={{ width: 28, height: 28, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)' }}
            >
              <Send size={13} color="#fff" />
            </button>
          </div>
        </div>
      </div>

      {/* Import modal */}
      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImported={(id) => {
            queryClient.invalidateQueries({ queryKey: ['meetings'] })
            navigate({ to: '/meeting/$meetingId', params: { meetingId: id } })
          }}
        />
      )}
    </div>
  )
}

function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: (id: string) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  async function handleUpload() {
    if (!file) return
    setUploading(true)
    setProgress('Uploading…')
    setError('')

    try {
      const token = localStorage.getItem('google_id_token')
      const form = new FormData()
      form.append('file', file)
      if (title.trim()) form.append('title', title.trim())

      const res = await fetch(`${import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:5167'}/upload-meeting-recording`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail ?? `Upload failed (${res.status})`)
      }

      const data = await res.json()
      setProgress('Processing… this may take a minute.')
      onImported(data.meeting_id)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Upload failed')
      setUploading(false)
      setProgress('')
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(8px)' }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="rounded-2xl flex flex-col gap-5 p-7" style={{ width: 460, background: '#1c1c1e', border: '1px solid rgba(255,255,255,0.08)' }}>
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-semibold">Import Recording</h2>
          <button onClick={onClose} className="bg-transparent border-none cursor-pointer hover:opacity-60 transition-opacity" style={{ color: 'rgba(255,255,255,0.5)' }}>
            <X size={18} />
          </button>
        </div>

        {/* Drop zone */}
        <div
          className="flex flex-col items-center gap-3 py-8 rounded-xl border-2 border-dashed cursor-pointer transition-colors hover:border-purple-500/50"
          style={{ borderColor: file ? 'rgba(125,107,255,0.5)' : 'rgba(255,255,255,0.1)' }}
          onClick={() => inputRef.current?.click()}
        >
          <input
            ref={inputRef}
            type="file"
            accept="audio/*,video/*,.mp3,.mp4,.wav,.m4a,.webm,.ogg,.flac"
            className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) { setFile(f); setTitle(t => t || f.name.replace(/\.[^.]+$/, '')) } }}
          />
          <FileAudio size={32} style={{ color: file ? '#7d6bff' : 'rgba(255,255,255,0.25)' }} />
          {file ? (
            <div className="text-center">
              <p className="text-[13.5px] font-medium">{file.name}</p>
              <p className="text-[12px] mt-1" style={{ color: 'rgba(255,255,255,0.4)' }}>{(file.size / 1024 / 1024).toFixed(1)} MB</p>
            </div>
          ) : (
            <div className="text-center">
              <p className="text-[13.5px]" style={{ color: 'rgba(255,255,255,0.5)' }}>Click to choose an audio or video file</p>
              <p className="text-[12px] mt-1" style={{ color: 'rgba(255,255,255,0.3)' }}>MP3, MP4, WAV, M4A, WebM, OGG, FLAC</p>
            </div>
          )}
        </div>

        {/* Title */}
        <div>
          <label className="text-[12px] font-medium mb-1 block" style={{ color: 'rgba(255,255,255,0.5)' }}>Meeting title (optional)</label>
          <input
            value={title}
            onChange={e => setTitle(e.target.value)}
            placeholder="e.g. Q4 Planning Call"
            className="w-full rounded-xl text-[13.5px] px-4 py-2.5 border-none outline-none"
            style={{ background: 'rgba(255,255,255,0.06)', color: '#fff' }}
          />
        </div>

        {error && <p className="text-[13px]" style={{ color: '#ff8a7a' }}>{error}</p>}
        {progress && <p className="text-[13px]" style={{ color: '#7d6bff' }}>{progress}</p>}

        <button
          onClick={handleUpload}
          disabled={!file || uploading}
          className="flex items-center justify-center gap-2 text-[14px] font-semibold py-3 rounded-xl border-none cursor-pointer disabled:opacity-40"
          style={{ background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}
        >
          <Upload size={15} />
          {uploading ? progress || 'Uploading…' : 'Import & Transcribe'}
        </button>
      </div>
    </div>
  )
}
