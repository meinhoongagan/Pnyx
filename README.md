<div align="center">

# Pnyx

**An AI meeting co-pilot that joins your calls, takes real notes, and remembers everything so you don't have to.**

<img src="https://img.shields.io/badge/License-MIT-blue" alt="License">
<img src="https://img.shields.io/badge/Backend-FastAPI-009688" alt="Backend">
<img src="https://img.shields.io/badge/Desktop-Tauri%202-24C8DB" alt="Desktop">
<img src="https://img.shields.io/badge/Status-Pre--release-orange" alt="Status">

</div>

## Why this exists

Most "meeting note-taker" products stop at transcription: they hand you a wall of text and call it done. In practice, that text is only useful if someone reads it — and by the third meeting of the day, nobody does. The actual problems people have with meetings are:

- **You zone out for five minutes and lose the thread.** Nobody wants to interrupt to ask "wait, what did we decide?"
- **Decisions and action items get made verbally and never written down anywhere durable.**
- **Context from three meetings ago is gone** the moment the call ends — there's no way to ask "didn't we already discuss this?" without manually re-reading old transcripts.
- **Existing tools are either desktop-only and can't join a Zoom/Meet/Teams call on your behalf, or web-only and can't sit quietly in a physical meeting room.**

Pnyx is built to close that gap: it produces meeting notes worth reading (not just a transcript dump), lets you ask questions about a meeting *while it's still happening*, and keeps a searchable memory across meetings so decisions don't evaporate.

## What it does

- **Joins meetings for you.** Point Pnyx at a Zoom/Google Meet/Microsoft Teams link and a bot (via [Recall.ai](https://www.recall.ai/)) joins, records, and streams audio back for live transcription — no browser extension or desktop capture required for online calls.
- **Also works in the room.** For in-person meetings, the desktop app (or a browser tab) captures the room mic directly and streams it through the same real-time pipeline.
- **Real-time, multilingual transcription.** Continuous audio is chunked, run through voice-activity detection, and sent to cloud ASR (Groq Whisper by default, with Deepgram and ElevenLabs as alternate/fallback providers), with auto language detection tuned for Hindi/English (Hinglish) code-switching.
- **Notes that read like a human wrote them**, not a transcript summary: the pipeline segments the conversation by topic, extracts structured facts, classifies the kind of meeting it was (standup, 1:1, planning, etc.), and synthesizes notes against a structure suited to that meeting type — not a single generic template for everything.
- **An optional AI participant** that can quietly observe a live meeting and surface things worth flagging (an unresolved question, a decision nobody confirmed, a long stretch with no progress) based on configurable behavior/persona cards — advisor, facilitator, chairperson, or a fully custom one you write.
- **Ask questions during or after a meeting.** A RAG chatbot answers from a tiered evidence pipeline: the current discussion topic, the full current-meeting transcript, linked related meetings, a vector search (pgvector) across your entire meeting history, and — if all else fails — a live web search, so the assistant will tell you when it doesn't know rather than confidently guessing.
- **Cross-meeting memory.** Meetings can be linked, and past decisions/discussions surface automatically in relevant later conversations instead of staying siloed per-meeting.
- **Calendar-aware reminders.** A companion Chrome extension reads your Google Calendar and reminds you shortly before an in-room meeting starts (online meetings are handled by the bot joining directly, so no reminder is needed there).
- **Zero-knowledge end-to-end encryption**, opt-in per user: meeting content is encrypted client-side (AES-256-GCM + ECC key wrapping) so the server stores data it cannot itself read.
- **Runs as a native desktop app** (Tauri, macOS/Windows) with system tray, notifications, and OS-level deep links for auth — not just a browser tab you have to keep open.

## Architecture

```
┌────────────────────────────┐      ┌──────────────────────────────┐
│  Desktop App (Tauri)        │      │  Recall.ai Bot                │
│  React + TanStack Router    │      │  (joins Zoom / Meet / Teams)  │
│  • Room-mic capture          │      │  • Records & streams audio    │
│  • Live notes & chat UI      │      └───────────────┬────────────────┘
│  • Overlay window            │                      │ webhook (HMAC-verified)
└──────────────┬───────────────┘                      │
               │ WebSocket (audio + live transcript)   │
               ▼                                       ▼
┌──────────────────────────────────────────────────────────────────────┐
│  Backend — FastAPI                                                   │
│                                                                       │
│  Audio pipeline:  VAD → rolling buffer → cloud ASR                   │
│                   (Groq Whisper / Deepgram / ElevenLabs, w/ fallback)│
│                   → speaker alignment/diarization                    │
│                                                                       │
│  Notes pipeline:  segment by topic → extract facts →                 │
│                   classify meeting type → synthesize → validate      │
│                                                                       │
│  Chat / RAG:      reformulate query → classify intent →              │
│                   tiered evidence retrieval → streamed answer        │
│                                                                       │
│  AI participant:  live pydantic-ai agent, persona-driven,            │
│                   deterministic guardrails on top of LLM output      │
│                                                                       │
│  Also:  auth (Google OAuth) · RBAC · credits/billing · calendar      │
│         integration · E2EE · analytics · Celery background jobs      │
└───────────────┬───────────────────────┬──────────────────────────────┘
                │                       │
                ▼                       ▼
      ┌─────────────────┐     ┌──────────────────┐
      │ PostgreSQL       │     │ Redis             │
      │ + pgvector        │     │ (queues, cache,   │
      │ (meetings, notes, │     │  credit ledger,   │
      │  embeddings)       │     │  pub/sub)          │
      └─────────────────┘     └──────────────────┘
```

A **Chrome extension** sits alongside this as a lightweight calendar-reminder utility — it doesn't do audio capture; that's handled by the desktop app (in-room) or the Recall.ai bot (online calls).

## Tech stack

| Layer | Technology |
|---|---|
| Desktop app | React 19, TypeScript, Vite, TanStack Router/Query, Tailwind CSS, Tauri 2 (Rust shell) |
| Backend API | Python, FastAPI, Pydantic v2, WebSockets |
| AI / LLM | `pydantic-ai`, with Anthropic, OpenAI, Google Gemini, and Groq as interchangeable providers behind a fallback-aware gateway |
| Transcription | Groq Whisper (primary), Deepgram / ElevenLabs (fallback), custom VAD |
| Database | PostgreSQL with `pgvector` for semantic search |
| Background jobs | Celery + Redis (also used for caching and pub/sub) |
| Meeting bot | [Recall.ai](https://www.recall.ai/) for joining Zoom/Meet/Teams |
| Browser companion | Chrome extension (Manifest V3) |
| Deployment | Docker, targeting Google Cloud Run |

## Project structure

```
backend/          FastAPI service — transcription, notes, chat/RAG, AI participant,
                   Recall.ai bot orchestration, auth, credits, calendar, E2EE
frontend-v2/       Current desktop app (Tauri + React + Vite) — actively developed
frontend/          Legacy Next.js web client, superseded by frontend-v2 — kept for
                   reference, not the app to build on
chrome-extension/  Calendar-reminder browser extension (Manifest V3)
pnyx-docs/         Architecture notes, feature specs, and design docs
docs/              Misc supplementary docs
```

> **If you're building on this repo:** use `frontend-v2/`, not `frontend/`. The Next.js
> client under `frontend/` predates the move to a Tauri desktop app and is not
> where active development happens.

## Getting started

### Backend

```bash
cd backend
cp .env.example .env        # fill in your API keys (see below)
docker compose up --build   # Postgres, Redis, API, Celery worker/beat
```

The API is served at `http://localhost:5167` (interactive docs at `/docs`).

For a non-Docker local setup (Python 3.11 required), see [`backend/README.dev.md`](backend/README.dev.md).

You'll need your own API keys for at least one LLM provider (Anthropic, OpenAI, Gemini, or Groq) and one ASR provider (Groq is the default). Optional integrations — Recall.ai (meeting bot), Google OAuth (auth/calendar), GCP Cloud Storage — are only required if you want those specific features.

### Desktop app

```bash
cd frontend-v2
bun install
bun run tauri:dev
```

This launches the native desktop shell against your local backend. To run just the web UI without the desktop wrapper, use `bun run dev` (served on port 3118).

### Chrome extension

See [`chrome-extension/README.md`](chrome-extension/README.md) for sideloading instructions.

## Documentation

Deeper architecture notes, feature design docs, and implementation plans live in [`pnyx-docs/`](pnyx-docs/).

## Contributing

Contributions are welcome — see [`CONTRIBUTING.md`](CONTRIBUTING.md) for the workflow.

## License

MIT — see [`LICENSE.md`](LICENSE.md).

## Acknowledgments

Pnyx started as a fork of [Meetily](https://github.com/Zackriya-Solutions/meeting-minutes) by Zackriya Solutions and has since diverged substantially — real-time cloud transcription, a Recall.ai-based meeting bot, an AI meeting participant, RAG-based chat over meeting history, and a Tauri desktop app were all built on top of that starting point. Thanks to the Meetily team for the foundation.
