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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_shell::init())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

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

      // Request Screen Recording permission on the main thread (required by macOS).
      // This shows the one-time system dialog; subsequent launches are silent no-ops.
      #[cfg(target_os = "macos")]
      meeting_detector::ensure_screen_recording_permission();

      // Start background meeting detection (NSWorkspace + CGWindowList).
      #[cfg(target_os = "macos")]
      meeting_detector::start_meeting_detection(app.handle().clone());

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
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
