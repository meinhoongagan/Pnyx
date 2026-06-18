# Phase 2 — macOS System Audio Capture

**Status**: 🚧 Code complete; runtime verification pending (needs a GUI run + Screen Recording grant + live meeting)
**Duration estimate**: ~10 days
**Prerequisites**: Phase 1 (Tauri scaffold) — ✅ verified compiling. macOS 13+ for ScreenCaptureKit audio.

---

## Goal

On the macOS desktop build, capture **system audio** (remote meeting participants) + **microphone** (local speaker) natively, mix to a single 16 kHz mono Int16 stream, and feed it into the **existing** backend WebSocket pipeline — no Recall bot. The web browser path is untouched.

---

## Architecture (as built)

```
ScreenCaptureKit (system audio) ─┐
                                 ├─ resample→16k mono ─ ring buffers ─ mixer ─ AudioFrame ─┐
cpal default input (mic) ────────┘                                    (sum, 100ms)         │
                                                                                            ▼
                                                            Tauri Channel<AudioFrame>
                                                                                            │
                                  AudioStreamClient.startDesktopCapture()  ◄────────────────┘
                                  → same [f64 ts][Int16 PCM] frame → same WebSocket/queue
```

- **Rust** owns capture. cpal `Stream` and SCK `SCStream` are **not `Send`**, so each runs on its own dedicated thread that parks on a shared `running: AtomicBool` and tears the stream down on stop. Producer callbacks only touch `Send + Sync` ring buffers; a mixer thread owns the Tauri Channel.
- **Frontend** reuses every line of `AudioStreamClient`'s reconnect/heartbeat/queue/backpressure logic. Desktop only swaps the **source** of PCM frames — from AudioWorklet to the Rust Channel — via a single branch in `start()`.
- **Timestamps**: a Rust monotonic clock (`Instant::elapsed`) replaces `AudioContext.currentTime`. Both express *seconds since capture start*, so the backend's timing/dedup logic receives identical units. (Frames are timestamped at mixer emission time, not sample-accurate capture time — acceptable, matches the plan's "monotonic capture clock".)

---

## Scope & Deviations from DESKTOP_PLAN.md

| Item | Plan (DESKTOP_PLAN.md §2) | This sprint |
|------|---------------------------|-------------|
| 2.1 Rust capture command | `cpal = "0.15"`, `screencapturekit = "0.1"` | ✅ Built. **Versions corrected**: `cpal = "0.18"`, `screencapturekit = "7"` (`macos_13_0` feature). The plan's pins were stale and do not exist / have incompatible APIs. |
| 2.1 PCM extraction | (unspecified) | ✅ Uses the crate's **safe** `AudioBufferList::iter()` / `AudioBuffer::data()` — no `unsafe` pointer math. Handles planar (per-channel buffers) and interleaved layouts, downmixed to mono. |
| 2.2 macOS permissions | Info.plist + entitlements | ✅ `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`. **No screen-recording Info.plist key exists** — SCK triggers the Screen Recording TCC prompt at runtime with a generic system string. Hardened-runtime entitlements are deferred to Phase 7 (signing). |
| 2.3 Frontend seam | `platform.ts` + `AudioStreamClient` branch | ✅ Built. Extended beyond the "minimal seam": `stop()`, `pause()`, `resume()`, `isPaused()`, `isActive()` are all handled for the desktop path (no `AudioContext` exists on desktop, so the plan's minimal seam would have made them misreport / leak capture). |
| 2.4 Capability `allow-*` perms | Append `allow-start-system-capture`, `allow-stop-system-capture` | ❌ **Not added** — deviation. Tauri 2 allows **all** `invoke_handler`-registered app commands by default; there is no auto-generated `allow-<cmd>` permission for app (non-plugin) commands. Referencing an undefined permission identifier breaks capability parsing at startup. The existing `core:default` + `remote.urls` in `capabilities/default.json` is sufficient. **To verify at runtime**: if `invoke('start_system_capture')` returns "not allowed", revisit. |

---

## Work Items (as implemented)

### F1 — `frontend/src/lib/platform.ts` (new)
- `isDesktop()` — `'__TAURI_INTERNALS__' in window`. The single desktop seam.
- `AudioFrame` type — `{ timestamp_secs: number; pcm: number[] }`, mirrors the Rust struct.

### F2 — `frontend/src/lib/audio-streaming/AudioStreamClient.ts`
- Extracted `sendOrQueuePcm(pcm, timestamp)` — the wire-framing + send/backpressure path, now **shared** by web (worklet) and desktop (channel). Web behaviour is byte-identical.
- `start()` branches to `startDesktopCapture()` when `isDesktop()`, before any `getUserMedia`/`AudioContext`/worklet code.
- `startDesktopCapture()` — connects the WebSocket via the existing retry stack, lazy-imports `@tauri-apps/api/core`, opens a `Channel<AudioFrame>`, and forwards frames (gated by `userPaused`) into `sendOrQueuePcm`, then `invoke('start_system_capture', { channel })`.
- `stop()` calls `invoke('stop_system_capture')` first on the desktop path.
- `pause`/`resume` gate frame forwarding (no AudioContext to suspend); `isPaused`/`isActive` report correctly on desktop.

### R1 — `frontend/src-tauri/src/audio_capture.rs` (new)
- `start_system_capture(channel)` / `stop_system_capture()` Tauri commands (macOS real impl + non-macOS stub so `generate_handler!` compiles cross-platform).
- SCK system-audio thread, cpal mic thread, mixer thread; `LinearResampler` (stateful, arbitrary rate → 16 kHz); planar/interleaved → mono; saturating sum mix.
- Registered in `src-tauri/src/lib.rs` `generate_handler!`.

### R2 — `frontend/src-tauri/Cargo.toml`
- Added under `[target.'cfg(target_os = "macos")'.dependencies]`: `cpal = "0.18"`, `screencapturekit = { version = "7", features = ["macos_13_0"] }`.

### R3 — `frontend/src-tauri/Info.plist` (new)
- `NSMicrophoneUsageDescription`.

---

## Verification

| Layer | How verified | Result |
|-------|--------------|--------|
| Frontend `platform.ts` + `AudioStreamClient` | `tsc --noEmit`, `eslint` | ✅ clean |
| Web path unchanged | Behaviour-preserving refactor (shared helper); no web-path logic edited | ✅ by inspection |
| Rust `cargo check` (macOS) | `cargo check` in `src-tauri/` | ✅ clean (0 errors, 0 warnings) — compiled the active `cfg(macos)` path |
| **Runtime: records a real Zoom/Meet/Teams call, no bot** | ❌ **Not done** — requires launching the Tauri GUI, granting Screen Recording + Microphone TCC, and joining a live meeting. Cannot be done headless in this environment. | ⛔ pending |

> ⚠️ The Rust is **compile-verified only**. Audio *semantics* are unproven until a human runs the desktop app against a live meeting.

### Runtime risks to check, in priority order

1. **Does system audio flow at all?** SCK may not fire audio callbacks unless the video output is also consumed. Mitigated by registering a no-op `ScreenSink` Screen handler alongside the Audio handler (matches the crate's only known-working audio example). **First runtime check: confirm non-silent frames arrive before testing anything else.**
2. **Mix alignment / echo.** The mixer sums `sys[i] + mic[i]` index-wise, but the SCK and cpal threads start independently → a fixed startup offset (plus slow drift, bounded by the 5 s ring cap). A constant offset is fine for transcription, but if speaker audio leaks into the mic, summing two offset copies can produce **echo/duplicated words**. Listen for this during the runtime test; if present, add timestamp-based alignment or capture mic-only when on speakers.
3. ✅ **Backend frame contract — verified.** `audio.py:2251-2255` parses `[8-byte LE float64 timestamp][int16 PCM]` and keys timing off the timestamp (not chunk count/size), so the desktop path's variable ~100 ms chunks are compatible with the web path's ~256 ms worklet chunks.
4. **Channel payload efficiency (non-blocking).** `Vec<i16>` is serialized as a JSON number array (~16k ints/s as text). Functionally correct; switch to a binary payload only if latency/GC shows up.

---

## Success criteria (from DESKTOP_PLAN.md §2)

- [ ] Mac desktop records a Zoom/Meet/Teams call end-to-end with no Recall bot — **runtime, pending**
- [ ] Transcript quality ≥ bot-based — **runtime, pending**
- [x] Web browser path unaffected (`isDesktop() === false`) — refactor is behaviour-preserving
- [ ] Remote participants + local speaker both in transcript, no duplication — **runtime, pending**

---

## Change Log

- **2026-06-16** — Initial Phase 2 implementation. Frontend seam (`platform.ts`, `AudioStreamClient` desktop branch + shared `sendOrQueuePcm`) — tsc + eslint clean. Rust `audio_capture.rs` (SCK + cpal + mixer), `Cargo.toml` deps, `Info.plist`, `lib.rs` registration. Corrected stale crate versions (cpal 0.15→0.18, screencapturekit 0.1→7) and used the crate's safe audio API. Skipped `allow-*` capability perms (unnecessary + breaking in Tauri 2). **`cargo check` clean (0 errors / 0 warnings)** on macOS after correcting the crate APIs (cpal: `build_input_stream` takes config by value + unified `cpal::Error`; `SampleRate` is a `u32` alias; SCK `with_sample_rate`/`with_channel_count` take `impl Into<i32>`; audio via safe `AudioBufferList::iter()`).
