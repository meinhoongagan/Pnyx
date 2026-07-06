# Pnyx Product Roadmap

> Last updated: June 2026

---

## Progress Overview

```
Phase 1 — Current Meeting      ████████████████████  100%  SHIPPED
Phase 2 — Cross-Meeting        ████████░░░░░░░░░░░░   40%  Backend done, UI gaps
Phase 3 — Agent Actions        ████░░░░░░░░░░░░░░░░   20%  Engine done, connectors missing
```

---

## Phase 1 — Current Meeting Only ✅ COMPLETE

**Goal:** Answer questions grounded in the live meeting transcript with a conversational UI.

### What's built

| Feature | Status | Code location |
|---|---|---|
| Grounded answers from current meeting transcript | ✅ Done | `services/chat/evidence_retriever.py` — topic window + full context tiers |
| Active topic detection (last ~2 min of transcript) | ✅ Done | `services/chat/intent_classifier.py` — `QueryScope.MEETING_ONLY` |
| Query reformulation (pronoun resolution from history) | ✅ Done | `services/chat/service.py` |
| Intent chips / quick-question buttons | ✅ Done | `FloatingAskAI.tsx`, `NotesChatPanel.tsx` |
| Conversational chat UI (floating / sidebar / fullscreen) | ✅ Done | `FloatingAskAI.tsx` — resize + mode toggle |
| Web search fallback (explicit trigger phrases) | ✅ Done | `QueryScope.EXTERNAL_WEB`, SerpAPI + Trafilatura |
| Live insight cards during meeting (decisions, actions, risks) | ✅ Done | `RecordingContext.tsx` — `onHostSuggestion`, `onHostIntervention` |
| Meeting-type-aware notes pipeline (9 types × subtypes) | ✅ Done | `services/notes/pipeline.py`, `structure_registry.py` |
| Structured notes page | ✅ Done | `components/notes/NotesPage.tsx` |

**Nothing left to build in Phase 1.**

---

## Phase 2 — Cross-Meeting Search & Persistent Memory

**Goal:** The AI knows what happened in past meetings and can surface relevant context without being asked.

### What's already done (backend)

| Feature | Status | Code location |
|---|---|---|
| pgvector store + sentence-transformer embeddings | ✅ Done | `vector_store.py` — all-MiniLM-L6-v2 |
| Cross-meeting retrieval via linked meetings | ✅ Done | `evidence_retriever._retrieve_linked_meetings()` |
| Workspace-wide vector search | ✅ Done | `evidence_retriever._retrieve_workspace()` |
| Decision persistence | ✅ Done | `notes/pipeline.py → _save_decisions_bg()` |
| `CROSS_MEETING` and `WORKSPACE_SEARCH` query scopes | ✅ Done | `intent_classifier.py` |

### What's missing (UI + team layer)

#### 2.1 — Source Attribution in Chat
**Goal:** When an answer draws from a past meeting, show exactly which meeting it came from.

- Backend already returns `sources_used[]` in `EvidenceBundle` — wire it to the frontend
- Render a pill per source: `📋 Q4 Planning · Jun 15`
- Clicking the pill navigates to that meeting's notes page

#### 2.2 — Meeting Linking UI
**Goal:** Let users explicitly connect meetings that are part of the same project/thread.

- "Related Meetings" section on the notes page — search and link past meetings
- `POST /meetings/{id}/link` endpoint — stored as a join table
- The evidence retriever already reads linked meetings; this just creates the UI to build those links

#### 2.3 — Memory Panel
**Goal:** A browsable record of decisions and action items across all meetings.

- New sidebar tab: **Memory** — lists all persisted decisions, tagged by meeting type and date
- Filters: meeting type, date range, keyword search
- Backend: `GET /memory/decisions?query=...` — decisions already saved to DB, just need the endpoint + UI
- Useful for: "what did we decide about the auth system?" without being in any specific meeting

#### 2.4 — Team Context (Shared Workspace)
**Goal:** Multiple users in the same org share meeting history and memory.

- Add `workspace_id` to users and meetings
- Simple invite flow: invite by email → joins the same workspace
- All vectors, decisions, and chat scoped to workspace (not per-user)
- Shared meeting list visible to all workspace members

#### 2.5 — Proactive Context Surfacing
**Goal:** When a topic comes up that was discussed before, Pnyx surfaces the past decision automatically — without being asked.

- Active topic detector (already built) compares current topic against the vector store
- If a match is found with confidence > threshold: auto-show a card — *"This came up in Q3 Review on Jun 10 — decision was X"*
- Card is dismissible; if user confirms it's relevant it strengthens the link

---

## Phase 3 — Agent Behavior with Human Approval

**Goal:** Pnyx doesn't just observe meetings — it can execute approved actions in external tools.

### What's already done (foundation)

| Feature | Status | Code location |
|---|---|---|
| AI Participant engine (pydantic-ai agent loop) | ✅ Done | `services/ai_participant.py` |
| BehaviorSpec + behavior compiler | ✅ Done | `schemas/behavior_spec.py`, `services/behavior_compiler.py` |
| Skill templates (facilitator, advisor, chairperson) | ✅ Done | `services/ai_participant_skills.py` |
| Host suggestions + intervention cards emitted during meeting | ✅ Done | `HostSuggestion`, `HostInterventionCard` |
| Auto-tuner (pin/dismiss → confidence threshold adjustments) | ✅ Done | `services/behavior_auto_tuner.py` |

### What's missing

#### 3.1 — Human Approval Flow *(prerequisite for everything else)*
**Goal:** Every agent action goes through explicit user confirmation before executing.

- AI proposes an action: *"Create Jira ticket: Fix DB timeout — assign to Priya"*
- User sees an **Approval Card**: action summary, target tool, confirm / edit / reject buttons
- Only on confirm does the action execute
- All approvals logged with: meeting ID, timestamp, action taken, who approved
- Edit path: user can modify parameters (title, assignee, description) before confirming

#### 3.2 — Connector Framework
**Goal:** A single interface so all integrations follow the same pattern.

```
Connector
├── authenticate(user_id)        → OAuth or API key stored per user
├── list_capabilities()          → what actions are supported
├── execute(action, params)      → run one action, return confirmation
└── format_confirmation(action)  → human-readable summary for the approval card
```

**Connectors to build, in priority order:**

| Connector | Actions | Natural-language triggers |
|---|---|---|
| **Jira** | Create ticket, update status, assign | "log this as a Jira ticket", "track this action item" |
| **Linear** | Create issue, add to cycle, set priority | "add to Linear", "put this in the backlog" |
| **Slack** | Send message, post to channel, DM summary | "share to Slack", "send summary to #eng" |
| **GitHub** | Create issue, add label, comment on PR | "open a GitHub issue for this" |
| **Google Docs** | Create doc from notes, append to existing doc | "save meeting notes to Docs" |

#### 3.3 — Action Extraction → Connector Link
**Goal:** Action items surfaced during the meeting get automatically offered to connectors.

- AI Participant already emits `action_items[]` during the meeting
- Phase 3 connects those items: *"Action: Priya to fix timeout → Create Jira ticket?"*
- Approval card appears in sidebar; user confirms and the ticket is created and linked back to the meeting

#### 3.4 — Post-Meeting Workflow Runner
**Goal:** After a meeting ends, run a configurable sequence of actions automatically.

Workflow steps (each shown as an approval card batch):
1. Generate notes *(already done — runs automatically)*
2. Extract action items → create Jira/Linear tickets *(new)*
3. Post summary to a Slack channel *(new)*
4. Create a follow-up calendar invite if needed *(new)*

User reviews the full batch, approves or skips individual steps, then confirms once.

#### 3.5 — Recurring Workflow Templates
**Goal:** User defines a template once; it runs automatically after every matching meeting type.

- Example: *"For every team standup: post summary to #standup, create Linear issues for blockers"*
- Stored as `WorkflowTemplate` in DB — linked to meeting type(s)
- Meeting type classifier (already built in `meeting_type_classifier.py`) gates which template applies
- Template editor in Settings — add/edit/delete templates, per meeting type

---

## Key Dependencies Between Phases

```
Phase 1 ──► Phase 2.1 (source attribution) — quick, backend already returns sources
Phase 1 ──► Phase 2.2 (meeting linking UI) — needs new endpoint + UI component
Phase 2.3 (memory panel) requires Phase 2.2 (linking) for full value
Phase 2.4 (team context) is independent — can be done in parallel with 2.1-2.3

Phase 3.1 (approval flow) ──► all of Phase 3 depends on this
Phase 3.2 (connector framework) ──► Phase 3.3 and 3.4 depend on this
Phase 3.3 and 3.4 can be built in parallel once 3.1 and 3.2 are done
Phase 3.5 (templates) comes last — depends on 3.3 and 3.4 being stable
```

---

## What to Build Next

The two highest-leverage items that unlock the most downstream work:

1. **Source attribution in chat UI** (Phase 2.1) — small change, big UX trust signal
2. **Human approval flow** (Phase 3.1) — unblocks all of Phase 3

Everything else in Phase 2 and 3 builds on top of those two.
