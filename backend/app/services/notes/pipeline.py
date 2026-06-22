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
import logging
from typing import Any, Callable, Dict, List, Optional

from .extractor import run_extraction_passes
from .loader import load_from_ai_participant
from .meeting_type_classifier import classify_meeting_type
from .models import ClassificationResult, DensityMode, EnrichedStructuredFacts
from .persona_registry import get_persona
from .segmenter import segment_transcript_by_topic
from .structure_registry import get_structure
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

    # ── Meeting type + subtype detection ─────────────────────────────────────
    classification: Optional[ClassificationResult] = None
    structure = None
    persona = ""
    density = DensityMode.DENSE  # default; future: allow caller to pass this

    if not user_template and template_id == "auto":
        classification = await classify_meeting_type(
            transcript=transcript,
            topic_segments=facts.topic_segments,
            llm_fast_fn=llm_fast_fn,
        )
        logger.info(
            "[NotesPipeline] Detected: %s / %s (confidence=%.2f)",
            classification.type_key, classification.subtype_key, classification.confidence,
        )

        structure = get_structure(classification.meeting_type, classification.subtype)
        persona   = get_persona(classification.meeting_type, classification.subtype)
        logger.info(
            "[NotesPipeline] Persona=%s | Structure=%d sections",
            persona, len(structure.sections),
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
    else:
        logger.warning("[NotesPipeline] synthesize_notes returned None")

    return result
