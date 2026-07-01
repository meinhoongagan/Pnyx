mod audio_capture;
mod tray;

use tauri::Manager;
use audio_capture::{start_system_capture, stop_system_capture};
use tray::{set_tray_state, update_tray_meetings, set_tray_title};

// De-risk spike (Phase 1): a trivial command the remote-loaded page can call
// to prove IPC works from the hosted URL through the Tauri capability.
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
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      tray::setup_tray(app.handle())?;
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
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
