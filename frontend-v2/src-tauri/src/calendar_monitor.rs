/// Native macOS EventKit calendar monitor.
///
/// Reads upcoming events directly from the local Calendar.app database —
/// no network requests, works with every provider synced to Apple Calendar.
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::Bool;
use objc2_event_kit::{EKAuthorizationStatus, EKEntityType, EKEventStore};
use objc2_foundation::{NSArray, NSDate, NSError, NSPredicate};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(serde::Serialize, Clone, Debug)]
pub struct LocalCalendarEvent {
    pub event_id: String,
    pub title: String,
    pub start_iso: String,
    pub end_iso: Option<String>,
    pub meeting_link: Option<String>,
    pub location: Option<String>,
}

// Shared store — raw pointer so it can live in a static.
// SAFETY: we only ever touch it from the main thread (Tauri commands run on the main thread on macOS).
struct StorePtr(*mut EKEventStore);
unsafe impl Send for StorePtr {}
unsafe impl Sync for StorePtr {}

static STORE_PTR: OnceLock<Mutex<StorePtr>> = OnceLock::new();

fn store_cell() -> &'static Mutex<StorePtr> {
    STORE_PTR.get_or_init(|| Mutex::new(StorePtr(std::ptr::null_mut())))
}

unsafe fn get_store() -> *mut EKEventStore {
    let guard = store_cell().lock().unwrap();
    if guard.0.is_null() {
        drop(guard);
        let store = EKEventStore::new();
        let ptr = Retained::into_raw(store) as *mut EKEventStore;
        store_cell().lock().unwrap().0 = ptr;
        ptr
    } else {
        guard.0
    }
}

/// Returns "granted", "denied", or "not_determined".
#[tauri::command]
pub fn calendar_access_status() -> String {
    let status =
        unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) };
    match status {
        EKAuthorizationStatus::FullAccess => "granted".into(),
        EKAuthorizationStatus::Denied | EKAuthorizationStatus::Restricted => "denied".into(),
        _ => "not_determined".into(),
    }
}

/// Shows the system calendar permission dialog if needed.
/// Returns "granted" or "denied".
///
/// IMPORTANT: must be called from the main thread (which Tauri commands guarantee on macOS).
#[tauri::command]
pub fn request_calendar_access() -> String {
    use std::sync::mpsc;
    let (tx, rx) = mpsc::channel::<bool>();
    let tx = Arc::new(Mutex::new(Some(tx)));

    let tx_clone = tx.clone();
    let block = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
        if let Ok(mut g) = tx_clone.lock() {
            if let Some(sender) = g.take() {
                let _ = sender.send(granted.as_bool());
            }
        }
    });

    unsafe {
        let store = get_store();
        if store.is_null() {
            return "denied".into();
        }
        // Use the deprecated-but-still-works API for max compatibility (macOS 10.9+)
        (*store).requestFullAccessToEventsWithCompletion(RcBlock::as_ptr(&block));
    }

    let granted = rx.recv().unwrap_or(false);
    if granted { "granted".into() } else { "denied".into() }
}

/// Fetch upcoming events for the next `hours` hours from the local calendar.
#[tauri::command]
pub fn get_local_upcoming_events(hours: Option<u32>) -> Vec<LocalCalendarEvent> {
    let hours = hours.unwrap_or(48) as f64;
    let mut results = Vec::new();

    unsafe {
        let store = get_store();
        if store.is_null() {
            return results;
        }

        let now_secs = {
            let now = NSDate::now();
            now.timeIntervalSince1970()
        };
        let start_date = NSDate::dateWithTimeIntervalSince1970(now_secs - 300.0); // 5 min ago
        let end_date = NSDate::dateWithTimeIntervalSince1970(now_secs + hours * 3600.0);

        let predicate: Retained<NSPredicate> = (*store)
            .predicateForEventsWithStartDate_endDate_calendars(
                &start_date,
                &end_date,
                None::<&NSArray<_>>,
            );

        let events = (*store).eventsMatchingPredicate(&predicate);

        for i in 0..events.len() {
            let event = events.objectAtIndex(i);

            let title = event.title().to_string();
            let event_id = event
                .eventIdentifier()
                .map(|s| s.to_string())
                .unwrap_or_else(|| title.clone());

            let start_iso = nsdate_to_iso(&event.startDate());
            let end_iso = Some(nsdate_to_iso(&event.endDate()));

            // Meeting link: URL field → location → notes
            let url_link = event.URL().and_then(|url| {
                let abs: Retained<objc2_foundation::NSString> =
                    objc2::msg_send![&*url, absoluteString];
                let s = abs.to_string();
                if s.is_empty() { None } else { Some(s) }
            });

            let location = event.location().map(|s| s.to_string()).filter(|s| !s.is_empty());
            let notes = event.notes().map(|s| s.to_string()).filter(|s| !s.is_empty());

            let meeting_link = url_link
                .or_else(|| extract_meeting_url(location.as_deref()))
                .or_else(|| extract_meeting_url(notes.as_deref()));

            results.push(LocalCalendarEvent {
                event_id,
                title,
                start_iso,
                end_iso,
                meeting_link,
                location,
            });
        }
    }

    results
}

fn nsdate_to_iso(date: &NSDate) -> String {
    let secs = date.timeIntervalSince1970() as i64;
    let (y, mo, d, h, min, s) = epoch_to_ymd_hms(secs.max(0));
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z", y, mo, d, h, min, s)
}

fn epoch_to_ymd_hms(secs: i64) -> (i32, u32, u32, u32, u32, u32) {
    let mut s = secs;
    let sec = (s % 60) as u32; s /= 60;
    let min = (s % 60) as u32; s /= 60;
    let hour = (s % 24) as u32; s /= 24;
    let z = s + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i32 + era as i32 * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d, hour, min, sec)
}

fn extract_meeting_url(text: Option<&str>) -> Option<String> {
    let text = text?;
    for pattern in &[
        "zoom.us/j/", "meet.google.com/", "teams.microsoft.com/l/meetup",
        "webex.com/meet", "whereby.com/", "chime.aws/",
    ] {
        if let Some(pos) = text.find(pattern) {
            let start = text[..pos].rfind("https://").unwrap_or(pos);
            let end = text[start..].find([' ', '\n', '\r', '<', '"', '\''])
                .map(|i| start + i)
                .unwrap_or(text.len());
            return Some(text[start..end].to_string());
        }
    }
    None
}
