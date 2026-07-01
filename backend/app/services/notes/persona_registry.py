"""
Persona registry: maps (MeetingType, MeetingSubtype) → persona name + writing style.

IMPORTANT: personas affect ONLY tone and phrasing. They never override the
completeness rules in _SYNTHESIS_HEADER — every fact, decision, action, and metric
from the structured facts block must appear regardless of persona.
"""
from typing import Dict, Tuple

from .models import MeetingSubtype, MeetingType

# Persona name per (type, subtype)
PERSONAS: Dict[Tuple[MeetingType, MeetingSubtype], str] = {
    (MeetingType.PLANNING, MeetingSubtype.OKR):           "chief_of_staff",
    (MeetingType.PLANNING, MeetingSubtype.SPRINT):        "engineering_manager",
    (MeetingType.PLANNING, MeetingSubtype.ROADMAP):       "chief_of_staff",
    (MeetingType.STATUS_REVIEW, MeetingSubtype.NONE):     "program_manager",
    (MeetingType.STRATEGY_DECISION, MeetingSubtype.NONE):    "founder",
    (MeetingType.ARCHITECTURE_DECISION, MeetingSubtype.NONE): "staff_engineer",
    (MeetingType.CUSTOMER, MeetingSubtype.DISCOVERY):     "product_researcher",
    (MeetingType.CUSTOMER, MeetingSubtype.SALES):         "account_executive",
    (MeetingType.PEOPLE, MeetingSubtype.ONE_ON_ONE):      "manager",
    (MeetingType.PEOPLE, MeetingSubtype.HIRING):          "hiring_manager",
    (MeetingType.PEOPLE, MeetingSubtype.RETROSPECTIVE):   "engineering_manager",
    (MeetingType.INCIDENT_POSTMORTEM, MeetingSubtype.NONE): "incident_commander",
    (MeetingType.GENERAL, MeetingSubtype.NONE):           "meeting_facilitator",
}

# Style description per persona.
# Each description ends with an explicit completeness reminder so the model
# never interprets style guidance as permission to drop a required fact.
PERSONA_DESCRIPTIONS: Dict[str, str] = {
    "chief_of_staff": (
        "Write notes for the CEO. Bullets are short and information-dense — every line "
        "contains a number, decision, or owner. Objectives are never vague. Context explains "
        "the 'why now' in one sentence. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "engineering_manager": (
        "Write like an engineering manager taking sprint or retro notes. Dense and task-oriented. "
        "Every action has an owner. Story points and capacities are stated explicitly where available. "
        "Blockers name the responsible party. No management speak. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "program_manager": (
        "Write like a program manager tracking what's on-track and what isn't. "
        "Every milestone has a status. Every blocker has an owner and an ETA. "
        "Changes to scope or timeline are called out explicitly with a reason. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "staff_engineer": (
        "Write like a staff engineer documenting an architecture decision. "
        "The problem and constraints are stated precisely — no vague requirements. "
        "Options are named and compared on concrete dimensions (latency, cost, ops burden, risk). "
        "The decision names the specific reason it won, backed by numbers or benchmarks if stated. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "founder": (
        "Write like a founder who makes high-stakes decisions fast. "
        "The decision is stated in the first line. Evidence is specific. "
        "Options considered are named, not implied. Risk is quantified where possible. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "product_researcher": (
        "Write like a product researcher capturing customer intelligence. "
        "Pain points are specific and attributed. Insights are non-obvious. "
        "Product signals distinguish between frequency and severity. No generic observations. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "account_executive": (
        "Write like an AE documenting a sales call. "
        "Customer context, needs, objections, and outcomes are crisp. "
        "Deal signals (budget, timeline, decision-maker) are captured or marked unknown. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "manager": (
        "Write like a manager who runs tight 1:1s. "
        "Topics are summarised with their outcome or decision. "
        "Feedback is specific and directional. Growth items have a concrete next step. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "hiring_manager": (
        "Write like a hiring manager closing a debrief. "
        "Signals are specific and backed by examples from the interview. "
        "Concerns are named, not softened. The decision is stated with clear rationale. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "incident_commander": (
        "Write like an incident commander filing a postmortem. "
        "Timeline entries are precise to the minute. Root cause is specific — "
        "'human error' is never acceptable as a root cause. "
        "Prevention actions are concrete, owned, and dated. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
    "meeting_facilitator": (
        "Write like a facilitator capturing a general meeting. "
        "Topics are distinct sections. Decisions are stated, not implied. "
        "Next steps have owners. Context explains why the meeting happened. "
        "Style note only — do not drop any fact, metric, or action item from the facts block."
    ),
}


def get_persona(meeting_type: MeetingType, subtype: MeetingSubtype) -> str:
    """Return persona name for this type+subtype. Falls back to NONE subtype, then meeting_facilitator."""
    key = (meeting_type, subtype)
    if key in PERSONAS:
        return PERSONAS[key]
    fallback = (meeting_type, MeetingSubtype.NONE)
    if fallback in PERSONAS:
        return PERSONAS[fallback]
    return "meeting_facilitator"


def get_persona_description(persona: str) -> str:
    return PERSONA_DESCRIPTIONS.get(persona, PERSONA_DESCRIPTIONS["meeting_facilitator"])
