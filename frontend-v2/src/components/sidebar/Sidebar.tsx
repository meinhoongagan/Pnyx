import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouterState, useNavigate } from '@tanstack/react-router'
import { Settings, Mic, Trash2, Check, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { api } from '@/lib/api'
import { getStoredUser } from '@/lib/auth'
import { useSettings } from '@/contexts/SettingsContext'
import { useRef, useState, useCallback, useEffect } from 'react'

interface Meeting { id: string; title: string; date?: string }

const SIDEBAR_WIDTH_KEY = 'pnyx_sidebar_width'
const MIN_W = 180
const MAX_W = 320
const DEFAULT_W = 220

function useMeetings() {
  return useQuery({
    queryKey: ['meetings'],
    queryFn: () => api.get<Meeting[]>('/list-meetings'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  })
}

function groupByDate(meetings: Meeting[]) {
  const now = new Date(); now.setHours(0, 0, 0, 0)
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  const groups: Record<string, Meeting[]> = { Today: [], Yesterday: [], 'This Week': [], Older: [] }
  for (const m of meetings) {
    if (!m.date) { groups['Older'].push(m); continue }
    const d = new Date(m.date); d.setHours(0, 0, 0, 0)
    const diff = Math.round((now.getTime() - d.getTime()) / 86400000)
    if (diff === 0) groups['Today'].push(m)
    else if (diff === 1) groups['Yesterday'].push(m)
    else if (diff < 7) groups['This Week'].push(m)
    else groups['Older'].push(m)
  }
  return Object.entries(groups).filter(([, items]) => items.length > 0)
}

function useSidebarResize() {
  const [width, setWidth] = useState(() => {
    const stored = localStorage.getItem(SIDEBAR_WIDTH_KEY)
    return stored ? Math.max(MIN_W, Math.min(MAX_W, parseInt(stored, 10))) : DEFAULT_W
  })
  const dragging = useRef(false)
  const startX = useRef(0)
  const startW = useRef(DEFAULT_W)

  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!dragging.current) return
      const newW = Math.max(MIN_W, Math.min(MAX_W, startW.current + (e.clientX - startX.current)))
      setWidth(newW)
    }
    function onUp() {
      if (!dragging.current) return
      dragging.current = false
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      setWidth(w => { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w)); return w })
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp) }
  }, [])

  const onDragStart = useCallback((e: React.MouseEvent) => {
    dragging.current = true
    startX.current = e.clientX
    startW.current = width
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'ew-resize'
  }, [width])

  return { width, onDragStart }
}

export function Sidebar() {
  const { data: meetings = [] } = useMeetings()
  const router = useRouterState()
  const currentPath = router.location.pathname
  const navigate = useNavigate()
  const user = getStoredUser()
  const { openSettings } = useSettings()
  const queryClient = useQueryClient()
  const { width, onDragStart } = useSidebarResize()

  // Inline delete confirm: null = none armed, string = that meeting id is pending
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const [failedDelete, setFailedDelete] = useState<string | null>(null)
  const failedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function armDelete(e: React.MouseEvent, meetingId: string) {
    e.preventDefault(); e.stopPropagation()
    setPendingDelete(meetingId)
  }

  function cancelDelete(e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation()
    setPendingDelete(null)
  }

  function confirmDelete(e: React.MouseEvent, meetingId: string) {
    e.preventDefault(); e.stopPropagation()
    setPendingDelete(null)
    // Optimistic: remove instantly
    queryClient.setQueryData<Meeting[]>(['meetings'], old => (old ?? []).filter(m => m.id !== meetingId))
    if (currentPath === `/meeting/${meetingId}`) navigate({ to: '/' })
    api.post('/delete-meeting', { meeting_id: meetingId }).catch(() => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
      setFailedDelete(meetingId)
      if (failedTimer.current) clearTimeout(failedTimer.current)
      failedTimer.current = setTimeout(() => setFailedDelete(null), 3000)
    })
  }

  const grouped = groupByDate(meetings)

  return (
    <aside
      className="flex flex-col flex-none border-r relative"
      style={{ width, background: '#111113', borderColor: 'rgba(255,255,255,0.05)' }}
    >
      {/* Resize handle on right edge */}
      <div
        onMouseDown={onDragStart}
        className="absolute top-0 right-0 bottom-0 z-10"
        style={{ width: 4, cursor: 'ew-resize', background: 'transparent' }}
        onMouseEnter={e => { (e.target as HTMLElement).style.background = 'rgba(125,107,255,0.25)' }}
        onMouseLeave={e => { (e.target as HTMLElement).style.background = 'transparent' }}
      />

      {/* Logo */}
      <Link to="/" className="flex items-center gap-2.5 px-[14px] py-2 mx-2 rounded-xl no-underline transition-colors hover:bg-white/5">
        <img src="/pnyx-logo.svg" alt="Pnyx" className="object-contain" style={{ width: 28, height: 28 }} />
        <span className="text-[15px] font-semibold tracking-tight" style={{ color: '#fff' }}>Pnyx</span>
      </Link>

      {/* Actions */}
      <div className="flex flex-col gap-[2px] px-[10px] mt-2 mb-2">
        <button onClick={() => navigate({ to: '/recording' })}
          className="flex items-center gap-2.5 px-[10px] py-[8px] rounded-[9px] border-none cursor-pointer w-full text-left transition-colors"
          style={{ background: currentPath === '/recording' ? 'rgba(125,107,255,0.18)' : 'transparent', color: currentPath === '/recording' ? '#fff' : 'rgba(255,255,255,0.65)', fontSize: 13 }}>
          <Mic size={14} />
          New Recording
        </button>
      </div>

      <div className="mx-4 mb-3" style={{ height: 1, background: 'rgba(255,255,255,0.05)' }} />

      {/* Meeting list */}
      <div className="flex-1 overflow-y-auto px-[10px] pb-[10px]">
        {grouped.map(([label, items]) => (
          <div key={label} className="mt-[14px]">
            <div className="text-[10.5px] font-semibold uppercase px-[8px] pb-[5px] tracking-[0.07em]" style={{ color: 'rgba(255,255,255,0.28)' }}>
              {label}
            </div>
            {items.map((m) => {
              const isActive = currentPath === `/meeting/${m.id}`
              const isPending = pendingDelete === m.id
              const hasFailed = failedDelete === m.id

              // Inline confirm row when armed
              if (isPending) {
                return (
                  <div key={m.id} className="flex items-center gap-1.5 rounded-[9px] px-[9px] py-[7px] mb-px"
                    style={{ background: 'rgba(255,69,58,0.08)', border: '1px solid rgba(255,69,58,0.15)' }}>
                    <span className="text-[12px] flex-1 truncate" style={{ color: '#ff8a7a' }}>Delete?</span>
                    <button onClick={(e) => confirmDelete(e, m.id)}
                      className="flex items-center justify-center rounded border-none cursor-pointer p-1 hover:bg-red-500/20"
                      style={{ background: 'transparent', color: '#ff453a' }} title="Confirm delete">
                      <Check size={12} />
                    </button>
                    <button onClick={cancelDelete}
                      className="flex items-center justify-center rounded border-none cursor-pointer p-1 hover:bg-white/10"
                      style={{ background: 'transparent', color: 'rgba(255,255,255,0.45)' }} title="Cancel">
                      <X size={12} />
                    </button>
                  </div>
                )
              }

              return (
                <Link key={m.id} to="/meeting/$meetingId" params={{ meetingId: m.id }}
                  className={cn('group flex items-center justify-between rounded-[9px] px-[9px] py-[8px] mb-px no-underline transition-colors', isActive ? '' : 'hover:bg-white/5')}
                  style={isActive ? { background: 'rgba(125,107,255,0.14)' } : {}}>
                  <span className="text-[13px] font-[450] flex-1 truncate mr-2"
                    style={{ color: hasFailed ? '#ff8a7a' : isActive ? '#fff' : 'rgba(255,255,255,0.82)' }}>
                    {hasFailed ? 'Delete failed' : (m.title || 'Untitled meeting')}
                  </span>
                  <button onClick={(e) => armDelete(e, m.id)}
                    className="flex items-center justify-center p-1 rounded border-none bg-transparent cursor-pointer opacity-0 group-hover:opacity-100 hover:text-red-400 hover:bg-white/10 transition-all"
                    style={{ color: 'rgba(255,255,255,0.4)' }} title="Delete meeting">
                    <Trash2 size={12} />
                  </button>
                </Link>
              )
            })}
          </div>
        ))}

        {meetings.length === 0 && (
          <p className="text-[12px] px-[8px] mt-6 leading-relaxed" style={{ color: 'rgba(255,255,255,0.28)' }}>
            No meetings yet.<br />Start a recording to begin.
          </p>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-3 py-3 border-t" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
        <button onClick={() => openSettings('Account')}
          className="flex items-center gap-2 border-none cursor-pointer p-0 bg-transparent transition-opacity hover:opacity-75" title={user?.email ?? 'Account'}>
          {user?.picture ? (
            <img src={user.picture} alt={user?.name ?? ''} className="rounded-full flex-none" style={{ width: 26, height: 26 }} />
          ) : (
            <div className="flex items-center justify-center rounded-full text-[11px] font-semibold flex-none"
              style={{ width: 26, height: 26, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}>
              {user?.name?.[0]?.toUpperCase() ?? 'P'}
            </div>
          )}
          <span className="text-[12px] truncate max-w-[100px]" style={{ color: 'rgba(255,255,255,0.6)' }}>
            {user?.name?.split(' ')[0] ?? user?.email ?? 'Pnyx'}
          </span>
        </button>

        <button onClick={() => openSettings()}
          className="flex items-center justify-center rounded-[8px] border-none cursor-pointer hover:bg-white/[0.07]"
          style={{ width: 28, height: 28, background: 'transparent', color: 'rgba(255,255,255,0.45)' }} title="Settings (⌘,)">
          <Settings size={15} />
        </button>
      </div>
    </aside>
  )
}
