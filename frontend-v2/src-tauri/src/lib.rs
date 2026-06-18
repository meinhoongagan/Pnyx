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
