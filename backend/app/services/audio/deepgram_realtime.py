"""
Deepgram Nova-3 real-time streaming transcription session.

Connects a persistent WebSocket to Deepgram and streams raw PCM binary directly.
No VAD, no rolling buffer — Deepgram handles server-side VAD and emits:
  - interim Results (is_final=False)       → on_partial callback
  - final Results   (is_final=True,
                     speech_final=True)    → on_final callback

Wire format from Tauri/browser: raw 16kHz 16-bit mono PCM bytes (already stripped
of the 8-byte timestamp header by the audio router before reaching here).
"""

import asyncio
import json
import logging
import os
import time
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger(__name__)

_DG_WS_BASE = "wss://api.deepgram.com/v1/listen"

# Connection params for nova-3 multilingual (handles Hindi/English/Hinglish).
# language=multi  → per-word language tagging; auto-detects code-switching.
# utterance_end_ms=1000 → 1 s silence = utterance boundary (triggers speech_final=True).
# vad_events=true → SpeechStarted/UtteranceEnd events for diagnostics.
_DG_PARAMS = (
    "model=nova-3"
    "&language=multi"
    "&encoding=linear16"
    "&sample_rate=16000"
    "&channels=1"
    "&interim_results=true"
    "&punctuate=true"
    "&smart_format=true"
    "&diarize=true"
    "&utterance_end_ms=1000"
    "&vad_events=true"
)


class DeepgramRealtimeSession:
    """
    Drop-in replacement for StreamingTranscriptionManager in the audio router.

    Implements the same interface:
      - process_audio_chunk(audio_data, client_timestamp, on_partial, on_final, ...)
      - get_stats() → dict
      - cleanup()

    The WebSocket is opened lazily on the first audio chunk and stays open for
    the entire recording session.  A background receiver task fires on_partial /
    on_final as Deepgram events arrive — independently of audio sending.
    """

    # Deepgram closes with NET0001 if no audio/text arrives for ~10s.
    # We send a KeepAlive JSON frame every 8s when audio is not flowing.
    _KEEPALIVE_INTERVAL = 8.0

    def __init__(self, api_key: str):
        self.api_key = api_key
        self._ws = None
        self._ws_lock = asyncio.Lock()
        self._connected = False
        self._stopped = False

        self._receiver_task: Optional[asyncio.Task] = None
        self._keepalive_task: Optional[asyncio.Task] = None
        self._last_audio_at: float = 0.0
        self._session_wall_start: Optional[float] = None

        # Callbacks — cached from the first process_audio_chunk call
        self._on_partial: Optional[Callable] = None
        self._on_final: Optional[Callable] = None

        # Stats
        self._bytes_sent: int = 0
        self._partial_count: int = 0
        self._final_count: int = 0
        self._connect_error: Optional[str] = None

    # ── Connection ────────────────────────────────────────────────────────────

    async def _connect(self) -> None:
        try:
            import websockets
        except ImportError:
            raise RuntimeError("websockets package not installed; run: pip install websockets")

        url = f"{_DG_WS_BASE}?{_DG_PARAMS}"
        self._ws = await websockets.connect(
            url,
            additional_headers={"Authorization": f"Token {self.api_key}"},
            ping_interval=30,
            ping_timeout=10,
            close_timeout=5,
            open_timeout=10,
        )
        self._connected = True
        self._session_wall_start = time.time()
        self._last_audio_at = time.time()
        self._receiver_task = asyncio.create_task(self._receive_loop())
        self._keepalive_task = asyncio.create_task(self._keepalive_loop())
        logger.info("[Deepgram] realtime WebSocket connected (nova-3, language=multi)")

    # ── Keepalive loop ────────────────────────────────────────────────────────

    async def _keepalive_loop(self) -> None:
        """Send KeepAlive every _KEEPALIVE_INTERVAL seconds when audio is not flowing.

        Deepgram closes the connection (NET0001) if it receives neither audio nor
        a KeepAlive message within ~10 seconds. This prevents that timeout during
        natural pauses in speech without having to reconnect.
        """
        try:
            while not self._stopped and self._connected:
                await asyncio.sleep(self._KEEPALIVE_INTERVAL)
                if self._stopped or not self._connected:
                    break
                silent_for = time.time() - self._last_audio_at
                if silent_for >= self._KEEPALIVE_INTERVAL and self._ws:
                    try:
                        await self._ws.send(json.dumps({"type": "KeepAlive"}))
                        logger.debug("[Deepgram] KeepAlive sent (silent_for=%.1fs)", silent_for)
                    except Exception as e:
                        logger.warning("[Deepgram] KeepAlive send failed: %s", e)
        except asyncio.CancelledError:
            pass

    # ── Receiver loop ─────────────────────────────────────────────────────────

    async def _receive_loop(self) -> None:
        try:
            async for raw in self._ws:
                try:
                    msg = json.loads(raw)
                    await self._handle_message(msg)
                except Exception as parse_err:
                    logger.warning("[Deepgram] message parse error: %s | raw=%s", parse_err, str(raw)[:200])
        except Exception as e:
            if not self._stopped:
                logger.error("[Deepgram] receiver loop error: %s", e)
        finally:
            self._connected = False

    async def _handle_message(self, msg: Dict[str, Any]) -> None:
        mt = msg.get("type", "")

        if mt == "Results":
            await self._handle_results(msg)

        elif mt == "SpeechStarted":
            logger.debug("[Deepgram] SpeechStarted at %.3fs", msg.get("timestamp", 0))

        elif mt == "UtteranceEnd":
            logger.debug("[Deepgram] UtteranceEnd, last_word_end=%.3f", msg.get("last_word_end", 0))

        elif mt == "Metadata":
            logger.info("[Deepgram] session request_id=%s model=%s",
                        msg.get("request_id"),
                        (msg.get("model_info") or {}).get(next(iter(msg.get("model_info") or {}), ""), {}).get("name"))

        elif mt == "error":
            logger.error("[Deepgram] stream error: code=%s message=%s",
                         msg.get("error_code"), msg.get("message"))

    async def _handle_results(self, msg: Dict[str, Any]) -> None:
        channel = msg.get("channel") or {}
        alts: List[Dict] = channel.get("alternatives") or [{}]
        if not alts:
            return

        alt = alts[0]
        text = (alt.get("transcript") or "").strip()
        if not text:
            return

        confidence = float(alt.get("confidence") or 0.9)
        is_final = bool(msg.get("is_final"))
        speech_final = bool(msg.get("speech_final"))
        words: List[Dict] = alt.get("words") or []

        # Stream-relative timestamps → absolute wall times
        stream_start = float(msg.get("start") or 0)
        duration = float(msg.get("duration") or 0)
        wall_start = (self._session_wall_start or 0) + stream_start

        # Collect unique language tags from per-word metadata
        lang_set = {w["language"] for w in words if w.get("language")}
        language = ",".join(sorted(lang_set)) if lang_set else "auto"

        # Extract dominant speaker from diarization (most common speaker_id across words)
        speaker_id: Optional[int] = None
        speaker_counts: Dict[int, int] = {}
        for w in words:
            sid = w.get("speaker")
            if sid is not None:
                speaker_counts[sid] = speaker_counts.get(sid, 0) + 1
        if speaker_counts:
            speaker_id = max(speaker_counts, key=lambda k: speaker_counts[k])

        if is_final:
            # Emit every committed chunk from Deepgram, not just utterance boundaries.
            # speech_final=True only fires after ≥1s silence — continuous speech (especially
            # Hindi/Hinglish with no long pauses) would never emit if we required both.
            self._final_count += 1
            if self._on_final:
                payload: Dict[str, Any] = {
                    "text": text,
                    "confidence": confidence,
                    "reason": "deepgram_speech_final" if speech_final else "deepgram_is_final",
                    "audio_start_time": wall_start,
                    "audio_end_time": wall_start + duration,
                    "duration": duration,
                    "words": [self._normalize_word(w) for w in words],
                    "language": language,
                    "stability_score": confidence,
                    "stability_class": "stable",
                    "diarized": speaker_id is not None,
                }
                if speaker_id is not None:
                    payload["speaker"] = f"Speaker {speaker_id}"
                    payload["speaker_id"] = speaker_id
                await self._on_final(payload)
        elif not is_final:
            self._partial_count += 1
            if self._on_partial:
                await self._on_partial({
                    "text": text,
                    "confidence": confidence,
                    "is_stable": False,
                })

    @staticmethod
    def _normalize_word(w: Dict) -> Dict:
        out = {
            "word": w.get("punctuated_word") or w.get("word") or "",
            "start": float(w.get("start") or 0),
            "end": float(w.get("end") or 0),
            "confidence": float(w.get("confidence") or 0),
            "language": w.get("language") or "",
        }
        if w.get("speaker") is not None:
            out["speaker"] = w["speaker"]
        return out

    # ── Public interface (matches StreamingTranscriptionManager) ──────────────

    async def process_audio_chunk(
        self,
        audio_data: bytes,
        client_timestamp: Optional[float] = None,
        on_partial: Optional[Callable] = None,
        on_final: Optional[Callable] = None,
        on_error: Optional[Callable] = None,
        on_before_transcription: Optional[Callable] = None,  # ignored: no discrete requests
    ) -> None:
        # Cache callbacks on first call (same closures throughout a session)
        if on_partial is not None and self._on_partial is None:
            self._on_partial = on_partial
        if on_final is not None and self._on_final is None:
            self._on_final = on_final

        if self._stopped:
            return

        # Lazy connect
        if not self._connected:
            async with self._ws_lock:
                if not self._connected and not self._stopped:
                    try:
                        await self._connect()
                    except Exception as e:
                        self._connect_error = str(e)
                        logger.error("[Deepgram] connect failed: %s", e)
                        return

        # Send raw binary PCM — Deepgram expects binary frames, not JSON
        try:
            await self._ws.send(audio_data)
            self._bytes_sent += len(audio_data)
            self._last_audio_at = time.time()
        except Exception as e:
            logger.error("[Deepgram] send error: %s", e)
            self._connected = False

    async def flush(self) -> None:
        """Signal end-of-stream and wait briefly for final transcripts."""
        if self._ws and self._connected:
            try:
                await self._ws.send(json.dumps({"type": "CloseStream"}))
                # Give Deepgram time to emit remaining finals
                await asyncio.sleep(2.0)
            except Exception as e:
                logger.warning("[Deepgram] flush CloseStream error: %s", e)

    async def cleanup(self) -> None:
        if self._stopped:
            return
        self._stopped = True
        await self.flush()
        if self._keepalive_task and not self._keepalive_task.done():
            self._keepalive_task.cancel()
            try:
                await self._keepalive_task
            except asyncio.CancelledError:
                pass
        if self._receiver_task and not self._receiver_task.done():
            self._receiver_task.cancel()
            try:
                await self._receiver_task
            except asyncio.CancelledError:
                pass
        if self._ws:
            try:
                await self._ws.close()
            except Exception:
                pass
        self._connected = False
        logger.info(
            "[Deepgram] session closed — %.1fs streamed, %d partials, %d finals",
            self._bytes_sent / 32000.0,
            self._partial_count,
            self._final_count,
        )

    def get_stats(self) -> Dict[str, Any]:
        return {
            "provider": "deepgram_realtime",
            "connected": self._connected,
            "bytes_sent": self._bytes_sent,
            "audio_seconds_streamed": round(self._bytes_sent / 32000.0, 2),
            "partial_count": self._partial_count,
            "final_count": self._final_count,
            "connect_error": self._connect_error,
            # Keys expected by the metrics monitor in audio.py (return None = not applicable)
            "avg_segment_finalize_latency_seconds": None,
            "first_stable_emit_latency_seconds": None,
            "stable_segments": self._final_count,
            "volatile_segments": 0,
            "correction_events": 0,
        }
