//! Native audio capture (Phase 2 — macOS system audio).
//!
//! On macOS we capture system audio and convert it into a 16 kHz mono Int16
//! stream that is fed to the existing backend WebSocket pipeline via the
//! frontend `AudioStreamClient`:
//!
//!   - **System audio** (remote meeting participants) via ScreenCaptureKit
//!
//! Audio is resampled to 16 kHz mono and emitted as `AudioFrame`s over a Tauri
//! Channel. Timestamps come from a Rust monotonic clock so the units match the
//! web path's `AudioContext.currentTime - recordingStartTime`.
//!
//! Architecture note: the SCK `SCStream` is not `Send`, so it is built, started
//! and dropped inside its own dedicated thread which parks until a shared
//! `running` flag flips. The producer callback only touches a `Send + Sync`
//! shared ring buffer; the emitter thread owns the channel.

use serde::Serialize;

/// One frame of system audio handed to the frontend over a Channel.
///
/// `timestamp_secs` is seconds since capture start (monotonic). `pcm` is 16 kHz
/// mono signed-16-bit samples.
#[derive(Serialize, Clone)]
pub struct AudioFrame {
    pub timestamp_secs: f64,
    pub pcm: Vec<i16>,
}

pub const OUTPUT_SAMPLE_RATE: u32 = 16_000;

use std::sync::atomic::{AtomicBool, Ordering};

pub static IS_RECORDING: AtomicBool = AtomicBool::new(false);

pub fn is_recording() -> bool {
    IS_RECORDING.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{AudioFrame, OUTPUT_SAMPLE_RATE, IS_RECORDING};

    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};

    use screencapturekit::prelude::*;
    use screencapturekit::AudioBufferList;

    /// System audio is requested from SCK at this rate (commonly honoured;
    /// the resampler handles any drift to the 16 kHz output rate).
    const SCK_SAMPLE_RATE: u32 = 48_000;
    /// Cap each ring buffer so a stalled source can't grow memory unbounded.
    const MAX_BUFFERED_SAMPLES: usize = OUTPUT_SAMPLE_RATE as usize * 5;

    type Ring = Arc<Mutex<VecDeque<i16>>>;

    struct CaptureHandles {
        running: Arc<AtomicBool>,
        threads: Vec<JoinHandle<()>>,
    }

    // Single in-process capture session. `Mutex::new` is const, so a plain
    // static works without a lazy-init crate.
    static CAPTURE: Mutex<Option<CaptureHandles>> = Mutex::new(None);

    fn clamp_to_i16(sample: f32) -> i16 {
        let s = sample.clamp(-1.0, 1.0);
        (if s < 0.0 { s * 32768.0 } else { s * 32767.0 }) as i16
    }

    /// Linear resampler from an arbitrary input rate to 16 kHz, stateful across
    /// blocks so there are no discontinuities at block boundaries.
    struct LinearResampler {
        ratio: f64, // input samples per output sample
        pos: f64,   // fractional read cursor within the current block
        last: f32,  // last sample of the previous block (index -1)
    }

    impl LinearResampler {
        fn new(input_rate: u32) -> Self {
            Self {
                ratio: input_rate as f64 / OUTPUT_SAMPLE_RATE as f64,
                pos: 0.0,
                last: 0.0,
            }
        }

        /// Resample `input` (mono f32) into `out` (16 kHz i16), appending.
        fn process(&mut self, input: &[f32], out: &mut Vec<i16>) {
            let n = input.len();
            if n == 0 {
                return;
            }
            let sample_at = |idx: isize| -> f32 {
                if idx < 0 {
                    self.last
                } else {
                    input[idx as usize]
                }
            };
            while self.pos < n as f64 {
                let idx = self.pos.floor() as isize;
                let next = idx + 1;
                // If the right interpolation neighbour is in the next block,
                // defer: keep `pos` and resume once more input arrives.
                if next as usize >= n {
                    break;
                }
                let frac = (self.pos - idx as f64) as f32;
                let a = sample_at(idx);
                let b = sample_at(next);
                out.push(clamp_to_i16(a + (b - a) * frac));
                self.pos += self.ratio;
            }
            // Re-base the cursor onto the start of the next block.
            self.pos -= n as f64;
            self.last = input[n - 1];
        }
    }

    fn push_samples(ring: &Ring, samples: &[i16]) {
        if samples.is_empty() {
            return;
        }
        if let Ok(mut q) = ring.lock() {
            q.extend(samples.iter().copied());
            // Drop oldest if a source stalls and the buffer overflows.
            while q.len() > MAX_BUFFERED_SAMPLES {
                q.pop_front();
            }
        }
    }

    fn peak_f32(samples: &[f32]) -> f32 {
        samples
            .iter()
            .copied()
            .map(f32::abs)
            .fold(0.0_f32, f32::max)
    }

    fn peak_i16(samples: &[i16]) -> i16 {
        samples
            .iter()
            .copied()
            .map(|s| s.saturating_abs())
            .max()
            .unwrap_or(0)
    }

    /// Decode one audio buffer. SCK commonly provides little-endian f32 PCM,
    /// but some macOS/device paths can hand us little-endian i16 PCM instead.
    /// Prefer sane f32 data and fall back to i16 when f32 decoding is empty,
    /// non-finite, or implausibly tiny while i16 has signal.
    fn buffer_to_f32(bytes: &[u8]) -> Vec<f32> {
        let f32_samples: Vec<f32> = bytes
            .chunks_exact(std::mem::size_of::<f32>())
            .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();
        let f32_peak = peak_f32(&f32_samples);
        let f32_is_sane = !f32_samples.is_empty()
            && f32_samples.iter().all(|s| s.is_finite())
            && f32_peak > 0.000_001
            && f32_peak <= 8.0;
        if f32_is_sane {
            return f32_samples;
        }

        let i16_samples: Vec<f32> = bytes
            .chunks_exact(std::mem::size_of::<i16>())
            .map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0)
            .collect();
        let i16_peak = peak_f32(&i16_samples);
        if i16_peak > 0.000_001 {
            return i16_samples;
        }

        f32_samples
    }

    /// Collapse an `AudioBufferList` (planar = one channel per buffer, or a single
    /// interleaved buffer) to mono f32 using the crate's safe accessors.
    fn extract_mono_f32(list: &AudioBufferList) -> Vec<f32> {
        let channels: Vec<Vec<f32>> = list
            .iter()
            .map(|b| buffer_to_f32(b.data()))
            .filter(|v| !v.is_empty())
            .collect();
        if channels.is_empty() {
            return Vec::new();
        }

        if channels.len() > 1 {
            // Planar: average sample-by-sample across the per-channel buffers.
            let frames = channels.iter().map(Vec::len).min().unwrap_or(0);
            let n = channels.len() as f32;
            (0..frames)
                .map(|i| channels.iter().map(|c| c[i]).sum::<f32>() / n)
                .collect()
        } else {
            // Single buffer: mono already, or interleaved — deinterleave to mono.
            let data = &channels[0];
            let ch = list
                .get(0)
                .map(|b| b.number_channels.max(1) as usize)
                .unwrap_or(1);
            if ch <= 1 {
                return data.clone();
            }
            let frames = data.len() / ch;
            (0..frames)
                .map(|i| data[i * ch..i * ch + ch].iter().sum::<f32>() / ch as f32)
                .collect()
        }
    }

    /// No-op screen sink. ScreenCaptureKit's only known-working audio example
    /// registers BOTH a Screen and an Audio output handler; some SCK versions do
    /// not deliver audio callbacks unless the video output is also consumed. We
    /// drain (and discard) the tiny 2x2 video frames to keep the proven shape.
    struct ScreenSink;

    impl SCStreamOutputTrait for ScreenSink {
        fn did_output_sample_buffer(&self, _sample: CMSampleBuffer, _: SCStreamOutputType) {}
    }

    /// SCK output handler: resample system audio to 16 kHz mono and enqueue.
    struct SystemAudioHandler {
        ring: Ring,
        resampler: Mutex<LinearResampler>,
        callbacks: Mutex<u64>,
    }

    impl SCStreamOutputTrait for SystemAudioHandler {
        fn did_output_sample_buffer(
            &self,
            sample: CMSampleBuffer,
            output_type: SCStreamOutputType,
        ) {
            if output_type != SCStreamOutputType::Audio {
                return;
            }
            let Some(list) = sample.audio_buffer_list() else {
                return;
            };
            let mono = extract_mono_f32(&list);
            if mono.is_empty() {
                return;
            }
            let input_peak = peak_f32(&mono);
            let mut out = Vec::new();
            if let Ok(mut rs) = self.resampler.lock() {
                rs.process(&mono, &mut out);
            }
            if let Ok(mut callbacks) = self.callbacks.lock() {
                *callbacks += 1;
                if *callbacks == 1 || *callbacks % 50 == 0 {
                    log::info!(
                        "[capture] sck audio callback={} input_samples={} input_peak={:.6} output_samples={} output_peak={}",
                        *callbacks,
                        mono.len(),
                        input_peak,
                        out.len(),
                        peak_i16(&out)
                    );
                }
            }
            push_samples(&self.ring, &out);
        }
    }

    fn downmix_to_mono(samples: &[f32], channels: usize) -> Vec<f32> {
        if channels <= 1 {
            return samples.to_vec();
        }
        samples.chunks_exact(channels)
            .map(|frame| frame.iter().copied().sum::<f32>() / channels as f32)
            .collect()
    }

    /// cpal mic capture: resample default input to 16 kHz mono Int16 and enqueue.
    fn spawn_mic_thread(running: Arc<AtomicBool>, ring: Ring) -> JoinHandle<()> {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
        std::thread::spawn(move || {
            let host = cpal::default_host();
            let Some(device) = host.default_input_device() else {
                log::error!("[capture] no default input (mic) device");
                return;
            };
            let supported = match device.default_input_config() {
                Ok(c) => c,
                Err(e) => {
                    log::error!("[capture] mic default_input_config failed: {e}");
                    return;
                }
            };
            let input_rate: u32 = supported.sample_rate().into();
            let channels = supported.channels() as usize;
            let sample_format = supported.sample_format();
            let config: cpal::StreamConfig = supported.into();

            let resampler = Arc::new(Mutex::new(LinearResampler::new(input_rate)));

            let stream: Result<cpal::Stream, String> = match sample_format {
                cpal::SampleFormat::F32 => {
                    let ring = ring.clone();
                    let resampler = resampler.clone();
                    device.build_input_stream(
                        config.clone(),
                        move |data: &[f32], _: &cpal::InputCallbackInfo| {
                            let mono = downmix_to_mono(data, channels);
                            let mut out = Vec::new();
                            if let Ok(mut rs) = resampler.lock() { rs.process(&mono, &mut out); }
                            push_samples(&ring, &out);
                        },
                        |e| log::warn!("[capture] mic error: {e}"),
                        None,
                    ).map_err(|e| e.to_string())
                }
                cpal::SampleFormat::I16 => {
                    let ring = ring.clone();
                    let resampler = resampler.clone();
                    device.build_input_stream(
                        config,
                        move |data: &[i16], _: &cpal::InputCallbackInfo| {
                            let floats: Vec<f32> = data.iter().map(|&s| s as f32 / 32768.0).collect();
                            let mono = downmix_to_mono(&floats, channels);
                            let mut out = Vec::new();
                            if let Ok(mut rs) = resampler.lock() { rs.process(&mono, &mut out); }
                            push_samples(&ring, &out);
                        },
                        |e| log::warn!("[capture] mic error: {e}"),
                        None,
                    ).map_err(|e| e.to_string())
                }
                other => Err(format!("unsupported mic sample format: {other:?}")),
            };

            let stream = match stream {
                Ok(s) => s,
                Err(e) => { log::error!("[capture] mic build_input_stream failed: {e}"); return; }
            };
            if let Err(e) = stream.play() {
                log::error!("[capture] mic stream play failed: {e}");
                return;
            }
            log::info!("[capture] mic capture started ({input_rate} Hz, {channels} ch, {sample_format:?})");
            while running.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(100));
            }
            drop(stream);
            log::info!("[capture] mic capture stopped");
        })
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
    }

    fn spawn_system_audio_thread(running: Arc<AtomicBool>, ring: Ring) -> JoinHandle<()> {
        std::thread::spawn(move || {
            if unsafe { !CGPreflightScreenCaptureAccess() } {
                log::warn!("[capture] Screen Recording permission missing. Skipping system audio thread.");
                return;
            }
            log::info!("[capture] Screen Recording permission present");
            let content = match SCShareableContent::get() {
                Ok(c) => c,
                Err(e) => {
                    log::error!("[capture] SCShareableContent::get failed: {e:?}");
                    return;
                }
            };
            let Some(display) = content.displays().into_iter().next() else {
                log::error!("[capture] no displays available for system audio");
                return;
            };

            let filter = SCContentFilter::create()
                .with_display(&display)
                .with_excluding_windows(&[])
                .build();

            // Audio-only: tiny video config (no Screen handler registered).
            let config = SCStreamConfiguration::new()
                .with_width(2u32)
                .with_height(2u32)
                .with_captures_audio(true)
                .with_sample_rate(SCK_SAMPLE_RATE as i32)
                .with_channel_count(1i32);

            let mut stream = SCStream::new(&filter, &config);
            // Register a Screen sink too — matches the crate's working audio
            // example; audio delivery can depend on the video output being consumed.
            stream.add_output_handler(ScreenSink, SCStreamOutputType::Screen);
            stream.add_output_handler(
                SystemAudioHandler {
                    ring,
                    resampler: Mutex::new(LinearResampler::new(SCK_SAMPLE_RATE)),
                    callbacks: Mutex::new(0),
                },
                SCStreamOutputType::Audio,
            );

            if let Err(e) = stream.start_capture() {
                log::error!("[capture] system audio start_capture failed: {e:?}");
                return;
            }
            log::info!("[capture] system audio capture started");

            while running.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(100));
            }

            if let Err(e) = stream.stop_capture() {
                log::warn!("[capture] system audio stop_capture failed: {e:?}");
            }
            log::info!("[capture] system audio capture stopped");
        })
    }

    /// Mixer+Emitter: every ~100 ms, sum system audio + mic audio and emit.
    /// Uses max(sys_len, mic_len) so audio flows even if one source is absent
    /// (e.g. SCK permission denied → only mic; or mic permission not yet granted
    /// → only system audio).
    fn spawn_emitter_thread(
        running: Arc<AtomicBool>,
        sys_ring: Ring,
        mic_ring: Ring,
        channel: tauri::ipc::Channel<AudioFrame>,
    ) -> JoinHandle<()> {
        std::thread::spawn(move || {
            let start = Instant::now();
            let mut emitted_frames = 0_u64;
            while running.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(100));

                let (mut sys_opt, mut mic_opt) = (sys_ring.lock().ok(), mic_ring.lock().ok());
                let (Some(sys_q), Some(mic_q)) = (sys_opt.as_mut(), mic_opt.as_mut()) else {
                    continue;
                };
                let take = sys_q.len().max(mic_q.len());
                if take == 0 {
                    continue;
                }
                let mut pcm = Vec::with_capacity(take);
                for _ in 0..take {
                    let a = sys_q.pop_front().unwrap_or(0) as i32;
                    let b = mic_q.pop_front().unwrap_or(0) as i32;
                    pcm.push((a + b).clamp(i16::MIN as i32, i16::MAX as i32) as i16);
                }
                drop(sys_opt);
                drop(mic_opt);

                emitted_frames += 1;
                if emitted_frames == 1 || emitted_frames % 20 == 0 {
                    log::info!(
                        "[capture] emit frame={} samples={} peak={}",
                        emitted_frames,
                        pcm.len(),
                        peak_i16(&pcm)
                    );
                }

                let frame = AudioFrame {
                    timestamp_secs: start.elapsed().as_secs_f64(),
                    pcm,
                };
                if let Err(e) = channel.send(frame) {
                    log::warn!("[capture] frame channel send failed: {e}");
                }
            }
        })
    }

    pub fn start(channel: tauri::ipc::Channel<AudioFrame>) -> Result<(), String> {
        let mut guard = CAPTURE.lock().map_err(|_| "capture lock poisoned")?;
        if guard.is_some() {
            return Err("capture already running".into());
        }

        IS_RECORDING.store(true, Ordering::Relaxed);

        let running = Arc::new(AtomicBool::new(true));
        let sys_ring: Ring = Arc::new(Mutex::new(VecDeque::new()));
        let mic_ring: Ring = Arc::new(Mutex::new(VecDeque::new()));

        let threads = vec![
            spawn_system_audio_thread(running.clone(), sys_ring.clone()),
            spawn_mic_thread(running.clone(), mic_ring.clone()),
            spawn_emitter_thread(running.clone(), sys_ring, mic_ring, channel),
        ];

        *guard = Some(CaptureHandles { running, threads });
        Ok(())
    }

    pub fn stop() -> Result<(), String> {
        IS_RECORDING.store(false, Ordering::Relaxed);
        let handles = {
            let mut guard = CAPTURE.lock().map_err(|_| "capture lock poisoned")?;
            guard.take()
        };
        if let Some(handles) = handles {
            handles.running.store(false, Ordering::Relaxed);
            for t in handles.threads {
                let _ = t.join();
            }
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn start_system_capture(
    channel: tauri::ipc::Channel<AudioFrame>,
) -> Result<(), String> {
    platform::start(channel)
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn stop_system_capture() -> Result<(), String> {
    platform::stop()
}

// Non-macOS builds: keep the command surface so `generate_handler!` compiles.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn start_system_capture(
    _channel: tauri::ipc::Channel<AudioFrame>,
) -> Result<(), String> {
    Err("native system audio capture is only supported on macOS".into())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn stop_system_capture() -> Result<(), String> {
    Ok(())
}
