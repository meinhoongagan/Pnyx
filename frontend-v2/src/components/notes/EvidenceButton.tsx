import { useState, useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export function EvidenceButton({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  return (
    <span ref={ref} data-evidence-btn className="relative inline-flex items-center" style={{ verticalAlign: 'middle' }}>
      <button
        onClick={() => setOpen(o => !o)}
        title="Source evidence"
        className="inline-flex items-center justify-center rounded-full border-none cursor-pointer font-medium ml-[5px]"
        style={{
          fontSize: 10, lineHeight: 1, width: 16, height: 16, flexShrink: 0, transition: 'background 0.15s',
          background: open ? 'rgba(125,107,255,0.32)' : 'rgba(125,107,255,0.14)',
          color: open ? '#c5b8ff' : '#9b8cff',
        }}
      >
        ⓘ
      </button>
      {open && (
        <span
          className="absolute z-50 rounded-xl shadow-xl"
          style={{
            left: '50%', top: '100%', transform: 'translateX(-50%)', marginTop: 8, width: 320,
            background: 'rgba(28,24,40,0.97)', border: '1px solid rgba(125,107,255,0.22)',
            padding: '12px 14px', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)',
          }}
        >
          <p className="text-[11px] font-semibold uppercase tracking-wider mb-[6px] m-0" style={{ color: 'rgba(125,107,255,0.85)' }}>
            Source Evidence
          </p>
          <p className="text-[12.5px] leading-relaxed italic m-0" style={{ color: 'rgba(255,255,255,0.55)' }}>
            {children}
          </p>
        </span>
      )}
    </span>
  )
}
