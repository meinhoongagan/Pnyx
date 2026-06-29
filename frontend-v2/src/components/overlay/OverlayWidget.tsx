import { useEffect, useReducer, useState } from 'react'
import { ExternalLink, Pause, Play, Square } from 'lucide-react'

type DragStyle = React.CSSProperties & { WebkitAppRegion?: string }

interface OverlayState {
  status: 'idle' | 'recording' | 'paused'
  startedAt: number | null
  title: string
}

function formatElapsed(secs: number): string {
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60
  const f = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${f(h)}:${f(m)}:${f(s)}` : `${f(m)}:${f(s)}`
}

async function emitAction(type: string) {
  const { emit } = await import('@tauri-apps/api/event')
  await emit('overlay://action', { type })
}

export function OverlayWidget() {
  const [state, setState] = useState<OverlayState>({ status: 'idle', startedAt: null, title: '' })
  const [, tick] = useReducer(x => x + 1, 0)

  // Make window background transparent
  useEffect(() => {
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  }, [])

  // Tick every second for timer
  useEffect(() => {
    if (!state.startedAt) return
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [state.startedAt])

  // Listen for state updates from main window
  useEffect(() => {
    let unlisten: (() => void) | null = null
    import('@tauri-apps/api/event').then(({ listen, emit }) => {
      listen<Partial<OverlayState>>('overlay://state', (e) => {
        setState(prev => ({ ...prev, ...e.payload }))
      }).then(u => { unlisten = u })
      // Tell main window we're ready — it will re-send current state
      void emit('overlay://ready', null)
    })
    return () => { unlisten?.() }
  }, [])

  const elapsed = state.startedAt ? Math.floor((Date.now() - state.startedAt) / 1000) : 0
  const paused = state.status === 'paused'

  const containerStyle: DragStyle = {
    position: 'fixed', inset: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent',
    WebkitAppRegion: 'drag',
  }

  const pillStyle: DragStyle = {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '6px 8px 6px 12px',
    borderRadius: 999,
    background: 'rgba(16,14,24,0.96)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
    border: `1px solid ${paused ? 'rgba(254,188,46,0.28)' : 'rgba(255,69,58,0.25)'}`,
    boxShadow: '0 4px 24px rgba(0,0,0,0.5)',
    userSelect: 'none',
    WebkitAppRegion: 'drag',
  }

  const btnAreaStyle: DragStyle = {
    display: 'flex', alignItems: 'center', gap: 1,
    WebkitAppRegion: 'no-drag',
  }

  function Btn({ onClick, title, children, tint }: {
    onClick: () => void; title: string; children: React.ReactNode; tint?: string
  }) {
    return (
      <div
        onClick={onClick}
        title={title}
        style={{
          width: 28, height: 28, borderRadius: 8, display: 'flex', alignItems: 'center',
          justifyContent: 'center', cursor: 'pointer', color: tint ?? 'rgba(255,255,255,0.55)',
          background: 'transparent', flexShrink: 0,
        }}
        onMouseEnter={e => (e.currentTarget.style.background = 'rgba(255,255,255,0.1)')}
        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
      >
        {children}
      </div>
    )
  }

  return (
    <div style={containerStyle}>
      <div style={pillStyle}>
        {/* Status dot */}
        {paused ? (
          <span style={{ width: 8, height: 8, borderRadius: 4, background: '#febc2e', flexShrink: 0 }} />
        ) : (
          <span className="animate-rec-pulse" style={{ width: 8, height: 8, borderRadius: 4, background: '#ff453a', flexShrink: 0 }} />
        )}

        {/* Timer */}
        <span style={{ fontFamily: 'monospace', fontSize: 13, color: 'rgba(255,255,255,0.82)', minWidth: 40, flexShrink: 0 }}>
          {formatElapsed(elapsed)}
        </span>

        {/* Divider */}
        <span style={{ width: 1, height: 16, background: 'rgba(255,255,255,0.1)', flexShrink: 0 }} />

        {/* Buttons */}
        <div style={btnAreaStyle}>
          <Btn onClick={async () => {
            const { invoke } = await import('@tauri-apps/api/core')
            await invoke('open_main_window')
          }} title="Open Pnyx">
            <ExternalLink size={13} />
          </Btn>

          {paused ? (
            <Btn onClick={() => void emitAction('resume')} title="Resume" tint="#30d158">
              <Play size={13} />
            </Btn>
          ) : (
            <Btn onClick={() => void emitAction('pause')} title="Pause">
              <Pause size={13} />
            </Btn>
          )}

          <Btn onClick={() => void emitAction('stop')} title="Stop" tint="#ff453a">
            <Square size={13} fill="#ff453a" />
          </Btn>
        </div>
      </div>
    </div>
  )
}
