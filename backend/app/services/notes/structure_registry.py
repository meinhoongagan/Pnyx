"""
Structure registry: maps (MeetingType, MeetingSubtype) → NoteStructure.

Each NoteStructure owns the section list for that archetype. The synthesizer
calls structure.to_prompt_text() to get the concrete markdown skeleton that
feeds _AUTO_JSON_WRAPPER. This replaces the old _AUTO_STRUCTURES string dict
for all subtype-aware paths.
"""
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .models import MeetingSubtype, MeetingType


@dataclass
class NoteSection:
    title: str
    instruction: str = ""
    required: bool = True
    omit_if_empty: bool = True
    repeating: bool = False


@dataclass
class NoteStructure:
    sections: List[NoteSection]
    embed_metrics: bool = True    # metrics live inside the sections that reference them
    embed_decisions: bool = True  # decisions live inside the topic/objective that generated them

    def to_prompt_text(self) -> str:
        parts = []
        for s in self.sections:
            annotations = []
            if s.repeating:
                annotations.append("one H3 per item — repeat as needed")
            if s.omit_if_empty and not s.required:
                annotations.append("omit if no content")
            ann = f"  *({', '.join(annotations)})*" if annotations else ""
            parts.append(f"### {s.title}{ann}")
            if s.instruction:
                parts.append(s.instruction)
            parts.append("")
        return "\n".join(parts).rstrip()


# ── Per-type defaults for subtypes ────────────────────────────────────────────
# Used when the classifier returns a known type but a fuzzy/unrecognised subtype.
_TYPE_DEFAULTS: Dict[MeetingType, MeetingSubtype] = {
    MeetingType.PLANNING: MeetingSubtype.OKR,
    MeetingType.CUSTOMER: MeetingSubtype.DISCOVERY,
    MeetingType.PEOPLE: MeetingSubtype.ONE_ON_ONE,
}


# ── Registry ──────────────────────────────────────────────────────────────────

NOTE_STRUCTURES: Dict[Tuple[MeetingType, MeetingSubtype], NoteStructure] = {

    # ── PLANNING: OKR ─────────────────────────────────────────────────────────
    (MeetingType.PLANNING, MeetingSubtype.OKR): NoteStructure(sections=[
        NoteSection(
            title="[Q / Year / Period] Context & Rationale",
            instruction=(
                "- What happened last period — specific numbers (growth %, incidents, ARR delta)\n"
                "- Root cause of underperformance or strategic reason for new direction\n"
                "- Philosophy shift or focus change for this period (1 sentence)"
            ),
        ),
        NoteSection(
            title="Objective N: [Objective name]",
            instruction=(
                "- Why this objective matters (1 sentence + evidence)\n"
                "- [Metric]: [current value] → [target value]\n"
                "  - Sub-context: constraint, risk, or dependency"
            ),
            repeating=True,
        ),
        NoteSection(
            title="Tracking & Cadence",
            instruction="- How progress will be tracked and how often reviewed",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── PLANNING: SPRINT ──────────────────────────────────────────────────────
    (MeetingType.PLANNING, MeetingSubtype.SPRINT): NoteStructure(sections=[
        NoteSection(
            title="Sprint Goal",
            instruction="[One sentence: what the team commits to and why it matters this sprint]",
        ),
        NoteSection(
            title="Capacity",
            instruction=(
                "- [X story points / Y engineers / Z days available]\n"
                "- Previous sprint velocity: [X points]"
            ),
            required=False,
        ),
        NoteSection(
            title="Committed Work",
            instruction="- [Story or task] — [points] — **[Owner]**",
        ),
        NoteSection(
            title="Risks & Dependencies",
            instruction="- [Risk or external dependency] — Owner: **[name]**",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── PLANNING: ROADMAP ─────────────────────────────────────────────────────
    (MeetingType.PLANNING, MeetingSubtype.ROADMAP): NoteStructure(sections=[
        NoteSection(
            title="Context & Priorities",
            instruction="- Why this planning session happened (what changed or what was missing)",
        ),
        NoteSection(
            title="[Theme or Milestone N]",
            instruction=(
                "- Scope: [what's in]\n"
                "- Target: [date or quarter]\n"
                "- Owner: **[name]**\n"
                "- Success criteria: [metric or signal]"
            ),
            repeating=True,
        ),
        NoteSection(
            title="Decisions",
            instruction="- [Decision] — Why: [reason] — Evidence: [data]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── STATUS REVIEW ─────────────────────────────────────────────────────────
    (MeetingType.STATUS_REVIEW, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Status: [On Track / At Risk / Blocked]",
            instruction="[One sentence: what was supposed to happen and what is actually happening]",
        ),
        NoteSection(
            title="Progress",
            instruction=(
                "- [Milestone or deliverable]: [done / in progress / delayed — by how much]\n"
                "- [Key metric]: [current] → [target]"
            ),
        ),
        NoteSection(
            title="Blockers",
            instruction="- [Blocker] — Owner: **[name]** — Resolution: [plan or ETA]",
            required=False,
        ),
        NoteSection(
            title="Changes",
            instruction="- [Scope / timeline / resource change] — Reason: [why]",
            required=False,
        ),
        NoteSection(
            title="Decisions",
            instruction="- [Decision] — Why: [reason] — Evidence: [data]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── STRATEGY / DECISION ───────────────────────────────────────────────────
    (MeetingType.STRATEGY_DECISION, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Context & Why Now",
            instruction=(
                "- [Specific problem + evidence that makes this urgent]\n"
                "- [Constraint or trigger — market, technical, or organisational]"
            ),
        ),
        NoteSection(
            title="Options Considered",
            instruction="- **[Option A]**: [key tradeoff — what it gets you and what it costs]",
            required=False,
        ),
        NoteSection(
            title="Decision",
            instruction=(
                "**[What was decided]** — because [specific reason].\n"
                "Evidence: [numbers or facts from the meeting that drove this]"
            ),
        ),
        NoteSection(
            title="Implications & Risks",
            instruction="- [Risk or consequence] — Mitigation: [plan if any]",
            required=False,
        ),
        NoteSection(
            title="Success Metrics",
            instruction="- [Metric]: [current] → [target] by [date]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── CUSTOMER: DISCOVERY ───────────────────────────────────────────────────
    (MeetingType.CUSTOMER, MeetingSubtype.DISCOVERY): NoteStructure(sections=[
        NoteSection(
            title="Customer Profile",
            instruction="[Who was interviewed — company, role, context. 1-2 sentences.]",
        ),
        NoteSection(
            title="Key Pain Points",
            instruction="- [Pain point] — Severity: [High / Med / Low]",
        ),
        NoteSection(
            title="Current Workflow",
            instruction="[How they solve this today — tools, steps, workarounds]",
            required=False,
        ),
        NoteSection(
            title="Insights",
            instruction="- [Non-obvious finding from the conversation]",
        ),
        NoteSection(
            title="Product Signals",
            instruction="- [Feature gap or specific request] — [how often this came up]",
            required=False,
        ),
        NoteSection(
            title="Follow-ups",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── CUSTOMER: SALES ───────────────────────────────────────────────────────
    (MeetingType.CUSTOMER, MeetingSubtype.SALES): NoteStructure(sections=[
        NoteSection(
            title="Customer Context",
            instruction=(
                "[Company] · [Key contact and role] · [Pipeline stage / deal size if stated]\n"
                "Use case: [what they are trying to achieve]"
            ),
        ),
        NoteSection(
            title="Needs & Pain Points",
            instruction="- [Need or pain] — Business consequence: [what happens if unresolved]",
        ),
        NoteSection(
            title="Objections & Responses",
            instruction="- [Objection] → [how it was addressed]",
            required=False,
        ),
        NoteSection(
            title="Outcomes",
            instruction="- [What was agreed, demonstrated, or committed to in this call]",
        ),
        NoteSection(
            title="Deal Signals",
            instruction="- Budget: [confirmed / unknown] | Timeline: [value] | Decision-maker identified: [Y/N]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── PEOPLE: ONE ON ONE ────────────────────────────────────────────────────
    (MeetingType.PEOPLE, MeetingSubtype.ONE_ON_ONE): NoteStructure(sections=[
        NoteSection(
            title="Topics Discussed",
            instruction="- [Topic] — [key point, outcome, or decision]",
        ),
        NoteSection(
            title="Feedback",
            instruction="- [Specific feedback] — Direction: [what to keep or change]",
            required=False,
        ),
        NoteSection(
            title="Goals & Growth",
            instruction="- [Goal or development area] — Plan: [concrete next step]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),

    # ── PEOPLE: HIRING ────────────────────────────────────────────────────────
    (MeetingType.PEOPLE, MeetingSubtype.HIRING): NoteStructure(sections=[
        NoteSection(
            title="Candidate",
            instruction="[Name] · [Role] · [Interview round]",
        ),
        NoteSection(
            title="Signals by Area",
            instruction=(
                "- **Technical**: [strength or gap — with specific evidence]\n"
                "- **Problem Solving**: [signal]\n"
                "- **Communication**: [signal]\n"
                "- **Culture**: [signal]"
            ),
        ),
        NoteSection(
            title="Concerns",
            instruction="- [Concern] — Evidence: [specific example]",
            required=False,
        ),
        NoteSection(
            title="Decision",
            instruction="**[Strong Yes / Yes / No / Strong No]** — Rationale: [key reasons]",
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [action e.g. extend offer, schedule next round] — by [date]",
        ),
    ]),

    # ── PEOPLE: RETROSPECTIVE ─────────────────────────────────────────────────
    (MeetingType.PEOPLE, MeetingSubtype.RETROSPECTIVE): NoteStructure(sections=[
        NoteSection(
            title="What Went Well",
            instruction="- [Specific — concrete evidence, not generic praise]",
        ),
        NoteSection(
            title="What to Improve",
            instruction="- [Specific problem] — Root cause: [why it happened]",
        ),
        NoteSection(
            title="Experiments Next Cycle",
            instruction=(
                "- **[Owner]** — [specific change to try] — "
                "Success signal: [how we'll know it worked]"
            ),
        ),
    ]),

    # ── INCIDENT / POSTMORTEM ─────────────────────────────────────────────────
    (MeetingType.INCIDENT_POSTMORTEM, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Incident Summary",
            instruction=(
                "**Severity**: [P0/P1/P2] | **Duration**: [start → end] | "
                "**Impact**: [users or systems affected and scale]"
            ),
        ),
        NoteSection(
            title="Timeline",
            instruction=(
                "- [HH:MM] — [what happened]\n"
                "*(include: first sign of issue, detection, escalation, mitigation, resolution)*"
            ),
        ),
        NoteSection(
            title="Root Cause",
            instruction=(
                "[Specific technical or process failure — not 'human error'. "
                "What condition made this possible?]"
            ),
        ),
        NoteSection(
            title="Contributing Factors",
            instruction="- [Factor that worsened or enabled the incident]",
            required=False,
        ),
        NoteSection(
            title="What Worked",
            instruction="- [What helped during the response]",
            required=False,
        ),
        NoteSection(
            title="Prevention Actions",
            instruction="- **[Owner]** — [specific fix or safeguard] — by [date]",
        ),
        NoteSection(
            title="Key Numbers",
            instruction=(
                "- Time to detect: [duration] | Time to mitigate: [duration] | "
                "Error rate at peak: [value]"
            ),
            required=False,
        ),
    ]),

    # ── GENERAL ───────────────────────────────────────────────────────────────
    (MeetingType.GENERAL, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Context",
            instruction=(
                "[Why this meeting happened — what triggered it or what needed to be resolved. "
                "1-2 sentences.]"
            ),
        ),
        NoteSection(
            title="[Major Topic N]",
            instruction="[What was discussed, what was decided, key numbers — no filler]",
            repeating=True,
        ),
        NoteSection(
            title="Decisions",
            instruction="- [Decision] — Why: [reason] — Evidence: [data if stated]",
            required=False,
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] — by [date]",
        ),
    ]),
}


def get_structure(meeting_type: MeetingType, subtype: MeetingSubtype) -> NoteStructure:
    """
    Lookup NoteStructure by type + subtype.

    Fall-back order:
      1. Exact (type, subtype) match
      2. Per-type default subtype (planning→okr, customer→discovery, people→one_on_one)
      3. (type, NONE)
      4. GENERAL
    """
    key = (meeting_type, subtype)
    if key in NOTE_STRUCTURES:
        return NOTE_STRUCTURES[key]

    # Per-type default avoids falling to GENERAL for planning/customer/people
    default_sub = _TYPE_DEFAULTS.get(meeting_type)
    if default_sub is not None:
        default_key = (meeting_type, default_sub)
        if default_key in NOTE_STRUCTURES:
            return NOTE_STRUCTURES[default_key]

    none_key = (meeting_type, MeetingSubtype.NONE)
    if none_key in NOTE_STRUCTURES:
        return NOTE_STRUCTURES[none_key]

    return NOTE_STRUCTURES[(MeetingType.GENERAL, MeetingSubtype.NONE)]
