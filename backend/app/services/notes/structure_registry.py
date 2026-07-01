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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
        ),
    ]),

    # ── CUSTOMER: DISCOVERY ───────────────────────────────────────────────────
    # Evidence-first: every section is conditional except Customer Profile and Core Problem.
    # Do not create a section because the template lists it — create it only when the
    # transcript contains supporting evidence for that signal type.
    (MeetingType.CUSTOMER, MeetingSubtype.DISCOVERY): NoteStructure(sections=[
        NoteSection(
            title="Customer Profile",
            instruction="[Who was interviewed — company, role, context. 1-2 sentences.]",
        ),
        NoteSection(
            title="Core Problem",
            instruction=(
                "[The customer's primary problem — their words, not your interpretation. 1-2 sentences.]"
            ),
        ),
        NoteSection(
            title="Pain Points",
            instruction=(
                "- [Pain point]\n"
                "  Frequency: [how often — e.g. '2-3x per week', 'every release cycle', 'daily']\n"
                "  Impact: [cost in time, rework, trust, revenue, or repeated decisions]\n"
                "  *(Use Severity: [High/Med/Low] only when frequency and impact cannot be inferred from the transcript.)*"
            ),
        ),
        NoteSection(
            title="Current Workflow",
            instruction=(
                "INCLUDE ONLY when the customer described how work currently happens.\n"
                "Omit entirely if the customer did not explain their existing process.\n"
                "- Existing tools: [list]\n"
                "- Current process: [how they work today]\n"
                "- Manual workarounds: [what they do by hand]\n"
                "- Source of truth: [where information lives today]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Desired Outcomes",
            instruction=(
                "INCLUDE ONLY when the customer explicitly stated an outcome they want.\n"
                "Omit entirely if no desired outcome was stated.\n"
                "- [Specific outcome — their words where possible]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Trust Concerns",
            instruction=(
                "INCLUDE ONLY when the customer discussed: trust, reliability, hallucinations, "
                "accuracy, auditability, citations, verification, or correctness.\n"
                "Trigger examples: \"One wrong answer and nobody will trust it.\" / "
                "\"Accuracy matters more than features.\"\n"
                "Omit entirely if none of these topics appeared.\n"
                "- [Concern] — [quote or close paraphrase]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Product Signals",
            instruction=(
                "INCLUDE ONLY when one or more of the following is present:\n"
                "  • Explicit feature request\n"
                "  • Strong workflow request\n"
                "  • Repeated pain tied to a specific solution\n"
                "  • Clear statement of desired outcome tied to the product\n"
                "Trigger examples: \"I want to ask why we stopped supporting an integration.\" / "
                "\"A decision timeline would be useful.\" / \"Search is painful.\"\n"
                "Do NOT include for generic complaints without a product angle.\n"
                "Omit entirely if no qualifying signal is present.\n"
                "- [Feature or workflow request] — [evidence: quote or paraphrase]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Buying Signals",
            instruction=(
                "INCLUDE ONLY when one or more of the following is present:\n"
                "  • Explicit willingness to pay\n"
                "  • Budget or pricing discussion\n"
                "  • Procurement or vendor evaluation\n"
                "  • Evaluation criteria stated\n"
                "  • Urgency to adopt\n"
                "  • Comparison with current tools as part of a purchase decision\n"
                "Trigger examples: \"We would happily pay if this worked.\" / "
                "\"Accuracy is the deciding factor.\" / \"We're evaluating alternatives.\"\n"
                "Omit entirely if no buying signal is present.\n"
                "- [Signal] — [evidence: quote or paraphrase]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Competitive Signals",
            instruction=(
                "INCLUDE ONLY when a specific competitor was named or clearly described.\n"
                "Omit entirely if no competitor was discussed.\n"
                "- **[Competitor]**: does well — [what] | does poorly — [what]"
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Follow-ups",
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
            required=False,
            omit_if_empty=True,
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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

    # ── ARCHITECTURE DECISION ─────────────────────────────────────────────────
    (MeetingType.ARCHITECTURE_DECISION, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Central Question",
            instruction=(
                "One sentence: what specific decision was this meeting trying to resolve? "
                "Include the constraint or trigger that made this decision necessary now."
            ),
        ),
        NoteSection(
            title="Arguments For",
            instruction=(
                "- **[Option]**: [strongest argument made for it] — supported by [evidence or constraint]"
            ),
        ),
        NoteSection(
            title="Arguments Against",
            instruction=(
                "- **[Option]**: [strongest objection raised] — [who raised it or what data supports it]"
            ),
        ),
        NoteSection(
            title="Decision",
            instruction=(
                "**[What was decided]** — [one sentence on what exactly was chosen or rejected].\n"
                "Evidence: [specific numbers, benchmarks, or constraints that closed the debate]"
            ),
        ),
        NoteSection(
            title="Why This Won",
            instruction=(
                "The deciding factor in plain language: what specific argument, number, or constraint "
                "ended the debate. Not a summary of all tradeoffs — just the thing that tipped it."
            ),
        ),
        NoteSection(
            title="Next Steps",
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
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

    # ── EXPLORATION / WORKING SESSION ─────────────────────────────────────────
    # No Decision, Central Question, Arguments For/Against, or Why This Won.
    # Facts-first: Observation → Evidence → Implication.
    (MeetingType.EXPLORATION, MeetingSubtype.NONE): NoteStructure(sections=[
        NoteSection(
            title="Context",
            instruction=(
                "[What was being tested, investigated, or explored and why — 1-2 sentences. "
                "Do NOT frame this as a decision or a debate.]"
            ),
        ),
        NoteSection(
            title="Observations",
            instruction=(
                "Write each observation as a NUMBERED LIST ITEM. "
                "Separate every item with a blank line. Format:\n\n"
                "1. **Observation**: [paraphrase of what was directly said or seen — transcript only]\n"
                "   **Evidence**: [exact quote or specific example from transcript]\n\n"
                "2. **Observation**: [next observation]\n"
                "   **Evidence**: [quote]\n\n"
                "FORBIDDEN in this section: causes, consequences, business impact, collaboration "
                "barriers, accessibility concerns, preparation issues, recommendations, solutions, "
                "'should' statements, or anything the participants did NOT explicitly say."
            ),
        ),
        NoteSection(
            title="Risks",
            instruction=(
                "- [Risk] — Severity: [High / Med / Low]\n"
                "Only include risks explicitly named by a participant. "
                "Do NOT infer risks from observations."
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Open Questions",
            instruction=(
                "- [Question that was explicitly asked and left unanswered]\n"
                "Only include questions that someone actually voiced. "
                "Do NOT generate strategic questions."
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Possible Implications",
            instruction=(
                "Format each item as: If [observation], then [possible consequence] — [High/Med]\n"
                "Rules: omit if confidence < 0.85. Never present as fact — always as inference. "
                "Omit section entirely if no implication is strongly supported by the data."
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Potential Ideas",
            instruction=(
                "- [Idea] — suggested by: [name or 'a participant']\n"
                "ONLY include when a named or clearly identified participant said something like "
                "'what if', 'maybe we should', 'we could try', 'one idea is'. "
                "Do NOT include if speaker identity is unclear or garbled. "
                "Do NOT generate ideas from observations. Omit section entirely if none."
            ),
            required=False,
            omit_if_empty=True,
        ),
        NoteSection(
            title="Next Steps",
            instruction=(
                "- **[Owner]** — [task] "
                "(add `— by <date>` only if a specific deadline was explicitly stated in the meeting)\n"
                "Omit entirely if no concrete next steps were stated."
            ),
            required=False,
            omit_if_empty=True,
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
            instruction="- **[Owner]** — [task] (add `— by <date>` only if a specific deadline was explicitly stated in the meeting)",
        ),
    ]),
}


# ── Secondary-type supplemental sections ──────────────────────────────────────
# One section per secondary type. Injected before "Next Steps" when the classifier
# reports a secondary type alongside the primary. Primary structure is never replaced.
_SECONDARY_SECTIONS: Dict[MeetingType, NoteSection] = {

    MeetingType.PLANNING: NoteSection(
        title="Owner Commitments",
        instruction=(
            "Surface concrete ownership that emerged from this meeting — distinct from the "
            "primary structure's Next Steps when planning-level commitments were made.\n"
            "- **[Owner]** — [deliverable] — Target: [date or milestone if explicitly stated]"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.STRATEGY_DECISION: NoteSection(
        title="Strategic Implications",
        instruction=(
            "Only include when this meeting's findings directly inform a product or business bet.\n"
            "- [Implication] — Supported by: [specific finding or data from this meeting]"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.INCIDENT_POSTMORTEM: NoteSection(
        title="Root Cause & Prevention",
        instruction=(
            "Include when a status review or other meeting uncovered a production issue.\n"
            "**Root cause**: [what failed and why]\n"
            "**Prevention**: - **[Owner]** — [specific fix] — by [date if stated]"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.CUSTOMER: NoteSection(
        title="Customer Signal",
        instruction=(
            "Include when customer evidence was presented to inform planning or strategy.\n"
            "- [Signal] — Source: [customer name / segment if stated] — "
            "Implication: [how it affects the plan]"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.STATUS_REVIEW: NoteSection(
        title="Current Status",
        instruction=(
            "Include when an architecture or planning meeting opened with a status check.\n"
            "**Status**: [On Track / At Risk / Blocked]\n"
            "- [Key metric or milestone]: [current state]"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.PEOPLE: NoteSection(
        title="Team Health Signal",
        instruction=(
            "Include when a planning or strategy meeting surfaced people or morale signals.\n"
            "- [Signal] — Owner: **[name if stated]**"
        ),
        required=False,
        omit_if_empty=True,
    ),

    MeetingType.ARCHITECTURE_DECISION: NoteSection(
        title="Technical Decision",
        instruction=(
            "Include when a planning, strategy, or status meeting also resolved a technical choice.\n"
            "**Decision**: [what was decided]\n"
            "**Rationale**: [why this approach — data or reasoning cited in the meeting]\n"
            "**Trade-offs**: - [what was accepted / what was ruled out]"
        ),
        required=False,
        omit_if_empty=True,
    ),
}


def get_secondary_sections(secondary_types: List[MeetingType]) -> List[NoteSection]:
    """Return supplemental NoteSection objects for each recognised secondary type."""
    return [_SECONDARY_SECTIONS[t] for t in secondary_types if t in _SECONDARY_SECTIONS]


def inject_secondary_sections(
    structure: NoteStructure,
    secondary_types: List[MeetingType],
) -> NoteStructure:
    """
    Return a copy of structure with secondary-type sections inserted before Next Steps.
    No-op if secondary_types is empty or none map to known supplemental sections.
    """
    extra = get_secondary_sections(secondary_types)
    if not extra:
        return structure

    sections = list(structure.sections)
    # Insert before the last "Next Steps" (or "Follow-ups") section if present,
    # otherwise append at end.
    insert_at = len(sections)
    for i, sec in enumerate(sections):
        if sec.title.lower() in ("next steps", "follow-ups", "follow ups"):
            insert_at = i
            break

    new_sections = sections[:insert_at] + extra + sections[insert_at:]
    return NoteStructure(
        sections=new_sections,
        embed_metrics=structure.embed_metrics,
        embed_decisions=structure.embed_decisions,
    )


_EXECUTIVE_SUMMARY_SECTION = NoteSection(
    title="Executive Summary",
    instruction=(
        "[3–5 sentences drawn from the Meeting Narrative block. "
        "Answer: why this meeting happened, what changed, and what happens next. "
        "Write in plain prose — no bullets.]"
    ),
    required=False,
)


def _with_exec_summary(structure: NoteStructure) -> NoteStructure:
    """Return a copy of the structure with Executive Summary prepended."""
    if structure.sections and structure.sections[0].title == "Executive Summary":
        return structure
    from dataclasses import replace
    return NoteStructure(
        sections=[_EXECUTIVE_SUMMARY_SECTION] + structure.sections,
        embed_metrics=structure.embed_metrics,
        embed_decisions=structure.embed_decisions,
    )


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
        return _with_exec_summary(NOTE_STRUCTURES[key])

    # Per-type default avoids falling to GENERAL for planning/customer/people
    default_sub = _TYPE_DEFAULTS.get(meeting_type)
    if default_sub is not None:
        default_key = (meeting_type, default_sub)
        if default_key in NOTE_STRUCTURES:
            return _with_exec_summary(NOTE_STRUCTURES[default_key])

    none_key = (meeting_type, MeetingSubtype.NONE)
    if none_key in NOTE_STRUCTURES:
        return _with_exec_summary(NOTE_STRUCTURES[none_key])

    return _with_exec_summary(NOTE_STRUCTURES[(MeetingType.GENERAL, MeetingSubtype.NONE)])
