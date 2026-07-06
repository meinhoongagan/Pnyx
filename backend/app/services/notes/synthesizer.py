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
    BuyingSignal,
    ClassificationResult,
    CustomerObjection,
    CustomerPain,
    DensityMode,
    EnrichedAction,
    EnrichedDecision,
    EnrichedDiscussion,
    EnrichedObservation,
    EnrichedRisk,
    EnrichedStructuredFacts,
    FeatureRequest,
    KeyMetric,
    MeetingSubtype,
    MeetingType,
    TopicFacts,
)

logger = logging.getLogger(__name__)

# ISO dates (YYYY-MM-DD) are never spoken aloud in meetings — strip them from output
_ISO_DATE_IN_TEXT = re.compile(r"\s*—\s*by\s+20\d{2}-\d{2}-\d{2}\b")
_ISO_DATE_BARE = re.compile(r"\b20\d{2}-\d{2}-\d{2}\b")


def _scrub_iso_dates(json_str: str) -> str:
    """
    Remove hallucinated ISO dates from the final JSON output.

    First strips "— by YYYY-MM-DD" phrases (most common hallucination pattern),
    then strips any remaining bare ISO dates. Operates on the raw JSON string
    so it catches dates inside any field regardless of nesting.
    """
    cleaned = _ISO_DATE_IN_TEXT.sub("", json_str)
    remaining = _ISO_DATE_BARE.findall(cleaned)
    if remaining:
        logger.warning("[Synthesizer] Stripped hallucinated ISO date(s): %s", remaining)
        cleaned = _ISO_DATE_BARE.sub("", cleaned)
    return cleaned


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


def _conf_tag(confidence: float) -> str:
    if confidence >= 0.8:
        return ""
    if confidence >= 0.6:
        return " [likely]"
    return " [uncertain]"


def _fmt_action(a: EnrichedAction, idx: int) -> str:
    conf = _conf_tag(a.confidence)
    parts = [f"Action {idx + 1}: {a.task}{conf}"]
    if not a.owner or a.owner_confidence < 0.6:
        parts.append("  Owner: not explicitly assigned")
    else:
        parts.append(f"  Owner: {a.owner}")
    if a.due_date and not re.search(r'\b20\d{2}-\d{2}-\d{2}\b', a.due_date):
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
    conf = _conf_tag(r.confidence)
    lines = [f"Risk {idx + 1}: {r.title} [severity={r.severity}{'  BLOCKING' if r.is_blocker else ''}]{conf}"]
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
    conf = _conf_tag(m.confidence)
    return f"Metric {idx + 1}: {m.label} = {m.value}{cmp} [{m.direction}]{ctx}{conf}"


def _fmt_observation(o: EnrichedObservation, idx: int) -> str:
    return f"Observation {idx + 1} [{o.insight_type}]: {o.title} — {o.content}"


def _fmt_pain(p: CustomerPain, idx: int) -> str:
    freq = f" ({p.frequency})" if p.frequency else ""
    evidence = f'\n  Quote: "{p.evidence}"' if p.evidence else ""
    return f"Pain {idx + 1} [{p.severity}]: {p.pain}{freq}{evidence}"


def _fmt_objection(o: CustomerObjection, idx: int) -> str:
    resp = f" → {o.response}" if o.response else " → [not addressed]"
    return f"Objection {idx + 1} [{o.impact}]: {o.objection}{resp}"


def _fmt_signal(s: BuyingSignal, idx: int) -> str:
    evidence = f'\n  Quote: "{s.evidence}"' if s.evidence else ""
    return f"Signal {idx + 1} [{s.strength}]: {s.signal}{evidence}"


def _fmt_feature(f: FeatureRequest, idx: int) -> str:
    freq = f" ({f.frequency})" if f.frequency else ""
    ctx = f" — {f.context}" if f.context else ""
    evidence = f'\n  Quote: "{f.evidence}"' if f.evidence else ""
    return f"Feature Request {idx + 1}: {f.feature}{freq}{ctx}{evidence}"


def _fmt_debate(d: EnrichedDiscussion, idx: int) -> str:
    lines = [f"Key Debate {idx + 1}: {d.title}"]
    if d.content:
        lines.append(f"  Question: {d.content}")
    if d.position_a:
        lines.append(f"  Position A: {d.position_a}")
    if d.position_b:
        lines.append(f"  Position B: {d.position_b}")
    if d.blocking_on:
        lines.append(f"  Unresolved — waiting on: {d.blocking_on}")
    elif d.stakes:
        lines.append(f"  Unresolved — stakes if unresolved: {d.stakes}")
    else:
        lines.append("  Unresolved — no resolution reached in meeting")
    return "\n".join(lines)


def _build_topic_facts_block(facts: EnrichedStructuredFacts) -> str:
    """Build facts grouped by topic segment — preserves discussion flow for LLM."""
    sections: List[str] = []

    if facts.narrative:
        n = facts.narrative
        lines = ["=== MEETING NARRATIVE (use for Executive Summary section) ==="]
        if n.why_meeting_happened:
            lines.append(f"Why this meeting happened: {n.why_meeting_happened}")
        if n.core_question:
            lines.append(f"Core question: {n.core_question}")
        if n.what_changed:
            lines.append(f"What changed: {n.what_changed}")
        if n.outcome:
            lines.append(f"Outcome: {n.outcome}")
        if n.what_happens_next:
            lines.append(f"What happens next: {n.what_happens_next}")
        sections.append("\n".join(lines))

    if facts.meeting_summary:
        sections.append("=== RUNNING MEETING SUMMARY (AI participant, highest fidelity) ===\n" + facts.meeting_summary)

    # Cross-topic dedup: same fact may be extracted from multiple overlapping segments.
    # Each fact appears only in the first topic that claims it.
    seen_decisions: set = set()
    seen_actions: set = set()
    seen_discussions: set = set()
    seen_risks: set = set()
    seen_metrics: set = set()

    for tf in facts.topic_facts:
        decisions = [d for d in tf.decisions if d.title.lower().strip() not in seen_decisions]
        actions = [a for a in tf.actions if a.task.lower().strip()[:60] not in seen_actions]
        discussions = [d for d in tf.discussions if d.title.lower().strip() not in seen_discussions]
        risks = [r for r in tf.risks if r.title.lower().strip() not in seen_risks]
        metrics = [m for m in tf.metrics if f"{m.label}:{m.value}".lower() not in seen_metrics]

        if not any([decisions, actions, discussions, risks, metrics]):
            continue

        seen_decisions.update(d.title.lower().strip() for d in decisions)
        seen_actions.update(a.task.lower().strip()[:60] for a in actions)
        seen_discussions.update(d.title.lower().strip() for d in discussions)
        seen_risks.update(r.title.lower().strip() for r in risks)
        seen_metrics.update(f"{m.label}:{m.value}".lower() for m in metrics)

        block = [f"─── TOPIC: {tf.topic} ───"]
        for i, d in enumerate(decisions):
            block.append(_fmt_decision(d, i))
        for i, a in enumerate(actions):
            block.append(_fmt_action(a, i))
        # Split discussions into debates (both positions present) and regular open items
        debates = [d for d in discussions if d.position_a and d.position_b]
        regular = [d for d in discussions if not (d.position_a and d.position_b)]
        for i, d in enumerate(debates):
            block.append(_fmt_debate(d, i))
        for i, d in enumerate(regular):
            block.append(_fmt_discussion(d, i))
        for i, r in enumerate(risks):
            block.append(_fmt_risk(r, i))
        for i, m in enumerate(metrics):
            block.append(_fmt_metric(m, i))
        sections.append("\n".join(block))

    # Still provide global metric count so rule 18 self-check works
    if facts.metrics:
        n = len(facts.metrics)
        sections.append(f"=== GLOBAL METRIC COUNT: {n} total across all topics — ALL {n} must appear in output ===")

    return "\n\n".join(sections)


def _build_facts_block(
    facts: EnrichedStructuredFacts,
    classification: "Optional[ClassificationResult]" = None,
) -> str:
    is_exploration = (
        classification is not None
        and classification.meeting_type == MeetingType.EXPLORATION
    )
    sections: List[str] = []

    if facts.narrative:
        n = facts.narrative
        lines = ["=== MEETING NARRATIVE (use for Executive Summary section) ==="]
        if n.why_meeting_happened:
            lines.append(f"Why this meeting happened: {n.why_meeting_happened}")
        if n.core_question:
            lines.append(f"Core question: {n.core_question}")
        if n.what_changed:
            lines.append(f"What changed: {n.what_changed}")
        if n.outcome:
            lines.append(f"Outcome: {n.outcome}")
        if n.what_happens_next:
            lines.append(f"What happens next: {n.what_happens_next}")
        sections.append("\n".join(lines))

    if facts.meeting_summary:
        sections.append("=== RUNNING MEETING SUMMARY (AI participant, highest fidelity) ===\n" + facts.meeting_summary)

    eligible_decisions = facts.decisions or []
    if is_exploration:
        # Exploration sessions: only surface decisions with explicit high confidence.
        # Anything below 0.8 is an observation or hypothesis, not a real decision.
        eligible_decisions = [d for d in eligible_decisions if d.pinned or d.confidence >= 0.8]
    if eligible_decisions:
        pinned = [d for d in eligible_decisions if d.pinned]
        rest = [d for d in eligible_decisions if not d.pinned]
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
        debates = [d for d in facts.discussions if d.position_a and d.position_b]
        # Exploration: don't frame observations as debates — no Arguments For/Against.
        if is_exploration:
            debates = []
        regular = [d for d in facts.discussions if not (d.position_a and d.position_b)]
        if debates:
            block = [
                "=== KEY DEBATES (render each as: Question / Position A / Position B / What remains unresolved) ==="
            ]
            for i, d in enumerate(debates):
                block.append(_fmt_debate(d, i))
            sections.append("\n".join(block))
        if regular:
            block = ["=== OPEN DISCUSSIONS (unresolved — include in MeetingNotes Open Questions) ==="]
            for i, d in enumerate(regular):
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

    if facts.customer_pains:
        block = ["=== CUSTOMER PAIN POINTS ==="]
        for i, p in enumerate(facts.customer_pains):
            block.append(_fmt_pain(p, i))
        sections.append("\n".join(block))

    if facts.customer_objections:
        block = ["=== OBJECTIONS & RESPONSES ==="]
        for i, o in enumerate(facts.customer_objections):
            block.append(_fmt_objection(o, i))
        sections.append("\n".join(block))

    if facts.buying_signals:
        block = ["=== BUYING SIGNALS ==="]
        for i, s in enumerate(facts.buying_signals):
            block.append(_fmt_signal(s, i))
        sections.append("\n".join(block))

    if facts.feature_requests:
        block = ["=== FEATURE REQUESTS ==="]
        for i, f in enumerate(facts.feature_requests):
            block.append(_fmt_feature(f, i))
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
   This prohibition explicitly includes: recommended next steps, suggested follow-ups, implied
   actions, and any item you believe would be useful but that did not appear in the facts block.

5. DECISIONS — for every decision include:
   - What was decided (content)
   - Why: the driving argument or constraint (rationale)
   - Evidence: the specific numbers or facts that back the rationale — copy from the facts block.
   Never write "decision made" or "agreed" with no context.
   If the facts block has an Evidence line, it MUST appear in the notes output.

6. PARTICIPANTS — only list people whose names appear explicitly in the transcript or in the
   calendar metadata. Do NOT infer or invent job titles or roles. If a role is not explicitly
   stated, write "Role unknown". Never create a participant who was not present.

7. DATES — copy only dates that were explicitly spoken in the meeting as a calendar date or
   named deadline (e.g. "by Friday", "March 15", "end of Q2"). Omit the date entirely if
   none was stated — do not write "no deadline stated", "TBD", or any placeholder.
   NEVER invent or approximate a date. Relative phrases like "by tomorrow" or "next week"
   are only valid if actually spoken; do not generate them from context.
   ABSOLUTE PROHIBITION: never write a date in YYYY-MM-DD format (e.g. 2023-11-01).
   ISO calendar dates are NEVER spoken aloud in meetings and are always hallucinated.
   If you are about to write a date like 2024-03-15 or 2025-06-30, delete it.

8. OWNER RESOLUTION — prefer real names over speaker labels.
   If an owner appears as "Speaker 1" or "Speaker (Engineering)", scan the transcript for
   how that speaker is addressed by others ("Hey Rahul", "Thanks Priya") and substitute
   the real name. Only use "Speaker N" if no real name can be found. Never use "Unassigned"
   when a name is identifiable from the transcript.

9. METRIC LABEL FIDELITY — copy the metric label EXACTLY as written in the structured facts.
   Do not rephrase, summarize, or generalize metric names. "DAU retention (D7)" must appear
   as "DAU retention (D7)", not "retention" or "D7 retention".

10. NO DUPLICATION — each fact appears exactly once. If a decision is embedded inside an
    Objective or Topic section, do not repeat it in a separate Decisions section. If an
    action item is embedded in a section, do not repeat it in Next Steps.

11. MeetingNotes sections: summarize only what is in the facts. Do not introduce alternatives,
    strategies, tradeoffs, or positions that were not explicitly discussed in the meeting.

12. Write all output in English. Translate any non-English content naturally.

13. MeetingName must be specific — describe what was actually discussed.
    Never use vague titles like "Team Meeting" or "Live Meeting".

14. NUMBER FIDELITY — copy metric values exactly from the structured facts.
    If a metric has both a current value and a target, include both.
    Never swap, combine, or approximate numbers. Each metric = one output entry.

15. DECISION CONSOLIDATION — consolidate only decisions that are genuine sub-points of the
    same underlying choice. Do NOT consolidate decisions that are structurally independent
    (e.g. separate objectives in a planning meeting must remain separate).

16. ACTION ITEMS — render ONLY the action items listed in the structured facts block.
    Count them: the facts block header says "N total — ALL N MUST appear." Your output must
    contain exactly those N items — no more, no fewer.
    Do NOT add an action item that is not in the facts block, even if the transcript implies it
    would be useful, or if you think it logically follows from a decision.
    The only exception: a commitment with "[Name] will..." or "I'll..." phrasing in the
    transcript that is genuinely missing from the facts — in that case add it, but only that.
    Invented recommended steps are forbidden.

17. OPEN QUESTIONS — include an open question only if (a) someone explicitly asked it and it
    went unanswered, or (b) a discussion ended without resolution. Do not create strategic
    questions or invent risk scenarios that were not voiced in the meeting.

18. SELF-CHECK before finishing: count the metrics in the facts block header ("N total").
    Your output must contain exactly N metric entries. If you count fewer, you dropped one —
    find it and add it back before returning the JSON.

19. CONFIDENCE ANNOTATIONS — preserve `[likely]` and `[uncertain]` tags exactly as written.
    When an action item's Owner line reads "not explicitly assigned", write exactly:
    "Owner not explicitly assigned" — never invent a name, role, or title as owner.

20. EXECUTIVE SUMMARY — synthesize from all available evidence in this priority order:
    (1) MEETING NARRATIVE block (if present) — provides the why, what changed, what's next
    (2) Decisions — what was decided and why (the most important 1–2)
    (3) Key Metrics — if a number drove the meeting outcome, name it
    (4) Major Risks — only if rated high severity or is_blocker
    Write 3–5 plain prose sentences. Do not write bullet points. Do not invent content not
    in the facts block. If none of these sources exist, omit the Executive Summary entirely.

21. WRITING STYLE — write like a sharp engineer taking notes, not a consultant producing a report.
    Forbidden phrases (delete and rephrase if you wrote one):
    "synergies", "leverage", "key takeaway", "move the needle", "alignment", "bandwidth",
    "action items going forward", "circling back", "deep dive", "touch base", "drill down",
    "at the end of the day", "going forward", "in terms of", "it's worth noting that".
    Prefer: short sentences, concrete numbers, active verbs, specific names.

22. EXPLORATION MEETINGS — strict grounding rules apply when meeting type is "exploration".

    PROHIBITED SECTIONS (omit entirely — do not generate even if you think they apply):
    Decision, Central Question, Arguments For, Arguments Against, Why This Won.

    OBSERVATIONS — evidence-only format:
      **Observation**: paraphrase of what a participant directly said or saw (transcript only)
      **Evidence**: exact quote or specific example from transcript
      NO Implication field. Observations describe what happened, not what it means.

    FORBIDDEN content in Observations (these are hallucinations — delete if you wrote one):
      - causes or root causes not explicitly stated
      - consequences, business impact, user impact, collaboration barriers
      - accessibility concerns, preparation issues, setup recommendations
      - "This highlights...", "This suggests...", "This indicates a need for..."
      - any "should" statement, any solution proposal, any recommendation
      - anything that requires inferring beyond what was literally said

    POSSIBLE IMPLICATIONS — separate optional section (do NOT reproduce these instructions):
      Format each item as: "If [observation], then [consequence] — High/Med"
      Only include when confidence ≥ 0.85. Write as inference, not fact.
      Omit section entirely if weak or speculative.

    POTENTIAL IDEAS — only when a clearly identified participant explicitly suggested one:
      Format: "- [Idea] — suggested by: [name or 'a participant']"
      Trigger phrases: "what if", "maybe we should", "we could try", "one idea is".
      Do NOT include when speaker identity is unclear or garbled (e.g. speaker labels like "BY", "B").
      Do NOT generate ideas from observations. Omit entirely otherwise.

    SELF-CHECK for exploration notes: before returning output, for each bullet ask:
      "Did a participant explicitly say this, or did I infer it?"
      If inferred → move to Possible Implications or delete.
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


def _compute_structural_importance(facts: EnrichedStructuredFacts) -> dict:
    """
    Compute importance scores from structural relationships, not LLM-assigned values.

    Signal hierarchy:
    1. Pinned by user → 1.0 (always)
    2. Action has a confirmed owner (owner_confidence >= 0.6) → +0.15
    3. Action referenced in another action's depends_on → blocker, +0.2
    4. Discussion referenced by an action's `why` field → high (driven a commitment)
    5. Discussion has stated stakes OR both positions → higher base
    6. Risk is blocker or high-severity → high
    7. Metric label appears verbatim in any decision's evidence or rationale → high
    8. Metric label appears in a discussion's stakes or content → medium-high
    """
    scores: dict[int, float] = {}

    # Pre-build: action tasks that are dependencies (blocked-on by other actions)
    blocking_tasks: set[str] = {
        a.depends_on for a in facts.actions if a.depends_on
    }
    # Pre-build: `why` text from all actions (to check if a discussion drove a commitment)
    action_why_texts = " ".join(a.why.lower() for a in facts.actions if a.why)

    for a in facts.actions:
        if getattr(a, "pinned", False):
            scores[id(a)] = 1.0
            continue
        score = 0.6
        if a.owner_confidence >= 0.6:
            score += 0.15
        if a.task in blocking_tasks:
            score += 0.2
        scores[id(a)] = min(score, 1.0)

    for d in facts.discussions:
        if d.blocking_on and d.stakes:
            base = 0.85
        elif d.blocking_on or d.stakes:
            base = 0.75
        elif d.position_a and d.position_b:
            # Two-sided debate — significant by definition
            base = 0.72
        elif d.title.lower() in action_why_texts:
            # Discussion that triggered a committed action → high
            base = 0.80
        else:
            base = 0.40
        scores[id(d)] = base

    for r in facts.risks:
        if r.is_blocker:
            scores[id(r)] = 0.95
        elif r.severity == "high":
            scores[id(r)] = 0.85
        elif r.severity == "medium":
            scores[id(r)] = 0.60
        else:
            scores[id(r)] = 0.35

    # Build decision evidence corpus for metric citation check
    decision_evidence_corpus = " ".join(
        (d.evidence + " " + d.rationale).lower() for d in facts.decisions
    )
    discussion_text_corpus = " ".join(
        (d.stakes + " " + d.content).lower() for d in facts.discussions
    )

    for m in facts.metrics:
        label_lower = m.label.lower()
        if label_lower in decision_evidence_corpus:
            scores[id(m)] = 0.92
        elif label_lower in discussion_text_corpus:
            scores[id(m)] = 0.72
        else:
            scores[id(m)] = 0.55

    return scores


def _filter_by_density(
    facts: EnrichedStructuredFacts,
    density: DensityMode,
    classification: Optional[ClassificationResult] = None,
) -> EnrichedStructuredFacts:
    """
    Filter facts by density mode using structural importance (not LLM-assigned scores).

    DENSE:     all decisions + all actions + high-importance supporting facts only
    BALANCED:  decisions + actions + medium+ importance facts
    NARRATIVE: everything — no filtering
    """
    if density == DensityMode.NARRATIVE:
        return facts

    scores = _compute_structural_importance(facts)
    threshold = 0.75 if density == DensityMode.DENSE else 0.5

    def _keep_discussion(d: EnrichedDiscussion) -> bool:
        return scores.get(id(d), 0.5) >= threshold

    def _keep_risk(r: EnrichedRisk) -> bool:
        return r.is_blocker or scores.get(id(r), 0.5) >= threshold

    def _keep_metric(m: KeyMetric) -> bool:
        return scores.get(id(m), 0.65) >= threshold

    from dataclasses import replace
    filtered = replace(
        facts,
        # Decisions and actions always pass through in all density modes
        discussions=[d for d in facts.discussions if _keep_discussion(d)],
        risks=[r for r in facts.risks if _keep_risk(r)],
        metrics=[m for m in facts.metrics if _keep_metric(m)],
        topic_facts=[
            TopicFacts(
                topic=tf.topic,
                decisions=tf.decisions,
                actions=tf.actions,
                discussions=[d for d in tf.discussions if _keep_discussion(d)],
                risks=[r for r in tf.risks if _keep_risk(r)],
                metrics=[m for m in tf.metrics if _keep_metric(m)],
            )
            for tf in facts.topic_facts
        ],
    )
    return filtered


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
        if classification.meeting_type == MeetingType.EXPLORATION:
            parts.append(
                "=== MEETING TYPE: EXPLORATION (strict grounding required) ===\n"
                "This is an **exploration / working session** — participants tested, investigated, "
                "or observed. Apply Rule 22 strictly.\n"
                "GROUNDING REQUIREMENT: every statement in Observations must be directly traceable "
                "to something a participant said. If you cannot quote or closely paraphrase a "
                "transcript line, do not write the statement.\n"
                "ZERO TOLERANCE: collaboration barriers, accessibility concerns, preparation issues, "
                "business impact statements, and solution recommendations are hallucinations in this "
                "context unless explicitly stated by a participant."
            )
        elif (
            classification.meeting_type == MeetingType.CUSTOMER
            and classification.subtype == MeetingSubtype.DISCOVERY
        ):
            parts.append(
                "=== MEETING TYPE: CUSTOMER DISCOVERY (evidence-first, conditional sections) ===\n"
                "This is a **customer discovery / user interview**. Apply these rules strictly:\n\n"
                "CONDITIONAL SECTIONS — omit entirely unless the transcript contains explicit evidence:\n"
                "  • Current Workflow: only if the customer described existing tools, process, or workarounds\n"
                "  • Desired Outcomes: only if the customer explicitly stated what outcome they want\n"
                "  • Trust Concerns: only if trust, reliability, hallucinations, accuracy, auditability, "
                "citations, verification, or correctness was discussed\n"
                "  • Product Signals: only if there is an explicit feature request, strong workflow request, "
                "repeated pain tied to a specific solution, or a clear desired outcome tied to the product. "
                "Generic complaints do NOT qualify.\n"
                "  • Buying Signals: only if there is explicit willingness to pay, a budget or pricing "
                "discussion, procurement or vendor evaluation, stated evaluation criteria, urgency to adopt, "
                "or a comparison with current tools as part of a purchase decision. "
                "If absent, omit the section completely — do not write an empty or placeholder entry.\n"
                "  • Competitive Signals: only if a specific competitor was named or clearly described.\n\n"
                "PAIN POINTS FORMAT — prefer frequency and impact over severity:\n"
                "  Frequency: [how often — e.g. '2-3x per week', 'every release cycle']\n"
                "  Impact: [cost in time, rework, trust, revenue, or repeated decisions]\n"
                "  Use Severity: [High/Med/Low] only when frequency and impact cannot be inferred.\n\n"
                "PRIORITY ORDER when ordering sections and deciding what to highlight:\n"
                "  1. Core problem  2. Current workflow  3. Frequency of pain  4. Business impact\n"
                "  5. Trust concerns  6. Desired outcomes  7. Feature requests  8. Buying signals  9. Competitor comparisons\n\n"
                "SUCCESS CHECK before finishing — a reader must be able to answer:\n"
                "  1. What is the customer's actual problem?\n"
                "  2. How often does it happen?\n"
                "  3. What does it cost them?\n"
                "  4. How do they solve it today?\n"
                "  5. What outcome do they want?\n"
                "  6. Would they pay for a solution, and why or why not?"
            )
        else:
            secondary_hint = ""
            if classification.secondary_types:
                secondary_labels = ", ".join(t.value for t in classification.secondary_types)
                secondary_hint = (
                    f"\nSecondary context: this meeting also involved **{secondary_labels}**. "
                    "Supplemental sections for these types appear in the structure below — "
                    "populate them if relevant content exists; omit if not."
                )
            parts.append(
                f"=== MEETING TYPE ===\n"
                f"This is a **{classification.type_key}{sub}** meeting.{secondary_hint} "
                f"Use the structure defined for this type below."
            )
    elif meeting_type:
        parts.append(
            f"=== MEETING TYPE ===\n"
            f"This is a **{meeting_type}** meeting. Use the structure defined for this type below."
        )

    # Use topic-grouped block when available (preserves discussion flow)
    facts_block = (
        _build_topic_facts_block(facts) if facts.topic_facts
        else _build_facts_block(facts, classification=classification)
    )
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


# ── LLM call helpers ─────────────────────────────────────────────────────────

async def _call_llm(llm_fn, prompt: str) -> Optional[str]:
    try:
        return await llm_fn(prompt, json_mode=True)
    except TypeError:
        return await llm_fn(prompt)


def _extract_json(raw: str) -> Optional[dict]:
    """Strip markdown fences and extract the first valid JSON object."""
    raw = raw.strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    start = raw.find("{")
    end = raw.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return None
    try:
        result = json.loads(raw[start:end + 1])
        return result if isinstance(result, dict) else None
    except json.JSONDecodeError:
        return None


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
    # Filter facts by density before building the prompt — keeps token count lean
    facts = _filter_by_density(facts, density, classification=classification)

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

    raw = await _call_llm(llm_generate_fn, prompt)
    if not raw:
        return None

    parsed = _extract_json(raw)

    # Retry once with a stricter prompt if parsing failed
    if parsed is None:
        logger.warning("[Synthesizer] JSON parse failed on first attempt — retrying with strict prompt")
        strict_prompt = prompt + "\n\nIMPORTANT: Your previous response was not valid JSON. Return ONLY the JSON object — no prose, no markdown fences, no explanation."
        raw2 = await _call_llm(llm_generate_fn, strict_prompt)
        if raw2:
            parsed = _extract_json(raw2)

    if parsed is None or not isinstance(parsed, dict):
        logger.warning("[Synthesizer] JSON extraction failed after retry (template=%s)", template_id)
        return None

    json_str = json.dumps(parsed)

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

        json_str = _scrub_iso_dates(json.dumps(parsed, ensure_ascii=False))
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
- Metric labels: copy EXACTLY from structured facts. Do not rephrase.
- Show both values when before→after exists: "12% → 30%", never "unknown → 30%".
- Next Steps: ONLY include items from the structured facts action items block or explicit "[Name] will..." transcript commitments. Count the action items in the facts block — output exactly that count. If zero action items exist, OMIT the section entirely. Never add a recommended or implied action.
- Dates: include ONLY dates explicitly spoken. If none stated, omit the date — do not write "TBD", "no deadline", or any placeholder. Invented dates are forbidden.
- Owners: resolve "Speaker N" to a real name by scanning the transcript. Bold (**) every owner.
- No duplication: each fact appears once. A decision inside an Objective section must NOT reappear in a Decisions section.
- No invention: no risks, questions, positions, or next steps not in the facts or explicitly in the transcript.
- Key Debates: if the facts block contains a KEY DEBATES section, render each debate with: the central question, Position A, Position B, and what remains unresolved. Do not resolve debates — they were unresolved in the meeting.
- Style: write like a sharp engineer taking notes. No consultant jargon (synergies, leverage, alignment, bandwidth, going forward, touch base)."""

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)""",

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)""",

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)""",

    # ── CUSTOMER ─────────────────────────────────────────────────────────────
    # Covers: customer discovery, user interview, sales demo, client call, account review.
    "customer": """\
DETERMINE the customer meeting sub-type, then use the matching structure:

━━━ IF CUSTOMER DISCOVERY / USER INTERVIEW ━━━

Sections are CONDITIONAL — include a section ONLY when the transcript contains
supporting evidence for that signal type. Omit sections with no evidence entirely.

### Customer Profile
[Who was interviewed — company, role, context. One or two sentences.]

### Core Problem
[The customer's primary problem — their words, not your interpretation. 1-2 sentences.]

### Pain Points
- [Pain point]
  Frequency: [how often — e.g. '2-3x per week', 'every release cycle']
  Impact: [cost in time, rework, trust, revenue, or repeated decisions]
  (Use Severity: High/Med/Low only when frequency and impact cannot be inferred.)

### Current Workflow  *(omit if customer did not describe existing tools or process)*
- Existing tools: [list]
- Current process: [how they work today]
- Manual workarounds: [what they do by hand]
- Source of truth: [where information lives today]

### Desired Outcomes  *(omit if no desired outcome was explicitly stated)*
- [Outcome — their words where possible]

### Trust Concerns  *(omit if trust, accuracy, hallucinations, or auditability were NOT discussed)*
- [Concern] — [quote or close paraphrase]

### Product Signals  *(omit if NO explicit feature request, strong workflow request, repeated pain tied to a solution, or clear desired outcome)*
- [Feature or workflow request] — [evidence: quote or paraphrase]

### Buying Signals  *(omit if NO willingness to pay, budget, procurement, evaluation criteria, urgency, or purchase-comparison appeared)*
- [Signal] — [evidence: quote or paraphrase]

### Competitive Signals  *(omit if no specific competitor was named)*
- **[Competitor]**: does well — [what] | does poorly — [what]

### Follow-ups  *(omit if no concrete follow-up was stated)*
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)""",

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)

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
- **[Owner]** — [task] (add `— by <date>` only if explicitly stated)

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
