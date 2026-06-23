"""
Path A: Load EnrichedStructuredFacts from AI participant host state.

Called when the AI Participant was active during the meeting. The host state
stored in recording_session.metadata.ai_host_state already contains typed
extractions (decisions, actions, risks, metrics, discussions) with enriched
metadata fields — no LLM call needed here, just mapping.

Returns None if the state is insufficient to synthesize from (fall through to Path B).
"""
import logging
from typing import Any, Dict, List, Optional

from .models import (
    EnrichedAction,
    EnrichedDecision,
    EnrichedDiscussion,
    EnrichedObservation,
    EnrichedRisk,
    EnrichedStructuredFacts,
    KeyMetric,
    TopicFacts,
)

logger = logging.getLogger(__name__)

# Event types the AI participant emits → which model field they map to
_DECISION_TYPES = {"decision_candidate", "decision"}
_ACTION_TYPES = {"follow_up_needed", "action_item"}
_DISCUSSION_TYPES = {"open_discussion"}
_RISK_TYPES = {"risk_signal"}
_METRIC_TYPES = {"key_metric", "ai_insight"}
_OBSERVATION_TYPES = {"observation", "ai_observation"}


def load_from_ai_participant(ai_host_state: Dict[str, Any]) -> Optional[EnrichedStructuredFacts]:
    """
    Map ai_host_state → EnrichedStructuredFacts.

    Priority: pinned_items > suggested_items > meeting_summary.
    Returns None if there is not enough data (< 1 decision/action and no summary).
    """
    if not ai_host_state:
        return None

    pinned: List[Dict] = ai_host_state.get("pinned_items") or []
    suggested: List[Dict] = ai_host_state.get("suggested_items") or []
    meeting_summary: str = (ai_host_state.get("meeting_summary") or "").strip()

    all_items: List[Dict] = []
    for item in pinned:
        all_items.append({**item, "_pinned": True})
    for item in suggested:
        all_items.append({**item, "_pinned": False})

    facts = EnrichedStructuredFacts(meeting_summary=meeting_summary, source="ai_participant")

    for item in all_items:
        event_type = (item.get("event_type") or "").strip().lower()
        title = item.get("title") or ""
        content = item.get("content") or ""
        confidence = float(item.get("confidence") or 0.75)
        is_pinned = bool(item.get("_pinned"))
        meta: Dict = item.get("metadata") or {}

        if event_type in _DECISION_TYPES:
            facts.decisions.append(EnrichedDecision(
                title=title,
                content=content,
                rationale=meta.get("rationale") or "",
                resolved_by=meta.get("resolved_by") or "",
                room_consensus=meta.get("room_consensus") or "unclear",
                confidence=confidence,
                pinned=is_pinned,
            ))

        elif event_type in _ACTION_TYPES:
            facts.actions.append(EnrichedAction(
                task=content or title,
                owner=meta.get("owner") or "",
                due_date=meta.get("due_date"),
                why=meta.get("why") or "",
                depends_on=meta.get("depends_on"),
                pinned=is_pinned,
            ))

        elif event_type in _DISCUSSION_TYPES:
            facts.discussions.append(EnrichedDiscussion(
                title=title,
                content=content,
                position_a=meta.get("position_a") or "",
                position_b=meta.get("position_b") or "",
                blocking_on=meta.get("blocking_on") or "",
                stakes=meta.get("stakes") or "",
                confidence=confidence,
            ))

        elif event_type in _RISK_TYPES:
            facts.risks.append(EnrichedRisk(
                title=title,
                content=content,
                severity=meta.get("severity") or "medium",
                raised_by=meta.get("raised_by") or "",
                mitigation=meta.get("mitigation") or "",
                is_blocker=bool(meta.get("is_blocker")),
            ))

        elif event_type in _METRIC_TYPES:
            # key_metric and ai_insight both map to KeyMetric — load all
            value = meta.get("value") or content
            if value:
                facts.metrics.append(KeyMetric(
                    label=title or meta.get("label") or "",
                    value=value,
                    context=meta.get("context") or "",
                    direction=meta.get("direction") or "current",
                    compared_to=meta.get("compared_to"),
                ))

        elif event_type in _OBSERVATION_TYPES:
            facts.observations.append(EnrichedObservation(
                title=title,
                content=content,
                insight_type=meta.get("insight_type") or "strategic",
                confidence=confidence,
            ))

    loaded = (
        len(facts.decisions)
        + len(facts.actions)
        + len(facts.discussions)
        + len(facts.risks)
        + len(facts.metrics)
    )
    logger.info(
        "[NotesLoader] Path A loaded: %d decisions, %d actions, %d discussions, "
        "%d risks, %d metrics, summary=%d chars (pinned=%d, suggested=%d)",
        len(facts.decisions), len(facts.actions), len(facts.discussions),
        len(facts.risks), len(facts.metrics), len(meeting_summary),
        len(pinned), len(suggested),
    )

    if loaded == 0 and not meeting_summary:
        logger.info("[NotesLoader] Insufficient AI participant data → falling through to Path B")
        return None

    # Build a single TopicFacts bucket so synthesizer uses topic-grouped block
    if loaded > 0:
        tf = TopicFacts(
            topic="Meeting",
            decisions=list(facts.decisions),
            actions=list(facts.actions),
            discussions=list(facts.discussions),
            risks=list(facts.risks),
            metrics=list(facts.metrics),
        )
        facts.topic_facts = [tf]

    return facts
