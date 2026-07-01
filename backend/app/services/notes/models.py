"""
Typed intermediate representation between extraction and synthesis.

Both Path A (AI participant state) and Path B (batch extraction passes)
produce EnrichedStructuredFacts. The synthesizer only sees this struct —
never raw transcript during the writing step.
"""
from dataclasses import dataclass, field
from enum import Enum
from typing import List, Optional, Dict


# ── Classification types ──────────────────────────────────────────────────────

class MeetingType(Enum):
    PLANNING = "planning"
    STATUS_REVIEW = "status_review"
    STRATEGY_DECISION = "strategy_decision"
    ARCHITECTURE_DECISION = "architecture_decision"
    CUSTOMER = "customer"
    PEOPLE = "people"
    INCIDENT_POSTMORTEM = "incident_postmortem"
    GENERAL = "general"
    EXPLORATION = "exploration"


class MeetingSubtype(Enum):
    # planning
    OKR = "okr"
    SPRINT = "sprint"
    ROADMAP = "roadmap"
    # customer
    DISCOVERY = "discovery"
    SALES = "sales"
    # people
    ONE_ON_ONE = "one_on_one"
    HIRING = "hiring"
    RETROSPECTIVE = "retrospective"
    # sentinel — type has no subtypes
    NONE = "none"


class DensityMode(Enum):
    DENSE = "dense"
    BALANCED = "balanced"
    NARRATIVE = "narrative"


@dataclass
class ClassificationResult:
    meeting_type: MeetingType = MeetingType.GENERAL
    subtype: MeetingSubtype = MeetingSubtype.NONE
    secondary_types: List["MeetingType"] = field(default_factory=list)
    confidence: float = 0.0
    confidence_secondary: float = 0.0

    @property
    def type_key(self) -> str:
        return self.meeting_type.value

    @property
    def subtype_key(self) -> str:
        return self.subtype.value

    def to_meta(self) -> dict:
        return {
            "meeting_type": self.type_key,
            "subtype": self.subtype_key,
            "secondary_types": [t.value for t in self.secondary_types],
            "confidence": round(self.confidence, 3),
            "confidence_secondary": round(self.confidence_secondary, 3),
        }

    @staticmethod
    def general() -> "ClassificationResult":
        return ClassificationResult(
            meeting_type=MeetingType.GENERAL,
            subtype=MeetingSubtype.NONE,
            confidence=0.0,
        )


@dataclass
class EnrichedDecision:
    title: str
    content: str
    rationale: str = ""          # WHY — the argument that closed the debate
    evidence: str = ""           # data points / numbers that prove the rationale
    resolved_by: str = ""        # specific fact/number/person that ended it
    room_consensus: str = "unclear"  # agreed | majority | reluctant | unclear
    confidence: float = 0.8
    pinned: bool = False         # user explicitly pinned this item
    importance_score: float = 1.0  # decisions always high-importance


@dataclass
class EnrichedAction:
    task: str
    owner: str = ""
    due_date: Optional[str] = None
    why: str = ""                # which decision or discussion triggered this
    depends_on: Optional[str] = None
    pinned: bool = False
    confidence: float = 0.8
    owner_confidence: float = 0.8  # 1.0=real name, 0.5=speaker label, 0.3=inferred
    importance_score: float = 0.5


@dataclass
class EnrichedDiscussion:
    title: str
    content: str
    position_a: str = ""        # one side of the debate and who holds it
    position_b: str = ""        # opposing side
    blocking_on: str = ""       # what must happen to resolve this
    stakes: str = ""            # what breaks if unresolved
    confidence: float = 0.8
    importance_score: float = 0.5


@dataclass
class EnrichedRisk:
    title: str
    content: str
    severity: str = "medium"    # high | medium | low
    raised_by: str = ""
    mitigation: str = ""
    is_blocker: bool = False     # blocking right now vs future risk
    confidence: float = 0.8
    importance_score: float = 0.5


@dataclass
class KeyMetric:
    label: str                   # "cost per hour", "adoption rate"
    value: str                   # "$0.8/hr", "23%"
    context: str = ""            # which decision this number belongs to
    direction: str = "current"   # improved | worsened | target | current
    compared_to: Optional[str] = None   # "$6/hr previously"
    confidence: float = 0.9
    importance_score: float = 0.7  # metrics default higher — usually cited for a reason


@dataclass
class EnrichedObservation:
    title: str
    content: str
    insight_type: str = "strategic"  # agenda_drift | engagement_drop | strategic | pattern
    confidence: float = 0.7


@dataclass
class TopicSegment:
    topic: str
    text: str
    start_char: int = 0
    end_char: int = 0


@dataclass
class CustomerPain:
    pain: str
    frequency: str = ""   # "mentioned N times" / "recurring" / "one-off"
    severity: str = "medium"  # high / medium / low
    evidence: str = ""    # verbatim customer quote or concrete example


@dataclass
class CustomerObjection:
    objection: str
    response: str = ""    # how it was addressed ("" if unaddressed)
    impact: str = "concern"  # deal-blocking / concern / minor


@dataclass
class BuyingSignal:
    signal: str
    strength: str = "medium"  # strong / medium / weak
    evidence: str = ""    # verbatim customer quote or concrete example


@dataclass
class FeatureRequest:
    feature: str
    frequency: str = ""
    context: str = ""
    evidence: str = ""    # verbatim customer quote or concrete example


@dataclass
class MeetingNarrative:
    """5-question understanding layer extracted from the full transcript."""
    why_meeting_happened: str = ""   # what triggered this meeting
    core_question: str = ""          # the central question being resolved
    what_changed: str = ""           # what shifted during the meeting
    outcome: str = ""                # decision, conclusion, or "unresolved"
    what_happens_next: str = ""      # 1-sentence forward look


@dataclass
class TopicFacts:
    """Facts grouped by the topic segment they came from — preserves discussion flow."""
    topic: str
    decisions: List["EnrichedDecision"] = field(default_factory=list)
    actions: List["EnrichedAction"] = field(default_factory=list)
    discussions: List["EnrichedDiscussion"] = field(default_factory=list)
    risks: List["EnrichedRisk"] = field(default_factory=list)
    metrics: List["KeyMetric"] = field(default_factory=list)


@dataclass
class EnrichedStructuredFacts:
    """All structured evidence produced by either path before synthesis."""
    meeting_summary: str = ""    # running summary from AI participant (Path A) or empty
    decisions: List[EnrichedDecision] = field(default_factory=list)
    actions: List[EnrichedAction] = field(default_factory=list)
    discussions: List[EnrichedDiscussion] = field(default_factory=list)
    risks: List[EnrichedRisk] = field(default_factory=list)
    metrics: List[KeyMetric] = field(default_factory=list)
    observations: List[EnrichedObservation] = field(default_factory=list)
    topic_segments: List[TopicSegment] = field(default_factory=list)
    source: str = "unknown"      # "ai_participant" | "batch_extraction"
    narrative: Optional[MeetingNarrative] = None
    topic_facts: List[TopicFacts] = field(default_factory=list)
    # Customer-specific entities (Phase 6) — populated only for CUSTOMER meetings
    customer_pains: List[CustomerPain] = field(default_factory=list)
    customer_objections: List[CustomerObjection] = field(default_factory=list)
    buying_signals: List[BuyingSignal] = field(default_factory=list)
    feature_requests: List[FeatureRequest] = field(default_factory=list)

    def has_enough_to_synthesize(self) -> bool:
        return bool(
            self.meeting_summary
            or self.decisions
            or self.actions
            or self.discussions
        )
