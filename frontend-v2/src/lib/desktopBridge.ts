import { isDesktop } from './platform'
import { api } from './api'
import { registerActionTypes, onAction } from '@tauri-apps/plugin-notification'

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
  is_tomorrow: boolean
}

let _bridgeInitialized = false
let _cachedEvents: CalendarEvent[] = []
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

/** Format a minute count as "48min", "1hr 7min", "2hr", etc. */
function fmtMin(min: number): string {
  if (min <= 0) return '0min'
  const h = Math.floor(min / 60)
  const m = min % 60
  if (h === 0) return `${m}min`
  if (m === 0) return `${h}hr`
  return `${h}hr ${m}min`
}

/** Returns true if this event has more than one participant (group meeting). */
function isGroupMeeting(event: CalendarEvent): boolean {
  if (!event.attendee_emails) return true // native-only event — assume group
  return event.attendee_emails.length >= 2
}

/** Helper to format time_label for the tray menu */
function formatTrayTime(startTime: string, endTime?: string): string {
  const now = new Date()
  const start = new Date(startTime)
  const diffMs = start.getTime() - now.getTime()
  const diffMin = Math.round(diffMs / 60_000)

  if (diffMin <= 0) {
    if (endTime && now > new Date(endTime)) return '' // already ended
    return 'Now'
  }

  if (diffMin < 480) return `in ${fmtMin(diffMin)}`

  const timePart = start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return timePart
}

/** Format the title to display in the menu bar next to the tray icon */
function formatMenuBarCountdown(event: CalendarEvent): string {
  const now = new Date()
  const start = new Date(event.start_time)
  const diffMs = start.getTime() - now.getTime()
  const diffMin = Math.floor(diffMs / 60_000)

  const truncatedTitle = truncate(event.meeting_title || 'Meeting', 15)

  if (diffMin <= 0) {
    if (event.end_time && now > new Date(event.end_time)) return '' // ended
    if (event.end_time) {
      const minsLeft = Math.ceil((new Date(event.end_time).getTime() - now.getTime()) / 60_000)
      if (minsLeft > 0) return `${fmtMin(minsLeft)} left: ${truncatedTitle}`
    }
    return `Now: ${truncatedTitle}`
  }

  // Show countdown for meetings starting within the next 24 hours
  if (diffMin < 1440) return `in ${fmtMin(diffMin)}: ${truncatedTitle}`

  return ''
}

/** Push meetings and update countdown */
async function refreshTrayDisplay() {
  if (!isDesktop()) return

  // 1. Group/format meetings for the tray menu list
  const now = new Date()
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const tomorrowStr = tomorrow.toDateString()

  const activeMeetings = _cachedEvents
    .filter(e => {
      // Drop meetings that have explicitly ended
      if (e.end_time && new Date(e.end_time) < now) return false
      // Drop meetings without end_time that started more than 60 minutes ago
      if (!e.end_time) {
        const startedMsAgo = now.getTime() - new Date(e.start_time).getTime()
        if (startedMsAgo > 60 * 60 * 1000) return false
      }
      return true
    })

  const trayMeetings: TrayMeeting[] = activeMeetings.map(e => {
    const startDate = new Date(e.start_time)
    const isTomorrow = startDate.toDateString() === tomorrowStr

    return {
      id: e.event_id,
      title: e.meeting_title || 'Untitled Meeting',
      time_label: formatTrayTime(e.start_time, e.end_time),
      is_tomorrow: isTomorrow,
    }
  }).filter(m => m.time_label !== '')

  // Update tray menu in Rust
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('update_tray_meetings', { meetings: trayMeetings })
  } catch (err) {
    console.warn('[desktopBridge] update_tray_meetings failed:', err)
  }

  // 2. Determine event for menu bar countdown.
  // Only show a running meeting's time-left if it has >1 participant (group meeting).
  // Solo blocks (1 attendee) are skipped — fall through to next upcoming instead.
  const activeMeeting = activeMeetings.find(e =>
    new Date(e.start_time) <= now &&
    (!e.end_time || new Date(e.end_time) > now) &&
    isGroupMeeting(e)
  )
  const eventForCountdown = activeMeeting ?? activeMeetings.find(e => new Date(e.start_time) > now)
  let menuBarTitle = ''
  if (eventForCountdown) {
    menuBarTitle = formatMenuBarCountdown(eventForCountdown)
  }

  // Set tray title in Rust
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_tray_title', { title: menuBarTitle })
  } catch (err) {
    console.warn('[desktopBridge] set_tray_title failed:', err)
  }

  // Calendar start-time notifications are handled by the Rust background thread
  // in lib.rs — JS timers are throttled by WKWebView when the window is hidden.
}

/** Fetch native EventKit events and merge with backend API events */
export async function syncCalendarEvents() {
  let freshEvents: CalendarEvent[] = []

  // 1. Pull from backend API (has attendees, agenda, etc.)
  try {
    const res = await api.get<{ status: string; events?: CalendarEvent[] }>('/api/calendar/upcoming-meetings')
    freshEvents = res.events ?? []
  } catch (err) {
    console.warn('[desktopBridge] backend calendar sync failed:', err)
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

  // Register "Take Notes" action button for all meeting notifications.
  try {
    await registerActionTypes([{
      id: 'MEETING',
      actions: [{ id: 'TAKE_NOTES', title: 'Take Notes', foreground: true }],
    }])
    await onAction((notification) => {
      // Fires on: action button click ("TAKE_NOTES") OR plain notification body tap
      if (notification.actionTypeId === 'MEETING' || (notification as unknown as Record<string, unknown>)['actionId'] === 'TAKE_NOTES') {
        const title = _lastNotifiedTitle
        _lastNotifiedTitle = ''
        void (async () => {
          try {
            const { invoke } = await import('@tauri-apps/api/core')
            await invoke('open_main_window')
          } catch { /* ignore */ }
          onStartRecording?.(title || undefined)
        })()
      }
    })
  } catch (err) {
    console.warn('[desktopBridge] registerActionTypes failed:', err)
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
