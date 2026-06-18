# Notes Quality Upgrade Plan — Unified Pipeline + Enriched Extractions

**Date:** June 17, 2026  
**Status:** READY TO IMPLEMENT  
**Priority:** P0 — before UX redesign  
**Owner:** Backend  
**Estimated effort:** 7–9 days

---

## Why Notes First, UX Second

Notes quality is the core value prop. If notes are weak, a beautiful UI makes users feel misled faster. Getting notes right first means:
- The UI redesign showcases something worth showcasing
- You have a stable output contract (JSON structure) to design the UI around
- Backend changes are fully independent of UI — no coordination needed

---

## What Is Broken Today

Two problems, both fixable without rebuilding from scratch.

### Problem 1: Two pipelines that don't talk to each other

**Pipeline 1 — Real-time insights** (`ai_participant.py`):  
The AI Participant runs during the meeting and extracts decisions, actions, risks, and open discussions as typed `HostSuggestion` objects. State persisted to DB at `recording_session.metadata.ai_host_state`.

**Pipeline 2 — Post-meeting notes** (`transcripts.py`):  
Reads transcript, runs one do-everything prompt, generates notes JSON.

What notes generation currently uses from Pipeline 1: only `pinned_items`, injected as a plain text hint.  
What it drops: `suggested_items` (all AI-extracted decisions/discussions that weren't manually pinned) and `meeting_summary` (a live-updated summary the AI maintained throughout the whole meeting).

The notes LLM then re-extracts everything from scratch from a cold transcript — duplicating work already done in real-time with richer context.

### Problem 2: Extractions are shallow — we capture WHAT, not WHY

Current `add_decision` captures: what was decided, confidence, priority.  
Missing: why it was decided, what argument closed the debate, whether the room was unanimous or reluctant, what specific number or fact resolved the disagreement.

That missing depth is exactly what separates a 3-line bullet from a Granola-quality note.

---

## What We Are Building

A unified pipeline with two entry paths converging into one synthesis stage, plus enriched extraction schemas that capture depth.

```
┌─────────────────────────────────────────────────────────────┐
│  Path A: AI Participant was active (live meetings)           │
│                                                              │
│  MeetingHostState                                            │
│  ├── meeting_summary   (live-maintained markdown)            │
│  ├── pinned_items      (user-confirmed, highest priority)    │
│  └── suggested_items   (AI-extracted, currently wasted)      │
│       ↓                                                      │
│  Organize by event_type → EnrichedStructuredFacts            │
└───────────────────────────────┬─────────────────────────────┘
                                │
┌───────────────────────────────┴─────────────────────────────┐
│  Path B: No AI participant (Recall bot / imported audio)     │
│                                                              │
│  Transcript                                                  │
│       ↓                                                      │
│  Stage 1: Topic segmentation (cheap model)                   │
│       ↓                                                      │
│  Stage 2: 6 parallel enriched extraction passes (cheap model)│
│       ↓                                                      │
│  EnrichedStructuredFacts                                     │
└───────────────────────────────┬─────────────────────────────┘
                                │
                                ↓
                Stage 3: Synthesis (medium model)
                Writes from structured facts, not raw transcript
                                ↓
                        Final Notes JSON
```

---

## Enriched Extraction Schemas

This is the core quality upgrade. Every extraction type gets depth fields that capture WHY, WHO, and WHAT RESOLVED IT — not just WHAT.

### 1. Decisions (`decision_candidate`)

**Today:**
```python
add_decision(title, content, confidence, priority)
```

**After:**
```python
add_decision(
    title: str,
    content: str,           # what was decided
    rationale: str,         # WHY — the argument that closed it
    resolved_by: str,       # the specific fact/number/person that ended debate
    room_consensus: str,    # "unanimous" | "majority" | "reluctant" | "unclear"
    confidence: float,
    priority: str = "medium",
)
```

**What this gets you in notes:**

Before: `Use Groq for transcription`

After: `Decided to use Groq for transcription — cost dropped from $6/hr to $0.8/hr after model optimisation. Naveen initially pushed back on value; Gagan's pricing demo closed the debate. Unanimous.`

---

### 2. Open Discussions (`open_discussion`)

**Today:**
```python
add_discussion(title, content, confidence, priority)
```

**After:**
```python
add_discussion(
    title: str,
    content: str,           # what's being debated
    position_a: str,        # first position and who holds it
    position_b: str,        # opposing position and who holds it
    blocking_on: str,       # what needs to happen to resolve this
    stakes: str,            # what breaks if this stays unresolved
    confidence: float,
    priority: str = "medium",
)
```

---

### 3. Action Items (`follow_up_needed`)

**Today:**
```python
add_action_item(owner, task, due_date)
```

**After:**
```python
add_action_item(
    owner: str,
    task: str,
    due_date: Optional[str],
    why: str,               # what decision or discussion triggered this task
    depends_on: Optional[str],  # what must be done before this can start
)
```

---

### 4. Risks — split from `add_insight` (`risk_signal`)

**Today:** `add_insight` lumps risks, strategic observations, participation drops, and agenda drift into one vague tool.

**After — dedicated `add_risk`:**
```python
add_risk(
    title: str,
    content: str,           # what the risk is
    severity: str,          # "high" | "medium" | "low"
    raised_by: str,         # who flagged it
    mitigation: str,        # what was suggested to address it
    is_blocker: bool,       # True if blocking progress NOW, False if future risk
)
```

---

### 5. Strategic Observations — split from `add_insight` (`ai_insight`)

**After — dedicated `add_observation`:**
```python
add_observation(
    title: str,
    content: str,           # the observation
    insight_type: str,      # "agenda_drift" | "engagement_drop" | "strategic" | "pattern"
    confidence: float,
)
```

Keeps meta-observations (meeting health, agenda drift) separate from operational risks.

---

### 6. Key Metrics (`key_metric`) — NEW, does not exist today

**After — new `add_key_metric` tool:**
```python
add_key_metric(
    label: str,             # "cost per hour", "adoption rate", "timeline"
    value: str,             # "$0.8/hr", "23%", "next week"
    context: str,           # which decision or discussion this number belongs to
    direction: str,         # "improved" | "worsened" | "target" | "current"
    compared_to: Optional[str],  # "$6/hr previously" — makes change legible
)
```

Numbers are the most quotable, most memorable parts of any meeting. Currently none of them are captured as structured data.

---

### 7. Running Summary (`meeting_summary`) — exists, never used in notes

`update_summary` already produces a live-maintained markdown summary updated throughout the meeting. Currently **not read by notes generation at all**.

No schema changes needed. Just wire it into the synthesis stage as primary context.

---

## Path A: Loading AI Participant Extractions

New function in `backend/app/services/notes/loader.py`:

```python
def load_from_ai_participant(ai_host_state: dict) -> EnrichedStructuredFacts | None:
    pinned = ai_host_state.get("pinned_items", [])
    suggested = ai_host_state.get("suggested_items", [])
    meeting_summary = ai_host_state.get("meeting_summary", "")
    all_items = pinned + suggested

    if not all_items and not meeting_summary:
        return None

    facts = EnrichedStructuredFacts(meeting_summary=meeting_summary)

    for item in all_items:
        is_pinned = item in pinned
        meta = item.get("metadata", {})
        event_type = item.get("event_type", "")

        if event_type in ("decision_candidate", "decision"):
            facts.decisions.append(EnrichedDecision(
                title=item["title"],
                content=item["content"],
                rationale=meta.get("rationale", ""),
                resolved_by=meta.get("resolved_by", ""),
                room_consensus=meta.get("room_consensus", "unclear"),
                confidence=item.get("confidence", 0.7),
                pinned=is_pinned,
            ))
        elif event_type == "follow_up_needed":
            facts.actions.append(EnrichedAction(
                task=item["content"],
                owner=meta.get("owner", ""),
                due_date=meta.get("due_date"),
                why=meta.get("why", ""),
                depends_on=meta.get("depends_on"),
                pinned=is_pinned,
            ))
        elif event_type == "open_discussion":
            facts.discussions.append(EnrichedDiscussion(
                title=item["title"],
                content=item["content"],
                position_a=meta.get("position_a", ""),
                position_b=meta.get("position_b", ""),
                blocking_on=meta.get("blocking_on", ""),
                stakes=meta.get("stakes", ""),
            ))
        elif event_type == "risk_signal":
            facts.risks.append(EnrichedRisk(
                title=item["title"],
                content=item["content"],
                severity=meta.get("severity", "medium"),
                raised_by=meta.get("raised_by", ""),
                mitigation=meta.get("mitigation", ""),
                is_blocker=meta.get("is_blocker", False),
            ))
        elif event_type == "key_metric":
            facts.metrics.append(KeyMetric(
                label=item["title"],
                value=meta.get("value", item["content"]),
                context=meta.get("context", ""),
                direction=meta.get("direction", "current"),
                compared_to=meta.get("compared_to"),
            ))

    if len(facts.decisions) + len(facts.actions) >= 1 or facts.meeting_summary:
        return facts
    return None  # insufficient — fall through to Path B
```

**Priority in synthesis:** pinned items > suggested items > meeting_summary context.

---

## Path B: Batch Extraction Passes (enriched schemas)

Only runs when AI participant was NOT active. Uses the same enriched schemas as Path A.

### Stage 1: Topic Segmentation

```
backend/app/services/notes/segmenter.py
```

Input: full diarized transcript  
Output: `List[TopicSegment]` with topic name + text per segment  
Model: Gemini Flash / Haiku (cheap)  
Fallback: single segment if transcript < 3000 chars or segmentation fails

### Stage 2: 6 Parallel Enriched Extraction Passes

```
backend/app/services/notes/extractor.py
```

Run via `asyncio.gather` across all topic segments. Each pass uses a single-purpose prompt that asks for the enriched fields:

| Pass | Extracts | Output type |
|------|----------|-------------|
| A | Decisions + rationale + room_consensus + resolved_by | `List[EnrichedDecision]` |
| B | Action items + why + depends_on | `List[EnrichedAction]` |
| C | Open discussions + positions + blocking_on + stakes | `List[EnrichedDiscussion]` |
| D | Risks + severity + raised_by + mitigation + is_blocker | `List[EnrichedRisk]` |
| E | Key metrics + value + context + direction + compared_to | `List[KeyMetric]` |
| F | Strategic observations | `List[EnrichedObservation]` |

For a 45-min meeting with ~5 topic segments = 30 cheap model calls, all parallel.

---

## Stage 3: Unified Synthesis

```
backend/app/services/notes/synthesizer.py
```

Both paths land here. The synthesis model receives structured evidence and writes — it does not hunt.

```python
SYNTHESIS_PROMPT = """
You are a chief of staff writing meeting notes for someone who was not in the meeting.
Your notes must be good enough that they never need to read the transcript.

You have been given structured facts extracted from the meeting.
Write from these facts. Use the transcript only for exact quotes or names you need.
Do not invent anything not present in the structured facts or transcript.

Meeting: {meeting_title}
Topics covered: {topic_list}
Running meeting summary (maintained live during the meeting):
{meeting_summary}

DECISIONS (with rationale):
{decisions_json}

ACTION ITEMS (with context):
{actions_json}

OPEN QUESTIONS (with positions):
{discussions_json}

RISKS AND BLOCKERS:
{risks_json}

KEY METRICS:
{metrics_json}

Full transcript (for quotes and names only):
{transcript}

Generate notes in this JSON format:
{template_schema}

Rules:
- Every decision must include its rationale if one was captured.
- Every action item must name its owner.
- If room_consensus is "reluctant" or "unclear", note that in the decision.
- Blockers (is_blocker=true) go in their own section before general risks.
- Key metrics should appear in the context of the decision they belong to, not as a standalone list.
- Write in English. Translate any Hindi/Hinglish content.
"""
```

Output matches existing notes JSON schema — no frontend changes needed.

---

## Audio Strategy: Drop Default, Keep as Premium

**Current:** Audio multimodal is the default (`use_audio_context=True`).

**New default:** Text-only enriched multi-pass pipeline.

Audio adds value for tone and intent but not for structured fact extraction — which is what we're now doing properly with enriched passes.

**Keep audio for:**
- Manual "Regenerate with audio" (user-triggered, premium)
- Meetings with transcript char count < 1500 (transcript too sparse to rely on)

---

## Benchmarking Plan

Three snapshots. Same meetings, same rubric.

### Step 1: Baseline — Current Pnyx Pipeline (before any changes)

Pick 5–8 real meetings. For each:
1. Run current notes generation
2. Write reference notes manually (what the notes *should* say)
3. Score current output against reference on the rubric below

Store in `pnyx-docs/eval/`.

### Step 2: Granola Benchmark

For the same meetings (or comparable ones if you don't have Granola access for those exact meetings):
1. Get Granola's output
2. Score on the same rubric
3. This is the target to beat

### Step 3: Post-implementation — New Pipeline

After all phases are done:
1. Run new pipeline on the same meetings
2. Score on same rubric
3. Compare all three: Baseline vs Granola vs New Pnyx

### Scoring Rubric (10 points total per meeting)

| Dimension | Points | What to check |
|-----------|--------|---------------|
| Decision recall | 2 | Were all real decisions captured? |
| Decision depth | 2 | Does each decision include WHY it was made? |
| Action item recall + owner | 1.5 | All tasks captured? Owners correct? |
| Key metrics captured | 1 | Were important numbers in the notes? |
| Open questions surfaced | 1 | Were unresolved items noted? |
| Hallucinations | 1.5 | Any invented facts not in the transcript? (subtract 0.5 per hallucination) |
| Readability | 1 | Can someone who wasn't there understand the notes without reading the transcript? |

**Total: 10 points per meeting. Average across all meetings = final score.**

Target: beat Granola's average score, or match it at lower cost.

### Where to store eval results

```
pnyx-docs/eval/
├── BASELINE.md           ← scores before changes
├── GRANOLA.md            ← Granola benchmark scores
├── POST_IMPLEMENTATION.md ← scores after changes
└── meetings/
    ├── meeting_01/
    │   ├── transcript.txt      (sanitize sensitive info)
    │   ├── reference_notes.md  (hand-written ground truth)
    │   ├── pnyx_current.md     (current pipeline output)
    │   ├── granola.md          (Granola output if available)
    │   └── pnyx_new.md         (new pipeline output)
    └── meeting_02/ ...
```

---

## Implementation Plan

### Phase A: Benchmarks — Current Pipeline (Day 1, no code)

- [ ] Collect 5–8 real meetings (include: live meetings with AI participant + Recall bot meetings)
- [ ] Write reference notes manually for each
- [ ] Run current pipeline, save outputs
- [ ] Score on rubric, record in `pnyx-docs/eval/BASELINE.md`
- [ ] Get Granola outputs for same or comparable meetings, score, record in `pnyx-docs/eval/GRANOLA.md`

### Phase B: Enrich Extraction Schemas in AI Participant (Days 2–3)

Changes to `backend/app/services/ai_participant.py` and `backend/app/schemas/ai_participant.py`:

- [ ] Add new fields to `HostSuggestion.metadata`: `rationale`, `resolved_by`, `room_consensus`, `position_a`, `position_b`, `blocking_on`, `stakes`, `why`, `depends_on`, `severity`, `raised_by`, `mitigation`, `is_blocker`, `value`, `direction`, `compared_to`
- [ ] Update `add_decision` tool signature: add `rationale`, `resolved_by`, `room_consensus`
- [ ] Update `add_discussion` tool signature: add `position_a`, `position_b`, `blocking_on`, `stakes`
- [ ] Update `add_action_item` tool signature: add `why`, `depends_on`
- [ ] Split `add_insight` into `add_risk` (with `severity`, `raised_by`, `mitigation`, `is_blocker`) and `add_observation` (with `insight_type`)
- [ ] Add new `add_key_metric` tool: `label`, `value`, `context`, `direction`, `compared_to`
- [ ] Update AI participant system prompt to instruct the LLM to fill these new fields
- [ ] Verify existing meetings still work (new fields are all optional with defaults)

### Phase C: Wire AI Participant State into Notes — Path A (Day 3)

- [ ] Create `backend/app/services/notes/` package with `__init__.py`
- [ ] `models.py` — `EnrichedStructuredFacts`, `EnrichedDecision`, `EnrichedAction`, `EnrichedDiscussion`, `EnrichedRisk`, `KeyMetric`, `EnrichedObservation` dataclasses
- [ ] `loader.py` — `load_from_ai_participant(ai_host_state) -> EnrichedStructuredFacts | None`
  - Reads `pinned_items`, `suggested_items`, `meeting_summary`
  - Maps each item's metadata to enriched fields
  - Returns `None` if insufficient data
- [ ] Modify `generate_notes_with_gemini_background()` in `transcripts.py`:
  - Load `ai_host_state` from session metadata
  - Call `load_from_ai_participant()`
  - If facts returned → skip to synthesis
  - If `None` → fall through to Path B

### Phase D: Batch Extraction Passes — Path B (Days 4–5)

- [ ] `segmenter.py` — `segment_transcript_by_topic(text) -> List[TopicSegment]`
- [ ] `extractor.py` — `run_extraction_passes(segments) -> EnrichedStructuredFacts` (6 passes, asyncio.gather)
  - Pass A: decisions with rationale, resolved_by, room_consensus
  - Pass B: actions with why, depends_on
  - Pass C: discussions with positions, blocking_on, stakes
  - Pass D: risks with severity, raised_by, mitigation, is_blocker
  - Pass E: key metrics with value, direction, compared_to
  - Pass F: strategic observations
- [ ] Wire into Path B of notes pipeline

### Phase E: Unified Synthesis Stage (Day 5)

- [ ] `synthesizer.py` — `synthesize_notes(facts, transcript, template_id, metadata) -> dict`
- [ ] Synthesis prompt uses enriched fields (rationale, room_consensus, positions, blockers first)
- [ ] `meeting_summary` from AI participant used as primary context framing
- [ ] Output matches existing notes JSON schema — no frontend changes
- [ ] Both Path A and Path B call the same synthesizer

### Phase F: Audio Default Change (Day 6)

- [ ] Change `use_audio_context` default to `False`
- [ ] Keep audio as opt-in: `use_audio=true` parameter on regenerate endpoint
- [ ] Auto-enable audio when transcript char count < 1500

### Phase G: Post-implementation Benchmarks (Day 7)

- [ ] Run new pipeline on the same meetings from Phase A
- [ ] Score on same rubric
- [ ] Record in `pnyx-docs/eval/POST_IMPLEMENTATION.md`
- [ ] Compare all three: Baseline → Granola → New Pnyx
- [ ] If score is behind Granola: identify which dimension is weakest, iterate on that specific pass/prompt

### Phase H: Cleanup + Ship (Day 8–9)

- [ ] Remove env flag — new pipeline becomes default
- [ ] Delete replaced code paths from `transcripts.py`
- [ ] PR + deploy

---

## File Map

```
backend/app/
├── services/
│   ├── ai_participant.py           ← MODIFY: enrich tool signatures + add add_key_metric, add_risk, add_observation
│   └── notes/                      ← NEW package
│       ├── __init__.py
│       ├── models.py               ← EnrichedStructuredFacts and all enriched dataclasses
│       ├── loader.py               ← Path A: load_from_ai_participant()
│       ├── segmenter.py            ← Path B Stage 1: topic segmentation
│       ├── extractor.py            ← Path B Stage 2: 6 parallel enriched extraction passes
│       ├── synthesizer.py          ← Both paths: synthesize_notes()
│       └── pipeline.py             ← router: Path A vs Path B, calls synthesizer
├── schemas/
│   └── ai_participant.py           ← MODIFY: add new metadata fields to HostSuggestion
└── api/
    └── routers/
        └── transcripts.py          ← MODIFY: wire pipeline.py into generate_notes_with_gemini_background()
```

---

## What We Are NOT Doing

- **Knowledge Graph** — too much infra for v1 quality gain
- **Cross-meeting memory** — Phase 9 in roadmap
- **Automated eval scoring** — manual rubric is sufficient for this round
- **Speaker voice ID** — handled by diarization already
- **UI changes** — notes JSON schema stays the same; UX redesign comes after

---

## Success Criteria

New pipeline is shippable when, on the eval set:
1. Average rubric score exceeds Granola's average, OR matches it within 0.5 points
2. Zero meetings have more hallucinations than the baseline
3. Decision depth score (the WHY) is higher than Granola's on at least half the meetings
4. Cost per meeting is ≤ current audio-multimodal cost
