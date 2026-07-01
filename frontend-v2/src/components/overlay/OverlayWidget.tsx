import { useEffect, useLayoutEffect, useReducer, useState } from 'react'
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

// Route actions through Rust so they reliably reach the main webview
async function sendAction(actionType: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('overlay_action', { action_type: actionType })
}

export function OverlayWidget() {
  const [state, setState] = useState<OverlayState>({ status: 'idle', startedAt: null, title: '' })
  const [, tick] = useReducer(x => x + 1, 0)

  // Run synchronously before first paint so no black flash from index.css
  useLayoutEffect(() => {
    document.documentElement.classList.add('pnyx-overlay')
    return () => document.documentElement.classList.remove('pnyx-overlay')
  }, [])

  useEffect(() => {
    if (!state.startedAt) return
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [state.startedAt])

  useEffect(() => {
    let unlisten: (() => void) | null = null
    import('@tauri-apps/api/event').then(({ listen, emit }) => {
      listen<Partial<OverlayState>>('overlay://state', (e) => {
        setState(prev => ({ ...prev, ...e.payload }))
      }).then(u => { unlisten = u })
      void emit('overlay://ready', null)
    })
    return () => { unlisten?.() }
  }, [])

  const elapsed = state.startedAt ? Math.floor((Date.now() - state.startedAt) / 1000) : 0
  const paused = state.status === 'paused'
  const accent = paused ? '#febc2e' : '#ff453a'

  const containerStyle: DragStyle = {
    position: 'fixed', inset: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: 'transparent',
    WebkitAppRegion: 'drag',
  }

  // Vertical pill
  const pillStyle: DragStyle = {
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0,
    padding: '10px 0 8px',
    width: 40,
    borderRadius: 20,
    background: 'rgba(16,14,24,0.96)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
    border: `1px solid ${paused ? 'rgba(254,188,46,0.25)' : 'rgba(255,69,58,0.22)'}`,
    boxShadow: '0 4px 24px rgba(0,0,0,0.55)',
    userSelect: 'none',
    WebkitAppRegion: 'drag',
  }

  function Btn({ onClick, title, children, tint }: {
    onClick: () => void; title: string; children: React.ReactNode; tint?: string
  }) {
    return (
      <div
        onClick={onClick}
        title={title}
        style={{
          width: 32, height: 28, borderRadius: 8,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer', color: tint ?? 'rgba(255,255,255,0.5)',
          background: 'transparent', flexShrink: 0,
          WebkitAppRegion: 'no-drag',
        } as DragStyle}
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
          <span style={{ width: 7, height: 7, borderRadius: '50%', background: accent, flexShrink: 0, marginBottom: 5 }} />
        ) : (
          <span className="animate-rec-pulse" style={{ width: 7, height: 7, borderRadius: '50%', background: accent, flexShrink: 0, marginBottom: 5 }} />
        )}

        {/* Timer */}
        <span style={{
          fontFamily: 'ui-monospace, monospace', fontSize: 11,
          color: 'rgba(255,255,255,0.75)', letterSpacing: '-0.3px',
          lineHeight: 1, marginBottom: 8,
        }}>
          {formatElapsed(elapsed)}
        </span>

        {/* Divider */}
        <span style={{ width: 20, height: 1, background: 'rgba(255,255,255,0.12)', flexShrink: 0, marginBottom: 4 }} />

        {/* Buttons — vertical stack */}
        <Btn onClick={async () => {
          const { invoke } = await import('@tauri-apps/api/core')
          await invoke('open_main_window')
        }} title="Open Pnyx">
          <ExternalLink size={12} />
        </Btn>

        {paused ? (
          <Btn onClick={() => void sendAction('resume')} title="Resume" tint="#30d158">
            <Play size={12} />
          </Btn>
        ) : (
          <Btn onClick={() => void sendAction('pause')} title="Pause">
            <Pause size={12} />
          </Btn>
        )}

        <Btn onClick={() => void sendAction('stop')} title="Stop" tint="#ff453a">
          <Square size={12} fill="#ff453a" />
        </Btn>
      </div>
    </div>
  )
}
