import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useRouterState, useNavigate } from '@tanstack/react-router'
import { Settings, Mic, Upload, Trash2, Check } from 'lucide-react'
import { cn } from '@/lib/cn'
import { api } from '@/lib/api'
import { getStoredUser } from '@/lib/auth'
import { useSettings } from '@/contexts/SettingsContext'
import { useRef, useState } from 'react'

interface Meeting {
  id: string
  title: string
  date?: string
}

function useMeetings() {
  return useQuery({
    queryKey: ['meetings'],
    queryFn: () => api.get<Meeting[]>('/list-meetings'),
    refetchInterval: 30_000,
    staleTime: 10_000,
  })
}

function groupByDate(meetings: Meeting[]) {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)

  const groups: Record<string, Meeting[]> = { Today: [], Yesterday: [], 'This Week': [], Older: [] }

  for (const m of meetings) {
    if (!m.date) { groups['Older'].push(m); continue }
    const d = new Date(m.date)
    d.setHours(0, 0, 0, 0)
    const diff = Math.round((now.getTime() - d.getTime()) / 86400000)
    if (diff === 0) groups['Today'].push(m)
    else if (diff === 1) groups['Yesterday'].push(m)
    else if (diff < 7) groups['This Week'].push(m)
    else groups['Older'].push(m)
  }

  return Object.entries(groups).filter(([, items]) => items.length > 0)
}

export function Sidebar() {
  const { data: meetings = [] } = useMeetings()
  const router = useRouterState()
  const currentPath = router.location.pathname
  const navigate = useNavigate()
  const user = getStoredUser()
  const { openSettings } = useSettings()

  const queryClient = useQueryClient()
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const pendingDeleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const deleteMutation = useMutation({
    mutationFn: (meetingId: string) => api.post('/delete-meeting', { meeting_id: meetingId }),
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({ queryKey: ['meetings'] })
      if (currentPath === `/meeting/${deletedId}`) {
        navigate({ to: '/' })
      }
    },
    onError: (err) => {
      alert(`Failed to delete: ${err instanceof Error ? err.message : String(err)}`)
    },
  })

  function handleDelete(e: React.MouseEvent, meetingId: string) {
    e.preventDefault()
    e.stopPropagation()
    if (pendingDelete === meetingId) {
      // Second click within 3s → confirm delete
      if (pendingDeleteTimer.current) clearTimeout(pendingDeleteTimer.current)
      setPendingDelete(null)
      deleteMutation.mutate(meetingId)
    } else {
      // First click → arm for 3 seconds
      if (pendingDeleteTimer.current) clearTimeout(pendingDeleteTimer.current)
      setPendingDelete(meetingId)
      pendingDeleteTimer.current = setTimeout(() => setPendingDelete(null), 3000)
    }
  }

  const grouped = groupByDate(meetings)

  return (
    <aside
      className="flex flex-col flex-none border-r"
      style={{ width: 220, background: '#111113', borderColor: 'rgba(255,255,255,0.05)' }}
    >


      {/* Logo — click goes home */}
      <Link
        to="/"
        className="flex items-center gap-2.5 px-[14px] py-2 mx-2 rounded-xl no-underline transition-colors hover:bg-white/5"
      >
        <img src="/pnyx-logo.svg" alt="Pnyx" className="object-contain" style={{ width: 28, height: 28 }} />
        <span className="text-[15px] font-semibold tracking-tight" style={{ color: '#fff' }}>Pnyx</span>
      </Link>

      {/* Actions */}
      <div className="flex flex-col gap-[2px] px-[10px] mt-2 mb-2">
        <button
          onClick={() => navigate({ to: '/recording' })}
          className="flex items-center gap-2.5 px-[10px] py-[8px] rounded-[9px] border-none cursor-pointer w-full text-left transition-colors"
          style={{
            background: currentPath === '/recording' ? 'rgba(125,107,255,0.18)' : 'transparent',
            color: currentPath === '/recording' ? '#fff' : 'rgba(255,255,255,0.65)',
            fontSize: 13,
          }}
        >
          <Mic size={14} />
          New Recording
        </button>
        <button
          className="flex items-center gap-2.5 px-[10px] py-[8px] rounded-[9px] border-none cursor-pointer w-full text-left transition-colors hover:bg-white/5"
          style={{ background: 'transparent', color: 'rgba(255,255,255,0.45)', fontSize: 13 }}
        >
          <Upload size={14} />
          Import Recording
        </button>
      </div>

      <div className="mx-4 mb-3" style={{ height: 1, background: 'rgba(255,255,255,0.05)' }} />

      {/* Meeting list */}
      <div className="flex-1 overflow-y-auto px-[10px] pb-[10px]">
        {grouped.map(([label, items]) => (
          <div key={label} className="mt-[14px]">
            <div
              className="text-[10.5px] font-semibold uppercase px-[8px] pb-[5px] tracking-[0.07em]"
              style={{ color: 'rgba(255,255,255,0.28)' }}
            >
              {label}
            </div>
            {items.map((m) => {
              const isActive = currentPath === `/meeting/${m.id}`
              return (
                <Link
                  key={m.id}
                  to="/meeting/$meetingId"
                  params={{ meetingId: m.id }}
                  className={cn(
                    'group flex items-center justify-between rounded-[9px] px-[9px] py-[8px] mb-px no-underline transition-colors',
                    isActive ? '' : 'hover:bg-white/5'
                  )}
                  style={isActive ? { background: 'rgba(125,107,255,0.14)' } : {}}
                >
                  <span
                    className="text-[13px] font-[450] flex-1 truncate mr-2"
                    style={{ color: isActive ? '#fff' : 'rgba(255,255,255,0.82)' }}
                  >
                    {m.title || 'Untitled meeting'}
                  </span>
                  <button
                    onClick={(e) => handleDelete(e, m.id)}
                    disabled={deleteMutation.isPending}
                    className={cn(
                      'flex items-center justify-center p-1 rounded border-none bg-transparent cursor-pointer transition-all disabled:opacity-30',
                      pendingDelete === m.id
                        ? 'opacity-100 text-red-400 hover:bg-red-500/20'
                        : 'opacity-0 group-hover:opacity-100 text-white/45 hover:text-red-400 hover:bg-white/10'
                    )}
                    title={pendingDelete === m.id ? 'Click again to confirm delete' : 'Delete meeting'}
                  >
                    {pendingDelete === m.id ? <Check size={12} /> : <Trash2 size={12} />}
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

      {/* Footer — user info + settings icon */}
      <div
        className="flex items-center justify-between px-3 py-3 border-t"
        style={{ borderColor: 'rgba(255,255,255,0.05)' }}
      >
        {/* Avatar button opens Account settings */}
        <button
          onClick={() => openSettings('Account')}
          className="flex items-center gap-2 border-none cursor-pointer p-0 bg-transparent transition-opacity hover:opacity-75"
          title={user?.email ?? 'Account'}
        >
          {user?.picture ? (
            <img src={user.picture} alt={user?.name ?? ''} className="rounded-full flex-none" style={{ width: 26, height: 26 }} />
          ) : (
            <div
              className="flex items-center justify-center rounded-full text-[11px] font-semibold flex-none"
              style={{ width: 26, height: 26, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}
            >
              {user?.name?.[0]?.toUpperCase() ?? 'P'}
            </div>
          )}
          <span className="text-[12px] truncate max-w-[100px]" style={{ color: 'rgba(255,255,255,0.6)' }}>
            {user?.name?.split(' ')[0] ?? user?.email ?? 'Pnyx'}
          </span>
        </button>

        {/* Settings icon — opens settings modal */}
        <button
          onClick={() => openSettings()}
          className="flex items-center justify-center rounded-[8px] border-none cursor-pointer transition-colors hover:bg-white/[0.07]"
          style={{ width: 28, height: 28, background: 'transparent', color: 'rgba(255,255,255,0.45)' }}
          title="Settings (⌘,)"
        >
          <Settings size={15} />
        </button>
      </div>
    </aside>
  )
}
