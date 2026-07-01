"""
RealtimeTranscriptionFallbackSession — wraps two real-time streaming sessions
(e.g. DeepgramRealtimeSession + ElevenLabsRealtimeSession) with automatic
failover on connection failure.

Both sessions share the same interface (process_audio_chunk / get_stats /
cleanup / flush) so this drops in wherever either session is used.

Fallback triggers when the primary:
  - Fails to connect on the first audio chunk (_connect_error set)
  - Drops mid-session (_connected goes False after having been True)

When the primary fails, the current chunk is replayed to the fallback so no
audio data is silently dropped.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict, Optional

logger = logging.getLogger(__name__)


class RealtimeTranscriptionFallbackSession:
    """Drop-in wrapper that tries primary first, switches to fallback on failure."""

    def __init__(self, primary: Any, fallback: Any) -> None:
        self.primary = primary
        self.fallback = fallback
        self._fell_back = False
        self._primary_ever_connected = False

    # ── public interface ─────────────────────────────────────────────────────

    @property
    def fell_back(self) -> bool:
        return self._fell_back

    async def process_audio_chunk(
        self,
        audio_data: bytes,
        client_timestamp: Optional[float] = None,
        on_partial: Optional[Callable] = None,
        on_final: Optional[Callable] = None,
        on_error: Optional[Callable] = None,
        on_before_transcription: Optional[Callable] = None,
    ) -> None:
        kwargs = dict(
            audio_data=audio_data,
            client_timestamp=client_timestamp,
            on_partial=on_partial,
            on_final=on_final,
            on_error=on_error,
            on_before_transcription=on_before_transcription,
        )

        if not self._fell_back:
            await self.primary.process_audio_chunk(**kwargs)
            await self._check_primary_health(kwargs)
        else:
            await self.fallback.process_audio_chunk(**kwargs)

    def get_stats(self) -> Dict[str, Any]:
        stats = self._active.get_stats()
        stats["fell_back"] = self._fell_back
        stats["primary_provider"] = getattr(self.primary, "__class__", type(self.primary)).__name__
        stats["fallback_provider"] = getattr(self.fallback, "__class__", type(self.fallback)).__name__
        return stats

    async def flush(self) -> None:
        if hasattr(self._active, "flush"):
            await self._active.flush()

    async def cleanup(self) -> None:
        await self._active.cleanup()
        # If we switched, the primary may need cleanup too (cancel tasks, close WS)
        if self._fell_back:
            try:
                await self.primary.cleanup()
            except Exception:
                pass

    # ── internal ─────────────────────────────────────────────────────────────

    @property
    def _active(self) -> Any:
        return self.fallback if self._fell_back else self.primary

    async def _check_primary_health(self, kwargs: dict) -> None:
        """After sending a chunk to primary, detect failures and switch."""
        p_connected: bool = bool(getattr(self.primary, "_connected", True))
        p_error: Optional[str] = getattr(self.primary, "_connect_error", None)

        if p_connected:
            self._primary_ever_connected = True
            return  # all good

        if not p_error and not self._primary_ever_connected:
            return  # not yet connected — give it more time (connect is lazy)

        # Primary failed: either initial connect error or mid-session drop
        reason = p_error or ("connection_dropped" if self._primary_ever_connected else "connect_failed")
        p_name = type(self.primary).__name__
        f_name = type(self.fallback).__name__
        logger.warning(
            "[RealtimeFallback] %s failed (%s) — switching to %s",
            p_name, reason, f_name,
        )
        self._fell_back = True
        # Replay current chunk to fallback so this audio isn't lost
        await self.fallback.process_audio_chunk(**kwargs)
