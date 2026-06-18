'use client';

/**
 * desktopBridge.ts — Tauri ↔ TypeScript event bridge for the desktop build.
 *
 * Responsibilities:
 *  1. Listen for Tauri events emitted from Rust (tray menu clicks) and translate
 *     them into browser CustomEvents that React components handle.
 *  2. Expose helpers the UI calls to push state back to Rust.
 *  3. Sync upcoming meetings, update menu bar countdown, and trigger notifications.
 */

import { isDesktop } from './platform';
import { authFetch } from './api';

export interface CalendarEvent {
  event_id: string;
  meeting_title: string;
  meeting_link?: string;
  agenda_description?: string;
  attendee_emails?: string[];
  start_time: string; // ISO string
  end_time?: string; // ISO string;
}

interface TrayMeeting {
  id: string;
  title: string;
  time_label: string;
  is_tomorrow: boolean;
}

let _bridgeInitialized = false;
let _cachedEvents: CalendarEvent[] = [];
let _fastTimerId: any = null;
let _slowTimerId: any = null;
const _notifiedMeetingIds = new Set<string>();

/** In-memory cache: calendar event_id → full CalendarEvent.
 *  Populated by updateTrayMeetings so tray clicks can hand back full data. */
const _meetingCache = new Map<string, CalendarEvent>();

function truncate(str: string, maxLen = 15): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

/** Helper to format time_label for the tray menu */
function formatTrayTime(startTime: string, endTime?: string): string {
  const now = new Date();
  const start = new Date(startTime);
  const diffMs = start.getTime() - now.getTime();
  const diffMin = Math.round(diffMs / 60_000);

  if (diffMin <= 0) {
    if (endTime && now > new Date(endTime)) return ''; // already ended
    return 'Now';
  }

  if (diffMin < 60) return `in ${diffMin} min`;

  if (diffMin < 480) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return m === 0 ? `in ${h}h` : `in ${h}h ${m}min`;
  }

  const timePart = start.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return timePart;
}

/** Format the title to display in the menu bar next to the tray icon */
function formatMenuBarCountdown(event: CalendarEvent): string {
  const now = new Date();
  const start = new Date(event.start_time);
  const diffMs = start.getTime() - now.getTime();
  const diffMin = Math.floor(diffMs / 60_000);

  const truncatedTitle = truncate(event.meeting_title || 'Meeting', 15);

  if (diffMin <= 0) {
    if (event.end_time && now > new Date(event.end_time)) {
      return '';
    }
    return `Now: ${truncatedTitle}`;
  }

  // Show countdown for any meeting starting within the next 24 hours (1440 minutes)
  if (diffMin < 1440) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    if (h === 0) {
      return `in ${m}m: ${truncatedTitle}`;
    }
    return m === 0 ? `in ${h}h: ${truncatedTitle}` : `in ${h}h ${m}m: ${truncatedTitle}`;
  }

  return '';
}

/** Push meetings and update countdown, also fire notification if starting */
async function refreshTrayDisplay() {
  if (!isDesktop()) return;

  // 1. Group/format meetings for the tray menu list
  const now = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = tomorrow.toDateString();

  const activeMeetings = _cachedEvents.filter((e) => {
    // Drop meetings that have already ended
    if (e.end_time && new Date(e.end_time) < now) return false;
    return true;
  });

  const trayMeetings: TrayMeeting[] = activeMeetings.map((e) => {
    const startDate = new Date(e.start_time);
    const isTomorrow = startDate.toDateString() === tomorrowStr;

    return {
      id: e.event_id,
      title: e.meeting_title || 'Untitled Meeting',
      time_label: formatTrayTime(e.start_time, e.end_time),
      is_tomorrow: isTomorrow,
    };
  }).filter((m) => m.time_label !== '');

  // Update tray menu in Rust
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('update_tray_meetings', { meetings: trayMeetings });
  } catch (err) {
    console.warn('[desktopBridge] update_tray_meetings failed:', err);
  }

  // 2. Determine upcoming event for menu bar countdown
  const upcomingEvent = activeMeetings.find((e) => new Date(e.start_time) > now);
  let menuBarTitle = '';
  if (upcomingEvent) {
    menuBarTitle = formatMenuBarCountdown(upcomingEvent);
  }

  // Set tray title in Rust
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_tray_title', { title: menuBarTitle });
  } catch (err) {
    console.warn('[desktopBridge] set_tray_title failed:', err);
  }

  // 3. Check for meetings starting within the minute to notify the user
  for (const event of activeMeetings) {
    const start = new Date(event.start_time);
    const diffMs = start.getTime() - now.getTime();

    // Notify if starting within the minute
    if (diffMs <= 60_000 && diffMs >= -30_000) {
      if (!_notifiedMeetingIds.has(event.event_id)) {
        _notifiedMeetingIds.add(event.event_id);
        void notify('Meeting Starting Now', `"${event.meeting_title || 'Meeting'}" is starting now.`);
      }
    }
  }
}

/** Fetch events from backend API */
export async function syncCalendarEvents() {
  try {
    const res = await authFetch('/api/calendar/upcoming-meetings', { preventLogout: true });
    if (!res.ok) return;
    const data = await res.json() as { events?: CalendarEvent[] };
    _cachedEvents = data.events ?? [];
    
    // Refresh Cache for Tray Click references
    _meetingCache.clear();
    _cachedEvents.forEach((m) => _meetingCache.set(m.event_id, m));

    await refreshTrayDisplay();
  } catch (err) {
    console.warn('[desktopBridge] syncCalendarEvents failed:', err);
  }
}

/** Initialize tray updates & listen for Tauri events */
export async function initDesktopBridge(onOpenMeeting?: (meetingId: string) => void): Promise<void> {
  if (!isDesktop() || _bridgeInitialized) return;
  _bridgeInitialized = true;

  // 1. Listen for events from Tauri menu actions
  try {
    const { listen } = await import('@tauri-apps/api/event');

    // Tray "toggle" item → recording controls pick this up via addEventListener.
    await listen('tray://toggle-recording', () => {
      window.dispatchEvent(new CustomEvent('pnyx:tray-toggle'));
    });

    await listen<string>('tray://open-meeting', (event) => {
      const meetingId = event.payload;
      const meeting = _meetingCache.get(meetingId) ?? null;
      
      if (onOpenMeeting) {
        onOpenMeeting(meetingId);
      } else {
        window.dispatchEvent(
          new CustomEvent<{ meeting: CalendarEvent | null; eventId: string }>(
            'pnyx:tray-open-meeting',
            { detail: { meeting, eventId: meetingId } },
          ),
        );
      }
    });
  } catch (err) {
    console.warn('[desktopBridge] listen failed:', err);
  }

  // 2. Start syncing calendar events (poll: every 30 seconds)
  await syncCalendarEvents();
  _slowTimerId = setInterval(syncCalendarEvents, 30 * 1000);

  // 3. Start fast updates for the menu bar countdown (fast poll: every 30 seconds)
  _fastTimerId = setInterval(refreshTrayDisplay, 30 * 1000);
}

/** Clear timers on app unload */
export function cleanupDesktopBridge() {
  if (_slowTimerId) clearInterval(_slowTimerId);
  if (_fastTimerId) clearInterval(_fastTimerId);
  _bridgeInitialized = false;
}

/** Update the tray icon state ('idle' | 'recording' | 'processing') */
export async function setTrayState(state: 'idle' | 'recording' | 'processing'): Promise<void> {
  if (!isDesktop()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_tray_state', { state });
  } catch (err) {
    console.warn('[desktopBridge] set_tray_state failed:', err);
  }
}

/** Send a native OS notification and request permission if needed */
export async function notify(title: string, body: string): Promise<void> {
  if (!isDesktop() || typeof Notification === 'undefined') return;
  try {
    let permission = Notification.permission;
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }
    if (permission === 'granted') {
      const notification = new Notification(title, { body });
      notification.onclick = () => {
        // Bring app window to focus
        import('@tauri-apps/api/core').then(({ invoke }) => {
          invoke('open_main_window').catch(err => console.warn(err));
        });
      };
    }
  } catch (err) {
    console.warn('[desktopBridge] notify failed:', err);
  }
}
