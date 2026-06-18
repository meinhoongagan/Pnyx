import { isDesktop } from './platform'
import { api } from './api'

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
// Separate sets for 5-min and 1-min notifications so both can fire for each event.
const _notifiedAt5min = new Set<string>()
const _notifiedAt1min = new Set<string>()

function truncate(str: string, maxLen = 15): string {
  if (str.length <= maxLen) return str
  return str.slice(0, maxLen - 3) + '...'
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

  if (diffMin < 60) return `in ${diffMin} min`

  if (diffMin < 480) {
    const h = Math.floor(diffMin / 60)
    const m = diffMin % 60
    return m === 0 ? `in ${h}h` : `in ${h}h ${m}min`
  }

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
    if (event.end_time && now > new Date(event.end_time)) {
      return ''
    }
    return `Now: ${truncatedTitle}`
  }

  // Show countdown for any meeting starting within the next 24 hours (1440 minutes)
  if (diffMin < 1440) {
    const h = Math.floor(diffMin / 60)
    const m = diffMin % 60
    if (h === 0) {
      return `in ${m}m: ${truncatedTitle}`
    }
    return m === 0 ? `in ${h}h: ${truncatedTitle}` : `in ${h}h ${m}m: ${truncatedTitle}`
  }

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

  // 2. Determine upcoming event for menu bar countdown
  const upcomingEvent = activeMeetings.find(e => new Date(e.start_time) > now)
  let menuBarTitle = ''
  if (upcomingEvent) {
    menuBarTitle = formatMenuBarCountdown(upcomingEvent)
  }

  // Set tray title in Rust
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('set_tray_title', { title: menuBarTitle })
  } catch (err) {
    console.warn('[desktopBridge] set_tray_title failed:', err)
  }

  // 3. Notifications: 5 minutes before and 1 minute before (Granola-style)
  for (const event of activeMeetings) {
    const start = new Date(event.start_time)
    const diffMs = start.getTime() - now.getTime()
    const title = event.meeting_title || 'Meeting'

    // 5-minute heads-up: fire once when event is 1–5 min away
    if (diffMs <= 5 * 60_000 && diffMs > 0) {
      if (!_notifiedAt5min.has(event.event_id)) {
        _notifiedAt5min.add(event.event_id)
        const minLeft = Math.ceil(diffMs / 60_000)
        void notify(
          `"${title}" starts in ${minLeft} min`,
          event.meeting_link ? `Join: ${event.meeting_link}` : 'Open Pnyx to start recording'
        )
      }
    }

    // 1-minute alert: fire once when the meeting is about to start
    if (diffMs <= 60_000 && diffMs >= -30_000) {
      if (!_notifiedAt1min.has(event.event_id)) {
        _notifiedAt1min.add(event.event_id)
        void notify(`"${title}" is starting now`, 'Open Pnyx to capture the meeting')
      }
    }
  }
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
  for (const id of [..._notifiedAt5min]) { if (!freshIds.has(id)) _notifiedAt5min.delete(id) }
  for (const id of [..._notifiedAt1min]) { if (!freshIds.has(id)) _notifiedAt1min.delete(id) }

  _cachedEvents = freshEvents
  await refreshTrayDisplay()
}

export interface DetectedMeeting {
  source: string       // "Zoom" | "Google Meet" | "Microsoft Teams" | …
  app_name: string
  window_title: string
}

/** Initialize tray updates & listen for Tauri events */
export async function initDesktopBridge(
  onOpenMeeting?: (meetingId: string) => void,
  onMeetingDetected?: (meeting: DetectedMeeting) => void,
): Promise<void> {
  if (!isDesktop() || _bridgeInitialized) return
  _bridgeInitialized = true

  // 1. Listen for events from Tauri menu actions + meeting detection
  try {
    const { listen } = await import('@tauri-apps/api/event')

    await listen<string>('tray://open-meeting', event => {
      const meetingId = event.payload
      if (onOpenMeeting) {
        onOpenMeeting(meetingId)
      } else {
        window.location.href = `/settings?tab=Calendar`
      }
    })

    // Non-calendar meeting detection (Zoom/Teams launch or Google Meet window)
    await listen<DetectedMeeting>('meeting://detected', event => {
      const meeting = event.payload
      // Always fire a system notification (like Granola) so the user sees it
      // even when Pnyx is in the background or behind other windows.
      void notify(
        `Looks like you're in a ${meeting.source} meeting`,
        'Open Pnyx to start recording'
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
        if (onMeetingDetected) onMeetingDetected(meeting)
      }
    } catch { /* ignore */ }
  }

  // 2. Request notification + calendar + screen-recording permissions eagerly at first launch.
  void requestNotificationPermission()
  void requestCalendarAccess()
  void requestScreenRecordingAccess()

  // 3. Start syncing calendar events (poll: every 30 seconds)
  await syncCalendarEvents()
  _slowTimerId = setInterval(syncCalendarEvents, 30 * 1000)

  // 4. Start fast updates for the menu bar countdown (poll: every 30 seconds)
  _fastTimerId = setInterval(refreshTrayDisplay, 30 * 1000)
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
export async function notify(title: string, body: string): Promise<void> {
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
      await invoke('plugin:notification|notify', { options: { title, body, id: Math.floor(Math.random() * 2_147_483_647) } })
    }
  } catch (err) {
    console.warn('[desktopBridge] notify failed:', err)
  }
}
