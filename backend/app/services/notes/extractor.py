"""
Path B Stage 2: 6 parallel enriched extraction passes.

Each pass has a single focus and a tight prompt. All 6 run via asyncio.gather
across all topic segments → parallel fan-out. Cheap/fast model (Flash/Haiku).

Pass A — Decisions (+ rationale, room_consensus, resolved_by)
Pass B — Action items (+ why, depends_on)
Pass C — Open discussions (+ positions, blocking_on, stakes)
Pass D — Risks (+ severity, raised_by, mitigation, is_blocker)
Pass E — Key metrics (+ value, direction, compared_to)
Pass F — Strategic observations
"""
import asyncio
import json
import logging
import re
from typing import List

from .models import (
    EnrichedAction,
    EnrichedDecision,
    EnrichedDiscussion,
    EnrichedObservation,
    EnrichedRisk,
    EnrichedStructuredFacts,
    KeyMetric,
    TopicSegment,
)

logger = logging.getLogger(__name__)

# ── Prompts ───────────────────────────────────────────────────────────────────

_PASS_A = """\
Extract all DECISIONS from this meeting transcript segment.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

For each decision return JSON with these fields:
- title: short label (< 10 words)
- content: what was decided (1-2 sentences)
- rationale: WHY this was decided — the driving argument or constraint (1 sentence)
- evidence: concrete numbers, percentages, or named facts from the transcript that back the rationale.
            Use "" only if no specific data was cited at all.
- resolved_by: the specific fact, number, or person that ended the debate (or "" if clear consensus)
- room_consensus: one of "agreed" | "majority" | "reluctant" | "unclear"
- confidence: 0.0–1.0

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","rationale":"...","evidence":"...","resolved_by":"...","room_consensus":"...","confidence":0.85}},...]
"""

_PASS_B = """\
Extract all ACTION ITEMS from this meeting transcript segment.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

Scan for EVERY explicit commitment. Look for patterns like:
- "[Name] will [do something]"
- "I'll [do something]" (speaker is the owner — look at the surrounding "Speaker N:" label)
- "[Name] can you [take something]"
- "action for [Name]"
- "[Name] by [date]"
- "मैं [task] करूंगा/करूंगी" (Hindi: "I will do [task]")

OWNER RULES:
1. Use the real name if it appears in the transcript. Check surrounding context — names often appear 1-3 lines before/after the commitment.
2. If no real name is found but the speaker is labeled "Speaker 1", "Speaker 2", etc., use that label (e.g., owner: "Speaker 1").
3. Write "Unassigned" ONLY if even the speaker label is absent and no name can be inferred.
4. Never write "unknown", "", or null for owner.

For each action item return JSON with these fields:
- task: what needs to be done (1 sentence, translate to English)
- owner: name from transcript OR "Speaker N" label — never blank
- due_date: deadline if mentioned (natural phrase like "by tomorrow", "by June 22"; null if not mentioned)
- why: which decision or discussion triggered this task (1 sentence)
- depends_on: what must be done first before this can start (null if none)

Return ONLY a JSON array (may be empty). No markdown.
[{{"task":"...","owner":"...","due_date":null,"why":"...","depends_on":null}},...]
"""

_PASS_C = """\
Extract all OPEN DISCUSSIONS or UNRESOLVED DEBATES from this meeting transcript segment.
Only include items that were explicitly discussed but NOT resolved in the meeting.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

For each open discussion return JSON with these fields:
- title: short label (< 8 words)
- content: what is being debated or considered (1-2 sentences, transcript evidence only)
- position_a: one side explicitly stated by a participant (or "" if not a clear two-sided debate)
- position_b: the opposing position explicitly stated (or "")
- blocking_on: what someone explicitly said they are waiting on ("" if not stated in transcript)
- stakes: consequences explicitly mentioned in the transcript ("" if nobody stated a consequence)

IMPORTANT: Only include fields where the evidence appears in the transcript.
Never invent blockers, consequences, or positions that participants did not explicitly state.

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","position_a":"...","position_b":"...","blocking_on":"...","stakes":"..."}},...]
"""

_PASS_D = """\
Extract all RISKS and BLOCKERS from this meeting transcript segment.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

For each risk return JSON with these fields:
- title: short label (< 8 words)
- content: what the risk or blocker is (1-2 sentences)
- severity: "high" | "medium" | "low"
- raised_by: who flagged it (name or role; "" if unclear)
- mitigation: what was suggested to address it ("" if nothing suggested)
- is_blocker: true if it is blocking progress RIGHT NOW, false if it is a future risk

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","severity":"medium","raised_by":"...","mitigation":"...","is_blocker":false}},...]
"""

_PASS_E = """\
Extract all KEY METRICS, NUMBERS, and TARGETS mentioned in this meeting transcript segment.
Only capture numbers that matter to a decision or outcome — not casual numbers.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

CRITICAL RULES:
1. Each metric is a SEPARATE entry. Never combine two different metrics into one.
2. For EVERY metric, actively look for its baseline/current value — it is often stated a sentence or
   two before or after the target. If someone says "currently at X" or "was X" or "only X last quarter"
   near a target, that X is the compared_to value.
3. Never write compared_to: null if a baseline appears anywhere in the nearby text.
4. direction should be "target" when a future goal is stated, "current" when only today's value is stated.

For each metric return JSON with these fields:
- label: exact term from the transcript
- value: the TARGET value (if both stated) or the only value if just one
- context: 1 short phrase — which objective or decision this belongs to
- direction: "target" | "current" | "improved" | "worsened"
- compared_to: the BASELINE/CURRENT value before the target (null ONLY if truly not mentioned anywhere nearby)

Return ONLY a JSON array (may be empty). No markdown. Each distinct metric = one entry.
[{{"label":"...","value":"...","context":"...","direction":"target","compared_to":"..."}}]
"""

_PASS_F = """\
Extract OBSERVABLE MEETING PATTERNS from this transcript segment.
Only include patterns that are directly visible in the text — no inference, no guessing intent.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

Valid observations (ONLY these two types):
- agenda_drift: a topic was introduced that is clearly off the stated agenda or switched abruptly
- pattern: the same topic, concern, or question was raised multiple times by different people

Do NOT output:
- engagement_drop (cannot be inferred from text)
- unspoken tensions (not in text by definition)
- strategic insights or analysis beyond what participants literally said

For each observation return JSON with these fields:
- title: short label (< 8 words)
- content: the observable fact (1-2 sentences, with evidence from transcript)
- insight_type: "agenda_drift" | "pattern"
- confidence: 0.0–1.0

Return ONLY a JSON array (may be empty — most meetings produce none). No markdown.
[{{"title":"...","content":"...","insight_type":"pattern","confidence":0.7}},...]
"""

_PASS_PROMPTS = [_PASS_A, _PASS_B, _PASS_C, _PASS_D, _PASS_E, _PASS_F]

# ── Parsers ───────────────────────────────────────────────────────────────────

def _parse_json_array(raw: str) -> list:
    raw = (raw or "").strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-z]*\n?", "", raw)
        raw = re.sub(r"\n?```$", "", raw)
    try:
        result = json.loads(raw)
        return result if isinstance(result, list) else []
    except Exception:
        return []


def _parse_pass_a(items: list) -> List[EnrichedDecision]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not (it.get("title") or it.get("content")):
            continue
        out.append(EnrichedDecision(
            title=it.get("title") or "",
            content=it.get("content") or "",
            rationale=it.get("rationale") or "",
            evidence=it.get("evidence") or "",
            resolved_by=it.get("resolved_by") or "",
            room_consensus=it.get("room_consensus") or "unclear",
            confidence=float(it.get("confidence") or 0.8),
        ))
    return out


def _parse_pass_b(items: list) -> List[EnrichedAction]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not it.get("task"):
            continue
        out.append(EnrichedAction(
            task=it.get("task") or "",
            owner=it.get("owner") or "",
            due_date=it.get("due_date"),
            why=it.get("why") or "",
            depends_on=it.get("depends_on"),
        ))
    return out


def _parse_pass_c(items: list) -> List[EnrichedDiscussion]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not (it.get("title") or it.get("content")):
            continue
        out.append(EnrichedDiscussion(
            title=it.get("title") or "",
            content=it.get("content") or "",
            position_a=it.get("position_a") or "",
            position_b=it.get("position_b") or "",
            blocking_on=it.get("blocking_on") or "",
            stakes=it.get("stakes") or "",
        ))
    return out


def _parse_pass_d(items: list) -> List[EnrichedRisk]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not (it.get("title") or it.get("content")):
            continue
        out.append(EnrichedRisk(
            title=it.get("title") or "",
            content=it.get("content") or "",
            severity=it.get("severity") or "medium",
            raised_by=it.get("raised_by") or "",
            mitigation=it.get("mitigation") or "",
            is_blocker=bool(it.get("is_blocker")),
        ))
    return out


def _parse_pass_e(items: list) -> List[KeyMetric]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not it.get("value"):
            continue
        out.append(KeyMetric(
            label=it.get("label") or "",
            value=it.get("value") or "",
            context=it.get("context") or "",
            direction=it.get("direction") or "current",
            compared_to=it.get("compared_to"),
        ))
    return out


def _parse_pass_f(items: list) -> List[EnrichedObservation]:
    out = []
    for it in items:
        if not isinstance(it, dict) or not (it.get("title") or it.get("content")):
            continue
        out.append(EnrichedObservation(
            title=it.get("title") or "",
            content=it.get("content") or "",
            insight_type=it.get("insight_type") or "strategic",
            confidence=float(it.get("confidence") or 0.7),
        ))
    return out


_PARSERS = [_parse_pass_a, _parse_pass_b, _parse_pass_c, _parse_pass_d, _parse_pass_e, _parse_pass_f]

# ── Main extraction function ──────────────────────────────────────────────────

async def run_extraction_passes(
    segments: List[TopicSegment],
    llm_generate_fn,
) -> EnrichedStructuredFacts:
    """
    Run all 6 extraction passes across all segments in parallel.

    llm_generate_fn: async callable(prompt: str) -> str  (cheap model)
    """
    from .models import EnrichedStructuredFacts

    if not segments:
        return EnrichedStructuredFacts(source="batch_extraction")

    async def _run_one(pass_idx: int, seg: TopicSegment) -> tuple:
        prompt = _PASS_PROMPTS[pass_idx].format(
            topic=seg.topic,
            text=seg.text[:6000],   # cap per segment to control tokens
        )
        try:
            raw = await llm_generate_fn(prompt)
            items = _parse_json_array(raw)
            parsed = _PARSERS[pass_idx](items)
            return pass_idx, parsed
        except Exception as e:
            logger.warning("[Extractor] Pass %s / segment '%s' failed: %s", pass_idx, seg.topic, e)
            return pass_idx, []

    # Fan out: all passes × all segments in parallel
    tasks = [
        _run_one(pass_idx, seg)
        for seg in segments
        for pass_idx in range(len(_PASS_PROMPTS))
    ]
    results = await asyncio.gather(*tasks, return_exceptions=True)

    facts = EnrichedStructuredFacts(source="batch_extraction", topic_segments=segments)

    for result in results:
        if isinstance(result, Exception):
            logger.warning("[Extractor] Task raised: %s", result)
            continue
        pass_idx, parsed = result
        if pass_idx == 0:
            facts.decisions.extend(parsed)
        elif pass_idx == 1:
            facts.actions.extend(parsed)
        elif pass_idx == 2:
            facts.discussions.extend(parsed)
        elif pass_idx == 3:
            facts.risks.extend(parsed)
        elif pass_idx == 4:
            facts.metrics.extend(parsed)
        elif pass_idx == 5:
            facts.observations.extend(parsed)

    # Deduplicate by title within each type (same decision extracted from overlapping segments)
    facts.decisions = _dedup(facts.decisions, key=lambda d: d.title.lower().strip())
    facts.actions = _dedup(facts.actions, key=lambda a: a.task.lower().strip()[:60])
    facts.discussions = _dedup(facts.discussions, key=lambda d: d.title.lower().strip())
    facts.risks = _dedup(facts.risks, key=lambda r: r.title.lower().strip())
    facts.metrics = _dedup(facts.metrics, key=lambda m: f"{m.label}:{m.value}".lower())

    logger.info(
        "[Extractor] Batch extraction complete: %d decisions, %d actions, "
        "%d discussions, %d risks, %d metrics, %d observations across %d segments",
        len(facts.decisions), len(facts.actions), len(facts.discussions),
        len(facts.risks), len(facts.metrics), len(facts.observations), len(segments),
    )
    return facts


def _dedup(items: list, key) -> list:
    seen = set()
    out = []
    for item in items:
        k = key(item)
        if k and k not in seen:
            seen.add(k)
            out.append(item)
    return out
