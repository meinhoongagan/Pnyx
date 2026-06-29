import { useState } from 'react'
import { ChevronRight, Send } from 'lucide-react'
import { streamText } from '@/lib/api'

interface Props {
  meetingId: string
  onClose: () => void
}

const QUICK_QUESTIONS = [
  'What were the key decisions?',
  'List all action items',
  'What were the main risks?',
]

export function NotesChatPanel({ meetingId, onClose }: Props) {
  const [chatInput, setChatInput] = useState('')
  const [messages, setMessages] = useState<{ role: 'user' | 'ai'; text: string }[]>([])
  const [isAsking, setIsAsking] = useState(false)

  async function handleAsk() {
    if (!chatInput.trim() || isAsking) return
    const q = chatInput.trim()
    setMessages(prev => [...prev, { role: 'user', text: q }, { role: 'ai', text: '' }])
    setChatInput('')
    setIsAsking(true)
    try {
      let answer = ''
      for await (const chunk of streamText('/chat-meeting', { meeting_id: meetingId, question: q })) {
        answer += chunk
        setMessages(prev => { const u = [...prev]; u[u.length - 1] = { role: 'ai', text: answer }; return u })
      }
    } catch {
      setMessages(prev => { const u = [...prev]; u[u.length - 1] = { role: 'ai', text: "Sorry, couldn't answer that. Try again." }; return u })
    } finally {
      setIsAsking(false)
    }
  }

  return (
    <aside
      className="flex flex-col flex-none border-l"
      style={{ width: 300, background: 'rgba(20,18,28,0.7)', backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)', borderColor: 'rgba(255,255,255,0.06)' }}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-[18px] py-[13px] border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <path d="M12 3l1.9 5.6L19.5 9l-4.5 3.4L16.5 18 12 14.7 7.5 18l1.5-5.6L4.5 9l5.6-.4L12 3z" fill="#7d6bff" />
        </svg>
        <span className="text-[13.5px] font-semibold flex-1">Ask Pnyx</span>
        <button
          onClick={onClose}
          className="flex items-center justify-center rounded-lg bg-transparent border-none cursor-pointer hover:bg-white/5"
          style={{ width: 26, height: 26, color: 'rgba(255,255,255,0.35)' }}
        >
          <ChevronRight size={15} />
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-4 flex flex-col gap-3">
        {messages.length === 0 && (
          <div className="text-center mt-4">
            <p className="text-[12.5px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.28)' }}>Ask anything about this meeting.</p>
            <div className="flex flex-col gap-2 mt-4">
              {QUICK_QUESTIONS.map(q => (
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
        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className="max-w-[92%] text-[13px] leading-relaxed"
              style={msg.role === 'user'
                ? { background: 'rgba(125,107,255,0.2)', color: '#fff', borderRadius: '14px 14px 4px 14px', padding: '9px 12px' }
                : { color: 'rgba(255,255,255,0.78)', borderRadius: '4px 14px 14px 14px', background: 'rgba(255,255,255,0.04)', padding: '10px 13px' }}
            >
              {msg.text || (isAsking && i === messages.length - 1 ? 'Thinking…' : '')}
            </div>
          </div>
        ))}
      </div>

      {/* Input */}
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
  )
}
