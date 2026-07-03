use tauri::{
    image::Image,
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, Wry,
};

// Raw RGBA bytes (22 × 22 × 4) embedded at compile time.
const ICON_IDLE_RGBA: &[u8] = include_bytes!("../icons/tray-idle.rgba");
const ICON_RECORDING_RGBA: &[u8] = include_bytes!("../icons/tray-recording.rgba");
const ICON_PROCESSING_RGBA: &[u8] = include_bytes!("../icons/tray-processing.rgba");
const TRAY_SIZE: u32 = 22;
const TRAY_ID: &str = "pnyx-tray";

fn make_image(rgba: &[u8]) -> Image<'_> {
    Image::new(rgba, TRAY_SIZE, TRAY_SIZE)
}

/// Meeting data sent from the TypeScript side to populate the tray menu.
#[derive(serde::Deserialize, Debug)]
pub struct TrayMeeting {
    pub id: String,
    pub title: String,
    /// Pre-formatted time label, e.g. "2:00 PM" or "● 10:30 AM" for ongoing.
    pub time_label: String,
}

/// Build the tray right-click menu from today's meetings.
///
/// Structure:
///   [● 10:00 AM  Team Standup]   ← ongoing
///   [  11:30 AM  Product Review]
///   ─────────────────────────────
///   Open Pnyx
///   ─────────────────────────────
///   Quit
fn build_tray_menu(app: &AppHandle<Wry>, meetings: &[TrayMeeting], calendar_connected: bool) -> tauri::Result<Menu<Wry>> {
    let mut items: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();

    if !calendar_connected {
        let item = MenuItem::with_id(app, "connect-calendar", "Connect your calendar →", true, None::<&str>)?;
        items.push(Box::new(item));
    } else if meetings.is_empty() {
        let placeholder = MenuItem::with_id(app, "no-meetings", "No meetings today", false, None::<&str>)?;
        items.push(Box::new(placeholder));
    } else {
        for m in meetings {
            let label = format!("{}  {}", m.time_label, m.title);
            let id = format!("meeting:{}", m.id);
            let item = MenuItem::with_id(app, id, label, true, None::<&str>)?;
            items.push(Box::new(item));
        }
    }

    let sep1 = PredefinedMenuItem::separator(app)?;
    let open = MenuItem::with_id(app, "open-app", "Open Pnyx", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let version_label = format!("Version {}", app.package_info().version);
    let version = MenuItem::with_id(app, "version", version_label, false, None::<&str>)?;

    items.push(Box::new(sep1));
    items.push(Box::new(open));
    items.push(Box::new(sep2));
    items.push(Box::new(quit));
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    items.push(Box::new(version));

    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
    Menu::with_items(app, &refs)
}

/// Set up the macOS menu-bar tray icon.
///
/// Left-click → show/focus main window.
/// Right-click → menu (meetings, Open Pnyx, Quit).
/// Meeting items emit `tray://open-meeting` with the calendar event ID.
pub fn setup_tray(app: &AppHandle<Wry>) -> tauri::Result<()> {
    let initial_menu = build_tray_menu(app, &[], false)?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(make_image(ICON_IDLE_RGBA))
        .menu(&initial_menu)
        .tooltip("Pnyx")
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let id = event.id.as_ref();
            if let Some(meeting_id) = id.strip_prefix("meeting:") {
                // Pass the calendar event ID to the frontend; it looks up full data
                // from its in-memory cache built by updateTrayMeetings().
                app.emit("tray://open-meeting", meeting_id.to_string()).ok();
                // Restore regular policy (Dock icon) and bring the window to front.
                #[cfg(target_os = "macos")]
                super::set_activation_policy(false);
                if let Some(w) = app.get_webview_window("main") {
                    w.show().ok();
                    w.set_focus().ok();
                }
            } else {
                match id {
                    "connect-calendar" => {
                        #[cfg(target_os = "macos")]
                        super::set_activation_policy(false);
                        if let Some(w) = app.get_webview_window("main") {
                            w.show().ok();
                            w.set_focus().ok();
                        }
                        app.emit("tray://open-settings", "calendar").ok();
                    }
                    "open-app" => {
                        // Restore regular policy (Dock icon) before showing window.
                        #[cfg(target_os = "macos")]
                        super::set_activation_policy(false);
                        if let Some(w) = app.get_webview_window("main") {
                            w.show().ok();
                            w.set_focus().ok();
                        }
                        // Tell the frontend this was a plain "Open Pnyx" click,
                        // not a meeting selection — so it can navigate home instead
                        // of staying on whichever route it was last on.
                        app.emit("tray://open-app", ()).ok();
                    }
                    "quit" => {
                        // Emit event so the frontend can show a confirmation dialog.
                        app.emit("tray://quit-requested", ()).ok();
                        // Restore regular policy and show window so the dialog is visible.
                        #[cfg(target_os = "macos")]
                        super::set_activation_policy(false);
                        if let Some(w) = app.get_webview_window("main") {
                            w.show().ok();
                            w.set_focus().ok();
                        }
                    }
                    _ => {}
                }
            }
        })
        .on_tray_icon_event(|_tray, _event| {})
        .build(app)?;

    Ok(())
}

/// Update the tray menu with fresh upcoming meeting data.
/// Called from the TypeScript side whenever calendar events are refreshed.
#[tauri::command]
pub fn update_tray_meetings(meetings: Vec<TrayMeeting>, calendar_connected: bool, app: AppHandle) -> Result<(), String> {
    let tray = app
        .tray_by_id(TRAY_ID)
        .ok_or_else(|| "tray not found".to_string())?;

    let new_menu = build_tray_menu(&app, &meetings, calendar_connected).map_err(|e| e.to_string())?;
    tray.set_menu(Some(new_menu)).map_err(|e| e.to_string())?;

    Ok(())
}

/// Swap the tray icon to reflect recording state.
/// `state` is `"idle"` | `"recording"` | `"processing"`.
#[tauri::command]
pub fn set_tray_state(state: String, app: AppHandle) -> Result<(), String> {
    let tray = app
        .tray_by_id(TRAY_ID)
        .ok_or_else(|| "tray not found".to_string())?;

    let icon_rgba: &[u8] = match state.as_str() {
        "recording" => ICON_RECORDING_RGBA,
        "processing" => ICON_PROCESSING_RGBA,
        _ => ICON_IDLE_RGBA,
    };
    tray.set_icon(Some(make_image(icon_rgba)))
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Set the tray title text (visible in the macOS menu bar).
#[tauri::command]
pub fn set_tray_title(title: String, app: AppHandle) -> Result<(), String> {
    let tray = app
        .tray_by_id(TRAY_ID)
        .ok_or_else(|| "tray not found".to_string())?;

    #[cfg(target_os = "macos")]
    tray.set_title(Some(title)).map_err(|e| e.to_string())?;

    Ok(())
}
