"""ElevenLabs Scribe v2 realtime session — direct WebSocket, no VAD/buffer layer.
ElevenLabs handles server-side VAD: transcript → on_partial, committed_transcript → on_final.
Audio is sent as base64 JSON frames (ElevenLabs realtime protocol, unlike Deepgram's binary).
"""

import asyncio
import base64
import json
import logging
import time
from typing import Any, Callable, Dict, List, Optional
from urllib.parse import urlencode

logger = logging.getLogger(__name__)

_EL_WS_BASE = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"


class ElevenLabsRealtimeSession:
    """Drop-in for DeepgramRealtimeSession. Lazy connect on first chunk; background
    receiver fires on_partial/on_final independently of audio sending."""

    def __init__(self, api_key: str):
        self.api_key = api_key
        self._ws = None
        self._ws_lock = asyncio.Lock()
        self._connected = False
        self._stopped = False

        self._receiver_task: Optional[asyncio.Task] = None
        self._session_wall_start: Optional[float] = None

        self._on_partial: Optional[Callable] = None
        self._on_final: Optional[Callable] = None

        self._bytes_sent: int = 0
        self._partial_count: int = 0
        self._final_count: int = 0
        self._connect_error: Optional[str] = None
        self._last_committed_text: str = ""
        self._last_committed_at: float = 0.0

    # ── Connection ────────────────────────────────────────────────────────────

    async def _connect(self) -> None:
        from websockets.asyncio.client import connect as ws_connect

        params = {
            "model_id": "scribe_v2_realtime",
            "include_timestamps": "true",
        }
        url = f"{_EL_WS_BASE}?{urlencode(params)}"

        ws_conn = await ws_connect(
            url,
            additional_headers={"xi-api-key": self.api_key},
            ping_interval=20,
            ping_timeout=10,
            close_timeout=5,
            open_timeout=10,
        )
        self._ws = ws_conn
        self._connected = True
        self._session_wall_start = time.time()

        # Consume session_started handshake
        try:
            handshake = await asyncio.wait_for(ws_conn.recv(), timeout=5.0)
            hs = json.loads(handshake)
            if hs.get("message_type") == "session_started":
                logger.info(
                    "[ElevenLabs] realtime WebSocket connected session_id=%s",
                    hs.get("session_id"),
                )
            elif hs.get("message_type") in ("auth_error", "error"):
                raise RuntimeError(
                    f"ElevenLabs realtime auth error: {hs.get('error') or hs}"
                )
        except asyncio.TimeoutError:
            logger.warning("[ElevenLabs] no session_started handshake within 5s, proceeding")

        self._receiver_task = asyncio.create_task(self._receive_loop())

    # ── Receiver loop ─────────────────────────────────────────────────────────

    async def _receive_loop(self) -> None:
        try:
            async for raw in self._ws:
                try:
                    msg = json.loads(raw)
                    await self._handle_message(msg)
                except Exception as e:
                    logger.warning("[ElevenLabs] message parse error: %s | raw=%s", e, str(raw)[:200])
        except Exception as e:
            if not self._stopped:
                logger.error("[ElevenLabs] receiver loop error: %s", e)
        finally:
            self._connected = False

    async def _handle_message(self, msg: Dict[str, Any]) -> None:
        mt = str(msg.get("message_type") or msg.get("type") or "")
        logger.debug("[ElevenLabs] msg type=%s text_len=%d", mt, len(msg.get("text") or ""))

        if mt == "transcript":
            # ElevenLabs sends incremental transcript events as speech is recognized.
            # Log the is_final flag (if present) so we can see the full protocol.
            logger.debug(
                "[ElevenLabs] transcript is_final=%s text=%s",
                msg.get("is_final"),
                (msg.get("text") or "")[:80],
            )
            await self._handle_transcript(msg, is_committed=False)

        elif mt in ("committed_transcript", "committed_transcript_with_timestamps"):
            # ElevenLabs may emit both variants for the same utterance when
            # include_timestamps=true. Prefer the _with_timestamps variant and
            # deduplicate by text so on_final fires exactly once per utterance.
            text = (msg.get("text") or "").strip()
            now = time.time()
            if (
                text
                and text == self._last_committed_text
                and (now - self._last_committed_at) < 3.0
            ):
                logger.debug("[ElevenLabs] dedup — skipping duplicate committed_transcript")
                return
            self._last_committed_text = text
            self._last_committed_at = now
            await self._handle_transcript(msg, is_committed=True)

        elif mt == "error":
            logger.error(
                "[ElevenLabs] stream error: %s",
                msg.get("error") or msg.get("message") or msg,
            )

        elif mt == "session_started":
            pass

        else:
            logger.debug("[ElevenLabs] unhandled message_type=%s", mt)

    async def _handle_transcript(self, msg: Dict[str, Any], is_committed: bool) -> None:
        text = (msg.get("text") or "").strip()
        if not text:
            return

        words_raw: List[Dict] = msg.get("words") or []
        words = self._normalize_words(words_raw)
        detected_lang = str(msg.get("language_code") or "auto")

        # Wall-clock timestamps from session start
        wall_start = self._session_wall_start or 0.0
        audio_start = wall_start + float(msg.get("from_seconds") or 0)
        audio_end = wall_start + float(msg.get("to_seconds") or 0)

        # Diarization
        speaker_id: Optional[str] = None
        speaker_counts: Dict[str, int] = {}
        for w in words_raw:
            sid = w.get("speaker_id")
            if sid is not None:
                speaker_counts[str(sid)] = speaker_counts.get(str(sid), 0) + 1
        if speaker_counts:
            speaker_id = max(speaker_counts, key=lambda k: speaker_counts[k])

        if is_committed:
            self._final_count += 1
            if self._on_final:
                payload: Dict[str, Any] = {
                    "text": text,
                    "confidence": 1.0,
                    "reason": "elevenlabs_committed",
                    "audio_start_time": audio_start,
                    "audio_end_time": audio_end,
                    "duration": audio_end - audio_start,
                    "words": words,
                    "language": detected_lang,
                    "stability_score": 1.0,
                    "stability_class": "stable",
                    "diarized": speaker_id is not None,
                }
                if speaker_id is not None:
                    payload["speaker"] = f"Speaker {speaker_id}"
                    payload["speaker_id"] = speaker_id
                await self._on_final(payload)
        else:
            self._partial_count += 1
            if self._on_partial:
                await self._on_partial({
                    "text": text,
                    "confidence": 0.9,
                    "is_stable": False,
                })

    @staticmethod
    def _normalize_words(words_raw: List[Dict]) -> List[Dict]:
        out = []
        for w in words_raw:
            text = str(w.get("text") or w.get("word") or "").strip()
            if not text:
                continue
            entry: Dict[str, Any] = {
                "word": text,
                "start": float(w.get("start") or w.get("start_time") or 0),
                "end": float(w.get("end") or w.get("end_time") or 0),
                "confidence": float(w.get("confidence") or 1.0),
                "language": str(w.get("language") or ""),
            }
            if w.get("speaker_id") is not None:
                entry["speaker"] = w["speaker_id"]
            out.append(entry)
        return out

    # ── Public interface ──────────────────────────────────────────────────────

    async def process_audio_chunk(
        self,
        audio_data: bytes,
        client_timestamp: Optional[float] = None,
        on_partial: Optional[Callable] = None,
        on_final: Optional[Callable] = None,
        on_error: Optional[Callable] = None,
        on_before_transcription: Optional[Callable] = None,
    ) -> None:
        if on_partial is not None and self._on_partial is None:
            self._on_partial = on_partial
        if on_final is not None and self._on_final is None:
            self._on_final = on_final

        if self._stopped:
            return

        if not self._connected:
            async with self._ws_lock:
                if not self._connected and not self._stopped:
                    try:
                        await self._connect()
                    except Exception as e:
                        self._connect_error = str(e)
                        logger.error("[ElevenLabs] connect failed: %s", e)
                        return

        # ElevenLabs realtime requires JSON with base64 audio (not raw binary frames)
        try:
            audio_b64 = base64.b64encode(audio_data).decode("utf-8")
            await self._ws.send(
                json.dumps({
                    "message_type": "input_audio_chunk",
                    "audio_base_64": audio_b64,
                })
            )
            self._bytes_sent += len(audio_data)
        except Exception as e:
            logger.error("[ElevenLabs] send error: %s", e)
            self._connected = False

    async def flush(self) -> None:
        """Commit any pending audio and wait briefly for final transcripts."""
        if self._ws and self._connected:
            try:
                # Send a final commit to flush any buffered audio
                await self._ws.send(
                    json.dumps({
                        "message_type": "input_audio_chunk",
                        "audio_base_64": "",
                        "commit": True,
                    })
                )
                await asyncio.sleep(2.0)
            except Exception as e:
                logger.warning("[ElevenLabs] flush commit error: %s", e)

    async def cleanup(self) -> None:
        if self._stopped:
            return
        self._stopped = True
        await self.flush()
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
            "[ElevenLabs] session closed — %.1fs streamed, %d partials, %d finals",
            self._bytes_sent / 32000.0,
            self._partial_count,
            self._final_count,
        )

    def get_stats(self) -> Dict[str, Any]:
        return {
            "provider": "elevenlabs_realtime",
            "connected": self._connected,
            "bytes_sent": self._bytes_sent,
            "audio_seconds_streamed": round(self._bytes_sent / 32000.0, 2),
            "partial_count": self._partial_count,
            "final_count": self._final_count,
            "connect_error": self._connect_error,
            "avg_segment_finalize_latency_seconds": None,
            "first_stable_emit_latency_seconds": None,
            "stable_segments": self._final_count,
            "volatile_segments": 0,
            "correction_events": 0,
        }
