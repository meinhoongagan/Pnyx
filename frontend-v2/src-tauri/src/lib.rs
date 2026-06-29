mod audio_capture;
mod tray;
#[cfg(target_os = "macos")]
mod calendar_monitor;
#[cfg(target_os = "macos")]
mod meeting_detector;

use tauri::{Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;
use audio_capture::{start_system_capture, stop_system_capture};
use tray::{set_tray_state, update_tray_meetings, set_tray_title};

// JS pushes its Google Calendar events here so the notification thread can
// fire on those events (EventKit only sees Apple Calendar, not Google Calendar).
use std::sync::{OnceLock, Mutex};

#[derive(serde::Deserialize, Clone, Debug)]
struct JsCalEvent {
  pub event_id: String,
  pub meeting_title: String,
  pub start_time: String,
  pub end_time: Option<String>,
  pub meeting_link: Option<String>,
}

static JS_EVENTS: OnceLock<Mutex<Vec<JsCalEvent>>> = OnceLock::new();

fn js_events() -> &'static Mutex<Vec<JsCalEvent>> {
  JS_EVENTS.get_or_init(|| Mutex::new(Vec::new()))
}

// When a calendar notification fires, store the meeting title here.
// When the window next gains focus (user tapped the notification), we
// emit it to JS so it can auto-start recording. Cleared after one use.
static PENDING_NOTIF_TITLE: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn pending_notif_title() -> &'static Mutex<Option<String>> {
  PENDING_NOTIF_TITLE.get_or_init(|| Mutex::new(None))
}

/// Register the "MEETING" notification category with a "Take Notes" action button
/// directly via UNUserNotificationCenter at app startup. This is more reliable than
/// waiting for JS to call registerActionTypes, and persists across app launches.
#[cfg(target_os = "macos")]
fn register_notification_category() {
  use objc2_user_notifications::{
    UNNotificationAction, UNNotificationActionOptions,
    UNNotificationCategory, UNNotificationCategoryOptions,
    UNUserNotificationCenter,
  };
  use objc2_foundation::{NSArray, NSSet, NSString};

  unsafe {
    let center = UNUserNotificationCenter::currentNotificationCenter();

    let action_id = NSString::from_str("TAKE_NOTES");
    let action_title = NSString::from_str("Take Notes");
    let action = UNNotificationAction::actionWithIdentifier_title_options(
      &action_id,
      &action_title,
      UNNotificationActionOptions::Foreground,
    );

    let category_id = NSString::from_str("MEETING");
    let actions = NSArray::from_retained_slice(&[action]);
    let intent_ids: &NSArray<NSString> = &NSArray::new();
    let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
      &category_id,
      &actions,
      intent_ids,
      UNNotificationCategoryOptions(0),
    );

    let categories = NSSet::from_retained_slice(&[category]);
    center.setNotificationCategories(&categories);
    log::info!("[notif] registered MEETING category with Take Notes action");
  }
}

/// Called from JS every time _cachedEvents is updated (after syncCalendarEvents).
/// Stores Google Calendar events so the Rust notification thread can read them.
#[tauri::command]
fn store_upcoming_events(events: Vec<JsCalEvent>) {
  if let Ok(mut stored) = js_events().lock() {
    log::info!("[notif] store_upcoming_events: {} events received from JS", events.len());
    for e in &events {
      log::info!("[notif]   event_id={} title={:?} start_time={}", e.event_id, e.meeting_title, e.start_time);
    }
    *stored = events;
  }
}

/// Parse ISO-8601 datetime → Unix seconds (UTC).
/// Handles both "YYYY-MM-DDTHH:MM:SSZ" and "YYYY-MM-DDTHH:MM:SS+HH:MM" offsets.
fn parse_iso_unix(s: &str) -> Option<i64> {
  if s.len() < 19 { return None; }
  let yr: i64 = s[0..4].parse().ok()?;
  let mo: i64 = s[5..7].parse().ok()?;
  let da: i64 = s[8..10].parse().ok()?;
  let hr: i64 = s[11..13].parse().ok()?;
  let mn: i64 = s[14..16].parse().ok()?;
  let sc: i64 = s[17..19].parse().ok()?;
  let y = if mo <= 2 { yr - 1 } else { yr };
  let m = if mo <= 2 { mo + 9 } else { mo - 3 };
  let era = (if y >= 0 { y } else { y - 399 }) / 400;
  let yoe = y - era * 400;
  let doy = (153 * m + 2) / 5 + da - 1;
  let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  let days = era * 146_097 + doe - 719_468;
  let wall = days * 86_400 + hr * 3_600 + mn * 60 + sc;

  // Parse timezone offset: "Z" → 0, "+05:30" → +19800, "-08:00" → -28800
  let tz = &s[19..];
  let offset_secs: i64 = if tz.starts_with('Z') || tz.is_empty() {
    0
  } else if tz.len() >= 6 {
    let sign: i64 = if tz.starts_with('-') { -1 } else { 1 };
    let th: i64 = tz[1..3].parse().unwrap_or(0);
    let tm: i64 = tz[4..6].parse().unwrap_or(0);
    sign * (th * 3600 + tm * 60)
  } else {
    0
  };

  // UTC = wall clock − offset  (e.g. IST 17:39 − (+05:30) = UTC 12:09)
  Some(wall - offset_secs)
}

#[tauri::command]
fn ping() -> String {
  "pong".to_string()
}

fn url_decode(s: &str) -> String {
  let bytes = s.as_bytes();
  let mut out: Vec<u8> = Vec::with_capacity(s.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'%' && i + 2 < bytes.len() {
      if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
        if let Ok(byte) = u8::from_str_radix(hex, 16) {
          out.push(byte);
          i += 3;
          continue;
        }
      }
    } else if bytes[i] == b'+' {
      out.push(b' ');
      i += 1;
      continue;
    }
    out.push(bytes[i]);
    i += 1;
  }
  String::from_utf8_lossy(&out).into_owned()
}

/// Start a temporary HTTP server on 127.0.0.1 on a random free port.
/// Returns the port to the frontend so it can use `http://127.0.0.1:{port}` as
/// the OAuth redirect_uri.  Google auto-approves all loopback redirects for
/// Desktop app OAuth clients — no Google Cloud Console configuration needed.
///
/// The server accepts exactly one request (the OAuth callback), emits the
/// authorization code via the "oauth://callback" Tauri event, sends a
/// "you can close this tab" HTML page to the browser, then exits.
#[tauri::command]
fn start_oauth_listener(app: tauri::AppHandle) -> Result<u16, String> {
  use std::io::{Read, Write};
  use std::net::TcpListener;

  let listener = TcpListener::bind("127.0.0.1:0")
    .map_err(|e| format!("failed to bind oauth listener: {e}"))?;
  let port = listener
    .local_addr()
    .map_err(|e| e.to_string())?
    .port();

  std::thread::spawn(move || {
    let Ok((mut stream, _)) = listener.accept() else { return };

    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).unwrap_or(0);
    let request = String::from_utf8_lossy(&buf[..n]);

    // Parse the code from "GET /?code=...&state=... HTTP/1.1"
    let code = request
      .lines()
      .next()
      .and_then(|line| line.split(' ').nth(1))
      .and_then(|path| path.splitn(2, '?').nth(1))
      .and_then(|query| {
        query.split('&').find_map(|kv| {
          let mut parts = kv.splitn(2, '=');
          if parts.next() == Some("code") { parts.next().map(str::to_string) } else { None }
        })
      });

    let error = request
      .lines()
      .next()
      .and_then(|line| line.split(' ').nth(1))
      .and_then(|path| path.splitn(2, '?').nth(1))
      .and_then(|query| {
        query.split('&').find_map(|kv| {
          let mut parts = kv.splitn(2, '=');
          if parts.next() == Some("error") { parts.next().map(str::to_string) } else { None }
        })
      });

    let (status, body) = if code.is_some() {
      ("200 OK", "<html><head><style>body{font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f0f0f;color:#fff}</style></head><body><div style='text-align:center'><h2 style='color:#6352ed'>Signed in!</h2><p style='opacity:.6'>You can close this tab and return to Pnyx.</p></div><script>setTimeout(()=>window.close(),1500)</script></body></html>")
    } else {
      ("400 Bad Request", "<html><body>Sign-in failed. You can close this tab.</body></html>")
    };

    let response = format!(
      "HTTP/1.1 {status}\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
      body.len()
    );
    let _ = stream.write_all(response.as_bytes());

    if let Some(code) = code {
      // URL-decode the code before emitting — Google codes contain '/' encoded as %2F.
      // If we emit the raw percent-encoded string, the JS URLSearchParams in the token
      // exchange will double-encode it (%2F → %252F) and Google rejects the request.
      app.emit("oauth://callback", url_decode(&code)).ok();
    } else if let Some(err) = error {
      app.emit("oauth://callback-error", url_decode(&err)).ok();
    }
  });

  Ok(port)
}

#[tauri::command]
fn open_main_window(app: tauri::AppHandle) -> Result<(), String> {
  if let Some(w) = app.get_webview_window("main") {
    w.show().map_err(|e| e.to_string())?;
    w.set_focus().map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[tauri::command]
fn show_overlay(app: tauri::AppHandle) -> Result<(), String> {
  // If already exists, just show it
  if let Some(win) = app.get_webview_window("overlay") {
    win.show().map_err(|e| e.to_string())?;
    return Ok(());
  }

  let win = tauri::WebviewWindowBuilder::new(
    &app,
    "overlay",
    tauri::WebviewUrl::App("/overlay".into()),
  )
  .title("Pnyx Recording")
  .always_on_top(true)
  .decorations(false)
  .transparent(true)
  .resizable(false)
  .inner_size(240.0, 54.0)
  .skip_taskbar(true)
  .build()
  .map_err(|e| e.to_string())?;

  // Centre horizontally, place below macOS menu bar (~32pt)
  if let Ok(Some(monitor)) = app.primary_monitor() {
    let sf = monitor.scale_factor();
    let sw = monitor.size().width as f64;
    let ww = 240.0 * sf;
    let x = ((sw - ww) / 2.0) as i32;
    let y = (32.0 * sf) as i32;
    win.set_position(tauri::PhysicalPosition::new(x, y))
      .map_err(|e| e.to_string())?;
  }

  Ok(())
}

#[tauri::command]
fn hide_overlay(app: tauri::AppHandle) -> Result<(), String> {
  if let Some(win) = app.get_webview_window("overlay") {
    win.hide().map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_shell::init())
    .setup(|app| {
      // Always write logs to the log file (not debug-only) so we can diagnose issues in release builds.
      app.handle().plugin(
        tauri_plugin_log::Builder::default()
          .level(log::LevelFilter::Info)
          .build(),
      )?;

      // Forward deep-link URLs (pnyx://) to the frontend as "deep-link://open" events.
      let handle = app.handle().clone();
      app.deep_link().on_open_url(move |event| {
        let urls: Vec<String> = event.urls().iter().map(|u| u.to_string()).collect();
        if let Some(w) = handle.get_webview_window("main") {
          w.show().ok();
          w.set_focus().ok();
        }
        handle.emit("deep-link://open", urls).ok();
      });

      tray::setup_tray(app.handle())?;

      // Register "MEETING" notification category with "Take Notes" action button.
      // Must happen before any notification fires. Persists in the OS across launches.
      #[cfg(target_os = "macos")]
      register_notification_category();

      // Request Screen Recording permission on the main thread (required by macOS).
      // This shows the one-time system dialog; subsequent launches are silent no-ops.
      #[cfg(target_os = "macos")]
      meeting_detector::ensure_screen_recording_permission();

      // Start background meeting detection (NSWorkspace + CGWindowList).
      #[cfg(target_os = "macos")]
      meeting_detector::start_meeting_detection(app.handle().clone());

      // Calendar start-time notifications — native Rust thread, not throttled by
      // macOS WKWebView (JS timers are throttled when the window is hidden).
      // Reads from JS_EVENTS (Google Calendar events pushed from JS) rather than
      // EventKit, because the user may not have Google Calendar synced to Apple Calendar.
      {
        use std::sync::{Arc, Mutex};
        use std::collections::HashSet;
        use tauri_plugin_notification::NotificationExt;

        let notified: Arc<Mutex<HashSet<String>>> = Arc::new(Mutex::new(HashSet::new()));
        let handle = app.handle().clone();

        std::thread::spawn(move || {
          log::info!("[notif] calendar notification thread started");
          loop {
            std::thread::sleep(std::time::Duration::from_secs(20));

            let now_secs = std::time::SystemTime::now()
              .duration_since(std::time::UNIX_EPOCH)
              .unwrap_or_default()
              .as_secs() as i64;

            // Snapshot events while holding the lock briefly
            let events: Vec<JsCalEvent> = js_events()
              .lock()
              .map(|g| g.clone())
              .unwrap_or_default();

            log::info!("[notif] tick: now_secs={} events_stored={}", now_secs, events.len());

            if let Ok(mut seen) = notified.lock() {
              for ev in &events {
                if let Some(start_ts) = parse_iso_unix(&ev.start_time) {
                  let diff = start_ts - now_secs;
                  log::info!("[notif]   {:?} start={} diff={}s seen={}", ev.meeting_title, ev.start_time, diff, seen.contains(&ev.event_id));
                  // Window: 0s to -300s (5 min after start, handles sleep/wake gaps).
                  if diff <= 0 && diff >= -300 {
                    if !seen.contains(&ev.event_id) {
                      seen.insert(ev.event_id.clone());
                      let body = "Open Pnyx to capture the meeting".to_string();
                      let title_str = format!("\"{}\" is starting now", ev.meeting_title);
                      log::info!("[notif] firing notification: {:?}", title_str);
                      // Store title so we can start recording when user taps notification.
                      if let Ok(mut p) = pending_notif_title().lock() { *p = Some(ev.meeting_title.clone()); }
                      // Try with action button; fall back to plain if type isn't registered.
                      let result_with_action = handle.notification()
                        .builder()
                        .title(&title_str)
                        .body(&body)
                        .action_type_id("MEETING")
                        .show();
                      log::info!("[notif] notification with action result: {:?}", result_with_action.is_ok());
                      if result_with_action.is_err() {
                        let result_plain = handle.notification()
                          .builder()
                          .title(&title_str)
                          .body(&body)
                          .show();
                        log::info!("[notif] plain notification result: {:?}", result_plain.is_ok());
                      }
                      // Tell JS which meeting title was notified (onAction / focus handler).
                      handle.emit("calendar://meeting-starting", &ev.meeting_title).ok();
                    }
                  } else if diff < -600 {
                    // Purge stale so a rescheduled meeting can re-notify.
                    seen.remove(&ev.event_id);
                  }
                } else {
                  log::warn!("[notif]   {:?} could not parse start_time={}", ev.meeting_title, ev.start_time);
                }
              }
            }
          }
        });
      }

      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      ping,
      start_oauth_listener,
      start_system_capture,
      stop_system_capture,
      set_tray_state,
      update_tray_meetings,
      set_tray_title,
      open_main_window,
      show_overlay,
      hide_overlay,
      store_upcoming_events,
      #[cfg(target_os = "macos")]
      calendar_monitor::calendar_access_status,
      #[cfg(target_os = "macos")]
      calendar_monitor::request_calendar_access,
      #[cfg(target_os = "macos")]
      calendar_monitor::get_local_upcoming_events,
      #[cfg(target_os = "macos")]
      meeting_detector::check_active_meetings,
      #[cfg(target_os = "macos")]
      meeting_detector::check_screen_recording_access,
      #[cfg(target_os = "macos")]
      meeting_detector::request_screen_recording_access,
      #[cfg(target_os = "macos")]
      meeting_detector::open_screen_recording_settings,
    ])
    // Hide the window on close instead of quitting — tray stays alive.
    // The user quits via Tray → Quit, which calls app.exit(0).
    .on_window_event(|window, event| {
      // Overlay has no decorations and no notification logic — skip it.
      if window.label() == "overlay" { return; }
      match event {
        tauri::WindowEvent::CloseRequested { api, .. } => {
          api.prevent_close();
          window.hide().ok();
        }
        tauri::WindowEvent::Focused(true) => {
          // User tapped a calendar notification → window gained focus.
          // If there's a pending meeting title, tell JS to start recording.
          if let Ok(mut p) = pending_notif_title().lock() {
            if let Some(title) = p.take() {
              log::info!("[notif] window focused with pending title {:?} → starting recording", title);
              window.emit("calendar://notification-tapped", &title).ok();
            }
          }
        }
        _ => {}
      }
    })
    .build(tauri::generate_context!())
    .expect("error building tauri application")
    .run(|_app, event| {
      // Prevent Cmd+Q / File→Quit from killing the process.
      // The only true exit path is Tray → Quit (which calls app.exit(0)).
      if let tauri::RunEvent::ExitRequested { api, .. } = event {
        api.prevent_exit();
      }
    });
}
