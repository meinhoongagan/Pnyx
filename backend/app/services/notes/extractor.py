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
    BuyingSignal,
    CustomerObjection,
    CustomerPain,
    EnrichedAction,
    EnrichedDecision,
    EnrichedDiscussion,
    EnrichedObservation,
    EnrichedRisk,
    EnrichedStructuredFacts,
    FeatureRequest,
    KeyMetric,
    MeetingNarrative,
    TopicFacts,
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
- importance: 0.0–1.0 — how central this decision is to the meeting outcome (1.0=meeting outcome depends on it, 0.7=directly discussed, 0.5=background, 0.3=tangential)

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","rationale":"...","evidence":"...","resolved_by":"...","room_consensus":"...","confidence":0.85,"importance":0.9}},...]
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
- due_date: ONLY if a specific deadline was explicitly spoken in the transcript (e.g. "by Friday", "June 22", "end of Q2"). Set to null if no date was stated — do NOT infer, guess, or use relative phrases like "by tomorrow" unless the speaker literally said those words.
- why: which decision or discussion triggered this task (1 sentence)
- depends_on: what must be done first before this can start (null if none)
- confidence: 0.0–1.0 — how certain you are this is a real commitment (1.0=explicit "I will do X", 0.6=implied, 0.4=unclear)
- owner_confidence: 1.0 if a real name was found, 0.5 if only a speaker label (Speaker N), 0.3 if inferred
- importance: 0.0–1.0 — how critical this action is (1.0=blocks delivery or decision, 0.7=directly related to outcome, 0.5=useful follow-up, 0.3=nice-to-have)

Return ONLY a JSON array (may be empty). No markdown.
[{{"task":"...","owner":"...","due_date":null,"why":"...","depends_on":null,"confidence":0.9,"owner_confidence":1.0,"importance":0.8}},...]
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

- importance: 0.0–1.0 — how central this debate is to the meeting outcome (1.0=core unresolved question, 0.5=secondary, 0.3=minor)

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","position_a":"...","position_b":"...","blocking_on":"...","stakes":"...","importance":0.7}},...]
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
- confidence: 0.0–1.0 — how explicitly this risk was stated (1.0=explicitly named as risk, 0.6=implied concern, 0.4=speculative)
- importance: 0.0–1.0 — how much this risk threatens the outcome (1.0=could derail the project, 0.7=significant concern, 0.4=minor)

Return ONLY a JSON array (may be empty). No markdown.
[{{"title":"...","content":"...","severity":"medium","raised_by":"...","mitigation":"...","is_blocker":false,"confidence":0.8,"importance":0.7}},...]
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
- confidence: 0.0–1.0 — how clearly this number was stated (1.0=exact figure cited, 0.7=approximate, 0.5=implied)
- importance: 0.0–1.0 — how central this metric is to a decision (1.0=drove a key decision, 0.7=directly cited as evidence, 0.4=background context)

Return ONLY a JSON array (may be empty). No markdown. Each distinct metric = one entry.
[{{"label":"...","value":"...","context":"...","direction":"target","compared_to":"...","confidence":0.9,"importance":0.8}}]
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

# Pass H — customer-specific entities (runs per-segment alongside A-F)
_PASS_H = """\
Extract customer-specific signals from this meeting transcript segment.
Only extract items that are explicitly stated — do not infer or generalise.

Segment topic: {topic}
Transcript:
\"\"\"
{text}
\"\"\"

Return valid JSON with these four arrays (each may be empty):
{{
  "pains": [
    {{
      "pain": "...",
      "frequency": "one-off|recurring|mentioned N times",
      "severity": "high|medium|low",
      "evidence": "verbatim customer quote or concrete example from transcript, or empty string"
    }}
  ],
  "objections": [
    {{"objection": "...", "response": "how it was addressed or empty string", "impact": "deal-blocking|concern|minor"}}
  ],
  "buying_signals": [
    {{
      "signal": "...",
      "strength": "strong|medium|weak",
      "evidence": "verbatim customer quote or concrete example from transcript, or empty string"
    }}
  ],
  "feature_requests": [
    {{
      "feature": "...",
      "frequency": "mentioned N times or empty",
      "context": "why they want it",
      "evidence": "verbatim customer quote or concrete example from transcript, or empty string"
    }}
  ]
}}

Return ONLY valid JSON, no markdown.
"""

_PASS_PROMPTS = [_PASS_A, _PASS_B, _PASS_C, _PASS_D, _PASS_E, _PASS_F]

# Pass G — runs ONCE on the full transcript (not per-segment)
_PASS_G = """\
Answer these 5 questions about the meeting. Use only evidence from the transcript — do not invent.

Transcript:
\"\"\"
{transcript}
\"\"\"

1. Why did this meeting happen? What triggered it or what needed to be resolved? (1 sentence)
2. What was the core question being addressed?
3. What changed during the meeting? (What didn't exist at the start that existed at the end?)
4. What was the outcome? (A decision, a conclusion, or "unresolved — see open questions")
5. What happens next? (1-sentence forward look based only on what was said in the meeting)

Return ONLY valid JSON, no prose:
{{"why": "...", "core_question": "...", "what_changed": "...", "outcome": "...", "next": "..."}}
"""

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
            importance_score=float(it.get("importance") or 1.0),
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
            confidence=float(it.get("confidence") or 0.8),
            owner_confidence=float(it.get("owner_confidence") or 0.8),
            importance_score=float(it.get("importance") or 0.5),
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
            importance_score=float(it.get("importance") or 0.5),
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
            confidence=float(it.get("confidence") or 0.8),
            importance_score=float(it.get("importance") or 0.5),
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
            confidence=float(it.get("confidence") or 0.9),
            importance_score=float(it.get("importance") or 0.7),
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


def _parse_pass_h(data: dict) -> dict:
    """Returns a dict with pains/objections/buying_signals/feature_requests lists."""
    if not isinstance(data, dict):
        return {}
    pains = [
        CustomerPain(
            pain=it.get("pain") or "",
            frequency=it.get("frequency") or "",
            severity=it.get("severity") or "medium",
            evidence=it.get("evidence") or "",
        )
        for it in (data.get("pains") or [])
        if isinstance(it, dict) and it.get("pain")
    ]
    objections = [
        CustomerObjection(
            objection=it.get("objection") or "",
            response=it.get("response") or "",
            impact=it.get("impact") or "concern",
        )
        for it in (data.get("objections") or [])
        if isinstance(it, dict) and it.get("objection")
    ]
    buying_signals = [
        BuyingSignal(
            signal=it.get("signal") or "",
            strength=it.get("strength") or "medium",
            evidence=it.get("evidence") or "",
        )
        for it in (data.get("buying_signals") or [])
        if isinstance(it, dict) and it.get("signal")
    ]
    feature_requests = [
        FeatureRequest(
            feature=it.get("feature") or "",
            frequency=it.get("frequency") or "",
            context=it.get("context") or "",
            evidence=it.get("evidence") or "",
        )
        for it in (data.get("feature_requests") or [])
        if isinstance(it, dict) and it.get("feature")
    ]
    return {
        "pains": pains,
        "objections": objections,
        "buying_signals": buying_signals,
        "feature_requests": feature_requests,
    }


_PARSERS = [_parse_pass_a, _parse_pass_b, _parse_pass_c, _parse_pass_d, _parse_pass_e, _parse_pass_f]

# ── Main extraction function ──────────────────────────────────────────────────

async def run_extraction_passes(
    segments: List[TopicSegment],
    llm_generate_fn,
    full_transcript: str = "",
) -> EnrichedStructuredFacts:
    """
    Run all extraction passes across all segments in parallel.
    Also runs Pass G (narrative) once on the full transcript.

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
            return pass_idx, seg.topic, parsed
        except Exception as e:
            logger.warning("[Extractor] Pass %s / segment '%s' failed: %s", pass_idx, seg.topic, e)
            return pass_idx, seg.topic, []

    async def _run_narrative() -> MeetingNarrative | None:
        if not full_transcript:
            return None
        try:
            prompt = _PASS_G.format(transcript=full_transcript[:8000])
            raw = (await llm_generate_fn(prompt)).strip()
            raw = re.sub(r"^```(?:json)?\s*", "", raw)
            raw = re.sub(r"\s*```$", "", raw)
            data = json.loads(raw)
            return MeetingNarrative(
                why_meeting_happened=data.get("why") or "",
                core_question=data.get("core_question") or "",
                what_changed=data.get("what_changed") or "",
                outcome=data.get("outcome") or "",
                what_happens_next=data.get("next") or "",
            )
        except Exception as e:
            logger.warning("[Extractor] Narrative pass failed: %s", e)
            return None

    async def _run_customer_pass(seg: TopicSegment) -> dict:
        try:
            prompt = _PASS_H.format(topic=seg.topic, text=seg.text[:6000])
            raw = (await llm_generate_fn(prompt)).strip()
            raw = re.sub(r"^```(?:json)?\s*", "", raw)
            raw = re.sub(r"\s*```$", "", raw)
            data = json.loads(raw)
            return _parse_pass_h(data)
        except Exception as e:
            logger.warning("[Extractor] Pass H / segment '%s' failed: %s", seg.topic, e)
            return {}

    # Fan out: all passes × all segments + narrative + customer passes (all in parallel)
    tasks = [
        _run_one(pass_idx, seg)
        for seg in segments
        for pass_idx in range(len(_PASS_PROMPTS))
    ]
    narrative_task = asyncio.create_task(_run_narrative())
    customer_tasks = [asyncio.create_task(_run_customer_pass(seg)) for seg in segments]
    results = await asyncio.gather(*tasks, return_exceptions=True)
    narrative = await narrative_task
    customer_results = await asyncio.gather(*customer_tasks, return_exceptions=True)

    facts = EnrichedStructuredFacts(source="batch_extraction", topic_segments=segments)
    facts.narrative = narrative

    # Collect per-segment facts for TopicFacts (Phase 2)
    seg_facts: dict[str, TopicFacts] = {seg.topic: TopicFacts(topic=seg.topic) for seg in segments}

    for result in results:
        if isinstance(result, Exception):
            logger.warning("[Extractor] Task raised: %s", result)
            continue
        pass_idx, seg_topic, parsed = result
        tf = seg_facts.get(seg_topic)
        if pass_idx == 0:
            facts.decisions.extend(parsed)
            if tf is not None:
                tf.decisions.extend(parsed)
        elif pass_idx == 1:
            facts.actions.extend(parsed)
            if tf is not None:
                tf.actions.extend(parsed)
        elif pass_idx == 2:
            facts.discussions.extend(parsed)
            if tf is not None:
                tf.discussions.extend(parsed)
        elif pass_idx == 3:
            facts.risks.extend(parsed)
            if tf is not None:
                tf.risks.extend(parsed)
        elif pass_idx == 4:
            facts.metrics.extend(parsed)
            if tf is not None:
                tf.metrics.extend(parsed)
        elif pass_idx == 5:
            facts.observations.extend(parsed)

    facts.topic_facts = [tf for tf in seg_facts.values() if any([
        tf.decisions, tf.actions, tf.discussions, tf.risks, tf.metrics
    ])]

    # Aggregate customer entities from Pass H (deduplicated by pain/objection/signal/feature)
    seen_pains: set = set()
    seen_objections: set = set()
    seen_signals: set = set()
    seen_features: set = set()
    for cr in customer_results:
        if isinstance(cr, Exception) or not cr:
            continue
        for p in cr.get("pains", []):
            k = p.pain.lower().strip()
            if k and k not in seen_pains:
                seen_pains.add(k)
                facts.customer_pains.append(p)
        for o in cr.get("objections", []):
            k = o.objection.lower().strip()
            if k and k not in seen_objections:
                seen_objections.add(k)
                facts.customer_objections.append(o)
        for s in cr.get("buying_signals", []):
            k = s.signal.lower().strip()
            if k and k not in seen_signals:
                seen_signals.add(k)
                facts.buying_signals.append(s)
        for f in cr.get("feature_requests", []):
            k = f.feature.lower().strip()
            if k and k not in seen_features:
                seen_features.add(k)
                facts.feature_requests.append(f)

    # Deduplicate by title within each type (same decision extracted from overlapping segments)
    facts.decisions = _dedup(facts.decisions, key=lambda d: d.title.lower().strip())
    facts.actions = _dedup(facts.actions, key=lambda a: a.task.lower().strip()[:60])
    facts.discussions = _dedup(facts.discussions, key=lambda d: d.title.lower().strip())
    facts.risks = _dedup(facts.risks, key=lambda r: r.title.lower().strip())
    facts.metrics = _dedup(facts.metrics, key=lambda m: f"{m.label}:{m.value}".lower())

    logger.info(
        "[Extractor] Batch extraction complete: %d decisions, %d actions, "
        "%d discussions, %d risks, %d metrics, %d observations, narrative=%s across %d segments",
        len(facts.decisions), len(facts.actions), len(facts.discussions),
        len(facts.risks), len(facts.metrics), len(facts.observations),
        "yes" if narrative else "no", len(segments),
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
