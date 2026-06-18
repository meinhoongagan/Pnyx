/// Non-calendar meeting detection.
///
/// Two complementary surfaces:
///   1. NSWorkspace — event-driven app list, catches Zoom/Teams/Webex the instant they appear.
///   2. CGWindowList — lightweight metadata scan (titles only, no pixels) catches Google Meet
///      running in a browser tab and any other meeting that opens a titled window.
///
/// Both surfaces are checked in a single 5-second polling loop. CPU at rest is negligible:
/// NSWorkspace.runningApplications is O(n) string comparison, CGWindowList returns metadata only.
///
/// Screen Recording permission is required for kCGWindowName (window titles).
/// Without it, titles are redacted by macOS security and CGWindowList detection silently fails.
/// We request it once at startup — the prompt says "record your screen" but we only read
/// window metadata, not pixels.
use core_foundation::base::TCFType;
use core_foundation::string::CFString;
use core_graphics::window::copy_window_info;
use objc2::rc::Retained;
use objc2_app_kit::{NSRunningApplication, NSWorkspace};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

// Screen Recording access — available macOS 10.15+.
// Required so kCGWindowName is not redacted for windows owned by other processes.
#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// Serialized payload emitted to the frontend as `"meeting://detected"`.
#[derive(serde::Serialize, Clone, Debug)]
pub struct DetectedMeeting {
    pub source: String,       // e.g. "Zoom", "Google Meet", "Microsoft Teams"
    pub app_name: String,     // display name
    pub window_title: String, // best window title we found, or ""
}

// Known native meeting apps: (bundle ID, display name)
const MEETING_APPS: &[(&str, &str)] = &[
    ("us.zoom.xos", "Zoom"),
    ("com.microsoft.teams2", "Microsoft Teams"),
    ("com.microsoft.teams", "Microsoft Teams"),
    ("com.cisco.webex.meetings", "Webex"),
    ("com.cisco.ciscowebexmeetings", "Webex"),
    ("com.loom.desktop", "Loom"),
    ("com.skype.skype", "Skype"),
    ("com.discord", "Discord"),
    ("com.bluejeans.BlueJeans", "BlueJeans"),
];

// Keywords in window titles that indicate a browser-based meeting.
// Google Meet tab titles look like "Meet – abc-defg-hij – Google Chrome"
// (en-dash U+2013) or "Someone | Google Meet" — so we match several patterns.
const MEETING_TITLE_KEYWORDS: &[(&str, &str)] = &[
    ("Google Meet", "Google Meet"),      // tab title contains the brand
    ("Meet \u{2013}", "Google Meet"),    // "Meet – <room-code>" (en-dash, Chrome's format)
    ("Meet - Google", "Google Meet"),    // "Meet - Google Meet" hyphen variant
    ("Zoom Meeting", "Zoom"),
    ("Zoom Webinar", "Zoom"),
    ("Microsoft Teams", "Microsoft Teams"),
    ("Webex Meeting", "Webex"),
    ("Webex", "Webex"),
    ("GoToMeeting", "GoToMeeting"),
];

/// State shared with the polling loop.
struct DetectorState {
    /// Bundle IDs (native apps) or window-title keys we've already notified about.
    notified: HashSet<String>,
    /// Bundle IDs that were already running when Pnyx launched (don't notify on startup).
    pre_existing: HashSet<String>,
}

/// Must be called from the main thread — macOS rejects permission dialogs from background threads.
///
/// On macOS 26 (Tahoe) CGPreflightScreenCaptureAccess() returns `true` even when
/// kCGWindowName access is not yet granted — the old API changed meaning. We use
/// SCShareableContent::get() from ScreenCaptureKit, which is the modern canonical
/// trigger for the Screen Recording permission dialog on macOS 13+.
pub fn ensure_screen_recording_permission() {
    let preflight = unsafe { CGPreflightScreenCaptureAccess() };
    log::info!("[meeting_detector] screen recording preflight (legacy): {}", preflight);

    // ScreenCaptureKit get() is the correct modern API to trigger the permission dialog.
    // It blocks briefly, fails with an error if permission is denied, and — critically —
    // always registers the app in System Settings > Screen Recording.
    use screencapturekit::prelude::SCShareableContent;
    match SCShareableContent::get() {
        Ok(_) => {
            log::info!("[meeting_detector] SCShareableContent::get() succeeded — screen recording granted");
        }
        Err(e) => {
            log::warn!("[meeting_detector] SCShareableContent::get() failed ({e:?}) — screen recording denied or not yet requested");
            // Also try the legacy API in case SCK dialog was suppressed.
            unsafe { CGRequestScreenCaptureAccess() };
        }
    }
}

/// Open the Screen Recording section of System Settings (for UI guidance when permission is denied).
#[tauri::command]
pub fn open_screen_recording_settings() {
    use std::process::Command;
    // Works on macOS 13+; on 15+ opens Privacy > Screen Recording directly.
    let _ = Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn();
}

pub fn start_meeting_detection(handle: AppHandle) {
    std::thread::spawn(move || {
        // Seed pre-existing apps so we don't fire for apps already open at launch.
        let pre_existing = snapshot_running_bundle_ids();

        let state = Arc::new(Mutex::new(DetectorState {
            notified: HashSet::new(),
            pre_existing,
        }));

        // Run an immediate check on startup, then poll every 5 seconds.
        check_and_emit(&handle, &state);
        loop {
            std::thread::sleep(std::time::Duration::from_secs(5));
            check_and_emit(&handle, &state);
        }
    });
}

fn check_and_emit(handle: &AppHandle, state: &Arc<Mutex<DetectorState>>) {
    // ── Surface 1: NSWorkspace running apps ─────────────────────────────────
    let running = snapshot_running_bundle_ids();

    for (bundle_id, display_name) in MEETING_APPS {
        let bundle_id = bundle_id.to_string();
        if !running.contains(&bundle_id) {
            continue;
        }

        let mut st = state.lock().unwrap();
        if st.pre_existing.contains(&bundle_id) || st.notified.contains(&bundle_id) {
            continue;
        }
        st.notified.insert(bundle_id.clone());
        drop(st);

        let _ = handle.emit(
            "meeting://detected",
            DetectedMeeting {
                source: display_name.to_string(),
                app_name: display_name.to_string(),
                window_title: String::new(),
            },
        );
    }

    // Forget pre-existing entries for apps that are no longer running
    // so if the user quits and re-opens Zoom we notify again.
    {
        let mut st = state.lock().unwrap();
        st.pre_existing.retain(|id| running.contains(id));
        // Also clear notified entries for apps that stopped running.
        st.notified.retain(|id| running.contains(id));
    }

    // ── Surface 2: CGWindowList title scan ──────────────────────────────────
    let window_titles = scan_window_titles();

    for title in &window_titles {
        for (keyword, source_name) in MEETING_TITLE_KEYWORDS {
            if !title.to_lowercase().contains(&keyword.to_lowercase()) {
                continue;
            }

            let key = format!("window::{}", source_name);
            let mut st = state.lock().unwrap();
            if st.notified.contains(&key) {
                continue;
            }
            st.notified.insert(key);
            drop(st);

            let _ = handle.emit(
                "meeting://detected",
                DetectedMeeting {
                    source: source_name.to_string(),
                    app_name: source_name.to_string(),
                    window_title: title.clone(),
                },
            );
            break;
        }
    }

    // Clear stale window-title notifications when the windows disappear.
    {
        let mut st = state.lock().unwrap();
        st.notified.retain(|key| {
            if !key.starts_with("window::") {
                return true;
            }
            let source = &key["window::".len()..];
            window_titles.iter().any(|t| {
                MEETING_TITLE_KEYWORDS
                    .iter()
                    .any(|(kw, sn)| *sn == source && t.to_lowercase().contains(&kw.to_lowercase()))
            })
        });
    }
}

/// Returns the set of bundle IDs for all currently running applications.
fn snapshot_running_bundle_ids() -> HashSet<String> {
    let mut ids = HashSet::new();
    let ws = NSWorkspace::sharedWorkspace();
    let apps: Retained<objc2_foundation::NSArray<NSRunningApplication>> =
        ws.runningApplications();
    for i in 0..apps.len() {
        let app = apps.objectAtIndex(i);
        if let Some(bid) = app.bundleIdentifier() {
            ids.insert(bid.to_string());
        }
    }
    ids
}

/// Returns all on-screen window titles (metadata only, no pixel capture).
/// Requires Screen Recording permission — without it kCGWindowName is redacted (null).
fn scan_window_titles() -> Vec<String> {
    use core_foundation::base::CFGetTypeID;
    use core_foundation::dictionary::CFDictionaryRef;
    use core_foundation::string::CFStringRef;
    use std::ffi::c_void;

    let mut titles = Vec::new();

    let info = match copy_window_info(
        core_graphics::window::kCGWindowListOptionOnScreenOnly
            | core_graphics::window::kCGWindowListExcludeDesktopElements,
        0,
    ) {
        Some(arr) => arr,
        None => return titles,
    };

    let name_key = CFString::new("kCGWindowName");
    let owner_key = CFString::new("kCGWindowOwnerName");
    let mut any_title_visible = false;

    unsafe {
        for dict_ptr in info.get_all_values() {
            let dict_ref = dict_ptr as CFDictionaryRef;
            if dict_ref.is_null() { continue; }

            // kCGWindowOwnerName (app name) is always readable — log it for diagnostics.
            let owner_ptr: *const c_void = core_foundation::dictionary::CFDictionaryGetValue(
                dict_ref,
                owner_key.as_concrete_TypeRef() as *const c_void,
            );
            let owner = if !owner_ptr.is_null() && CFGetTypeID(owner_ptr) == CFString::type_id() {
                let s: CFString = TCFType::wrap_under_get_rule(owner_ptr as CFStringRef);
                s.to_string()
            } else {
                String::new()
            };

            // kCGWindowName (window title) requires Screen Recording permission.
            let val_ptr: *const c_void = core_foundation::dictionary::CFDictionaryGetValue(
                dict_ref,
                name_key.as_concrete_TypeRef() as *const c_void,
            );
            if val_ptr.is_null() { continue; }
            if CFGetTypeID(val_ptr) != CFString::type_id() { continue; }

            let cf_str: CFString = TCFType::wrap_under_get_rule(val_ptr as CFStringRef);
            let title = cf_str.to_string();
            if !title.is_empty() {
                any_title_visible = true;
                log::debug!("[meeting_detector] window: owner={:?} title={:?}", owner, title);
                titles.push(title);
            }
        }
    }

    if !any_title_visible {
        log::warn!("[meeting_detector] all window titles are empty — Screen Recording permission may be missing");
    }

    titles
}

/// Returns true if Screen Recording permission has been granted.
#[tauri::command]
pub fn check_screen_recording_access() -> bool {
    unsafe { CGPreflightScreenCaptureAccess() }
}

/// Prompts the user to grant Screen Recording permission (one-time system dialog).
/// Returns whether access is now granted.
#[tauri::command]
pub fn request_screen_recording_access() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

/// Tauri command: check if any meeting is currently active right now (one-shot, sync).
/// Used by the frontend to show a badge on app open without waiting for the next poll.
#[tauri::command]
pub fn check_active_meetings() -> Vec<DetectedMeeting> {
    let mut detected = Vec::new();

    // NSWorkspace check
    let running = snapshot_running_bundle_ids();
    for (bundle_id, display_name) in MEETING_APPS {
        if running.contains(*bundle_id) {
            detected.push(DetectedMeeting {
                source: display_name.to_string(),
                app_name: display_name.to_string(),
                window_title: String::new(),
            });
        }
    }

    // CGWindowList check
    let titles = scan_window_titles();
    let mut seen_sources: HashSet<&str> = HashSet::new();
    for title in &titles {
        for (keyword, source_name) in MEETING_TITLE_KEYWORDS {
            if title.to_lowercase().contains(&keyword.to_lowercase())
                && !seen_sources.contains(source_name)
            {
                seen_sources.insert(source_name);
                detected.push(DetectedMeeting {
                    source: source_name.to_string(),
                    app_name: source_name.to_string(),
                    window_title: title.clone(),
                });
            }
        }
    }

    detected
}
