"""
PostHog analytics — production-only, silent no-op in all other environments.

Gate: fires only when ENVIRONMENT=production AND POSTHOG_API_KEY is set.
All public functions are safe to call anywhere; they simply return immediately
when the gate is not open.
"""

from __future__ import annotations

import os
import logging
from typing import Optional

logger = logging.getLogger(__name__)

_ENABLED = (
    os.getenv("ENVIRONMENT", "development").lower() == "production"
    and bool(os.getenv("POSTHOG_API_KEY"))
)

_client = None


def _get_client():
    global _client
    if not _ENABLED:
        return None
    if _client is None:
        try:
            import posthog as _ph

            _ph.api_key = os.getenv("POSTHOG_API_KEY")
            _ph.host = os.getenv("POSTHOG_HOST", "https://us.i.posthog.com")
            _ph.debug = False
            _client = _ph
        except Exception as e:
            logger.warning("[Analytics] PostHog init failed: %s", e)
    return _client


# ---------------------------------------------------------------------------
# Cost rates (per token) — update when provider pricing changes
# ---------------------------------------------------------------------------

_TOKEN_COSTS: "dict[str, dict[str, float]]" = {
    "gemini-3.5-flash":   {"input": 1.50 / 1_000_000,  "output": 9.00 / 1_000_000},
    "gemini-2.5-flash":   {"input": 0.30 / 1_000_000,  "output": 2.50 / 1_000_000},
    "gemini-1.5-flash":   {"input": 0.075 / 1_000_000, "output": 0.30 / 1_000_000},
    "gpt-4o-mini":        {"input": 0.15 / 1_000_000,  "output": 0.60 / 1_000_000},
    "gpt-4o":             {"input": 2.50 / 1_000_000,  "output": 10.00 / 1_000_000},
    "claude-haiku-4-5":   {"input": 0.80 / 1_000_000,  "output": 4.00 / 1_000_000},
    "claude-sonnet-4-6":  {"input": 3.00 / 1_000_000,  "output": 15.00 / 1_000_000},
    "claude-opus-4-8":    {"input": 15.00 / 1_000_000, "output": 75.00 / 1_000_000},
}

# Deepgram Nova-3 streaming: $0.0077 / minute → per second
_DEEPGRAM_COST_PER_SEC = 0.0077 / 60


def calculate_llm_cost(model: str, input_tokens: int, output_tokens: int) -> float:
    model_lower = (model or "").lower()
    for key, rates in _TOKEN_COSTS.items():
        if key in model_lower:
            return round(
                input_tokens * rates["input"] + output_tokens * rates["output"], 8
            )
    # Unknown model — rough estimate at $1/1M blended
    return round((input_tokens + output_tokens) * 1.0 / 1_000_000, 8)


def calculate_deepgram_cost(duration_secs: float) -> float:
    return round(duration_secs * _DEEPGRAM_COST_PER_SEC, 6)


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def track(
    event: str,
    properties: Optional[dict] = None,
    user_id: str = "system",
) -> None:
    """Fire a PostHog event. Silent no-op when analytics are disabled."""
    client = _get_client()
    if client is None:
        return
    try:
        client.capture(user_id, event, properties or {})
    except Exception as e:
        logger.debug("[Analytics] track failed silently: %s", e)


def track_llm_call(
    *,
    task: str,
    provider: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    user_email: str = "system",
) -> None:
    """Track a single LLM call with token counts and computed cost."""
    cost = calculate_llm_cost(model, input_tokens, output_tokens)
    track(
        "llm_call_completed",
        {
            "task": task,
            "provider": provider,
            "model": model,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cost_usd": cost,
        },
        user_id=user_email or "system",
    )


def track_notes_generated(
    *,
    meeting_id: str,
    user_email: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    duration_ms: float,
    meeting_type: str = "unknown",
    success: bool = True,
) -> None:
    cost = calculate_llm_cost(model, input_tokens, output_tokens)
    track(
        "notes_generated",
        {
            "meeting_id": meeting_id,
            "model": model,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cost_usd": cost,
            "duration_ms": round(duration_ms),
            "meeting_type": meeting_type,
            "success": success,
        },
        user_id=user_email or "system",
    )


def track_transcription_processed(
    *,
    user_email: str,
    duration_secs: float,
    meeting_id: str = "",
) -> None:
    cost = calculate_deepgram_cost(duration_secs)
    track(
        "transcription_processed",
        {
            "provider": "deepgram_nova3",
            "duration_secs": round(duration_secs, 2),
            "cost_usd": cost,
            "meeting_id": meeting_id,
        },
        user_id=user_email or "system",
    )


def track_chat_message(
    *,
    user_email: str,
    meeting_id: str,
    model: str,
    input_tokens: int,
    output_tokens: int,
    context_type: str = "live",
) -> None:
    cost = calculate_llm_cost(model, input_tokens, output_tokens)
    track(
        "chat_message_sent",
        {
            "meeting_id": meeting_id,
            "model": model,
            "input_tokens": input_tokens,
            "output_tokens": output_tokens,
            "cost_usd": cost,
            "context_type": context_type,
        },
        user_id=user_email or "system",
    )


def track_recording_completed(
    *,
    user_email: str,
    meeting_id: str,
    duration_secs: float,
    transcript_segments: int = 0,
) -> None:
    track(
        "recording_completed",
        {
            "meeting_id": meeting_id,
            "duration_secs": round(duration_secs, 1),
            "transcript_segments": transcript_segments,
        },
        user_id=user_email or "system",
    )
