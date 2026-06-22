"""
Meeting type classifier — fast LLM call that runs before synthesis.

Returns ClassificationResult with meeting_type, subtype, and confidence.
Falls back to general/none if confidence < CONFIDENCE_THRESHOLD or on any error.

Classification is a single LLM call that detects type AND subtype together,
with keyword hints baked into the prompt as fast pre-filter context.
"""
import json
import logging
import re
from typing import Callable, List

from .models import ClassificationResult, MeetingSubtype, MeetingType, TopicSegment

logger = logging.getLogger(__name__)

CONFIDENCE_THRESHOLD = 0.70

_MEETING_TYPE_DESCRIPTIONS = {
    "planning": (
        "OKR planning, quarterly/annual goal-setting, sprint planning, roadmap planning, "
        "backlog grooming — any meeting where work or goals are being defined"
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

# Valid subtypes per type (controls validation, not prompt generation)
_TYPE_SUBTYPES: dict = {
    "planning":            ["okr", "sprint", "roadmap"],
    "customer":            ["discovery", "sales"],
    "people":              ["one_on_one", "hiring", "retrospective"],
    "status_review":       ["none"],
    "strategy_decision":   ["none"],
    "incident_postmortem": ["none"],
    "general":             ["none"],
}

_TYPE_MAP  = {t.value: t for t in MeetingType}
_SUB_MAP   = {s.value: s for s in MeetingSubtype}

_CLASSIFIER_PROMPT = """\
Classify this meeting into exactly ONE type and ONE subtype.

MEETING TYPES:
{type_list}

SUBTYPE OPTIONS (only for types that have them):
  planning subtypes  : okr, sprint, roadmap
  customer subtypes  : discovery, sales
  people subtypes    : one_on_one, hiring, retrospective
  all other types    → subtype = "none"

KEYWORD SIGNALS (use as hints, not absolute rules):
  planning           → objective, okr, goal, target, quarter, roadmap, milestone, sprint, capacity, backlog
  status_review      → progress, blocked, eta, delivered, timeline, on track, at risk
  strategy_decision  → strategy, tradeoff, build vs buy, architecture, make-or-buy, prioritization
  customer           → pain point, workflow, interview, feedback, demo, deal, pipeline, prospect, client
  people             → 1:1, performance, career, hiring, candidate, retro, retrospective, review
  incident_postmortem→ outage, incident, downtime, root cause, severity, postmortem, TTD, TTM

  subtype okr          → quarterly, annual, objective, key result, OKR, KR
  subtype sprint       → sprint, velocity, story points, capacity
  subtype roadmap      → milestone, theme, H1, H2, epics, quarters
  subtype discovery    → user interview, customer discovery, pain points, user research
  subtype sales        → demo, deal, pipeline, pricing, procurement
  subtype one_on_one   → 1:1, one-on-one, check-in, career
  subtype hiring       → candidate, offer, hiring, interview debrief
  subtype retrospective→ retro, what went well, what to improve

TRANSCRIPT (first ~1500 chars):
\"\"\"
{excerpt}
\"\"\"

TOPICS DISCUSSED: {topics}

Pick the BEST matching type and subtype for the PRIMARY purpose.
If the type is status_review, strategy_decision, incident_postmortem, or general → set subtype = "none".
If ambiguous → use "general" with subtype "none" and confidence ≤ 0.65.

Return ONLY valid JSON, no prose:
{{"meeting_type": "<type>", "subtype": "<subtype>", "confidence": <0.0-1.0>}}
"""


async def classify_meeting_type(
    transcript: str,
    topic_segments: List[TopicSegment],
    llm_fast_fn: Callable,
) -> ClassificationResult:
    """
    Classify meeting type and subtype.

    Returns ClassificationResult. Falls back to general/none on low confidence or error.
    """
    excerpt = transcript[:1500].strip()
    if not excerpt:
        return ClassificationResult.general()

    topics = ", ".join(s.topic for s in topic_segments) if topic_segments else "unknown"
    type_list = "\n".join(f'  "{k}": {v}' for k, v in _MEETING_TYPE_DESCRIPTIONS.items())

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

        type_str    = str(data.get("meeting_type", "general")).strip()
        subtype_str = str(data.get("subtype", "none")).strip()
        confidence  = float(data.get("confidence", 0.0))

        if type_str not in _TYPE_MAP:
            logger.warning("[Classifier] Unknown type '%s' → general", type_str)
            return ClassificationResult.general()

        if confidence < CONFIDENCE_THRESHOLD:
            logger.info(
                "[Classifier] Low confidence %.2f for '%s' → general", confidence, type_str,
            )
            return ClassificationResult.general()

        # Enforce valid subtype for this type
        valid = _TYPE_SUBTYPES.get(type_str, ["none"])
        if subtype_str not in valid:
            subtype_str = "none"

        result = ClassificationResult(
            meeting_type=_TYPE_MAP[type_str],
            subtype=_SUB_MAP.get(subtype_str, MeetingSubtype.NONE),
            confidence=confidence,
        )
        logger.info(
            "[Classifier] Detected: %s / %s (confidence=%.2f)",
            type_str, subtype_str, confidence,
        )
        return result

    except Exception as exc:
        logger.warning("[Classifier] Failed: %s → general", exc)
        return ClassificationResult.general()
