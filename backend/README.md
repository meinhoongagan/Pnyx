# Pnyx Backend

FastAPI service powering Pnyx: real-time meeting transcription, AI-generated notes, a
RAG chatbot over meeting history, a live AI meeting participant, and orchestration of
the Recall.ai bot that joins Zoom/Google Meet/Microsoft Teams calls on your behalf.

See the [root README](../README.md) for the overall product and architecture. This
document covers running and understanding the backend specifically.

## Quickstart (Docker)

```bash
cp .env.example .env   # fill in the keys you need — see comments in the file
docker compose up --build
```

This starts Postgres, Redis, the API (`:5167`), a Celery worker, and Celery beat
(scheduled jobs like the weekly credit reset and calendar reminders). API docs are
served at `http://localhost:5167/docs`.

For a non-Docker local setup — including why Python 3.11 specifically is required —
see [`README.dev.md`](README.dev.md).

## What's in here

| Area | Where | What it does |
|---|---|---|
| Real-time transcription | `app/services/audio/` | VAD → rolling audio buffer → cloud ASR (Groq Whisper / Deepgram / ElevenLabs, with fallback) → speaker alignment/diarization → partial/final transcript events over WebSocket |
| Notes generation | `app/services/notes/` | Segments a transcript by topic, extracts structured facts, classifies the meeting type, and synthesizes notes against a structure suited to that type (not one generic template) |
| Chat / RAG | `app/services/chat/` | Tiered retrieval — current topic → current meeting → linked meetings → workspace-wide vector search (pgvector) → live web search — feeding a streamed LLM answer |
| AI meeting participant | `app/services/ai_participant.py`, `app/skills/ai_participant/` | A live `pydantic-ai` agent that observes an in-progress meeting and can surface things worth flagging, driven by configurable persona/behavior cards |
| Recall.ai bot orchestration | `app/services/recall/` | Spawns a meeting bot, verifies webhooks (HMAC), tracks quota, reconciles bots stuck due to missed webhooks |
| Auth | `app/core/security.py`, `app/api/deps.py` | Google OAuth JWT verification, optional domain allowlist, admin allowlist |
| RBAC | `app/core/rbac.py` | Ownership-based access control per meeting |
| Credits / billing | `app/services/credit_manager.py`, `app/services/ledger_service.py` | Atomic credit deduction across free/bonus/purchased pools (Redis Lua script, Postgres as source of truth) |
| Encryption | `app/services/encryption_service.py`, `app/core/encryption.py` | Opt-in zero-knowledge E2EE for meeting content (client-held keys) plus server-side Fernet encryption for stored secrets |
| Vector search | `app/vector_store.py` | pgvector-backed embeddings (`sentence-transformers`) for cross-meeting semantic search |
| LLM gateway | `app/services/llm_gateway.py` | Multi-provider LLM calls with fallback chains and circuit breakers — built after real outages caused by a single provider going down |
| Calendar | `app/services/calendar/` | Google Calendar OAuth + automated pre-meeting reminder emails |
| Background jobs | `app/tasks/`, `celery_app.py` | Celery + Celery Beat for scheduled/async work (credit resets, notes generation, calendar reminders) |

## Database

PostgreSQL, with schema evolution tracked as sequential SQL migrations in
`app/migrations/`. `pgvector` is used directly in Postgres for embeddings —
there's no separate vector database.

## Configuration

All configuration is environment variables — see [`.env.example`](.env.example) for
the full list grouped by feature area, with comments on what's required vs optional.
You do not need every integration configured to run the app; at minimum you need a
database connection, one LLM provider key, and one transcription provider key.

## Deployment

Multiple Dockerfiles exist for different targets (`Dockerfile` for the standard app
image, `Dockerfile.server-cpu`/`Dockerfile.server-gpu` for self-hosted transcription
variants). `docker-compose.prod.yml` and `cloudbuild.yaml` reflect the current
production deployment target (Google Cloud Run + Postgres).
