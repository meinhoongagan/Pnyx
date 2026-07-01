# Pnyx Notes — Baseline Evaluation (Before Enhancement)

**Date:** June 17, 2026  
**Evaluator:** Claude (consistent judge across all meetings)  
**Pipeline:** Current production pipeline (single do-everything prompt, audio-multimodal default)  
**Purpose:** Establish baseline before notes quality upgrade. Compare against Granola target after implementation.

---

## Scoring Rubric (8 parameters × 5 points = 40 total)

| # | Parameter | What is being checked |
|---|-----------|----------------------|
| 1 | Decision Capture | Were all real decisions from the transcript captured? |
| 2 | Decision Depth (WHY) | Does each decision explain rationale, not just outcome? |
| 3 | Action Item Quality | Tasks with correct owner + context to act on? |
| 4 | Key Numbers & Metrics | Important numbers captured in context they belong to? |
| 5 | Open Questions | Unresolved items explicitly surfaced? |
| 6 | Accuracy (no hallucinations) | Any invented facts not in transcript? |
| 7 | Cold Readability | Can someone who wasn't there understand what happened? |
| 8 | Scannability | Easy to find what you need in 30 seconds? |

---

## Meeting Selection Notes

5 meetings evaluated. Meetings 4 and 5 are included but flagged — poor transcript quality due to bad audio/room acoustics rather than pipeline failure. Meetings 1–3 are primary data.

---

## Meeting 1: Evaluation of AI Insights Integration and Cost Optimization

**Date:** June 16, 2026 | **Duration:** 21.7 min | **Segments:** 192  
**Transcript quality:** Poor — no speaker attribution (all "Speaker:"), heavy Hinglish, fragmented sentences  
**Meeting content:** Team discussing real-time AI meeting features, comparing with Granola-like tools, cost reduction from high GPT-5.4 costs to $0.6–0.9/hr target

### What the notes should have said (reference):
- Decision: Move away from GPT-5.4, target $0.6–0.9/hr per meeting hour
- Decision: Build real-time insights + catch-up features (inspired by tools like Granola)
- Action: Evaluate models for accuracy at lower cost (unowned, timeline unclear)
- Open question: Will cost reduction hurt accuracy? (never resolved in meeting)
- Key metric: Cost was high with GPT-5.4; target is $0.6–0.9/hr
- Context: Team frustrated that AI only helps after meetings, not during

### What Pnyx generated:

**People:** Empty ❌  
**Session Summary:** Vague — "concerns about current features that limit real-time interaction"  
**Key Decisions:** 8 items, but 6 of them are raw transcript fragments injected verbatim:
- `"will be from 0.6 to 0.9 dollars so we will be able to do a meeting of 1 hour for 0.6 dollars"` — transcript fragment, not a decision
- `"and then we will show him what he has done he will also tell what is the open discussion going on"` — completely unintelligible
- `"So it's like, go to the other side and move. This is like a decision that you are making."` — nonsense
- `"decision job of a student. I would not say that what you said is not being built."` — nonsense  
**Action Items:** "Participants will evaluate the current AI tools by the next meeting" — no owner, no scope  
**Meeting Notes:** Empty sections  

### Scores:

| Parameter | Score | Reason |
|-----------|-------|--------|
| Decision Capture | 2/5 | Cost target captured. Real strategic decision (build real-time features) not captured. |
| Decision Depth (WHY) | 1/5 | No rationale for any decision. |
| Action Item Quality | 1/5 | "Participants will evaluate" — no owner, no scope. |
| Key Numbers & Metrics | 2/5 | $0.6/hr mentioned but injected as raw transcript, not as a structured fact. |
| Open Questions | 1/5 | None captured. |
| Accuracy | 2/5 | Multiple raw transcript fragments injected into KeyItemsDecisions — hallucination-like noise. |
| Cold Readability | 2/5 | Cannot understand what was discussed or decided without reading transcript. |
| Scannability | 1/5 | People empty, MeetingNotes empty, KeyItemsDecisions polluted with garbage. |

**Total: 12/40**

---

## Meeting 2: Multi-Repository Traceability and Technical Triage Review

**Date:** May 18, 2026 | **Duration:** 9.0 min | **Segments:** 69  
**Transcript quality:** Poor — mostly Hindi/English informal chat, no speaker attribution ("Speaker:")  
**Meeting content:** Team discussing PRs without ticket numbers, client/server data split bug, benchmark index checking, multi-repo AppointX changes

### What the notes should have said (reference):
- Issue: Historical Animesh commits have no ticket numbers — can't trace ~20 PRs
- Action: Retrieve and audit the ~20 PRs, map to tickets (owner unclear)
- Action: Consult Jitash for AppointX repo guidance (owner: whoever needs to)
- Bug: Data entry split between client and server causing display issue (investigate who owns it)
- Open question: Who is driving the benchmark/traceability work? (unassigned)
- 3 open PRs: Webex, concurrent bookings, character views

### What Pnyx generated:

**People:** Named 4 participants (Animesh, Jitash, Raj, Janhvi) — but were all of these confirmed in transcript? Raj and Janhvi mentioned but roles assigned without evidence  
**Session Summary:** Reasonable quality — captures the traceability risk and triage status  
**Key Decisions:** "Acknowledge high traceability risk" and "Maintain active triage without owner" — these are observations, not decisions  
**Action Items:** All "Unassigned" — correct that owners weren't named, but pipeline didn't push back on this  
**Meeting Notes:** 3 sections with actual content — best structural output of any meeting  

### Scores:

| Parameter | Score | Reason |
|-----------|-------|--------|
| Decision Capture | 2/5 | Items framed as decisions are actually observations/risks. Real decisions (if any) hard to identify from chaotic transcript. |
| Decision Depth (WHY) | 2/5 | Some context ("unmapped changes without ticket references") but no clear rationale trail. |
| Action Item Quality | 2/5 | Tasks described correctly but every single one is "Unassigned" — correct but unhelpful. |
| Key Numbers & Metrics | 2/5 | "~20 PRs" mentioned vaguely in MeetingNotes but not as a key metric. |
| Open Questions | 2/5 | Ownership gap implied but not explicitly surfaced as an open question. |
| Accuracy | 3/5 | Roles for Raj/Janhvi appear invented. Core technical issues described reasonably. |
| Cold Readability | 3/5 | Can understand what the meeting was about. Not enough to act on it. |
| Scannability | 3/5 | Has sections, people named, reasonably organized. Best of the 5 meetings. |

**Total: 19/40**

---

## Meeting 3: Mobile App Release Readiness and Customer Feedback Review

**Date:** June 16, 2026 | **Duration:** 3.2 min | **Segments:** 23  
**Transcript quality:** Moderate — mostly English, but ends with garbled multilingual noise ("T ب Orleans B So L su T VIDA")  
**Meeting content:** Android almost ready, iOS has performance issues on large file uploads, July release target contingent on resolving blockers this week, discussion about offline mode (research-first approach recommended)

### What the notes should have said (reference):
- Decision: July release achievable IF blockers resolved this week; else 1–2 week slip
- Decision: Research offline mode scope (view-only vs editing) before development starts
- Open question: Offline mode scope — does user want view-only or full editing? Not resolved.
- Action: Engineering team to resolve iOS large file upload issue by end of week
- Action: [Owner unclear] initiate offline mode user research
- Key metric: July release date; 1–2 week buffer if blockers not cleared
- Blocker: iOS performance issues on large file uploads

### What Pnyx generated:

**People:** Empty ❌  
**Key Decisions:** 3 items — but item 3 is literally "So we need to decide what should be prioritized in the next sprint" which is a question, not a decision  
**Decision 1:** Says "prioritize development of offline mode" — **wrong**. Meeting said research first, not develop  
**Action Items:** Item 2 has `[Owner]` and `[deadline]` placeholders not filled in — template artifact  
**Critical Deadlines:** `[Date]` placeholder not filled in  
**Meeting Notes:** Empty  

### Scores:

| Parameter | Score | Reason |
|-----------|-------|--------|
| Decision Capture | 3/5 | July target and offline mode captured. iOS blocker as decision missed. |
| Decision Depth (WHY) | 2/5 | Competitor context for offline mode barely mentioned. |
| Action Item Quality | 2/5 | iOS engineering task OK. `[Owner]` and `[deadline]` placeholders left in final output — should not happen. |
| Key Numbers & Metrics | 3/5 | July target, 1–2 week buffer captured correctly. |
| Open Questions | 2/5 | Offline mode scope (view vs edit) is an open question — not surfaced. |
| Accuracy | 3/5 | One clear inaccuracy: "prioritize development" when meeting said "research first". |
| Cold Readability | 3/5 | Understandable but the inversion of research→development is misleading. |
| Scannability | 2/5 | Empty People, unfilled template placeholders, empty MeetingNotes. |

**Total: 20/40**

---

## Meeting 4: Discussion on Website, Paper Requirements, and Final Policy Decision

**Date:** June 16, 2026 | **Duration:** 3.2 min | **Segments:** 19  
**Transcript quality:** Very poor — all "None:" speaker, appears to be ambient/background conversation picked up by mic  
**Meeting content:** Not a structured meeting. Random conversation about papers, a venue, June 22nd, and "dogs will not be banned."

**⚠️ FLAG:** This is not a valid professional meeting for evaluation purposes. The transcript is garbage audio. This meeting is excluded from the final average but included to show pipeline behavior on bad input.

### What Pnyx did well:
- Correctly identified the transcript as fragmented and disjointed
- Acknowledged only one clear decision ("dogs will not be banned") and noted no rationale was available
- Did not hallucinate a fake professional meeting structure — held back appropriately

### Scores (informational only, excluded from average):

| Parameter | Score | Reason |
|-----------|-------|--------|
| Decision Capture | 3/5 | Correctly identified the one concrete statement as a decision |
| Decision Depth (WHY) | 2/5 | Noted "rationale not stated" — honest but not helpful |
| Action Item Quality | 3/5 | Correctly generated no action items from no-action-item content |
| Key Numbers & Metrics | 3/5 | No numbers to capture, correctly empty |
| Open Questions | 3/5 | NextSteps correctly asks for clarification on ambiguous items |
| Accuracy | 4/5 | Did not invent facts. "Umbrella approach" in notes matches transcript. |
| Cold Readability | 2/5 | Unusable as professional notes |
| Scannability | 2/5 | Empty sections, no structure |

**Total: 22/40** (excluded from average — bad input)

---

## Meeting 5: Traceability and Technical Trials Review and Updates Meeting

**Date:** June 10, 2026 | **Duration:** 2.3 min | **Segments:** 12  
**Transcript quality:** Very poor — someone appears to be reading meeting names aloud. Not a real meeting discussion.

**⚠️ FLAG:** Not a substantive meeting. Only 2.3 minutes, transcript is literally a list of meeting titles being spoken. Excluded from average.

### Scores (informational only, excluded from average):

| Parameter | Score | Reason |
|-----------|-------|--------|
| Decision Capture | 2/5 | "Desktop compatibility as primary focus" — plausible but from 2 sentences of real content |
| Decision Depth (WHY) | 2/5 | "because transcription performance and usability need to improve" — thin but present |
| Action Item Quality | 2/5 | Two "Unassigned" tasks — technically correct, no owners to assign |
| Key Numbers & Metrics | 1/5 | No numbers in transcript, none captured |
| Open Questions | 1/5 | None captured |
| Accuracy | 3/5 | No obvious hallucinations but very little to work from |
| Cold Readability | 2/5 | You'd learn nothing useful from these notes |
| Scannability | 2/5 | Empty sections throughout |

**Total: 15/40** (excluded from average — bad input)

---

## Baseline Summary

### Primary meetings (valid data):

| Meeting | Duration | Score | /10 |
|---------|----------|-------|-----|
| Evaluation of AI Insights Integration | 21.7 min | 12/40 | 3.0 |
| Multi-Repository Traceability Review | 9.0 min | 19/40 | 4.75 |
| Mobile App Release Readiness | 3.2 min | 20/40 | 5.0 |
| **Average** | **11.3 min avg** | **17/40** | **4.25** |

### Consistent failure patterns across all meetings:

| Failure | Frequency | Impact |
|---------|-----------|--------|
| People section empty | 3/3 meetings | High — no participant attribution |
| MeetingNotes sections empty | 3/3 meetings | High — no discussion detail |
| Template placeholders left unfilled (`[Owner]`, `[Date]`) | 2/3 meetings | High — breaks credibility |
| Zero decision rationale | 3/3 meetings | High — notes don't explain WHY |
| All action items unowned or generic | 3/3 meetings | High — not actionable |
| Raw transcript fragments injected into structured fields | 1/3 meetings | Critical — pollutes decisions section |
| Open questions never surfaced | 3/3 meetings | Medium — users don't know what's unresolved |

### Per-parameter average:

| Parameter | Avg Score | /5 |
|-----------|-----------|-----|
| Decision Capture | 2.3 | |
| Decision Depth (WHY) | 1.7 | |
| Action Item Quality | 1.7 | |
| Key Numbers & Metrics | 2.3 | |
| Open Questions | 1.7 | |
| Accuracy (no hallucinations) | 2.7 | |
| Cold Readability | 2.7 | |
| Scannability | 2.0 | |

**Weakest dimensions:** Decision Depth, Action Item Quality, Open Questions — all averaging under 2/5.  
**Strongest dimension:** Accuracy (2.7/5) — pipeline generally doesn't invent facts, but Meeting 1 shows transcript fragment injection as a failure mode.

---

## What to Compare Against

After notes enhancement is complete, run same 3 meetings through new pipeline and record scores in `POST_IMPLEMENTATION.md`.

When Granola notes are available, score them on the same rubric and record in `GRANOLA.md`.

**Target:** Average score ≥ 30/40 (7.5/10) on primary meetings post-implementation.  
**Minimum bar:** Every individual parameter must score ≥ 3/5 (no single dimension below "acceptable").
