# Pnyx Documentation

**Pnyx** is an AI meeting co-pilot: it joins meetings (via a Recall.ai bot for
Zoom/Meet/Teams, or the desktop app's mic capture for in-room meetings), transcribes
in real time, generates structured notes, and answers questions about your meeting
history through a RAG chatbot. This directory contains architecture notes, feature
specs, and implementation history.

> 📝 **Note**: Some documents below are historical/planning artifacts from earlier
> phases of the project and may describe features or architecture choices that have
> since changed — see the [root README](../README.md) for the current, accurate
> picture of the product and its architecture.

---

## 📚 Documentation Index

### 1. Roadmap & Phases (`/roadmap`)
Development timeline, implementation plans, and status reports.

*   **[Phase 1](./roadmap/PHASE_1.md)** - Web Audio Foundation
*   **[Phase 3](./roadmap/PHASE_3.md)** - AI Features
*   **[Phase 4](./roadmap/PHASE_4.md)** - Cross-Meeting Context
*   **[Phase 5](./roadmap/PHASE_5.md)** - Post-Meeting & Polish
    *   **[Implementation Plan](./roadmap/PHASE_5_IMPLEMENTATION.md)** - Detailed Stabilization Plan
    *   **[Stabilization](./roadmap/STABILIZATION_PLAN.md)** - Stabilization Strategy
*   **[Phase 6](./roadmap/PHASE_6.md)** - Import Recording (Completed)
*   **[Phase 7](./roadmap/PHASE_7.md)** - Context-Aware Chatbot (In Progress)
*   **[Phase 8](./roadmap/PHASE_8.md)** - Polish & Production (Planned)
*   **[Phase 9](./roadmap/PHASE_9.md)** - Calendar Integration & Workflow Automation (Planned)
*   **[Future Optimizations](./roadmap/FUTURE_OPTIMIZATIONS.md)**

### 2. Architecture & Design (`/architecture`)
High-level system design, choices, and core concepts.

*   **[PRD](./architecture/PRD.md)** - Product Requirements Document
*   **[Context-Aware Chatbot](./architecture/CONTEXT_AWARE_CHATBOT_WITH_SEARCH.md)** - RAG & Search Architecture
*   **[Chat Memory](./architecture/CHAT_MEMORY_ARCHITECTURE.md)** - Complete storage and memory system
*   **[Context Flow](./architecture/CONTEXT_FLOW_EXPLAINED.md)** - How meeting context search works
*   **[Database Choice](./architecture/DATABASE_CHOICE.md)** - Why SQLite/Postgres/Neon?
*   **[Architecture Deviation Log](./architecture/ARCHITECTURE_DEVIATION_LOG.md)** - Record of changes from original plan

### 3. Feature Specifications (`/features`)
Detailed technical specifications for specific features.

*   **[Auth & RBAC](./features/AUTH_AND_RBAC.md)** - Authentication & Role-Based Access Control
*   **[RBAC Spec](./features/RBAC_SPEC.md)** - Permissions specification
*   **[Diarization](./features/DIARIZATION_PLAN.md)** - Speaker identification strategy
*   **[VAD Integration](./features/TEN_VAD_INTEGRATION_PLAN.md)** - Voice Activity Detection
*   **[Meeting Notes](./features/MEETING_NOTES_GENERATION.md)** - AI Note Generation
*   **[Notes Grounding Rework](./features/NOTES_GROUNDING_REWORK_PLAN.md)** - Simpler grounding + diarized regeneration strategy
*   **[Catch Me Up](./features/CATCH_ME_UP.md)** - Real-time summaries
*   **[Chat Interface](./features/CHAT_BASED_NOTE_INTERFACE.md)** - Dynamic AI refinement of notes
*   **[Cross-Meeting Search](./features/CROSS_MEETING_SEARCH.md)** - Vector search deep dive
*   **[Ask AI Context](./features/ASK_AI_CONTEXT.md)** - Linked vs Global context
*   **[API Keys](./features/USER_PROVIDED_API_KEYS.md)** - User-provided keys (BYOK)
*   **[Vector DB Disablement](./features/VECTOR_DB_DISABLEMENT.md)** - Notes on temporary disablement (Jan 2026)

---

## 🗂️ Repository Structure

```
Pnyx/
├── pnyx-docs/                   # Documentation Root
│   ├── roadmap/                 # Phased Implementation Plans
│   ├── architecture/            # Design & System Specs
│   └── features/                # Individual Feature Specs
│
├── backend/                     # FastAPI backend
├── frontend-v2/                 # Desktop app (Tauri + React) — current client
├── frontend/                    # Legacy Next.js client (superseded)
└── chrome-extension/            # Calendar-reminder browser extension
```

---

## 🎯 Project Goals

### What Pnyx is

1. **A meeting bot that joins for you**
   - Recall.ai-based bot joins Zoom/Meet/Teams on invite
   - Desktop app captures room-mic audio for in-person meetings

2. **AI-powered notes, not raw transcripts**
   - Topic segmentation, fact extraction, meeting-type-aware note structure
   - Live AI participant that can flag unresolved questions or missing decisions

3. **Cross-meeting intelligence**
   - RAG chatbot over current + linked + workspace-wide meeting history
   - Link related meetings, surface past decisions instead of re-litigating them

See the [root README](../README.md) for the current, canonical description of the
product and its architecture.
