import { useEffect, useState } from 'react'
import { X, Mic, Shield, Calendar, Bot, User, MessageSquare, LogOut, CheckCircle2, AlertTriangle, Download, RefreshCw, Trash2, Key, Link2, Unlink2 } from 'lucide-react'
import { useSettings } from '@/contexts/SettingsContext'
import { clearAuth, getStoredUser } from '@/lib/auth'
import { api } from '@/lib/api'
import { KeyManager } from '@/lib/key_manager'
import { syncEncryptionPublicKey } from '@/lib/key_sync'
import { cn } from '@/lib/cn'

const TABS = [
  { id: 'Audio', icon: Mic, label: 'Audio' },
  { id: 'Security', icon: Shield, label: 'Security' },
  { id: 'Calendar', icon: Calendar, label: 'Calendar' },
  { id: 'AI', icon: Bot, label: 'AI Participant' },
  { id: 'Account', icon: User, label: 'Account' },
  { id: 'Feedback', icon: MessageSquare, label: 'Feedback' },
] as const

export function SettingsModal() {
  const { open, closeSettings, activeTab, setActiveTab } = useSettings()
  const user = getStoredUser()

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closeSettings()
    }
    if (open) document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, closeSettings])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => { if (e.target === e.currentTarget) closeSettings() }}
    >
      <div
        className="flex rounded-2xl overflow-hidden shadow-2xl"
        style={{ width: 740, height: 540, background: '#1c1c1e', border: '1px solid rgba(255,255,255,0.08)' }}
      >
        {/* Left sidebar */}
        <div className="flex flex-col flex-none border-r" style={{ width: 200, background: '#161618', borderColor: 'rgba(255,255,255,0.06)' }}>
          {/* User */}
          <div className="flex flex-col items-center gap-2 px-5 pt-6 pb-5 border-b" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
            {user?.picture ? (
              <img src={user.picture} alt={user.name ?? ''} className="rounded-full" style={{ width: 44, height: 44 }} />
            ) : (
              <div className="rounded-full flex items-center justify-center text-[16px] font-semibold" style={{ width: 44, height: 44, background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}>
                {user?.name?.[0]?.toUpperCase() ?? 'P'}
              </div>
            )}
            <div className="text-center">
              <div className="text-[13px] font-semibold leading-tight">{user?.name ?? 'Pnyx User'}</div>
              <div className="text-[11px] mt-[2px]" style={{ color: 'rgba(255,255,255,0.38)' }}>{user?.email}</div>
            </div>
          </div>

          {/* Nav */}
          <nav className="flex-1 px-2 py-3 flex flex-col gap-[2px] overflow-y-auto">
            {TABS.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={cn('flex items-center gap-3 px-3 py-[8px] rounded-[8px] text-left border-none cursor-pointer w-full transition-colors')}
                style={{
                  background: activeTab === id ? 'rgba(125,107,255,0.2)' : 'transparent',
                  color: activeTab === id ? '#fff' : 'rgba(255,255,255,0.58)',
                  fontSize: 13,
                  fontWeight: activeTab === id ? 600 : 400,
                }}
              >
                <Icon size={14} />
                {label}
              </button>
            ))}
          </nav>

          {/* Sign out */}
          <div className="px-2 pb-4">
            <button
              onClick={() => { clearAuth(); window.location.href = '/login' }}
              className="flex items-center gap-3 px-3 py-[8px] rounded-[8px] border-none cursor-pointer w-full text-left hover:bg-white/5"
              style={{ background: 'transparent', color: 'rgba(255,80,60,0.85)', fontSize: 13 }}
            >
              <LogOut size={14} />
              Sign out
            </button>
          </div>
        </div>

        {/* Right content */}
        <div className="flex-1 flex flex-col min-w-0">
          <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b flex-none" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
            <h2 className="text-[16px] font-semibold tracking-tight">{TABS.find(t => t.id === activeTab)?.label ?? activeTab}</h2>
            <button
              onClick={closeSettings}
              className="flex items-center justify-center rounded-full border-none cursor-pointer hover:bg-white/10"
              style={{ width: 28, height: 28, background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.6)' }}
            >
              <X size={14} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-6 py-5">
            {activeTab === 'Audio' && <AudioSettings />}
            {activeTab === 'Security' && <SecuritySettings />}
            {activeTab === 'Calendar' && <CalendarSettings />}
            {activeTab === 'AI' && <AIParticipantSettings />}
            {activeTab === 'Account' && <AccountSettings />}
            {activeTab === 'Feedback' && <FeedbackSettings />}
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function SRow({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-4 border-b" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
      <div>
        <div className="text-[13.5px] font-medium">{label}</div>
        {desc && <div className="text-[12px] mt-[2px]" style={{ color: 'rgba(255,255,255,0.38)' }}>{desc}</div>}
      </div>
      <div className="flex-none ml-6">{children}</div>
    </div>
  )
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="relative inline-flex items-center cursor-pointer" style={{ width: 36, height: 20 }}>
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} className="sr-only peer" />
      <div className="w-full h-full rounded-full transition-colors" style={{ background: checked ? '#7d6bff' : 'rgba(255,255,255,0.15)' }} />
      <div className="absolute top-[2px] bg-white rounded-full transition-transform" style={{ width: 16, height: 16, left: checked ? 18 : 2 }} />
    </label>
  )
}

function Btn({ onClick, disabled, variant = 'default', children }: { onClick?: () => void; disabled?: boolean; variant?: 'default' | 'danger' | 'ghost'; children: React.ReactNode }) {
  const styles = {
    default: { background: 'rgba(125,107,255,0.18)', color: '#b3a4ff' },
    danger: { background: 'rgba(255,59,48,0.16)', color: '#ff7b73' },
    ghost: { background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.7)' },
  }
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex items-center gap-2 text-[12.5px] font-medium px-3 py-[7px] rounded-lg border-none cursor-pointer disabled:opacity-40"
      style={styles[variant]}
    >
      {children}
    </button>
  )
}

// ─── Audio ──────────────────────────────────────────────────────────────────

function AudioSettings() {
  const [mic, setMic] = useState(true)
  return (
    <div>
      <SRow label="Microphone" desc="Default audio input device">
        <select className="rounded-lg text-[12.5px] px-3 py-1.5 border-none outline-none" style={{ background: 'rgba(255,255,255,0.08)', color: '#fff' }}>
          <option>System Default</option>
        </select>
      </SRow>
      <SRow label="Capture microphone" desc="Record microphone during meetings">
        <Toggle checked={mic} onChange={setMic} />
      </SRow>
    </div>
  )
}

// ─── Security & Encryption ───────────────────────────────────────────────────

function SecuritySettings() {
  const [hasKey, setHasKey] = useState(false)
  const [encEnabled, setEncEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showDeactivate, setShowDeactivate] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [hasBackup, setHasBackup] = useState(false)
  const [showBackupModal, setShowBackupModal] = useState(false)

  function notify(msg: string) { setToast(msg); setTimeout(() => setToast(null), 3000) }

  useEffect(() => {
    ;(async () => {
      try {
        const [keyExists, status] = await Promise.all([
          KeyManager.hasPrivateKey(),
          api.get<{ enabled: boolean }>('/api/user/encryption-status').catch(() => ({ enabled: false })),
        ])
        setHasKey(keyExists)
        setEncEnabled(status.enabled)
      } catch {}
      setLoading(false)
    })()
  }, [])

  async function initKeys() {
    setBusy(true)
    try {
      const keys = await KeyManager.generateAndStoreKeyPair()
      await api.post('/api/user/encryption-key', { public_key: keys.publicKey })
      setHasKey(true); setHasBackup(false); setShowBackupModal(true)
      notify('Encryption keys generated.')
    } catch { notify('Failed to generate keys.') }
    setBusy(false)
  }

  async function backupKey() {
    try {
      const pk = await KeyManager.getPrivateKeyBase64()
      if (!pk) { notify('No key to backup.'); return }
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([pk], { type: 'text/plain' }))
      a.download = `pnyx-private-key-${new Date().toISOString().slice(0, 10)}.txt`
      a.click()
      setHasBackup(true)
      notify('Private key downloaded. Store it safely!')
    } catch { notify('Failed to export key.') }
  }

  async function toggleEnc(enabled: boolean) {
    if (enabled && !hasKey) { await initKeys() }
    try {
      await api.post('/api/user/encryption-status', { enabled })
      setEncEnabled(enabled)
      notify(`Encryption ${enabled ? 'enabled' : 'disabled'} for new meetings.`)
    } catch { notify('Failed to update encryption status.') }
  }

  async function deactivate() {
    setBusy(true)
    try {
      await api.delete('/api/user/encryption-key')
      await KeyManager.destroyKeys()
      setHasKey(false); setEncEnabled(false)
      notify('Encryption deactivated.')
    } catch { notify('Failed to deactivate.') }
    setShowDeactivate(false); setBusy(false)
  }

  if (loading) return <div className="text-[13px] text-white/40">Loading…</div>

  return (
    <div className="flex flex-col gap-4">
      {toast && (
        <div className="text-[12.5px] px-4 py-2 rounded-lg" style={{ background: 'rgba(125,107,255,0.2)', color: '#c5b8ff' }}>{toast}</div>
      )}

      {/* Status card */}
      <div className="rounded-xl p-4 border" style={{ background: hasKey ? 'rgba(52,199,89,0.06)' : 'rgba(255,159,10,0.06)', borderColor: hasKey ? 'rgba(52,199,89,0.2)' : 'rgba(255,159,10,0.2)' }}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            {encEnabled ? <CheckCircle2 size={16} color="#34c759" /> : <Shield size={16} color={hasKey ? '#7d6bff' : '#8e8e96'} />}
            <span className="text-[13.5px] font-semibold">{encEnabled ? 'Encryption Active' : hasKey ? 'Encryption Paused' : 'Encryption Off'}</span>
          </div>
          <Toggle checked={encEnabled} onChange={toggleEnc} />
        </div>
        <p className="text-[12.5px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>
          {encEnabled ? 'New meetings are end-to-end encrypted. Only you hold the key.' : hasKey ? 'Encryption paused. Your existing encrypted meetings are safe.' : 'Enable to encrypt new meetings. Only you can decrypt them.'}
        </p>
        {!hasKey ? (
          <Btn onClick={initKeys} disabled={busy}>
            <Key size={13} />{busy ? 'Initializing…' : 'Initialize Encryption'}
          </Btn>
        ) : (
          <div className="flex gap-2 mt-3">
            <Btn onClick={backupKey} variant="ghost"><Download size={13} />Download Backup</Btn>
            <Btn onClick={initKeys} disabled={busy} variant="ghost"><RefreshCw size={13} />Rotate Keys</Btn>
          </div>
        )}
      </div>

      {/* Restore key */}
      {!hasKey && (
        <div className="rounded-xl p-4" style={{ background: 'rgba(255,255,255,0.04)' }}>
          <p className="text-[12.5px] font-medium mb-2">Restore from backup</p>
          <div className="flex gap-2">
            <textarea
              id="restore-key"
              rows={3}
              placeholder="Paste your base64 private key here…"
              className="flex-1 text-[11.5px] font-mono p-2 rounded-lg border-none outline-none resize-none"
              style={{ background: 'rgba(255,255,255,0.06)', color: '#fff' }}
            />
            <Btn onClick={async () => {
              const ta = document.getElementById('restore-key') as HTMLTextAreaElement
              const val = ta?.value?.trim()
              if (!val) { notify('Paste a key first.'); return }
              setBusy(true)
              try {
                const key = await KeyManager.importPrivateKey(val)
                const pub = await KeyManager.derivePublicKey(key)
                await KeyManager.storeKeyPair({ privateKey: key, publicKey: pub })
                await syncEncryptionPublicKey()
                setHasKey(true); ta.value = ''; notify('Key restored.')
              } catch { notify('Could not restore key.') }
              setBusy(false)
            }} disabled={busy}>Restore</Btn>
          </div>
        </div>
      )}

      {/* Danger zone */}
      {hasKey && (
        <div className="rounded-xl p-4 border" style={{ borderColor: 'rgba(255,59,48,0.2)', background: 'rgba(255,59,48,0.04)' }}>
          <p className="text-[12px] font-semibold mb-1" style={{ color: '#ff7b73' }}>Danger Zone</p>
          <div className="flex items-center justify-between">
            <p className="text-[12px]" style={{ color: 'rgba(255,255,255,0.4)' }}>Permanently clear your encryption keys.</p>
            <Btn onClick={() => setShowDeactivate(true)} variant="danger" disabled={busy}><Trash2 size={13} />Deactivate</Btn>
          </div>
        </div>
      )}

      {/* How it works */}
      <div className="rounded-xl p-4" style={{ background: 'rgba(125,107,255,0.06)', border: '1px solid rgba(125,107,255,0.15)' }}>
        <p className="text-[12px] font-semibold mb-2" style={{ color: '#b3a4ff' }}>How it works</p>
        <ul className="text-[12px] leading-relaxed flex flex-col gap-1" style={{ color: 'rgba(255,255,255,0.5)' }}>
          <li>• Your <strong style={{ color: 'rgba(255,255,255,0.7)' }}>Private Key</strong> never leaves your device.</li>
          <li>• Only your <strong style={{ color: 'rgba(255,255,255,0.7)' }}>Public Key</strong> is stored on the server.</li>
          <li>• Without a backup, losing browser data means <strong style={{ color: 'rgba(255,255,255,0.7)' }}>permanent loss</strong> of encrypted meetings.</li>
        </ul>
      </div>

      {/* Backup modal */}
      {showBackupModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.7)' }}>
          <div className="rounded-2xl p-6 flex flex-col gap-4" style={{ width: 420, background: '#1c1c1e', border: '1px solid rgba(255,255,255,0.08)' }}>
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} color="#ffc24d" />
              <h3 className="text-[15px] font-semibold">Backup Required</h3>
            </div>
            <p className="text-[13px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.6)' }}>Download your private key and store it safely. Without it, your encrypted meetings are gone if you clear browser data.</p>
            <div className="flex gap-2">
              <Btn onClick={backupKey}><Download size={13} />Download Key</Btn>
              <Btn onClick={() => setShowBackupModal(false)} disabled={!hasBackup} variant="ghost">I've saved it</Btn>
            </div>
          </div>
        </div>
      )}

      {/* Deactivate confirm */}
      {showDeactivate && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.7)' }}>
          <div className="rounded-2xl p-6 flex flex-col gap-4" style={{ width: 400, background: '#1c1c1e', border: '1px solid rgba(255,59,48,0.25)' }}>
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} color="#ff7b73" />
              <h3 className="text-[15px] font-semibold text-red-400">Deactivate Encryption?</h3>
            </div>
            <p className="text-[13px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>This permanently removes your keys. Existing encrypted meetings will become inaccessible unless you have a backup.</p>
            <div className="flex gap-2 justify-end">
              <Btn onClick={() => setShowDeactivate(false)} variant="ghost">Cancel</Btn>
              <Btn onClick={deactivate} variant="danger" disabled={busy}>{busy ? 'Deactivating…' : 'Yes, Deactivate'}</Btn>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Calendar ────────────────────────────────────────────────────────────────

interface CalStatus {
  connected: boolean
  account_email: string | null
  connected_at: string | null
}

interface CalSettings {
  reminders_enabled: boolean
  attendee_reminders_enabled: boolean
  reminder_offset_minutes: number
  recap_enabled: boolean
  writeback_enabled: boolean
  auto_join_enabled: boolean
}

const DEFAULT_CAL: CalSettings = { reminders_enabled: true, attendee_reminders_enabled: false, reminder_offset_minutes: 2, recap_enabled: true, writeback_enabled: false, auto_join_enabled: false }

function CalendarSettings() {
  const [status, setStatus] = useState<CalStatus | null>(null)
  const [settings, setSettings] = useState<CalSettings>(DEFAULT_CAL)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  function notify(msg: string) { setToast(msg); setTimeout(() => setToast(null), 3000) }

  useEffect(() => {
    // Check if redirected back from Google Calendar OAuth
    const params = new URLSearchParams(window.location.search)
    if (params.get('calendar') === 'connected') notify('Google Calendar connected!')
    else if (params.get('calendar') === 'error') notify(`Connection failed: ${params.get('reason') ?? 'unknown'}`)

    ;(async () => {
      try {
        const [st, se] = await Promise.all([
          api.get<CalStatus>('/api/calendar/status'),
          api.get<CalSettings>('/api/calendar/settings'),
        ])
        setStatus(st); setSettings(se)
      } catch {}
      setLoading(false)
    })()
  }, [])

  async function connect() {
    setBusy(true)
    try {
      const resp = await api.post<{ authorization_url: string }>('/api/calendar/google/connect', { request_write_scope: settings.writeback_enabled })
      window.location.href = resp.authorization_url
    } catch { notify('Failed to start Calendar connection.'); setBusy(false) }
  }

  async function disconnect() {
    setBusy(true)
    try {
      await api.post('/api/calendar/disconnect', { provider: 'google' })
      setStatus(s => s ? { ...s, connected: false, account_email: null, connected_at: null } : null)
      notify('Calendar disconnected.')
    } catch { notify('Failed to disconnect.') }
    setBusy(false)
  }

  async function save() {
    setBusy(true)
    try {
      await api.patch('/api/calendar/settings', settings)
      notify('Settings saved.')
    } catch { notify('Failed to save.') }
    setBusy(false)
  }

  if (loading) return <div className="text-[13px] text-white/40">Loading…</div>

  return (
    <div className="flex flex-col gap-4">
      {toast && <div className="text-[12.5px] px-4 py-2 rounded-lg" style={{ background: 'rgba(125,107,255,0.2)', color: '#c5b8ff' }}>{toast}</div>}

      {/* Connection card */}
      <div className="rounded-xl p-4" style={{ background: 'rgba(255,255,255,0.04)' }}>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-[13.5px] font-semibold">Google Calendar</p>
            <p className="text-[12px] mt-[2px]" style={{ color: status?.connected ? '#34c759' : 'rgba(255,255,255,0.38)' }}>
              {status?.connected ? `Connected as ${status.account_email ?? '—'}` : 'Not connected'}
            </p>
          </div>
          {status?.connected ? (
            <Btn onClick={disconnect} disabled={busy} variant="danger"><Unlink2 size={13} />Disconnect</Btn>
          ) : (
            <Btn onClick={connect} disabled={busy}><Link2 size={13} />{busy ? 'Opening…' : 'Connect'}</Btn>
          )}
        </div>
      </div>

      {/* Automation settings */}
      <div className="rounded-xl" style={{ background: 'rgba(255,255,255,0.04)' }}>
        {([
          ['T-2 Reminder Email', 'Send reminder before meeting starts', 'reminders_enabled'],
          ['Auto-Join Meetings', 'Bot joins upcoming calendar meetings automatically', 'auto_join_enabled'],
          ['Notify Attendees', 'Include attendees in reminder emails', 'attendee_reminders_enabled'],
          ['Post-Meeting Recap', 'Send notes recap to attendees after meeting', 'recap_enabled'],
          ['Calendar Writeback', 'Append summary to event description', 'writeback_enabled'],
        ] as [string, string, keyof CalSettings][]).map(([label, desc, key]) => (
          <div key={key} className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <div>
              <p className="text-[13px] font-medium">{label}</p>
              <p className="text-[11.5px]" style={{ color: 'rgba(255,255,255,0.38)' }}>{desc}</p>
            </div>
            <Toggle
              checked={!!settings[key]}
              onChange={v => setSettings(s => ({ ...s, [key]: v }))}
            />
          </div>
        ))}
        <div className="px-4 py-3 flex items-center justify-between">
          <div>
            <p className="text-[13px] font-medium">Reminder Offset</p>
            <p className="text-[11.5px]" style={{ color: 'rgba(255,255,255,0.38)' }}>Minutes before meeting to send reminder</p>
          </div>
          <input
            type="number" min={1} max={30}
            value={settings.reminder_offset_minutes}
            onChange={e => setSettings(s => ({ ...s, reminder_offset_minutes: Number(e.target.value) || 2 }))}
            className="w-16 text-center rounded-lg text-[13px] px-2 py-1 border-none outline-none"
            style={{ background: 'rgba(255,255,255,0.08)', color: '#fff' }}
          />
        </div>
      </div>

      <Btn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save Settings'}</Btn>
    </div>
  )
}

// ─── AI Participant ──────────────────────────────────────────────────────────

interface StyleItem { id: string; name: string; is_active: boolean; is_default: boolean; skill_markdown: string; source: string; read_only: boolean }

function AIParticipantSettings() {
  const [styles, setStyles] = useState<StyleItem[]>([])
  const [selected, setSelected] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState<string | null>(null)

  function notify(msg: string) { setToast(msg); setTimeout(() => setToast(null), 3000) }

  useEffect(() => {
    ;(async () => {
      try {
        const data = await api.get<{ styles: StyleItem[]; default_style_id: string }>('/api/user/ai-host-styles')
        setStyles(data.styles ?? [])
        setSelected(data.default_style_id ?? data.styles?.[0]?.id ?? '')
      } catch {}
      setLoading(false)
    })()
  }, [])

  async function setDefault(id: string) {
    try {
      await api.post('/api/user/ai-host-styles/default', { style_id: id })
      setSelected(id); notify('Default AI Participant style updated.')
    } catch { notify('Failed to update default style.') }
  }

  if (loading) return <div className="text-[13px] text-white/40">Loading…</div>

  return (
    <div className="flex flex-col gap-4">
      {toast && <div className="text-[12.5px] px-4 py-2 rounded-lg" style={{ background: 'rgba(125,107,255,0.2)', color: '#c5b8ff' }}>{toast}</div>}

      <p className="text-[13px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.5)' }}>
        The AI Participant analyzes your meeting transcript and surfaces decisions, risks, and action items in real time.
        Choose a personality style below.
      </p>

      <div className="flex flex-col gap-2">
        {styles.map(s => (
          <button
            key={s.id}
            onClick={() => setDefault(s.id)}
            className="flex items-center gap-3 px-4 py-3 rounded-xl border-none cursor-pointer text-left transition-colors"
            style={{
              background: selected === s.id ? 'rgba(125,107,255,0.2)' : 'rgba(255,255,255,0.04)',
              border: selected === s.id ? '1px solid rgba(125,107,255,0.4)' : '1px solid transparent',
            }}
          >
            <div className="flex-1">
              <div className="text-[13.5px] font-semibold" style={{ color: '#fff' }}>{s.name}</div>
              {s.is_default && (
                <div className="text-[11px] mt-[1px]" style={{ color: '#7d6bff' }}>Default</div>
              )}
            </div>
            {selected === s.id && <CheckCircle2 size={16} color="#7d6bff" />}
          </button>
        ))}
        {styles.length === 0 && (
          <p className="text-[13px]" style={{ color: 'rgba(255,255,255,0.35)' }}>No AI Participant styles configured.</p>
        )}
      </div>
    </div>
  )
}

// ─── Account ─────────────────────────────────────────────────────────────────

function AccountSettings() {
  const user = getStoredUser()
  return (
    <div>
      <SRow label="Name"><span className="text-[13px]" style={{ color: 'rgba(255,255,255,0.5)' }}>{user?.name ?? '—'}</span></SRow>
      <SRow label="Email"><span className="text-[13px]" style={{ color: 'rgba(255,255,255,0.5)' }}>{user?.email ?? '—'}</span></SRow>
    </div>
  )
}

// ─── Feedback ────────────────────────────────────────────────────────────────

const ADMIN_EMAILS = (import.meta.env.VITE_ADMIN_EMAILS ?? '').split(',').map((e: string) => e.trim()).filter(Boolean)

interface FeedbackItem {
  id: string
  user_email: string
  type: string
  title: string
  description: string
  status: string
  created_at: string
}

function FeedbackSettings() {
  const [text, setText] = useState('')
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const user = getStoredUser()
  const isAdmin = user?.email && ADMIN_EMAILS.includes(user.email)

  async function handleSend() {
    if (!text.trim()) return
    setSending(true)
    setError(null)
    try {
      await api.post('/feedback/', { type: 'general', title: 'Feedback', description: text.trim() })
      setSent(true)
    } catch {
      setError('Failed to send. Please try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Submit form */}
      <div className="flex flex-col gap-4">
        <p className="text-[13px] font-semibold uppercase tracking-widest" style={{ color: 'rgba(255,255,255,0.3)' }}>
          Send Feedback
        </p>
        {sent ? (
          <div className="flex items-center gap-2 text-[13.5px]" style={{ color: '#34c759' }}>
            <CheckCircle2 size={16} />
            Thanks for your feedback!
          </div>
        ) : (
          <>
            <p className="text-[13.5px] leading-relaxed" style={{ color: 'rgba(255,255,255,0.6)' }}>
              Share what's working, what isn't, or feature requests.
            </p>
            {error && <p className="text-[12px]" style={{ color: '#ff453a' }}>{error}</p>}
            <textarea
              rows={5}
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder="Your feedback…"
              className="w-full rounded-xl text-[13.5px] px-4 py-3 border-none outline-none resize-none leading-relaxed"
              style={{ background: 'rgba(255,255,255,0.06)', color: '#fff' }}
            />
            <button
              onClick={handleSend}
              disabled={!text.trim() || sending}
              className="self-start text-[13px] font-semibold px-5 py-2 rounded-full border-none cursor-pointer disabled:opacity-40"
              style={{ background: 'linear-gradient(145deg,#7d6bff,#5b46e0)', color: '#fff' }}
            >
              {sending ? 'Sending…' : 'Send Feedback'}
            </button>
          </>
        )}
      </div>

      {/* Admin inbox */}
      {isAdmin && <AdminFeedbackInbox />}
    </div>
  )
}

function AdminFeedbackInbox() {
  const [items, setItems] = useState<FeedbackItem[]>([])
  const [loading, setLoading] = useState(true)

  async function load() {
    setLoading(true)
    try {
      const data = await api.get<FeedbackItem[]>('/feedback/')
      setItems(data)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <p className="text-[13px] font-semibold uppercase tracking-widest" style={{ color: 'rgba(255,255,255,0.3)' }}>
          All Feedback ({items.length})
        </p>
        <button
          onClick={load}
          className="flex items-center gap-1 text-[12px] border-none bg-transparent cursor-pointer hover:opacity-80"
          style={{ color: 'rgba(255,255,255,0.4)' }}
        >
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {loading ? (
        <p className="text-[13px]" style={{ color: 'rgba(255,255,255,0.3)' }}>Loading…</p>
      ) : items.length === 0 ? (
        <p className="text-[13px]" style={{ color: 'rgba(255,255,255,0.3)' }}>No feedback yet.</p>
      ) : (
        <div className="flex flex-col gap-2 max-h-[360px] overflow-y-auto pr-1">
          {items.map(item => (
            <div
              key={item.id}
              className="flex flex-col gap-1 rounded-xl px-4 py-3"
              style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.06)' }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium" style={{ color: '#9d8eff' }}>{item.user_email}</span>
                <span className="text-[11px]" style={{ color: 'rgba(255,255,255,0.25)' }}>
                  {new Date(item.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <p className="text-[13px] leading-relaxed m-0" style={{ color: 'rgba(255,255,255,0.75)', whiteSpace: 'pre-wrap' }}>
                {item.description || item.title}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
