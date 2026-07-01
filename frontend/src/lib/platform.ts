/**
 * Platform detection for the desktop (Tauri) build.
 *
 * The same Next.js frontend is served both in the browser and inside the Tauri
 * desktop shell (which loads the remote hosted URL). `isDesktop()` is the single
 * seam used to branch behaviour — notably the audio capture source in
 * `AudioStreamClient` (native system audio on desktop vs `getUserMedia` on web).
 *
 * Detection is based on `__TAURI_INTERNALS__`, which Tauri injects into the
 * webview's `window` before any app code runs. It is absent in a normal browser.
 */
export const isDesktop = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/**
 * A frame of captured audio emitted by the Rust `start_system_capture` command
 * over a Tauri Channel.
 *
 * - `timestamp_secs`: seconds elapsed since capture start, from a Rust monotonic
 *   clock. This mirrors the web path's `AudioContext.currentTime - recordingStartTime`
 *   so the backend's timing/dedup logic receives identical units.
 * - `pcm`: 16 kHz mono signed 16-bit PCM samples (system audio + mic, summed).
 */
export interface AudioFrame {
  timestamp_secs: number;
  pcm: number[];
}
