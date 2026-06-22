"""
Meeting type classifier — fast LLM call that runs before synthesis.

Uses 7 broad categories. High-confidence classification routes to the
right note structure. Low confidence (< 0.75) falls back to "general".
"""
import json
import logging
import re
from typing import Callable, List

from .models import TopicSegment

logger = logging.getLogger(__name__)

CONFIDENCE_THRESHOLD = 0.70

MEETING_TYPES = {
    "planning": (
        "OKR planning, quarterly/annual goal-setting, sprint planning, roadmap planning, "
        "backlog grooming, capacity planning — any meeting where work or goals are being defined"
    ),
    "status_review": (
        "Project status update, progress check-in, sprint review, milestone review — "
        "existing work is being assessed, not new work being planned"
    ),
    "strategy_decision": (
        "Product strategy, make-or-buy, major direction choice, prioritization, "
        "architecture review, technical design decision, roadmap tradeoff"
    ),
    "customer": (
        "Customer discovery, user interview, customer success call, sales demo, "
        "prospect meeting, account review, client feedback session"
    ),
    "people": (
        "1:1, performance review, career development, hiring debrief, "
        "interview debrief, skip-level, manager check-in, team retrospective"
    ),
    "incident_postmortem": (
        "Incident review, post-mortem, outage debrief, root cause analysis, "
        "production issue review — something went wrong and the team is reviewing it"
    ),
    "general": (
        "All-hands, town hall, cross-functional sync, alignment meeting, "
        "or any meeting that does not clearly fit another category"
    ),
}

_CLASSIFIER_PROMPT = """\
Classify this meeting into exactly ONE category.

CATEGORIES:
{type_list}

TRANSCRIPT (first ~1500 chars):
\"\"\"
{excerpt}
\"\"\"

TOPICS DISCUSSED: {topics}

Pick the category that best matches the PRIMARY purpose.
If ambiguous, pick "general" — do not guess.

Return ONLY:
{{"meeting_type": "<category key>", "confidence": <0.0-1.0>}}
"""


async def classify_meeting_type(
    transcript: str,
    topic_segments: List[TopicSegment],
    llm_fast_fn: Callable,
) -> str:
    """
    Returns one of the 7 MEETING_TYPES keys.
    Falls back to "general" if confidence < CONFIDENCE_THRESHOLD or on any error.
    """
    excerpt = transcript[:1500].strip()
    if not excerpt:
        return "general"

    topics = ", ".join(s.topic for s in topic_segments) if topic_segments else "unknown"
    type_list = "\n".join(f'  "{k}": {v}' for k, v in MEETING_TYPES.items())

    prompt = _CLASSIFIER_PROMPT.format(
        type_list=type_list,
        excerpt=excerpt,
        topics=topics,
    )

    try:
        raw = await llm_fast_fn(prompt)
        raw = raw.strip()
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
        data = json.loads(raw)

        meeting_type = data.get("meeting_type", "general")
        confidence = float(data.get("confidence", 0.0))

        if meeting_type not in MEETING_TYPES:
            logger.warning("[Classifier] Unknown type '%s' → general", meeting_type)
            return "general"

        if confidence < CONFIDENCE_THRESHOLD:
            logger.info(
                "[Classifier] Low confidence %.2f for '%s' → general",
                confidence, meeting_type,
            )
            return "general"

        logger.info("[Classifier] Detected: %s (confidence=%.2f)", meeting_type, confidence)
        return meeting_type

    except Exception as exc:
        logger.warning("[Classifier] Failed: %s → general", exc)
        return "general"
