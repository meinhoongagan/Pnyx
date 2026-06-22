"""
Unified synthesis stage.

Receives EnrichedStructuredFacts (from Path A or B) and writes final notes JSON.
The LLM here is only asked to WRITE — not to extract or discover.
Extraction already happened; the LLM just narrates and formats from structured facts.

This is the core quality upgrade: we give structured facts as first-class inputs
(not raw transcript), so the model cannot confuse unrelated utterances with decisions
or hallucinate items that were never in the structured pass.
"""
import json
import logging
import re
from typing import Any, Dict, List, Optional

from .models import (
    ClassificationResult,
    DensityMode,
    EnrichedAction,
    EnrichedDecision,
    EnrichedDiscussion,
    EnrichedObservation,
    EnrichedRisk,
    EnrichedStructuredFacts,
    KeyMetric,
    MeetingSubtype,
)

logger = logging.getLogger(__name__)


# ── Fact → text serializers (for structured prompt building) ──────────────────

def _fmt_decision(d: EnrichedDecision, idx: int) -> str:
    lines = [f"Decision {idx + 1}: {d.title}"]
    if d.content:
        lines.append(f"  What: {d.content}")
    if d.rationale:
        lines.append(f"  Why: {d.rationale}")
    if d.evidence:
        lines.append(f"  Evidence: {d.evidence}")
    if d.resolved_by:
        lines.append(f"  Resolved by: {d.resolved_by}")
    if d.pinned:
        lines.append("  [USER PINNED — MUST appear in notes]")
    return "\n".join(lines)


def _fmt_action(a: EnrichedAction, idx: int) -> str:
    parts = [f"Action {idx + 1}: {a.task}"]
    if a.owner:
        parts.append(f"  Owner: {a.owner}")
    if a.due_date:
        parts.append(f"  Due: {a.due_date}")
    if a.why:
        parts.append(f"  Triggered by: {a.why}")
    if a.depends_on:
        parts.append(f"  Blocked by: {a.depends_on}")
    if a.pinned:
        parts.append("  [USER PINNED — MUST appear in notes]")
    return "\n".join(parts)


def _fmt_discussion(d: EnrichedDiscussion, idx: int) -> str:
    lines = [f"Open Discussion {idx + 1}: {d.title}"]
    if d.content:
        lines.append(f"  Summary: {d.content}")
    if d.position_a:
        lines.append(f"  Position A: {d.position_a}")
    if d.position_b:
        lines.append(f"  Position B: {d.position_b}")
    if d.blocking_on:
        lines.append(f"  Waiting on: {d.blocking_on}")
    if d.stakes:
        lines.append(f"  Stakes if unresolved: {d.stakes}")
    return "\n".join(lines)


def _fmt_risk(r: EnrichedRisk, idx: int) -> str:
    lines = [f"Risk {idx + 1}: {r.title} [severity={r.severity}{'  BLOCKING' if r.is_blocker else ''}]"]
    if r.content:
        lines.append(f"  Detail: {r.content}")
    if r.raised_by:
        lines.append(f"  Raised by: {r.raised_by}")
    if r.mitigation:
        lines.append(f"  Mitigation: {r.mitigation}")
    return "\n".join(lines)


def _fmt_metric(m: KeyMetric, idx: int) -> str:
    cmp = f" (was {m.compared_to})" if m.compared_to else ""
    ctx = f" — {m.context}" if m.context else ""
    return f"Metric {idx + 1}: {m.label} = {m.value}{cmp} [{m.direction}]{ctx}"


def _fmt_observation(o: EnrichedObservation, idx: int) -> str:
    return f"Observation {idx + 1} [{o.insight_type}]: {o.title} — {o.content}"


def _build_facts_block(facts: EnrichedStructuredFacts) -> str:
    sections: List[str] = []

    if facts.meeting_summary:
        sections.append("=== RUNNING MEETING SUMMARY (AI participant, highest fidelity) ===\n" + facts.meeting_summary)

    if facts.decisions:
        pinned = [d for d in facts.decisions if d.pinned]
        rest = [d for d in facts.decisions if not d.pinned]
        ordered = pinned + rest
        n = len(ordered)
        block = [f"=== DECISIONS ({n} total — ALL {n} MUST appear in output) ==="]
        for i, d in enumerate(ordered):
            block.append(_fmt_decision(d, i))
        sections.append("\n".join(block))

    if facts.actions:
        pinned = [a for a in facts.actions if a.pinned]
        rest = [a for a in facts.actions if not a.pinned]
        ordered = pinned + rest
        n = len(ordered)
        block = [f"=== ACTION ITEMS ({n} total — ALL {n} MUST appear in output) ==="]
        for i, a in enumerate(ordered):
            block.append(_fmt_action(a, i))
        sections.append("\n".join(block))

    if facts.discussions:
        block = ["=== OPEN DISCUSSIONS (unresolved — include in MeetingNotes Open Questions) ==="]
        for i, d in enumerate(facts.discussions):
            block.append(_fmt_discussion(d, i))
        sections.append("\n".join(block))

    if facts.risks:
        block = ["=== RISKS & BLOCKERS ==="]
        for i, r in enumerate(facts.risks):
            block.append(_fmt_risk(r, i))
        sections.append("\n".join(block))

    if facts.metrics:
        n = len(facts.metrics)
        block = [f"=== KEY METRICS & NUMBERS ({n} total — ALL {n} MUST appear in your output, none dropped) ==="]
        for i, m in enumerate(facts.metrics):
            block.append(_fmt_metric(m, i))
        sections.append("\n".join(block))

    if facts.observations:
        block = ["=== STRATEGIC OBSERVATIONS ==="]
        for i, o in enumerate(facts.observations):
            block.append(_fmt_observation(o, i))
        sections.append("\n".join(block))

    if facts.topic_segments:
        topics = ", ".join(s.topic for s in facts.topic_segments)
        sections.append(f"=== TOPIC FLOW ===\n{topics}")

    return "\n\n".join(sections)


# ── Core synthesis prompt ─────────────────────────────────────────────────────

_SYNTHESIS_HEADER = """\
You are writing final meeting notes from pre-extracted, verified structured facts.

IMPORTANT RULES:
1. Output valid JSON only. No markdown fences, no prose outside braces.

2. FACTS ARE THE SOURCE OF TRUTH. Do NOT re-extract from the transcript.
   The ONLY things you may look up in the transcript are:
   (a) names of people explicitly present (do NOT infer roles — see rule 6)
   (b) action-item owners explicitly named in speech
   Structured metrics in the facts block are AUTHORITATIVE — never overwrite a structured metric
   value with something you read in the transcript. Use the transcript only to fill in a metric
   that has no value in the structured facts at all.

3. COMPLETENESS — every item in the facts block must appear in the output:
   ALL decisions → output
   ALL action items → output
   ALL metrics → output exactly once, never merged or dropped
   USER PINNED items → always output, regardless of confidence.

4. NO INVENTION. Do not add decisions, actions, risks, metrics, open questions, tradeoffs,
   alternatives, or positions that are not present in the structured facts or explicitly stated
   in the transcript. When in doubt, leave it out.

5. DECISIONS — for every decision include:
   - What was decided (content)
   - Why: the driving argument or constraint (rationale)
   - Evidence: the specific numbers or facts that back the rationale — copy from the facts block.
   Never write "decision made" or "agreed" with no context.
   If the facts block has an Evidence line, it MUST appear in the notes output.

6. PARTICIPANTS — only list people whose names appear explicitly in the transcript or in the
   calendar metadata. Do NOT infer or invent job titles or roles. If a role is not explicitly
   stated, write "Role unknown". Never create a participant who was not present.

7. No bracket placeholders. Resolve [Owner] → real name from transcript or "Unassigned".
   Resolve [Date] → stated date or "no deadline stated".

8. MeetingNotes sections: summarize only what is in the facts. Do not introduce alternatives,
   strategies, tradeoffs, or positions that were not explicitly discussed in the meeting.

9. Write all output in English. Translate any non-English content naturally.

10. MeetingName must be specific — describe what was actually discussed.
    Never use vague titles like "Team Meeting" or "Live Meeting".

11. NUMBER FIDELITY — copy metric values exactly from the structured facts.
    If a metric has both a current value and a target, include both.
    Never swap, combine, or approximate numbers. Each metric = one output entry.

12. DECISION CONSOLIDATION — consolidate only decisions that are genuine sub-points of the
    same underlying choice. Do NOT consolidate decisions that are structurally independent
    (e.g. separate objectives in a planning meeting must remain separate).

13. ACTION ITEMS — use the structured facts as the primary source.
    Supplement only with commitments explicitly stated in the transcript
    ("[Name] will...", "I'll...", "[Name] by [date]").
    A specific owner is always better than "Unassigned".

14. OPEN QUESTIONS — include an open question only if (a) someone explicitly asked it and it
    went unanswered, or (b) a discussion ended without resolution. Do not create strategic
    questions or invent risk scenarios that were not voiced in the meeting.

15. SELF-CHECK before finishing: count the metrics in the facts block header ("N total").
    Your output must contain exactly N metric entries. If you count fewer, you dropped one —
    find it and add it back before returning the JSON.
"""


_DENSITY_DESCRIPTIONS = {
    DensityMode.DENSE: (
        "Use DENSE style (default): short bullets, high information density, minimal prose. "
        "Every bullet must contain a fact, number, decision, or owner. "
        "No filler. No transitional sentences. Max 2 sentences per section intro."
    ),
    DensityMode.BALANCED: (
        "Use BALANCED style: clear sections with a mix of bullets and brief prose. "
        "Context sections can be 2-3 sentences. Use bullets for lists and actions."
    ),
    DensityMode.NARRATIVE: (
        "Use NARRATIVE style: readable prose paragraphs. "
        "Suitable for someone who wasn't in the meeting. Still use markdown headers."
    ),
}


def _build_synthesis_prompt(
    facts: EnrichedStructuredFacts,
    template_schema: str,
    calendar_lines: List[str],
    transcript_tail: str,
    user_template: Optional[str] = None,
    classification: Optional[ClassificationResult] = None,
    persona_description: str = "",
    density: DensityMode = DensityMode.DENSE,
    # legacy compat
    meeting_type: Optional[str] = None,
) -> str:
    """Build the full synthesis prompt."""
    parts = [_SYNTHESIS_HEADER]

    if persona_description:
        parts.append(f"=== WRITING PERSONA (tone and phrasing only) ===\n{persona_description}")

    parts.append(f"=== DENSITY ===\n{_DENSITY_DESCRIPTIONS[density]}")

    if classification:
        sub = (
            f" / {classification.subtype_key}"
            if classification.subtype != MeetingSubtype.NONE
            else ""
        )
        parts.append(
            f"=== MEETING TYPE ===\n"
            f"This is a **{classification.type_key}{sub}** meeting. "
            f"Use the structure defined for this type below."
        )
    elif meeting_type:
        parts.append(
            f"=== MEETING TYPE ===\n"
            f"This is a **{meeting_type}** meeting. Use the structure defined for this type below."
        )

    facts_block = _build_facts_block(facts)
    if facts_block:
        parts.append("=== STRUCTURED FACTS (primary source — write notes from these) ===\n" + facts_block)

    if calendar_lines:
        parts.append("=== CALENDAR CONTEXT ===\n" + "\n".join(calendar_lines))

    if transcript_tail:
        parts.append(
            "=== TRANSCRIPT EXCERPT (use for: speaker names, action item owners, metric values — do not re-extract decisions) ===\n"
            "TIP: Scan the entire text for names used in direct address or attribution. "
            "Any '[Name] will...' or 'I will...' commitment is an action item — use the speaker name or Speaker N label.\n\n"
            + transcript_tail[:10000]
        )

    if user_template:
        parts.append(
            "=== USER-DEFINED TEMPLATE ===\n"
            "The user has specified this exact structure. Fill every section with relevant content from the facts above.\n\n"
            + user_template.strip()
            + "\n\nReturn your notes as JSON:\n"
            '{{\n  "MeetingName": "Specific title from meeting content",\n'
            '  "markdown": "Your notes structured exactly according to the user template above"\n}}'
        )
    else:
        parts.append("=== OUTPUT FORMAT ===\n" + template_schema.strip())

    parts.append("Generate the notes JSON now:")
    return "\n\n".join(parts)


# ── Public API ────────────────────────────────────────────────────────────────

async def synthesize_notes(
    facts: EnrichedStructuredFacts,
    template_id: str,
    transcript: str,
    calendar_lines: List[str],
    llm_generate_fn,
    user_template: Optional[str] = None,
    classification: Optional[ClassificationResult] = None,
    structure=None,          # Optional[NoteStructure] — avoid circular import with string hint
    persona: str = "",
    density: DensityMode = DensityMode.DENSE,
    # legacy compat
    meeting_type: Optional[str] = None,
) -> Optional[str]:
    """
    Synthesize final notes JSON from structured facts.

    Args:
        facts:            EnrichedStructuredFacts from Path A or B
        template_id:      "standard_meeting" | "daily_standup" | "auto" | etc.
        transcript:       raw transcript text (used only for speaker names in prompt)
        calendar_lines:   calendar context lines (from transcripts.py)
        llm_generate_fn:  async callable(prompt, json_mode=True) -> str
        user_template:    optional custom template text provided by the user
        classification:   ClassificationResult from classifier (new path)
        structure:        NoteStructure from structure_registry (new path)
        persona:          persona name for writing style (new path)
        density:          DensityMode controlling verbosity (new path)

    Returns:
        JSON string of notes, or None on failure.
    """
    persona_desc = ""
    if persona:
        from .persona_registry import get_persona_description
        persona_desc = get_persona_description(persona)

    template_schema = _get_template_schema(
        template_id,
        classification=classification,
        structure=structure,
        meeting_type=meeting_type,
    )

    prompt = _build_synthesis_prompt(
        facts=facts,
        template_schema=template_schema,
        calendar_lines=calendar_lines,
        transcript_tail=transcript,
        user_template=user_template,
        classification=classification,
        persona_description=persona_desc,
        density=density,
        meeting_type=meeting_type,
    )

    try:
        raw = await llm_generate_fn(prompt, json_mode=True)
    except TypeError:
        # llm_generate_fn may not accept json_mode kwarg
        raw = await llm_generate_fn(prompt)

    if not raw:
        return None

    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-z]*\n?", "", raw)
        raw = re.sub(r"\n?```$", "", raw)

    # Extract first complete JSON object
    start = raw.find("{")
    end = raw.rfind("}")
    if start == -1 or end == -1 or end <= start:
        logger.warning("[Synthesizer] No JSON object in LLM response (template=%s)", template_id)
        return None

    json_str = raw[start:end + 1]

    try:
        parsed = json.loads(json_str)
        if not isinstance(parsed, dict):
            return None

        # Stamp classification metadata (not shown in UI, stored for observability)
        if classification:
            from .persona_registry import get_persona
            resolved_persona = persona or get_persona(
                classification.meeting_type, classification.subtype
            )
            parsed["_meta"] = {
                **classification.to_meta(),
                "persona": resolved_persona,
                "density": density.value,
            }
            # Keep _detected_type for backward compat with transcripts.py fast-path
            parsed["_detected_type"] = classification.type_key
        elif meeting_type:
            parsed["_detected_type"] = meeting_type

        json_str = json.dumps(parsed)
    except json.JSONDecodeError as e:
        logger.warning("[Synthesizer] JSON parse error: %s", e)
        return None

    type_label = classification.type_key if classification else (meeting_type or "n/a")
    subtype_label = (
        f"/{classification.subtype_key}"
        if classification and classification.subtype != MeetingSubtype.NONE
        else ""
    )
    logger.info(
        "[Synthesizer] Done: template=%s type=%s%s persona=%s source=%s decisions=%d actions=%d",
        template_id, type_label, subtype_label, persona or "n/a",
        facts.source, len(facts.decisions), len(facts.actions),
    )
    return json_str


# ── Meeting-type-specific markdown structures ─────────────────────────────────

_CONTENT_RULES = """\
CONTENT RULES:
- Every metric from the facts block MUST appear — count before finishing, none dropped.
- Show both values when before→after exists: "12% → 30%", never "unknown → 30%".
- Every Next Step must name an owner. Use name from transcript, or "Speaker N" if unnamed.
- No duplicate sections. If decisions are embedded inside sections (e.g. an objective IS the decision), do not add a separate Decisions section.
- No invention — no risks, open questions, or positions not present in the facts or explicitly stated in the transcript.
- Bold (**) the owner on every Next Step line."""

_AUTO_STRUCTURES: Dict[str, str] = {

    # ── PLANNING ──────────────────────────────────────────────────────────────
    # Covers: OKR planning, quarterly goals, sprint planning, roadmap, backlog grooming.
    # The LLM determines the sub-type from context and uses the matching structure.
    "planning": """\
DETERMINE which planning sub-type this is, then use the matching structure:

━━━ IF OKR / QUARTERLY / ANNUAL PLANNING ━━━

### [Q3 / Year / Period] Context & Rationale
- What happened last period — with specific numbers (growth, usage, incidents)
- Root cause of underperformance or the strategic reason for the new direction
- Shift in philosophy or focus for this period (1 sentence)

### Objective 1: [Objective name]
- Why this objective matters (1 sentence with evidence)
- [Metric name]: [current value] → [target value]
- [Metric name]: [current value] → [target value]
  - Sub-context: constraint, risk, or dependency worth noting

### Objective 2: [Objective name]
(repeat — one H3 section per objective, metrics embedded inside)

### Tracking & Cadence
- How progress will be tracked and how often reviewed

### Next Steps
- **[Owner]** — [task] — by [date]

━━━ IF SPRINT PLANNING ━━━

### Sprint Goal
[One sentence — what the team commits to and why it matters this sprint]

### Capacity
- [X story points / Y engineers / Z days available]
- Previous sprint velocity: [X points]

### Committed Work
- [Story or task] — [points] — [owner]

### Risks & Dependencies
- [Risk or external dependency] — Owner: [name]

### Next Steps
- **[Owner]** — [task] — by [date]

━━━ IF ROADMAP / MILESTONE PLANNING ━━━

### Context & Priorities
- Why this planning session happened (what changed or what was missing)

### [Theme or Milestone 1]
- Scope: [what's in]
- Target: [date or quarter]
- Owner: [name]
- Key metrics or success criteria

### [Theme or Milestone 2]
(repeat)

### Decisions
- [Decision] — Why: [reason] — Evidence: [data]

### Next Steps
- **[Owner]** — [task] — by [date]""",

    # ── STATUS REVIEW ────────────────────────────────────────────────────────
    "status_review": """\
### Status: [On Track / At Risk / Blocked]
[One sentence on what was supposed to happen and what is actually happening]

### Progress
- [Milestone or deliverable]: [done / in progress / delayed — by how much]
- [Key metric]: [current] → [target]

### Blockers
- [Blocker] — Owner: [name] — Resolution: [plan or ETA]

### Changes
- [Scope / timeline / resource change] — Reason: [why]

### Decisions
(Only if decisions were explicitly made in this meeting. Omit if none.)
- [Decision] — Why: [reason] — Evidence: [data]

### Next Steps
- **[Owner]** — [task] — by [date]""",

    # ── STRATEGY / DECISION ──────────────────────────────────────────────────
    "strategy_decision": """\
### Context & Why Now
- [Specific problem + evidence that makes this urgent]
- [Constraint or trigger — market, technical, or organisational]

### Options Considered
- **[Option A]**: [key tradeoff — what it gets you and what it costs]
- **[Option B]**: [key tradeoff]

### Decision
**[What was decided]** — because [specific reason].
Evidence: [numbers or facts from the meeting that drove this]

### Implications & Risks
- [Risk or consequence] — Mitigation: [plan if any]

### Success Metrics
- [Metric]: [current] → [target] by [date]

### Next Steps
- **[Owner]** — [task] — by [date]""",

    # ── CUSTOMER ─────────────────────────────────────────────────────────────
    # Covers: customer discovery, user interview, sales demo, client call, account review.
    "customer": """\
DETERMINE the customer meeting sub-type, then use the matching structure:

━━━ IF CUSTOMER DISCOVERY / USER INTERVIEW ━━━

### Customer Profile
[Who was interviewed — company, role, context. One or two sentences.]

### Key Pain Points
- [Pain point] — Severity: [High / Med / Low]

### Current Workflow
[How they solve this today — tools, steps, workarounds]

### Insights
- [Non-obvious finding from the conversation]

### Product Signals
- [Feature gap or specific request] — [how often this came up]

### Follow-ups
- **[Owner]** — [task] — by [date]

━━━ IF SALES DEMO / CLIENT CALL ━━━

### Customer Context
[Company] · [Key contact and role] · [Pipeline stage / deal size if stated]
Use case: [what they are trying to achieve]

### Needs & Pain Points
- [Need or pain] — Business consequence: [what happens if unresolved]

### Objections & Responses
- [Objection] → [how it was addressed]

### Outcomes
- [What was agreed, demonstrated, or committed to in this call]

### Deal Signals
- Budget: [confirmed / unknown] | Timeline: [value] | Decision-maker identified: [Y/N]

### Next Steps
- **[Owner]** — [task] — by [date]""",

    # ── PEOPLE ───────────────────────────────────────────────────────────────
    # Covers: 1:1, performance review, career conversation, hiring debrief, retrospective.
    "people": """\
DETERMINE the people meeting sub-type, then use the matching structure:

━━━ IF 1:1 / CAREER / PERFORMANCE ━━━

### Topics Discussed
- [Topic] — [key point, outcome, or decision]

### Feedback
- [Specific feedback] — Direction: [what to keep or change]

### Goals & Growth
- [Goal or development area] — Plan: [concrete next step]

### Next Steps
- **[Owner]** — [task] — by [date]

━━━ IF HIRING DEBRIEF ━━━

### Candidate
[Name] · [Role] · [Interview round]

### Signals by Area
- **Technical**: [strength or gap — with specific evidence]
- **Problem Solving**: [signal]
- **Communication**: [signal]
- **Culture**: [signal]

### Concerns
- [Concern] — Evidence: [specific example]

### Decision
**[Strong Yes / Yes / No / Strong No]** — Rationale: [key reasons]

### Next Steps
- **[Owner]** — [action e.g. extend offer, schedule next round] — by [date]

━━━ IF RETROSPECTIVE ━━━

### What Went Well
- [Specific — concrete evidence, not generic praise]

### What to Improve
- [Specific problem] — Root cause: [why it happened]

### Experiments Next Cycle
- **[Owner]** — [specific change to try] — Success signal: [how we'll know it worked]""",

    # ── INCIDENT / POSTMORTEM ────────────────────────────────────────────────
    "incident_postmortem": """\
### Incident Summary
**Severity**: [P0/P1/P2] | **Duration**: [start → end] | **Impact**: [users or systems affected and scale]

### Timeline
- [HH:MM] — [what happened]
(include: first sign of issue, detection, escalation, mitigation, resolution)

### Root Cause
[Specific technical or process failure — not "human error". What condition made this possible?]

### Contributing Factors
- [Factor that worsened or enabled the incident]

### What Worked
- [What helped during the response]

### Prevention Actions
- **[Owner]** — [specific fix or safeguard] — by [date]

### Key Numbers
- Time to detect: [duration] | Time to mitigate: [duration] | Error rate at peak: [value]""",

    # ── GENERAL ──────────────────────────────────────────────────────────────
    "general": """\
### Context
[Why this meeting happened — what triggered it or what needed to be resolved. 1-2 sentences.]

### [Major Topic 1]
[What was discussed, what was decided, key numbers — no filler]

### [Major Topic 2]
(Repeat for each distinct topic. Omit if only one topic.)

### Decisions
(Only include decisions explicitly made. Omit section if none.)
- [Decision] — Why: [reason] — Evidence: [data if stated]

### Next Steps
- **[Owner]** — [task] — by [date]

(Omit any section for which there is no content. Never add placeholder text.)""",
}

_AUTO_JSON_WRAPPER = """\
Return ONLY this JSON:
{{
  "MeetingName": "Specific title describing what was actually discussed",
  "markdown": "Your complete meeting notes in clean markdown"
}}

Use this exact markdown structure for a **{meeting_type}** meeting:

{structure}

{content_rules}"""


# ── Template schemas ──────────────────────────────────────────────────────────

def _get_template_schema(
    template_id: str,
    classification: Optional[ClassificationResult] = None,
    structure=None,          # Optional[NoteStructure]
    meeting_type: Optional[str] = None,
) -> str:
    # Primary path: auto + NoteStructure object from registry
    if template_id == "auto" and structure is not None and classification is not None:
        sub = (
            f" / {classification.subtype_key}"
            if classification.subtype != MeetingSubtype.NONE
            else ""
        )
        return _AUTO_JSON_WRAPPER.format(
            meeting_type=f"{classification.type_key.replace('_', ' ')}{sub}",
            structure=structure.to_prompt_text(),
            content_rules=_CONTENT_RULES,
        )

    # Legacy fallback: auto + string meeting_type (old classifier path)
    if template_id == "auto" and meeting_type and meeting_type in _AUTO_STRUCTURES:
        return _AUTO_JSON_WRAPPER.format(
            meeting_type=meeting_type.replace("_", " "),
            structure=_AUTO_STRUCTURES[meeting_type],
            content_rules=_CONTENT_RULES,
        )

    schemas: Dict[str, str] = {
        "standard_meeting": """\
Return ONLY this JSON (fill all fields with real content — no placeholders):
{
  "MeetingName": "Specific descriptive title — what was actually discussed",
  "People": {
    "title": "Participants",
    "blocks": [
      {"content": "Full Name — Role (only if explicitly stated, else omit role)"}
    ]
  },
  "SessionSummary": {
    "title": "Executive Summary",
    "blocks": [
      {"content": "2-3 sentences: (1) what was discussed, (2) the primary outcome, (3) most important next step."}
    ]
  },
  "KeyItemsDecisions": {
    "title": "Key Decisions",
    "blocks": [
      {"content": "[What was decided] — Why: [reason] — Evidence: [specific numbers or facts]"}
    ]
  },
  "ImmediateActionItems": {
    "title": "Action Items",
    "blocks": [
      {"content": "[Owner] — [specific task] — due [date or 'no deadline stated']"}
    ]
  },
  "MeetingNotes": {
    "meeting_name": "Same as MeetingName",
    "sections": [
      {
        "title": "[Topic title — not 'Discussion']",
        "blocks": [{"content": "What was said, specific numbers, conclusion. Only transcript evidence."}]
      },
      {
        "title": "Key Metrics",
        "blocks": [{"content": "[Metric name]: [baseline] → [target] — [objective it supports]"}]
      },
      {
        "title": "Open Questions",
        "blocks": [{"content": "[Question explicitly raised but unresolved] — Owner: [name]"}]
      }
    ]
  }
}
RULES: No consensus field. No NextSteps/CriticalDeadlines (action items cover it). Key Metrics MUST list every metric — count before finishing. Show baseline → target when both exist.""",

        "daily_standup": """\
Return ONLY this JSON:
{
  "MeetingName": "Team Standup - [Team] - [Date]",
  "People": {"title": "Team", "blocks": [{"content": "Name - Role"}]},
  "SessionSummary": {"title": "Overview", "blocks": [{"content": "Progress summary, blockers, key risks"}]},
  "MeetingNotes": {"meeting_name": "...", "sections": [
    {"title": "[Person] Update", "blocks": [{"content": "Done: ... / Today: ... / Blocked: ..."}]}
  ]},
  "KeyItemsDecisions": {"title": "Decisions", "blocks": [{"content": "[Decision] — Why: [rationale]"}]},
  "ImmediateActionItems": {"title": "Actions", "blocks": [{"content": "[Owner] — [task] — due [date]"}]}
}""",

        "brainstorming": """\
Return ONLY this JSON:
{
  "MeetingName": "Brainstorming - [Problem Statement]",
  "People": {"title": "Participants", "blocks": [{"content": "Name - Expertise"}]},
  "SessionSummary": {"title": "Overview", "blocks": [{"content": "Problem, method, key outcomes"}]},
  "MeetingNotes": {"meeting_name": "...", "sections": [
    {"title": "Ideas Generated", "blocks": [{"content": "[Idea] — Champion: [name]"}]},
    {"title": "Shortlisted Ideas", "blocks": [{"content": "[Idea] — Why promising: [reason]"}]},
    {"title": "Parked Ideas", "blocks": [{"content": "[Idea] — Reason: [why deferred]"}]}
  ]},
  "KeyItemsDecisions": {"title": "Selected Direction", "blocks": [{"content": "[Decision] — Why: [rationale]"}]},
  "ImmediateActionItems": {"title": "Validation Actions", "blocks": [{"content": "[Owner] — [task] — due [date]"}]}
}""",

        "project_kickoff": """\
Return ONLY this JSON:
{
  "MeetingName": "Project Kickoff - [Project Name]",
  "People": {"title": "Team & Stakeholders", "blocks": [{"content": "Name - Role - Responsibility"}]},
  "SessionSummary": {"title": "Project Overview", "blocks": [{"content": "Goal, success criteria, deadline"}]},
  "MeetingNotes": {"meeting_name": "...", "sections": [
    {"title": "Scope", "blocks": [{"content": "In-scope: ... / Out-of-scope: ..."}]},
    {"title": "Key Milestones", "blocks": [{"content": "[Date] — [Milestone] — Owner: [name]"}]},
    {"title": "Risks & Dependencies", "blocks": [{"content": "[Risk] — Mitigation: [plan]"}]}
  ]},
  "KeyItemsDecisions": {"title": "Decisions", "blocks": [{"content": "[Decision] — Why: [rationale]"}]},
  "ImmediateActionItems": {"title": "Immediate Actions", "blocks": [{"content": "[Owner] — [task] — due [date]"}]}
}""",

        "smart_notes": """\
Return ONLY this JSON:
{
  "MeetingName": "Specific title from content",
  "MarkdownNotes": "Your fully formatted markdown notes — use headers, bullets, tables as appropriate"
}""",

        "interview": """\
Return ONLY this JSON:
{
  "MeetingName": "Interview - [Candidate Name] - [Role]",
  "People": {"title": "Panel", "blocks": [{"content": "Name - Role"}]},
  "SessionSummary": {"title": "Candidate Overview", "blocks": [{"content": "Background and overall signal"}]},
  "MeetingNotes": {"meeting_name": "...", "sections": [
    {"title": "Technical", "blocks": [{"content": "[Strength or gap] — Evidence: [specific example]"}]},
    {"title": "Behavioral", "blocks": [{"content": "[Strength or concern] — Evidence: [specific example]"}]},
    {"title": "Candidate Questions", "blocks": [{"content": "[Question asked] — Signal: [what it reveals]"}]}
  ]},
  "KeyItemsDecisions": {"title": "Hiring Recommendation", "blocks": [{"content": "[Strong Yes/Yes/No/Strong No] — Rationale: [key reasons]"}]},
  "ImmediateActionItems": {"title": "Next Steps", "blocks": [{"content": "[Owner] — [task] — due [date]"}]}
}""",

        # "auto" falls through to the classifier-based path above; this is the final fallback
        "auto": _AUTO_JSON_WRAPPER.format(
            meeting_type="general",
            structure=_AUTO_STRUCTURES["general"],
            content_rules=_CONTENT_RULES,
        ),
    }
    return schemas.get(template_id, schemas["standard_meeting"])
