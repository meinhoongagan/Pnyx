import { isDesktop } from './platform'
import { api } from './api'
import { onAction } from '@tauri-apps/plugin-notification'

export interface CalendarEvent {
  event_id: string
  meeting_title: string
  meeting_link?: string
  agenda_description?: string
  attendee_emails?: string[]
  start_time: string // ISO string
  end_time?: string // ISO string
}

interface TrayMeeting {
  id: string
  title: string
  time_label: string
}

let _bridgeInitialized = false
let _cachedEvents: CalendarEvent[] = []
let _calendarConnected = false
let _fastTimerId: any = null
let _slowTimerId: any = null
// Fire once at exact meeting start time
const _notifiedAtStart = new Set<string>()
// Title + timestamp of the most-recently notified calendar meeting
// Title of the most-recently notified calendar meeting (for "Take Notes" action)
let _lastNotifiedTitle = ''

function truncate(str: string, maxLen = 15): string {
  if (str.length <= maxLen) return str
  return str.slice(0, maxLen - 3) + '...'
}


/** Format time label for tray dropdown items — always the actual clock time. */
function formatTrayTime(startTime: string, endTime?: string): string {
  const now = new Date()
  const start = new Date(startTime)

  // Drop ended meetings
  if (endTime && now > new Date(endTime)) return ''
  // Drop meetings with no end_time that started more than 60 min ago
  if (!endTime && now.getTime() - start.getTime() > 60 * 60 * 1000) return ''

  const timePart = start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  // ● prefix for ongoing (started but not ended)
  return start <= now ? `● ${timePart}` : timePart
}

/** Format the menu bar title — always the NEXT upcoming meeting, never the current one ending. */
function formatMenuBarTitle(): string {
  const now = new Date()
  const todayStr = now.toDateString()

  // Find the earliest meeting that hasn't started yet, today only
  const next = _cachedEvents
    .filter(e => {
      const s = new Date(e.start_time)
      return s > now && s.toDateString() === todayStr
    })
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())[0]

  if (!next) return ''

  const diffMin = Math.max(1, Math.floor((new Date(next.start_time).getTime() - now.getTime()) / 60_000))
  const label = truncate(next.meeting_title || 'Meeting', 18)

  if (diffMin < 60) return `in ${diffMin}m  ${label}`
  const h = Math.floor(diffMin / 60), m = diffMin % 60
  if (m === 0) return `in ${h}h  ${label}`
  return `in ${h}h ${m}m  ${label}`
}


/** Push today's meetings to the tray menu and update the menu bar countdown. */
async function refreshTrayDisplay() {
  if (!isDesktop()) return

  const now = new Date()
  const todayStr = now.toDateString()

  // Only today's meetings — no tomorrow, no ended meetings
  const todayMeetings = _cachedEvents.filter(e => {
    const start = new Date(e.start_time)
    if (start.toDateString() !== todayStr) return false
    if (e.end_time && now > new Date(e.end_time)) return false
    if (!e.end_time && now.getTime() - start.getTime() > 60 * 60 * 1000) return false
    return true
  })

  const trayMeetings: TrayMeeting[] = todayMeetings
    .map(e => ({
      id: e.event_id,
      title: e.meeting_title || 'Untitled Meeting',
      time_label: formatTrayTime(e.start_time, e.end_time),
    }))
    .filter(m => m.time_label !== '')

  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('update_tray_meetings', { meetings: trayMeetings, calendarConnected: _calendarConnected })
  } catch (err) {
    console.warn('[desktopBridge] update_tray_meetings failed:', err)
  }

  // Menu bar title: always shows the next UPCOMING meeting (not current ending time)
  const menuBarTitle = formatMenuBarTitle()

  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_tray_title', { title: menuBarTitle })
  } catch (err) {
    console.warn('[desktopBridge] set_tray_title failed:', err)
  }
}

/** Fetch native EventKit events and merge with backend API events */
export async function syncCalendarEvents() {
  let freshEvents: CalendarEvent[] = []

  // 1. Pull from backend API (has attendees, agenda, etc.)
  try {
    const res = await api.get<{ status: string; events?: CalendarEvent[] }>('/api/calendar/upcoming-meetings')
    freshEvents = res.events ?? []
    _calendarConnected = true
  } catch (err) {
    console.warn('[desktopBridge] backend calendar sync failed:', err)
    _calendarConnected = false
  }

  // 2. Merge with native EventKit events (catches events even when backend is offline)
  if (isDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      type NativeEvent = { event_id: string; title: string; start_iso: string; end_iso?: string; meeting_link?: string; location?: string }
      const nativeEvents = await invoke<NativeEvent[]>('get_local_upcoming_events', { hours: 12 })

      const backendIds = new Set(freshEvents.map(e => e.event_id))
      for (const ne of nativeEvents) {
        if (!backendIds.has(ne.event_id)) {
          // Event not in backend — add from native calendar
          freshEvents.push({
            event_id: ne.event_id,
            meeting_title: ne.title,
            start_time: ne.start_iso,
            end_time: ne.end_iso,
            meeting_link: ne.meeting_link,
          })
        }
      }
    } catch (err) {
      console.warn('[desktopBridge] native calendar sync failed:', err)
    }
  }

  // Purge notification state for events that no longer appear in the combined list
  // so rescheduled meetings re-notify at their new time.
  const freshIds = new Set(freshEvents.map(e => e.event_id))
  for (const id of [..._notifiedAtStart]) { if (!freshIds.has(id)) _notifiedAtStart.delete(id) }

  _cachedEvents = freshEvents

  // Push to Rust so the notification thread sees Google Calendar events.
  // (EventKit only sees Apple Calendar, not Google Calendar.)
  if (isDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('store_upcoming_events', { events: freshEvents })
    } catch { /* ignore */ }
  }

  await refreshTrayDisplay()
}

export interface DetectedMeeting {
  source: string       // "Zoom" | "Google Meet" | "Microsoft Teams" | …
  app_name: string
  window_title: string
}

/** Initialize tray updates & listen for Tauri events */
export async function initDesktopBridge(
  onTrayMeetingClick?: (title: string) => void,
  onMeetingDetected?: (meeting: DetectedMeeting) => void,
  onStartRecording?: (title?: string) => void,
  onOpenApp?: () => void,
): Promise<void> {
  if (!isDesktop() || _bridgeInitialized) return
  _bridgeInitialized = true

  // Listen for notification taps — fire on any tap where we have a pending meeting title.
  try {
    await onAction(() => {
      if (!_lastNotifiedTitle) return
      const title = _lastNotifiedTitle
      _lastNotifiedTitle = ''
      void (async () => {
        try {
          const { invoke } = await import('@tauri-apps/api/core')
          await invoke('open_main_window')
        } catch { /* ignore */ }
        onStartRecording?.(title || undefined)
      })()
    })
  } catch (err) {
    console.warn('[desktopBridge] onAction failed:', err)
  }

  // 1. Listen for events from Tauri menu actions + meeting detection
  try {
    const { listen } = await import('@tauri-apps/api/event')

    await listen<string>('tray://open-meeting', event => {
      const eventId = event.payload
      const calEvent = _cachedEvents.find(e => e.event_id === eventId)
      const title = calEvent?.meeting_title || ''
      if (onTrayMeetingClick) {
        onTrayMeetingClick(title)
      }
    })

    await listen('tray://open-app', () => {
      onOpenApp?.()
    })

    // Rust fires this when a calendar meeting starts — store title for onAction handler.
    await listen<string>('calendar://meeting-starting', (event) => {
      _lastNotifiedTitle = event.payload
    })

    // Rust emits this when the window gains focus AND there's a pending notification
    // title — i.e. the user tapped the notification body to open the app.
    await listen<string>('calendar://notification-tapped', (event) => {
      const title = event.payload
      if (title) onStartRecording?.(title)
    })

    // Non-calendar meeting detection (Zoom/Teams launch or Google Meet window)
    await listen<DetectedMeeting>('meeting://detected', event => {
      const meeting = event.payload
      void notify(
        `Looks like you're in a ${meeting.source} meeting`,
        'Open Pnyx to start recording',
        'MEETING',
      )
      if (onMeetingDetected) {
        onMeetingDetected(meeting)
      }
    })
  } catch (err) {
    console.warn('[desktopBridge] listen failed:', err)
  }

  // Check immediately on app open (before the 5s poll fires)
  if (isDesktop()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const active = await invoke<DetectedMeeting[]>('check_active_meetings')
      for (const meeting of active) {
        void notify(
          `Looks like you're in a ${meeting.source} meeting`,
          'Open Pnyx to start recording',
          'MEETING',
        )
        if (onMeetingDetected) onMeetingDetected(meeting)
      }
    } catch { /* ignore */ }
  }

  // 2. Request notification + calendar + screen-recording permissions eagerly at first launch.
  void requestNotificationPermission()
  void requestCalendarAccess()

  // 3. Start syncing calendar events (poll: every 10 seconds so new events appear quickly)
  await syncCalendarEvents()
  _slowTimerId = setInterval(syncCalendarEvents, 10 * 1000)

  // 4. Update menu bar countdown every 10 seconds so "Xm left" stays accurate
  _fastTimerId = setInterval(refreshTrayDisplay, 10 * 1000)
}

/** Currently active calendar event (started, not yet ended), or null */
export function getActiveCalendarEvent(): CalendarEvent | null {
  const now = new Date()
  return _cachedEvents.find(e => {
    if (new Date(e.start_time) > now) return false
    if (e.end_time && new Date(e.end_time) < now) return false
    return true
  }) ?? null
}

/** Next upcoming calendar event (not yet started), or null */
export function getUpcomingCalendarEvent(): CalendarEvent | null {
  const now = new Date()
  return _cachedEvents
    .filter(e => new Date(e.start_time) > now)
    .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())[0] ?? null
}

/** Clear timers on app unload */
export function cleanupDesktopBridge() {
  if (_slowTimerId) clearInterval(_slowTimerId)
  if (_fastTimerId) clearInterval(_fastTimerId)
  _bridgeInitialized = false
}

/** Update the tray icon state ('idle' | 'recording' | 'processing') */
export async function setTrayState(state: 'idle' | 'recording' | 'processing'): Promise<void> {
  if (!isDesktop()) return
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_tray_state', { state })
  } catch (err) {
    console.warn('[desktopBridge] set_tray_state failed:', err)
  }
}

/** Request macOS Screen Recording permission so window titles can be read for meeting detection. */
export async function requestScreenRecordingAccess(): Promise<boolean> {
  if (!isDesktop()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const already = await invoke<boolean>('check_screen_recording_access')
    if (already) return true
    return await invoke<boolean>('request_screen_recording_access')
  } catch (err) {
    console.warn('[desktopBridge] requestScreenRecordingAccess failed:', err)
    return false
  }
}

/** Request macOS calendar access via EventKit. Shows system dialog on first call. */
export async function requestCalendarAccess(): Promise<boolean> {
  if (!isDesktop()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const status = await invoke<string>('calendar_access_status')
    if (status === 'granted') return true
    if (status === 'denied') return false
    // 'not_determined' → show the system dialog
    const result = await invoke<string>('request_calendar_access')
    return result === 'granted'
  } catch (err) {
    console.warn('[desktopBridge] requestCalendarAccess failed:', err)
    return false
  }
}

/** Request native notification permission via Tauri IPC (bypasses WKWebView's broken Web Notification API). */
export async function requestNotificationPermission(): Promise<boolean> {
  if (!isDesktop()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    // Check current state first
    const status = await invoke<{ permission: string }>('plugin:notification|check_permissions')
    if (status.permission === 'granted') return true
    // Prompt the user
    const result = await invoke<{ permission: string }>('plugin:notification|request_permission')
    return result.permission === 'granted'
  } catch (err) {
    console.warn('[desktopBridge] requestNotificationPermission failed:', err)
    return false
  }
}

/** Send a native OS notification. Requests permission if not already granted. */
export async function notify(title: string, body: string, actionTypeId?: string): Promise<void> {
  if (!isDesktop()) return
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const status = await invoke<{ permission: string }>('plugin:notification|check_permissions')
    let hasPermission = status.permission === 'granted'

    if (!hasPermission) {
      const result = await invoke<{ permission: string }>('plugin:notification|request_permission')
      hasPermission = result.permission === 'granted'
    }

    if (hasPermission) {
      await invoke('plugin:notification|notify', {
        options: {
          title,
          body,
          id: Math.floor(Math.random() * 2_147_483_647),
          ...(actionTypeId ? { actionTypeId } : {}),
        },
      })
    }
  } catch (err) {
    console.warn('[desktopBridge] notify failed:', err)
  }
}
