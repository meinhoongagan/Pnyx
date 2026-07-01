"""
Notes quality pipeline router.

Entry point: generate_notes_from_facts()

Routing logic:
  Path A: AI participant was active → loader.load_from_ai_participant() returns facts
  Path B: No AI participant (or insufficient data) → segmenter + extractor builds facts
Both paths converge at:
  1. meeting_type_classifier → detect type + subtype → ClassificationResult
  2. structure_registry     → look up NoteStructure for this archetype
  3. persona_registry       → look up writing persona for this archetype
  4. synthesizer            → produce final notes with structure + persona + density
"""
import asyncio
import logging
from typing import Any, Callable, Dict, List, Optional

from .extractor import run_extraction_passes
from .loader import load_from_ai_participant
from .meeting_type_classifier import classify_meeting_type
from .models import ClassificationResult, DensityMode, EnrichedStructuredFacts, MeetingType
from .persona_registry import get_persona
from .segmenter import segment_transcript_by_topic
from .structure_registry import get_structure, inject_secondary_sections
from .synthesizer import synthesize_notes
from .validator import validate_facts

logger = logging.getLogger(__name__)


async def generate_notes_from_facts(
    transcript: str,
    template_id: str,
    calendar_lines: List[str],
    ai_host_state: Optional[Dict[str, Any]],
    llm_fast_fn: Callable,    # cheap model (Flash/Haiku) for segment + extract + classify
    llm_notes_fn: Callable,   # notes model (Gemini/Claude) for synthesis
    user_template: Optional[str] = None,
    meeting_id: Optional[str] = None,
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

        # Run extraction and classification in parallel — they both only need the
        # segments/transcript and are independent. This saves one full sequential round.
        do_classify = not user_template and template_id == "auto"
        if do_classify:
            facts, _early_classification = await asyncio.gather(
                run_extraction_passes(segments, llm_fast_fn, full_transcript=transcript),
                classify_meeting_type(transcript=transcript, topic_segments=segments, llm_fast_fn=llm_fast_fn),
            )
        else:
            facts = await run_extraction_passes(segments, llm_fast_fn, full_transcript=transcript)
            _early_classification = None
    else:
        do_classify = not user_template and template_id == "auto"
        _early_classification = None

    # Validate extracted facts against transcript — strips hallucinated owners/dates
    facts = validate_facts(facts, transcript)

    if not facts.has_enough_to_synthesize():
        logger.warning(
            "[NotesPipeline] Insufficient facts for synthesis "
            "(source=%s, decisions=%d, actions=%d, summary_len=%d) — falling back to no-op",
            facts.source, len(facts.decisions), len(facts.actions), len(facts.meeting_summary),
        )
        return None

    # ── Meeting type + subtype detection ─────────────────────────────────────
    classification: Optional[ClassificationResult] = None
    structure = None
    persona = ""
    density = DensityMode.DENSE  # default; future: allow caller to pass this

    if do_classify:
        # Reuse the early classification if we ran it in parallel above; otherwise run now
        # (Path A case where extraction was skipped but classification is still needed)
        if _early_classification is not None:
            classification = _early_classification
        else:
            classification = await classify_meeting_type(
                transcript=transcript,
                topic_segments=facts.topic_segments,
                llm_fast_fn=llm_fast_fn,
            )

        secondary_str = (
            ", ".join(t.value for t in classification.secondary_types)
            if classification.secondary_types else "none"
        )
        logger.info(
            "🏷️  [Classification] primary=%s/%s conf=%.0f%%  |  secondary=%s conf_sec=%.0f%%",
            classification.type_key,
            classification.subtype_key,
            classification.confidence * 100,
            secondary_str,
            classification.confidence_secondary * 100,
        )

        structure = get_structure(classification.meeting_type, classification.subtype)
        if classification.secondary_types:
            prev_len = len(structure.sections)
            structure = inject_secondary_sections(structure, classification.secondary_types)
            injected = len(structure.sections) - prev_len
            logger.info(
                "[NotesPipeline] Secondary sections injected: %d", injected,
            )
        persona = get_persona(classification.meeting_type, classification.subtype)
        logger.info(
            "[NotesPipeline] Persona=%s | Structure=%d sections",
            persona, len(structure.sections),
        )

    # Customer entities only render for CUSTOMER-type meetings
    if classification and classification.meeting_type != MeetingType.CUSTOMER:
        from dataclasses import replace as _replace
        facts = _replace(
            facts,
            customer_pains=[],
            customer_objections=[],
            buying_signals=[],
            feature_requests=[],
        )

    # ── Synthesis ─────────────────────────────────────────────────────────────
    result = await synthesize_notes(
        facts=facts,
        template_id=template_id,
        transcript=transcript,
        calendar_lines=calendar_lines,
        llm_generate_fn=llm_notes_fn,
        user_template=user_template,
        classification=classification,
        structure=structure,
        persona=persona,
        density=density,
    )

    if result:
        logger.info(
            "[NotesPipeline] Done: source=%s template=%s type=%s/%s len=%d",
            facts.source, template_id,
            classification.type_key if classification else "n/a",
            classification.subtype_key if classification else "n/a",
            len(result),
        )
        # Fire-and-forget: persist decisions for long-term retrieval
        if facts.decisions and meeting_id:
            asyncio.create_task(
                _save_decisions_bg(
                    meeting_id=meeting_id,
                    decisions=facts.decisions,
                    meeting_type=classification.type_key if classification else "general",
                )
            )
    else:
        logger.warning("[NotesPipeline] synthesize_notes returned None")

    return result


async def _save_decisions_bg(
    meeting_id: str,
    decisions: list,
    meeting_type: str,
) -> None:
    """Background task: persist decision records — non-blocking, failure is logged only."""
    try:
        from app.db.manager import DatabaseManager
        db = DatabaseManager()
        decision_dicts = [
            {
                "title": d.title,
                "content": d.content,
                "rationale": d.rationale,
                "evidence": d.evidence,
                "confidence": d.confidence,
            }
            for d in decisions
        ]
        await db.save_decision_records(meeting_id, decision_dicts, meeting_type)
    except Exception:
        logger.exception("[DecisionMemory] Background save failed for meeting %s", meeting_id)
