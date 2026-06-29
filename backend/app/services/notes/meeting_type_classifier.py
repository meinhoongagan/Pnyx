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
        "Product strategy, make-or-buy, major business direction choice, prioritization, "
        "roadmap tradeoff — high-level decisions about what to build or where to go"
    ),
    "architecture_decision": (
        "Technical architecture review, system design decision, infrastructure choice, "
        "migration planning, scalability or latency tradeoffs, implementation approach — "
        "engineering-level decisions about how to build something"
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
    "exploration": (
        "Testing, investigating, brainstorming, product ideation, feature evaluation, "
        "tool comparison, bug investigation, prototype review, latency testing, "
        "research discussion, working session, or any meeting where participants are "
        "observing behavior, thinking aloud, or evaluating options — with NO final decision made"
    ),
}

# Valid subtypes per type (controls validation, not prompt generation)
_TYPE_SUBTYPES: dict = {
    "planning":            ["okr", "sprint", "roadmap"],
    "customer":            ["discovery", "sales"],
    "people":              ["one_on_one", "hiring", "retrospective"],
    "status_review":          ["none"],
    "strategy_decision":      ["none"],
    "architecture_decision":  ["none"],
    "incident_postmortem":    ["none"],
    "general":                ["none"],
    "exploration":            ["none"],
}

_TYPE_MAP  = {t.value: t for t in MeetingType}
_SUB_MAP   = {s.value: s for s in MeetingSubtype}

_CLASSIFIER_PROMPT = """\
Analyze this meeting and identify its PRIMARY type, subtype, and any SECONDARY types.

MEETING TYPES:
{type_list}

SUBTYPE OPTIONS (only for types that have them):
  planning subtypes  : okr, sprint, roadmap
  customer subtypes  : discovery, sales
  people subtypes    : one_on_one, hiring, retrospective
  all other types    → subtype = "none"

KEYWORD SIGNALS:
  planning           → objective, okr, goal, target, quarter, roadmap, milestone, sprint, capacity, backlog
  status_review      → progress, blocked, eta, delivered, timeline, on track, at risk
  strategy_decision  → strategy, build vs buy, make-or-buy, prioritization, roadmap tradeoff
  architecture_decision → architecture, system design, infrastructure, scalability, latency, migration, technical tradeoff, monolith, microservices, database, API design
  customer           → pain point, workflow, interview, feedback, demo, deal, pipeline, prospect, client
  people             → 1:1, performance, career, hiring, candidate, retro, retrospective, review
  incident_postmortem→ outage, incident, downtime, root cause, severity, postmortem, TTD, TTM
  exploration        → testing, investigating, brainstorm, ideation, evaluation, prototype, working session, tool comparison, thinking aloud, observations, research

EXPLORATION RULE: classify as exploration when dominated by observations and experiments with
NO committed decision signal ("we decided", "we'll go with", "agreed to", "the plan is").

SUBTYPE SIGNALS:
  okr → quarterly, annual, objective, key result, OKR, KR
  sprint → sprint, velocity, story points, capacity
  roadmap → milestone, theme, H1, H2, epics, quarters
  discovery → user interview, customer discovery, pain points, user research
  sales → demo, deal, pipeline, pricing, procurement
  one_on_one → 1:1, one-on-one, check-in, career
  hiring → candidate, offer, hiring, interview debrief
  retrospective → retro, what went well, what to improve

TRANSCRIPT (first ~1500 chars):
\"\"\"
{excerpt}
\"\"\"

TOPICS DISCUSSED: {topics}

STEP 1 — PRIMARY TYPE:
Identify the single dominant purpose. Set subtype for planning/customer/people; all others → "none".
If ambiguous → "general" / "none" with confidence ≤ 0.65.

STEP 2 — SECONDARY TYPES (important — do not skip):
Most real meetings serve more than one purpose. Look for EACH type in the list and ask:
"Does this meeting also involve [type]?" Add it to secondary_types if the answer is yes.
Common combos:
  - customer/discovery + strategy_decision (discovery that shapes product direction)
  - planning + architecture_decision (sprint planning that includes technical choices)
  - people/retrospective + planning (retro that ends with next-sprint planning)
  - status_review + incident_postmortem (status call that uncovers a production issue)
  - architecture_decision + planning (architecture review that results in task assignments)
Secondary confidence threshold: include if you are ≥ 0.60 confident (lower bar than primary).
Leave secondary_types as [] ONLY when the meeting is clearly single-purpose.

Return ONLY valid JSON, no prose:
{{"meeting_type": "<primary_type>", "subtype": "<subtype>", "confidence": <0.0-1.0>, "secondary_types": ["<type>", "<type>"], "confidence_secondary": <0.0-1.0>}}

Example (customer discovery that also shaped product strategy):
{{"meeting_type": "customer", "subtype": "discovery", "confidence": 0.91, "secondary_types": ["strategy_decision"], "confidence_secondary": 0.72}}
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

        # Log raw LLM output before parsing — lets us catch prompt failures
        logger.info("[Classifier] Raw LLM response: %s", raw)

        data = json.loads(raw)

        type_str    = str(data.get("meeting_type", "general")).strip()
        subtype_str = str(data.get("subtype", "none")).strip()
        confidence  = float(data.get("confidence", 0.0))
        conf_secondary = float(data.get("confidence_secondary", 0.0))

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

        # Parse secondary types (max 2, exclude primary, require conf_secondary ≥ 0.50)
        raw_secondary = data.get("secondary_types") or []
        secondary_types = [
            _TYPE_MAP[s] for s in raw_secondary
            if isinstance(s, str) and s in _TYPE_MAP and s != type_str
        ][:2]

        result = ClassificationResult(
            meeting_type=_TYPE_MAP[type_str],
            subtype=_SUB_MAP.get(subtype_str, MeetingSubtype.NONE),
            secondary_types=secondary_types,
            confidence=confidence,
            confidence_secondary=conf_secondary,
        )
        logger.info(
            "[Classifier] primary=%s/%s conf=%.0f%%  |  secondary=%s conf_sec=%.0f%%",
            type_str, subtype_str, confidence * 100,
            [s.value for s in secondary_types] if secondary_types else "none",
            conf_secondary * 100,
        )
        return result

    except Exception as exc:
        logger.warning("[Classifier] Failed: %s → general", exc)
        return ClassificationResult.general()
