mod audio_capture;
mod tray;
#[cfg(target_os = "macos")]
mod calendar_monitor;
#[cfg(target_os = "macos")]
mod meeting_detector;

use tauri::{Emitter, Listener, Manager};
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

// Set to true by really_quit so ExitRequested doesn't block the confirmed quit.
static QUIT_CONFIRMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// Whether a recording is currently active — used by the focus handler.
static OVERLAY_RECORDING: OnceLock<Mutex<bool>> = OnceLock::new();
fn overlay_recording() -> &'static Mutex<bool> {
  OVERLAY_RECORDING.get_or_init(|| Mutex::new(false))
}

// AppKit position for the overlay pill.
// (x_pts, y_top_show_pts, screen_h_pts) — all in AppKit logical points.
// y is measured from BOTTOM of screen (AppKit convention).
// y_top_show_pts = AppKit y of the TOP of the window when visible.
// screen_h_pts   = full screen height (used to park window above screen top).
static OVERLAY_APPKIT_POS: OnceLock<Mutex<(f64, f64, f64)>> = OnceLock::new();
fn overlay_appkit_pos() -> &'static Mutex<(f64, f64, f64)> {
  OVERLAY_APPKIT_POS.get_or_init(|| Mutex::new((1380.0, 536.0, 900.0)))
}

// NSPoint / NSRect used for direct AppKit setFrameTopLeftPoint: / frame calls.
// Imported from objc2_foundation which implements Encode correctly.
#[cfg(target_os = "macos")]
use objc2_foundation::{NSPoint, NSRect};

// Show or hide the overlay by toggling NSWindow alpha between 1.0 and 0.001.
// 0.001 is imperceptible to humans but > 0, so WKWebView keeps compositing
// and the pill is ready to appear instantly.  setFrameTopLeftPoint: is NOT
// used here because macOS constrains off-screen moves back to the screen
// edge, which caused the "park above screen" approach to silently fail.
fn overlay_move(win: &tauri::WebviewWindow<impl tauri::Runtime>, visible: bool) {
  let alpha: f64 = if visible { 1.0 } else { 0.001 };
  log::info!("[overlay] move visible={} → alpha={}", visible, alpha);

  #[cfg(target_os = "macos")]
  {
    use objc2::runtime::AnyObject;
    use objc2::msg_send;
    if let Ok(ptr) = win.ns_window() {
      let ns_win = ptr as *mut AnyObject;
      unsafe {
        let _: () = msg_send![ns_win, setIgnoresMouseEvents: !visible];
        let _: () = msg_send![ns_win, setAlphaValue: alpha];
        // Level 8 (NSModalPanelWindowLevel) is always above level-0 app windows,
        // so NO orderFrontRegardless is needed. Calling it from a background app
        // causes macOS to activate Pnyx → Focused(true) fires → pill hides.
        // Just toggling alpha is enough.
      }
    }
  }
}

// Create the overlay window above the screen so the WebView loads in the
// background. Called once at startup so there is no timing race when the
// first recording begins.
fn create_overlay_window(app: &tauri::AppHandle) {
  log::info!("[overlay] create_overlay_window: entered");
  if app.get_webview_window("overlay").is_some() {
    log::info!("[overlay] create_overlay_window: already exists, skipping");
    return;
  }
  log::info!("[overlay] create_overlay_window: proceeding to build");

  // Use NSScreen.mainScreen.visibleFrame so we automatically avoid the Dock
  // regardless of whether it's at the bottom, left, or right of the screen.
  // All coordinates are in AppKit logical points (y from screen bottom).
  #[cfg(target_os = "macos")]
  let (x_pts, y_show_top_pts, screen_h_pts) = unsafe {
    use objc2::runtime::AnyObject;
    use objc2::msg_send;
    let ns_class = objc2::class!(NSScreen);
    let main: *mut AnyObject = msg_send![ns_class, mainScreen];
    let full: NSRect    = msg_send![main, frame];
    let vis:  NSRect    = msg_send![main, visibleFrame];
    let sh = full.size.height;
    // x: right edge of visible area minus window width (40) minus 8 pt gap
    let x  = vis.origin.x + vis.size.width - 40.0 - 8.0;
    // y: centre vertically inside the visible area; compute AppKit top of window
    let y_bottom = vis.origin.y + (vis.size.height - 130.0) / 2.0;
    let y_top    = y_bottom + 130.0;
    log::info!(
      "[overlay] screen=({:.0}x{:.0}) visible=({:.0},{:.0},{:.0},{:.0}) → pill=({:.0},{:.0})",
      full.size.width, sh,
      vis.origin.x, vis.origin.y, vis.size.width, vis.size.height,
      x, y_top
    );
    (x, y_top, sh)
  };

  #[cfg(not(target_os = "macos"))]
  let (x_pts, y_show_top_pts, screen_h_pts) = (1380.0_f64, 520.0_f64, 900.0_f64);

  if let Ok(mut g) = overlay_appkit_pos().lock() { *g = (x_pts, y_show_top_pts, screen_h_pts); }

  // Tauri y = screen_h - appkit_y_top (flip from AppKit bottom-origin to Tauri top-origin)
  let y_tauri = screen_h_pts - y_show_top_pts;

  match tauri::WebviewWindowBuilder::new(
    app, "overlay", tauri::WebviewUrl::App("overlay.html".into()),
  )
  .title("Pnyx Overlay")
  .decorations(false)
  .transparent(true)
  .resizable(false)
  .inner_size(40.0, 130.0)
  .skip_taskbar(true)
  .position(x_pts, y_tauri)
  .build() {
    Ok(win) => {
      #[cfg(target_os = "macos")]
      {
        use objc2::runtime::AnyObject;
        use objc2::msg_send;
        if let Ok(ptr) = win.ns_window() {
          let ns_win = ptr as *mut AnyObject;
          unsafe {
            // NSStatusWindowLevel (25) — above normal app windows
            let _: () = msg_send![ns_win, setLevel: 25_i64];
            // canJoinAllSpaces(1) | fullScreenAuxiliary(256) = 257
            let _: () = msg_send![ns_win, setCollectionBehavior: 257_u64];
            // Start invisible; ignoresMouse while hidden so we don't swallow clicks
            let _: () = msg_send![ns_win, setIgnoresMouseEvents: true];
            let _: () = msg_send![ns_win, setAlphaValue: 0.001_f64];
          }
        }
      }
      log::info!("[overlay] startup: window created at ({:.0},{:.0}) Tauri, alpha=0.001", x_pts, y_tauri);
      let _ = win;
    }
    Err(e) => log::error!("[overlay] startup: failed to create window: {}", e),
  }
}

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

/// Set a UNUserNotificationCenterDelegate that presents notifications even when
/// the app is in the foreground (banner + sound + badge).
/// Without this, macOS silently drops banners for foreground apps.
#[cfg(target_os = "macos")]
fn setup_notification_delegate() {
  use objc2::runtime::AnyObject;
  use objc2::{class, msg_send, sel};
  use objc2_user_notifications::{UNNotificationPresentationOptions, UNUserNotificationCenter};

  unsafe {
    // Declare a minimal delegate class at runtime if not already declared.
    let cls_name = c"PnyxNotifDelegate";
    let existing = objc2::runtime::AnyClass::get(cls_name);
    let cls = if let Some(c) = existing {
      c as *const _
    } else {
      let ns_object = class!(NSObject);
      let mut decl = objc2::runtime::ClassBuilder::new(cls_name, &*ns_object)
        .expect("PnyxNotifDelegate already declared");

      // userNotificationCenter:willPresentNotification:withCompletionHandler:
      // Show banner + sound even while app is foregrounded.
      extern "C" fn will_present(
        _self: *mut AnyObject,
        _cmd: objc2::runtime::Sel,
        _center: *mut AnyObject,
        _notification: *mut AnyObject,
        handler: *mut AnyObject,
      ) {
        log::info!("[notif] will_present delegate called — invoking completion handler");
        unsafe {
          use objc2_user_notifications::UNNotificationPresentationOptions;
          let opts = (UNNotificationPresentationOptions::Banner.0
            | UNNotificationPresentationOptions::Sound.0
            | UNNotificationPresentationOptions::Badge.0) as u64;
          // ObjC blocks are structs: [isa, flags, reserved, invoke_fn, ...].
          // Call the invoke function directly rather than via msg_send.
          #[repr(C)]
          struct ObjcBlock {
            _isa: *const (),
            _flags: i32,
            _reserved: i32,
            invoke: unsafe extern "C" fn(*mut ObjcBlock, u64),
          }
          let block_ptr = handler as *mut ObjcBlock;
          if !block_ptr.is_null() {
            ((*block_ptr).invoke)(block_ptr, opts);
          }
        }
      }

      decl.add_method(
        sel!(userNotificationCenter:willPresentNotification:withCompletionHandler:),
        will_present as extern "C" fn(*mut AnyObject, objc2::runtime::Sel, *mut AnyObject, *mut AnyObject, *mut AnyObject),
      );

      // Declare protocol conformance so UNUserNotificationCenter recognizes the class.
      if let Some(proto) = objc2::runtime::AnyProtocol::get(c"UNUserNotificationCenterDelegate") {
        decl.add_protocol(proto);
      }

      decl.register() as *const _
    };

    // Allocate and init the delegate, then assign it.
    let delegate: *mut AnyObject = msg_send![cls, new];
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let _: () = msg_send![&*center, setDelegate: delegate];
    log::info!("[notif] notification delegate set (foreground banners enabled)");
  }
}

/// Fire a calendar notification directly via UNUserNotificationCenter on the main thread.
/// This bypasses tauri-plugin-notification, which sets its own delegate lazily (on first
/// notification send), overwriting our foreground-banner delegate. By going directly to
/// UNUserNotificationCenter our delegate remains active.
#[cfg(target_os = "macos")]
fn fire_notification_native(app: &tauri::AppHandle, title: String, body: String) {
  use objc2::runtime::AnyObject;
  use objc2::msg_send;
  use objc2_foundation::NSString;
  use objc2_user_notifications::UNUserNotificationCenter;

  let _ = app.run_on_main_thread(move || unsafe {
    let center = UNUserNotificationCenter::currentNotificationCenter();

    // UNMutableNotificationContent via runtime (no extra feature flag needed).
    let content_cls = objc2::runtime::AnyClass::get(c"UNMutableNotificationContent")
      .expect("UNMutableNotificationContent");
    let content: *mut AnyObject = msg_send![content_cls, new];
    let title_ns = NSString::from_str(&title);
    let body_ns  = NSString::from_str(&body);
    let cat_ns   = NSString::from_str("MEETING");
    let _: () = msg_send![content, setTitle: &*title_ns];
    let _: () = msg_send![content, setBody:  &*body_ns];
    let _: () = msg_send![content, setCategoryIdentifier: &*cat_ns];

    let sound_cls = objc2::runtime::AnyClass::get(c"UNNotificationSound")
      .expect("UNNotificationSound");
    let sound: *mut AnyObject = msg_send![sound_cls, defaultSound];
    let _: () = msg_send![content, setSound: sound];

    // Unique request ID from NSUUID.
    let uuid_cls = objc2::runtime::AnyClass::get(c"NSUUID").expect("NSUUID");
    let uuid_obj: *mut AnyObject = msg_send![uuid_cls, new];
    let uuid_str: *mut AnyObject = msg_send![uuid_obj, UUIDString];

    let req_cls = objc2::runtime::AnyClass::get(c"UNNotificationRequest")
      .expect("UNNotificationRequest");
    let null_trigger: *mut AnyObject = std::ptr::null_mut();
    let request: *mut AnyObject = msg_send![
      req_cls,
      requestWithIdentifier: uuid_str
      content: content
      trigger: null_trigger
    ];

    // Nil completion handler — we don't need the add-result callback.
    let null_cb: *mut AnyObject = std::ptr::null_mut();
    let _: () = msg_send![&*center, addNotificationRequest: request withCompletionHandler: null_cb];

    log::info!("[notif] fire_notification_native: dispatched to UNUserNotificationCenter");
  });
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

/// Check macOS notification permission WITHOUT showing a dialog.
/// Returns "authorized", "denied", or "not_determined".
///
/// UNUserNotificationCenter must be called from the main thread — calling from a
/// tokio worker thread causes the completion handler to never fire, hanging rx.await.
/// We dispatch the ObjC work via run_on_main_thread so the macOS run loop can
/// process the async completion before we await the result on the tokio side.
#[tauri::command]
#[cfg(target_os = "macos")]
async fn check_notification_permission_native(app: tauri::AppHandle) -> String {
  use block2::RcBlock;
  use objc2_user_notifications::{UNAuthorizationStatus, UNNotificationSettings, UNUserNotificationCenter};
  use std::ptr::NonNull;
  use std::sync::Mutex;

  let (tx, rx) = tokio::sync::oneshot::channel::<String>();
  let tx = Mutex::new(Some(tx));

  log::info!("[notif] check_notification_permission_native: dispatching to main thread");

  // Schedule ObjC call on main thread; rx.await suspends the tokio task so the
  // main thread is free to execute the closure AND the completion handler that fires next.
  app.run_on_main_thread(move || {
    unsafe {
      let center = UNUserNotificationCenter::currentNotificationCenter();
      let block = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        let status = settings.as_ref().authorizationStatus();
        let s = match status {
          UNAuthorizationStatus::Authorized | UNAuthorizationStatus::Provisional => "authorized",
          UNAuthorizationStatus::Denied => "denied",
          _ => "not_determined",
        };
        log::info!("[notif] check_notification_permission_native: completion handler status={}", s);
        if let Ok(mut g) = tx.lock() {
          if let Some(sender) = g.take() { let _ = sender.send(s.to_string()); }
        }
      });
      center.getNotificationSettingsWithCompletionHandler(&block);
      log::info!("[notif] check_notification_permission_native: getNotificationSettings dispatched");
    }
  }).ok();

  let result = rx.await.unwrap_or_else(|_| {
    log::warn!("[notif] check_notification_permission_native: channel closed before completion");
    "not_determined".to_string()
  });
  log::info!("[notif] check_notification_permission_native: result={}", result);
  result
}

/// Request macOS notification permission (shows system dialog on first call).
/// Returns true if granted.
///
/// Same main-thread dispatch pattern as check_notification_permission_native.
#[tauri::command]
#[cfg(target_os = "macos")]
async fn request_notification_permission_native(app: tauri::AppHandle) -> bool {
  use block2::RcBlock;
  use objc2::runtime::Bool;
  use objc2_foundation::NSError;
  use objc2_user_notifications::{UNAuthorizationOptions, UNUserNotificationCenter};
  use std::sync::Mutex;

  let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
  let tx = Mutex::new(Some(tx));

  log::info!("[notif] request_notification_permission_native: dispatching to main thread");

  app.run_on_main_thread(move || {
    unsafe {
      let center = UNUserNotificationCenter::currentNotificationCenter();
      let options = UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge;
      let block = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        let g = granted.as_bool();
        log::info!("[notif] request_notification_permission_native: completion handler granted={}", g);
        if let Ok(mut guard) = tx.lock() {
          if let Some(sender) = guard.take() { let _ = sender.send(g); }
        }
      });
      center.requestAuthorizationWithOptions_completionHandler(options, &block);
      log::info!("[notif] request_notification_permission_native: requestAuthorization dispatched");
    }
  }).ok();

  let granted = rx.await.unwrap_or_else(|_| {
    log::warn!("[notif] request_notification_permission_native: channel closed before completion");
    false
  });
  log::info!("[notif] request_notification_permission_native: granted={}", granted);
  granted
}

/// Restart the app after an in-app update has been installed.
#[tauri::command]
fn relaunch_app(app: tauri::AppHandle) {
  app.restart();
}

/// Open System Settings directly to Pnyx's notification settings row.
/// Appending the bundle ID to the URL lands on the app's own entry on macOS 13+.
#[tauri::command]
#[cfg(target_os = "macos")]
fn open_notification_settings() {
  use std::process::Command;
  let _ = Command::new("open")
    .arg("x-apple.systempreferences:com.apple.preference.notifications?com.appointy.pnyx")
    .spawn();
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

#[tauri::command]
fn really_quit(app: tauri::AppHandle) {
  QUIT_CONFIRMED.store(true, std::sync::atomic::Ordering::SeqCst);
  app.exit(0);
}

/// Switch the macOS activation policy.
/// `.accessory` (1): removes Dock icon + Cmd+Tab + app menu → Cmd+Q can't quit the app.
/// `.regular`   (0): standard app with Dock icon and app menu.
/// Must be called on the main thread.
#[cfg(target_os = "macos")]
pub fn set_activation_policy(accessory: bool) {
  use objc2::class;
  use objc2::msg_send;
  use objc2::runtime::AnyObject;
  let policy: isize = if accessory { 1 } else { 0 };
  unsafe {
    let cls = class!(NSApplication);
    let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
    if !ns_app.is_null() {
      let _: () = msg_send![ns_app, setActivationPolicy: policy];
    }
  }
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
  #[cfg(target_os = "macos")]
  app.run_on_main_thread(|| {
    set_activation_policy(false);
    use objc2::class;
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    unsafe {
      let cls = class!(NSApplication);
      let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
      if !ns_app.is_null() {
        let _: () = msg_send![ns_app, activateIgnoringOtherApps: true];
      }
    }
  }).ok();
  if let Some(w) = app.get_webview_window("main") {
    w.show().map_err(|e| e.to_string())?;
    w.set_focus().map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[tauri::command]
fn show_overlay(app: tauri::AppHandle) -> Result<(), String> {
  log::info!("[overlay] show_overlay called");
  if let Ok(mut r) = overlay_recording().lock() { *r = true; }
  // Window was pre-created at startup. Nothing else to do here —
  // overlay_move(true) will be called by the Focused(false) handler when
  // the user actually switches to another app.
  if app.get_webview_window("overlay").is_none() {
    // Fallback: re-create if somehow destroyed
    create_overlay_window(&app);
  }
  Ok(())
}

#[tauri::command]
fn hide_overlay(app: tauri::AppHandle) -> Result<(), String> {
  log::info!("[overlay] hide_overlay called");
  if let Ok(mut r) = overlay_recording().lock() { *r = false; }
  if let Some(win) = app.get_webview_window("overlay") {
    overlay_move(&win, false);
  }
  Ok(())
}

/// Relay an action (pause/resume/stop) from the overlay webview to the main
/// window. Direct JS cross-window emit is unreliable in Tauri v2 — going
/// through Rust guarantees delivery.
#[tauri::command]
fn overlay_action(app: tauri::AppHandle, action_type: String) -> Result<(), String> {
  log::info!("[overlay] overlay_action: {}", action_type);
  app.emit_to("main", "overlay://action", serde_json::json!({ "type": action_type }))
    .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_notification::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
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

      // Pre-create overlay window so /overlay route is fully loaded before
      // the first recording starts. Parked above the screen (y=-300).
      create_overlay_window(app.handle());

      // Register "MEETING" notification category with "Take Notes" action button.
      // Must happen before any notification fires. Persists in the OS across launches.
      #[cfg(target_os = "macos")]
      register_notification_category();

      // Set delegate so notifications appear as banners even when the app window is open.
      #[cfg(target_os = "macos")]
      setup_notification_delegate();

      // Note: notification permission is requested from JS after the webview loads.
      // Update check is also done from JS (plugin-updater) so the Update object
      // is available in JS for in-app download and install without a second request.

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
                      let body = "Tap to start capturing.".to_string();
                      let title_str = format!("{} is starting now", ev.meeting_title);
                      log::info!("[notif] firing notification: {:?}", title_str);
                      // Store title so we can start recording when user taps notification.
                      if let Ok(mut p) = pending_notif_title().lock() { *p = Some(ev.meeting_title.clone()); }
                      // Fire directly via UNUserNotificationCenter so our foreground delegate
                      // (set in setup) is never replaced by tauri-plugin-notification's delegate.
                      #[cfg(target_os = "macos")]
                      fire_notification_native(&handle, title_str, body.clone());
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
      really_quit,
      relaunch_app,
      start_oauth_listener,
      start_system_capture,
      stop_system_capture,
      set_tray_state,
      update_tray_meetings,
      set_tray_title,
      open_main_window,
      show_overlay,
      hide_overlay,
      overlay_action,
      store_upcoming_events,
      #[cfg(target_os = "macos")]
      check_notification_permission_native,
      #[cfg(target_os = "macos")]
      request_notification_permission_native,
      #[cfg(target_os = "macos")]
      open_notification_settings,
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
          // Switch to accessory policy so the Dock icon disappears and
          // Cmd+Q / Dock-right-click-Quit have no effect while hidden.
          #[cfg(target_os = "macos")]
          set_activation_policy(true);
        }
        tauri::WindowEvent::Focused(focused) => {
          log::info!("[overlay] main window Focused({})", focused);
          if *focused {
            if let Some(ov) = window.app_handle().get_webview_window("overlay") {
              log::info!("[overlay] main gained focus → parking overlay above screen");
              overlay_move(&ov, false);
            }
            // User tapped a calendar notification → window gained focus.
            if let Ok(mut p) = pending_notif_title().lock() {
              if let Some(title) = p.take() {
                log::info!("[notif] window focused with pending title {:?} → starting recording", title);
                window.emit("calendar://notification-tapped", &title).ok();
              }
            }
          } else {
            // Main window lost focus — show overlay if a recording is active.
            let recording = overlay_recording().lock().map(|r| *r).unwrap_or(false);
            log::info!("[overlay] main lost focus → recording={}", recording);
            if recording {
              if let Some(ov) = window.app_handle().get_webview_window("overlay") {
                log::info!("[overlay] showing overlay (user switched away)");
                overlay_move(&ov, true);
              } else {
                log::warn!("[overlay] main lost focus but overlay window doesn't exist yet");
              }
            }
          }
        }
        _ => {}
      }
    })
    .build(tauri::generate_context!())
    .expect("error building tauri application")
    .run(|app, event| match event {
      tauri::RunEvent::ExitRequested { api, .. } => {
        // Allow exit if the user confirmed via the tray Quit dialog.
        if QUIT_CONFIRMED.load(std::sync::atomic::Ordering::SeqCst) {
          return;
        }
        // Otherwise hide to tray instead of quitting.
        api.prevent_exit();
        if let Some(w) = app.get_webview_window("main") {
          w.hide().ok();
        }
        #[cfg(target_os = "macos")]
        set_activation_policy(true);
      }
      // macOS: user double-clicked the app icon while it's already running in background.
      // Always show and focus the main window — hidden windows report has_visible_windows=true
      // on some macOS versions so we skip that check entirely.
      // macOS: user double-clicked the app icon while it's already running in background.
      // Switch to regular policy (restores Dock icon), activate the app, then show window.
      tauri::RunEvent::Reopen { .. } => {
        log::info!("[reopen] RunEvent::Reopen — showing main window");
        let handle = app.clone();
        app.run_on_main_thread(move || {
          #[cfg(target_os = "macos")]
          {
            set_activation_policy(false);
            // Bring app to foreground — needed after switching from accessory policy
            use objc2::class;
            use objc2::msg_send;
            use objc2::runtime::AnyObject;
            unsafe {
              let cls = class!(NSApplication);
              let ns_app: *mut AnyObject = msg_send![cls, sharedApplication];
              if !ns_app.is_null() {
                let _: () = msg_send![ns_app, activateIgnoringOtherApps: true];
              }
            }
          }
          if let Some(w) = handle.get_webview_window("main") {
            w.show().ok();
            w.set_focus().ok();
          }
          log::info!("[reopen] main window shown and focused");
        }).ok();
      }
      _ => {}
    });
}
