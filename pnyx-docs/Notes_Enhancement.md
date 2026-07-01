Notes Generation V2 — Enhancement Roadmap
  
 Context

 Pnyx notes are already better than Otter and Fireflies for engineering meetings (8–8.5/10), but trail Granola (9.2/10) across all meeting
 types. The gap is not more extraction passes — it's understanding (narrative), trust (confidence surfacing), discussion flow
 (topic-centricity), and memory (decision retrieval). This plan implements a 7-phase upgrade to reach 9.3+/10 and open a genuinely
 differentiated "corporate memory" capability.

 The existing foundation must NOT be restructured: Path A / Path B, EnrichedStructuredFacts, 6 extraction passes, structure registry,
 persona registry, and the synthesizer's 18-rule _SYNTHESIS_HEADER all stay.

 ---
 Phase 1 — Confidence Propagation (Trust layer)

 Goal: Every rendered fact carries a confidence signal so users know what to trust.

 1a. Add confidence + owner_confidence fields

 File: backend/app/services/notes/models.py

 - EnrichedAction — add confidence: float = 0.8 and owner_confidence: float = 0.8
 - EnrichedRisk — add confidence: float = 0.8
 - KeyMetric — add confidence: float = 0.9
 - (EnrichedDecision, EnrichedDiscussion, EnrichedObservation already have confidence)

 1b. Extract owner_confidence from extractor

 File: backend/app/services/notes/extractor.py

 - _PASS_B prompt: add owner_confidence field (1.0 = real name found, 0.5 = speaker label, 0.3 = inferred).
 - _PASS_D (risks): add confidence field.
 - _PASS_E (metrics): add confidence field.
 - Update all corresponding _parse_pass_*() functions to read these new fields.

 1c. Confidence-aware rendering in synthesizer

 File: backend/app/services/notes/synthesizer.py

 In _fmt_action(), _fmt_risk(), _fmt_metric():
 - confidence ≥ 0.8 → no annotation
 - 0.6 ≤ confidence < 0.8 → append [likely]
 - confidence < 0.6 → append [uncertain]
 - owner_confidence < 0.6 → append [owner unconfirmed] to the owner line

 Add to _SYNTHESIS_HEADER (rule 19): "Preserve all [likely], [uncertain], [owner unconfirmed] annotations from the facts block exactly as
 written."

 ---
 Phase 2 — Topic-Preserving Facts (Discussion flow)

 Goal: Facts stay attached to the topic where they occurred, so notes read chronologically.

 2a. New TopicFacts dataclass

 File: backend/app/services/notes/models.py

 @dataclass
 class TopicFacts:
     topic: str
     decisions: List[EnrichedDecision] = field(default_factory=list)
     actions: List[EnrichedAction] = field(default_factory=list)
     discussions: List[EnrichedDiscussion] = field(default_factory=list)
     risks: List[EnrichedRisk] = field(default_factory=list)
     metrics: List[KeyMetric] = field(default_factory=list)

 Add topic_facts: List[TopicFacts] = field(default_factory=list) to EnrichedStructuredFacts. Flat lists remain for backward compat.

 2b. Populate TopicFacts in extractor

 File: backend/app/services/notes/extractor.py

 In run_extraction_passes(): after aggregation, for each segment build a TopicFacts and attach facts belonging to that segment. Set
 facts.topic_facts.

 2c. Populate TopicFacts from AI participant

 File: backend/app/services/notes/loader.py

 Group loaded facts by source segment topic when available; fall back to single TopicFacts("Meeting") if no topic info.

 2d. Topic-centric facts block in synthesizer

 File: backend/app/services/notes/synthesizer.py

 New function _build_topic_facts_block(facts): when facts.topic_facts is non-empty, render facts grouped by topic heading.
 _build_facts_block stays as fallback.

 In synthesize_notes(): prefer _build_topic_facts_block when available.

 Add rule 20 to _SYNTHESIS_HEADER: "When facts are grouped by topic, render each topic as a section in output. Do not rearrange facts
 across topics."

 ---
 Phase 3 — Meeting Narrative (Understanding layer — Granola gap)

 Goal: A 3–5 sentence executive summary that explains WHY the meeting happened, what changed, and what's next.

 3a. New MeetingNarrative dataclass

 File: backend/app/services/notes/models.py

 @dataclass
 class MeetingNarrative:
     why_meeting_happened: str
     core_question: str
     what_changed: str
     outcome: str
     what_happens_next: str

 Add narrative: Optional[MeetingNarrative] = None to EnrichedStructuredFacts.

 3b. New extraction pass _PASS_G: Narrative

 File: backend/app/services/notes/extractor.py

 Single call on full transcript (not per-segment):
 Answer these 5 questions. Transcript evidence only — do not invent.
 1. Why did this meeting happen? (What triggered it? 1 sentence.)
 2. What was the core question being resolved?
 3. What changed during the meeting?
 4. What was the outcome?
 5. What happens next?

 Return ONLY valid JSON:
 {"why": "...", "core_question": "...", "what_changed": "...", "outcome": "...", "next": "..."}

 Parse into MeetingNarrative, attach to facts.narrative.

 3c. Narrative in synthesizer output

 File: backend/app/services/notes/synthesizer.py

 In _build_facts_block(): if facts.narrative exists, prepend === MEETING NARRATIVE === block.

 Add rule: "Executive Summary section = 3–5 sentences drawn from the narrative block. Why this meeting, what changed, what's next."

 File: backend/app/services/notes/structure_registry.py

 Prepend an Executive Summary NoteSection to every NoteStructure in the registry.

 ---
 Phase 4 — Decision Memory (Corporate memory layer)

 Goal: Every decision persists as a queryable DecisionRecord in the DB.

 4a. DecisionRecord dataclass

 File: backend/app/services/notes/models.py

 @dataclass
 class DecisionRecord:
     decision_id: str
     meeting_id: str
     title: str
     content: str
     rationale: str
     evidence: str
     alternatives: List[str]
     participants: List[str]
     meeting_date: Optional[str]
     confidence: float
     meeting_type: str

 4b. DB schema

 File: backend/app/db.py

 New table decision_records with columns matching DecisionRecord. Index on meeting_id. Add save_decision_records(meeting_id, decisions,
 metadata) and search_decision_records(query, limit) async functions.

 4c. Save decisions in pipeline

 File: backend/app/services/notes/pipeline.py

 After synthesize_notes() succeeds: for each EnrichedDecision, build a DecisionRecord and call save_decision_records().

 4d. Retrieval API

 File: backend/app/api/routers/transcripts.py

 - GET /api/decisions?query=<text>&limit=20 — full-text search over title + content + rationale
 - GET /api/decisions/{meeting_id} — all decisions for a meeting

 ---
 Phase 5 — Multi-label Meetings

 Goal: A meeting can be classified as primary type + up to 2 secondary types.

 5a. Update ClassificationResult

 File: backend/app/services/notes/models.py

 Add secondary_types: List[MeetingType] = field(default_factory=list) to ClassificationResult.

 5b. Update classifier

 File: backend/app/services/notes/meeting_type_classifier.py

 Update prompt output to include "secondary_types": ["type2", "type3"] (max 2). Parse and validate against _TYPE_MAP. Store in
 ClassificationResult.secondary_types.

 5c. Propagate to _meta

 File: backend/app/services/notes/synthesizer.py

 Add secondary_types to _meta output in synthesize_notes().

 ---
 Phase 6 — Customer Meeting Entities

 Goal: Discovery and sales meetings get purpose-built entities (pains, objections, buying signals, feature requests).

 6a. New customer dataclasses

 File: backend/app/services/notes/models.py

 @dataclass
 class CustomerPain:
     pain: str
     frequency: str   # "mentioned N times" / "recurring" / "one-off"
     severity: str    # high / medium / low

 @dataclass
 class CustomerObjection:
     objection: str
     response: str    # how addressed ("" if not)
     impact: str      # deal-blocking / concern / minor

 @dataclass
 class BuyingSignal:
     signal: str
     strength: str    # strong / medium / weak

 @dataclass
 class FeatureRequest:
     feature: str
     frequency: str
     context: str

 Add lists of these to EnrichedStructuredFacts (all default empty).

 6b. New extraction pass _PASS_H

 File: backend/app/services/notes/extractor.py

 Customer-only pass (gated on meeting_type == CUSTOMER) extracting all 4 entity types into structured JSON. Run per-segment, deduplicate by
 pain/objection/signal/feature.

 6c. Render in synthesizer + structure registry

 Files: synthesizer.py, structure_registry.py

 New formatters for each customer entity type. In _build_facts_block(), add customer entity sections when non-empty. Update
 CUSTOMER/DISCOVERY and CUSTOMER/SALES structures to reference the new entity-specific sections.

 ---
 Phase 7 — Smarter Compression (Importance scoring)

 Goal: Density mode filters by semantic importance, not arbitrary truncation.

 7a. Add importance_score to fact models

 File: backend/app/services/notes/models.py

 Add importance_score: float = 0.5 to EnrichedDecision, EnrichedAction, EnrichedDiscussion, EnrichedRisk, KeyMetric. Pinned items: force
 importance_score = 1.0 in both loader.py and extractor parsers.

 7b. Score in extraction prompts

 File: backend/app/services/notes/extractor.py

 Add importance field (0.0–1.0) to all 6 pass prompts. Rule: "1.0 = meeting outcome depends on this; 0.7 = directly discussed; 0.5 =
 background context; 0.3 = tangential mention." Parse in all _parse_pass_*().

 7c. Density filtering in synthesizer

 File: backend/app/services/notes/synthesizer.py

 New function _filter_by_density(facts, density) -> EnrichedStructuredFacts:
 - DENSE: keep importance_score ≥ 0.7 (always keep pinned + all decisions)
 - BALANCED: keep importance_score ≥ 0.5
 - NARRATIVE: keep all

     - BALANCED: keep importance_score ≥ 0.5
     - NARRATIVE: keep all

     Call in synthesize_notes() before _build_facts_block().

     ---
     Implementation Order

     ┌─────────────────────┬─────────┬─────────────────────────────┬────────┐
     │        Phase        │ Effort  │             ROI             │ Start  │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 1 — Confidence      │ 1 day   │ High (trust)                │ First  │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 3 — Narrative       │ 1 day   │ Very High (Granola gap)     │ Second │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 2 — Topic flow      │ 2 days  │ High (readability)          │ Third  │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 7 — Compression     │ 1 day   │ Medium                      │ Fourth │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 6 — Customer        │ 1 day   │ High (verticals)            │ Fifth  │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 5 — Multi-label     │ 0.5 day │ Medium                      │ Sixth  │
     ├─────────────────────┼─────────┼─────────────────────────────┼────────┤
     │ 4 — Decision Memory │ 2 days  │ Very High (differentiation) │ Last   │
     └─────────────────────┴─────────┴─────────────────────────────┴────────┘

     ---
     What Is NOT Changing

     - Path A / Path B architecture
     - The 6 extraction passes (prompts extended, not replaced)
     - EnrichedStructuredFacts as central intermediate type
     - The 18-rule _SYNTHESIS_HEADER (rules only added)
     - Structure registry + persona registry pattern
     - Two-call JSON-mode pattern with retry in synthesizer

     ---
     Verification Per Phase

     - Phase 1: Low-confidence items show [likely]/[uncertain] in output; speaker-label owners show [owner unconfirmed]
     - Phase 3: Every output has an "Executive Summary" section with 3–5 narrative sentences
     - Phase 2: Facts appear under topic headings matching discussion order; no cross-topic mixing
     - Phase 7: Dense mode omits tangential items; pinned items always present regardless
     - Phase 6: Customer discovery transcript shows Pain Points / Objections / Buying Signals sections
     - Phase 5: _meta.secondary_types populated on mixed-purpose meetings
     - Phase 4: GET /api/decisions/{meeting_id} returns structured records after notes generation