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
use tauri_plugin_notification::NotificationExt;

// ── CoreAudio mic-in-use detection ──────────────────────────────────────────
// We check kAudioDevicePropertyDeviceIsRunningSomewhere on the default input
// device.  If another process is recording audio (e.g. Google Meet, Zoom),
// this returns non-zero.  This is how Granola knows a meeting *started* (mic
// active) vs the user merely browsing to meet.google.com.

#[allow(non_upper_case_globals)]
const kAudioObjectSystemObject: u32 = 1;
#[allow(non_upper_case_globals)]
const kAudioObjectPropertyScopeGlobal: u32 = 0x676C_6F62; // 'glob'
#[allow(non_upper_case_globals)]
const kAudioObjectPropertyElementMain: u32 = 0;
#[allow(non_upper_case_globals)]
const kAudioHardwarePropertyDefaultInputDevice: u32 = 0x6449_6E20; // 'dIn '
#[allow(non_upper_case_globals)]
const kAudioDevicePropertyDeviceIsRunningSomewhere: u32 = 0x676F_6E65; // 'gone'

#[repr(C)]
struct AudioObjectPropertyAddress {
    m_selector: u32,
    m_scope: u32,
    m_element: u32,
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyData(
        in_object_id: u32,
        in_address: *const AudioObjectPropertyAddress,
        in_qualifier_data_size: u32,
        in_qualifier_data: *const std::ffi::c_void,
        io_data_size: *mut u32,
        out_data: *mut std::ffi::c_void,
    ) -> i32;
}

/// Returns true if the default microphone is actively being used by ANY process.
fn is_microphone_active() -> bool {
    // If Pnyx itself is recording, ignore mic activity to prevent self-detection.
    if crate::audio_capture::is_recording() {
        return false;
    }

    let addr = AudioObjectPropertyAddress {
        m_selector: kAudioHardwarePropertyDefaultInputDevice,
        m_scope: kAudioObjectPropertyScopeGlobal,
        m_element: kAudioObjectPropertyElementMain,
    };
    let mut device_id: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let err = unsafe {
        AudioObjectGetPropertyData(
            kAudioObjectSystemObject,
            &addr,
            0,
            std::ptr::null(),
            &mut size,
            &mut device_id as *mut u32 as *mut _,
        )
    };
    if err != 0 || device_id == 0 {
        log::warn!("[meeting_detector] CoreAudio get default input device failed: err={} id={}", err, device_id);
        return false;
    }

    let addr = AudioObjectPropertyAddress {
        m_selector: kAudioDevicePropertyDeviceIsRunningSomewhere,
        m_scope: kAudioObjectPropertyScopeGlobal,
        m_element: kAudioObjectPropertyElementMain,
    };
    let mut running: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let err = unsafe {
        AudioObjectGetPropertyData(
            device_id,
            &addr,
            0,
            std::ptr::null(),
            &mut size,
            &mut running as *mut u32 as *mut _,
        )
    };
    log::info!("[meeting_detector] mic IsRunningSomewhere: device={} running={} err={}", device_id, running, err);
    err == 0 && running != 0
}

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

/// Returns true if a window title looks like a browser search results page rather
/// than an actual meeting page.  Prevents "google meet - Google Search" from matching
/// the "Google Meet" keyword.
fn is_search_page(title: &str) -> bool {
    let t = title.to_lowercase();
    t.ends_with("- google search")
        || t.ends_with("- bing")
        || t.ends_with("| bing")
        || t.ends_with("- yahoo")
        || t.contains("google search")
        || t.contains("search results")
        || t.contains("duckduckgo")
        || t.ends_with("- search")
}

/// State shared with the polling loop.
struct DetectorState {
    /// Whether we've already notified about the current mic-active session.
    /// Resets to false when the mic goes idle (meeting ended).
    mic_meeting_notified: bool,
    /// Bundle IDs we've already notified about for native apps (Zoom, Teams, etc.).
    /// Cleared when the app quits so we re-notify if it's reopened.
    notified_native: HashSet<String>,
    /// Bundle IDs that were already running when Pnyx launched (don't notify on startup).
    pre_existing: HashSet<String>,
}

/// Log Screen Recording status for diagnostics.  We do NOT auto-request permission
/// here because on macOS 26 (Tahoe) the preflight API always returns false for newly
/// built binaries even when the toggle is ON in System Settings — calling
/// CGRequestScreenCaptureAccess() in that state opens System Settings on every launch.
///
/// The meeting detector works without Screen Recording:
///   • NSWorkspace (native apps) — always available, no permission
///   • CoreAudio mic detection — always available, no permission
///   • Window titles (CGWindowList) — optional enhancement; empty when permission denied
pub fn ensure_screen_recording_permission() {
    let granted = unsafe { CGPreflightScreenCaptureAccess() };
    log::info!("[meeting_detector] screen recording preflight: {} (window-title detection {})",
        granted,
        if granted { "active" } else { "disabled — mic-based detection still works" },
    );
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

/// Fire a native macOS notification and emit the Tauri event to the frontend.
/// Sending from Rust is reliable even before the JS bridge finishes initialising.
fn notify_and_emit(handle: &AppHandle, meeting: DetectedMeeting) {
    let body = format!("Looks like you're in a {} meeting", meeting.source);
    let _ = handle
        .notification()
        .builder()
        .title("Pnyx")
        .body(&body)
        .show();
    let _ = handle.emit("meeting://detected", meeting);
}

pub fn start_meeting_detection(handle: AppHandle) {
    std::thread::spawn(move || {
        // Seed pre-existing apps so we don't fire for apps already open at launch.
        let pre_existing = snapshot_running_bundle_ids();

        let state = Arc::new(Mutex::new(DetectorState {
            mic_meeting_notified: false,
            notified_native: HashSet::new(),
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
    // Catches Zoom, Teams, Webex the instant they launch. No permissions needed.
    let running = snapshot_running_bundle_ids();

    for (bundle_id, display_name) in MEETING_APPS {
        let bundle_id = bundle_id.to_string();
        if !running.contains(&bundle_id) {
            continue;
        }
        let mut st = state.lock().unwrap();
        if st.pre_existing.contains(&bundle_id) || st.notified_native.contains(&bundle_id) {
            continue;
        }
        st.notified_native.insert(bundle_id.clone());
        drop(st);

        notify_and_emit(handle, DetectedMeeting {
            source: display_name.to_string(),
            app_name: display_name.to_string(),
            window_title: String::new(),
        });
    }
    {
        let mut st = state.lock().unwrap();
        st.pre_existing.retain(|id| running.contains(id));
        // Clear when the native app quits so we re-notify if they reopen it.
        st.notified_native.retain(|id| running.contains(id.as_str()));
    }

    // ── Surface 2: Mic activity (primary browser-meeting signal) ─────────────
    // On macOS 26, CGWindowList titles are unavailable (Screen Recording permission
    // broken in TCC for unsigned/frequently-rebuilt binaries).  CoreAudio mic
    // detection works without any permission and matches Granola's approach:
    // notification fires when the microphone becomes active (i.e. you joined the call),
    // not when you're merely browsing to meet.google.com.
    //
    // Window title scanning still runs as an optional enhancement — if Screen Recording
    // is ever available it gives a more specific source name ("Google Meet" vs generic).
    let mic_active = is_microphone_active();

    let st = state.lock().unwrap();
    let was_notified = st.mic_meeting_notified;
    drop(st);

    if mic_active && !was_notified {
        // Try to identify meeting type from window titles (may return empty on macOS 26).
        let source = identify_meeting_source();
        log::info!("[meeting_detector] mic became active — meeting detected, source={:?}", source);

        let mut st = state.lock().unwrap();
        st.mic_meeting_notified = true;
        drop(st);

        notify_and_emit(handle, DetectedMeeting {
            source: source.clone(),
            app_name: source,
            window_title: String::new(),
        });
    } else if !mic_active && was_notified {
        // Mic went idle → meeting ended.  Reset so next meeting triggers a fresh notification.
        log::info!("[meeting_detector] mic went idle — resetting meeting state");
        let mut st = state.lock().unwrap();
        st.mic_meeting_notified = false;
    }
}

/// Try to identify the meeting source from visible window titles.
/// Returns a display name like "Google Meet" or "a meeting" if unavailable.
fn identify_meeting_source() -> String {
    let titles = scan_window_titles();
    for title in &titles {
        if is_search_page(title) {
            continue;
        }
        for (keyword, source_name) in MEETING_TITLE_KEYWORDS {
            if title.to_lowercase().contains(&keyword.to_lowercase()) {
                return source_name.to_string();
            }
        }
    }
    // Screen Recording not available — use generic label
    "a meeting".to_string()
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

    // Mic-based detection (same logic as the background poll).
    if is_microphone_active() {
        let source = identify_meeting_source();
        detected.push(DetectedMeeting {
            source: source.clone(),
            app_name: source,
            window_title: String::new(),
        });
    }

    detected
}
