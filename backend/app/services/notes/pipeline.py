"""
Notes quality pipeline router.

Entry point: generate_notes_from_facts()

Routing logic:
  Path A: AI participant was active → loader.load_from_ai_participant() returns facts
  Path B: No AI participant (or insufficient data) → segmenter + extractor builds facts
Both paths converge at:
  1. meeting_type_classifier → detect what kind of meeting this is
  2. synthesizer.synthesize_notes → produce final notes
"""
import logging
from typing import Any, Callable, Dict, List, Optional

from .extractor import run_extraction_passes
from .loader import load_from_ai_participant
from .meeting_type_classifier import classify_meeting_type
from .models import EnrichedStructuredFacts
from .segmenter import segment_transcript_by_topic
from .synthesizer import synthesize_notes

logger = logging.getLogger(__name__)


async def generate_notes_from_facts(
    transcript: str,
    template_id: str,
    calendar_lines: List[str],
    ai_host_state: Optional[Dict[str, Any]],
    llm_fast_fn: Callable,    # cheap model (Flash/Haiku) for segment + extract + classify
    llm_notes_fn: Callable,   # notes model (Gemini/Claude) for synthesis
    user_template: Optional[str] = None,
) -> Optional[str]:
    """
    Full pipeline: structured extraction → meeting type detection → synthesis → notes JSON string.
    """
    # ── Path A: AI Participant was active ─────────────────────────────────────
    facts: Optional[EnrichedStructuredFacts] = None

    if ai_host_state:
        facts = load_from_ai_participant(ai_host_state)
        if facts:
            logger.info(
                "[NotesPipeline] Path A: loaded from AI participant "
                "(%d decisions, %d actions, %d discussions)",
                len(facts.decisions), len(facts.actions), len(facts.discussions),
            )

    # ── Path B: Batch extraction ──────────────────────────────────────────────
    if facts is None:
        logger.info("[NotesPipeline] Path B: running batch extraction on transcript")
        segments = await segment_transcript_by_topic(transcript, llm_fast_fn)
        facts = await run_extraction_passes(segments, llm_fast_fn)

    if not facts.has_enough_to_synthesize():
        logger.warning(
            "[NotesPipeline] Insufficient facts for synthesis "
            "(source=%s, decisions=%d, actions=%d, summary_len=%d) — falling back to no-op",
            facts.source, len(facts.decisions), len(facts.actions), len(facts.meeting_summary),
        )
        return None

    # ── Meeting type detection (only for auto template, not user-defined) ─────
    meeting_type: Optional[str] = None
    if not user_template and template_id == "auto":
        meeting_type = await classify_meeting_type(
            transcript=transcript,
            topic_segments=facts.topic_segments,
            llm_fast_fn=llm_fast_fn,
        )
        logger.info("[NotesPipeline] Detected meeting type: %s", meeting_type)

    # ── Synthesis ─────────────────────────────────────────────────────────────
    result = await synthesize_notes(
        facts=facts,
        template_id=template_id,
        transcript=transcript,
        calendar_lines=calendar_lines,
        llm_generate_fn=llm_notes_fn,
        user_template=user_template,
        meeting_type=meeting_type,
    )

    if result:
        logger.info(
            "[NotesPipeline] Done: source=%s template=%s type=%s len=%d",
            facts.source, template_id, meeting_type or "n/a", len(result),
        )
    else:
        logger.warning("[NotesPipeline] synthesize_notes returned None")

    return result
