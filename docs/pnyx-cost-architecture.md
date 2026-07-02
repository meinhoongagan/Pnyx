# Pnyx — Cost Analysis & Architecture Decisions

**Version:** 0.1.1  
**Date:** July 2026  
**Audience:** Internal Engineering

---

## 1. Per-Meeting Cost Breakdown

All figures are based on a **60-minute meeting** at pay-as-you-go rates with no volume discounts applied.

### 1.1 Transcription — Deepgram Nova-3 (Real-Time Streaming)

Deepgram Nova-3 is the real-time transcription provider. Audio is streamed as raw PCM from the desktop client to the backend via WebSocket, and Deepgram returns word-level transcripts with speaker diarization.

| Metric | Value |
|---|---|
| Model | Nova-3 Multilingual |
| Rate | $0.0059 / minute |
| 60-minute meeting | **$0.354** |
| Latency | < 500 ms (real-time streaming) |

Deepgram is the dominant cost driver — roughly **95% of the total bill per meeting**.

---

### 1.2 Notes Generation — LLM Gateway (Gemini → OpenAI Fallback)

Notes generation runs as a background task after the meeting ends. The pipeline has two stages:

**Stage 1 — Extraction (6 parallel passes × N topic segments)**

The transcript is segmented by topic, then six specialized extraction passes run in parallel across every segment. Each pass is a focused prompt targeting a specific information type (decisions, action items, risks, open questions, metrics, context).

| | Detail |
|---|---|
| Provider | GPT-4o-mini (primary) → Gemini 2.5 Flash (fallback) |
| Token estimate per pass | ~1,500 in / ~300 out |
| Passes per 1-hr meeting | ~6 passes × ~3 segments + 1 narrative pass = ~19 LLM calls |
| Total tokens (extraction) | ~29K in / ~6K out |
| Cost at GPT-4o-mini rates ($0.15/$0.60 per M) | **~$0.008** |

**Stage 2 — Synthesis (1–2 passes)**

Extracted facts are merged and passed through a synthesis prompt that produces the final structured notes document (executive summary, decisions, action items, meeting narrative, etc.).

| | Detail |
|---|---|
| Provider | Gemini 2.5 Flash (primary) → GPT-4o (fallback) |
| Token estimate | ~17K in / ~3K out |
| Cost at Gemini 2.5 Flash rates ($0.15/$0.60 per M) | **~$0.004** |

**Meeting-type classification** (routes to the right notes template) adds a negligible ~$0.001.

---

### 1.3 Chat / Q&A (per question, post-meeting)

| | Detail |
|---|---|
| Provider | Gemini 2.5 Flash (primary) → GPT-4o (fallback) |
| Cost per question | ~$0.002–$0.005 |

This is entirely user-driven; it does not apply to every meeting.

---

### 1.4 Summary Table

| Component | Provider | Cost / 60-min meeting |
|---|---|---|
| Real-time transcription | Deepgram Nova-3 | **$0.354** |
| Notes extraction (6 passes) | GPT-4o-mini → Gemini 2.5 Flash | **$0.008** |
| Notes synthesis | Gemini 2.5 Flash → GPT-4o | **$0.004** |
| Meeting-type classification | OpenAI → Gemini | **$0.001** |
| **Total** | | **~$0.37 / hour** |

> **Note:** The fallback chain (Gemini → GPT-4o for synthesis) would cost ~$0.15 instead of $0.004 for the synthesis stage, raising the total to ~$0.52/hr in a degraded scenario. Under normal operation, Gemini 2.5 Flash keeps LLM costs at approximately one cent per meeting.

---

## 2. Why Audio Recording Was Removed from the Notes Pipeline

An earlier version of the pipeline persisted a raw audio file (WAV/compressed) for each meeting and fed that file into the notes generation step. This approach was evaluated and subsequently removed for the following reasons.

### 2.1 The Transcript Is Semantically Complete

The notes pipeline requires **meaning**, not acoustics. By the time notes generation begins, a high-quality, word-level transcript with speaker labels already exists — produced in real time by Deepgram during the meeting itself. Feeding raw audio on top of a complete transcript provides no additional semantic signal; the information content is identical.

Audio captures tone and prosody, but no current notes model (Gemini, GPT-4o-mini, or otherwise) has a multimodal audio-to-notes path that meaningfully outperforms text-to-notes on the kind of structured extraction this pipeline performs (decisions, action items, open questions, risks). Re-introducing audio would add cost and latency with no measurable improvement in output quality.

### 2.2 Storage Cost

A one-hour meeting produces approximately **100–200 MB of raw PCM audio** or ~20–30 MB compressed (Opus/AAC). At scale, persisting audio for every meeting creates non-trivial storage costs and data retention obligations. The transcript, by comparison, is a few kilobytes of text and retains all the information needed for every downstream pipeline stage.

### 2.3 Latency Impact

Loading, decoding, and chunking an audio file before invoking a model adds **5–30 seconds of blocking pre-processing** before the first LLM call can begin. This directly delays how quickly notes appear after the user stops recording. The current pipeline starts notes generation within seconds of the meeting ending because it operates entirely on the already-available transcript.

### 2.4 Pipeline Fit

The notes pipeline is structured around text: topic segmentation, per-segment extraction, and structured synthesis. Each stage accepts and returns JSON or plain text. Inserting an audio file would require a separate transcription step (either a second Deepgram call or Whisper), duplicating work that was already done in real time, and the resulting transcript would be identical to the one already stored.

---

## 3. Provider Fallback Architecture

The LLM gateway uses a per-task provider chain with automatic failover and a circuit breaker. If the primary provider returns a rate-limit error, model-not-found error, or consecutive failures, the gateway immediately falls through to the next provider in the chain without surfacing an error to the user.

```
Task: notes
  → Gemini 2.5 Flash  (primary)
  → GPT-4o            (fallback)

Task: notes_extract
  → GPT-4o-mini       (primary)
  → Gemini 2.5 Flash  (fallback)

Task: chat
  → Gemini 2.5 Flash  (primary)
  → GPT-4o            (fallback)

Task: classify
  → GPT-4o-mini       (primary)
  → Gemini 2.5 Flash  (fallback)
```

This ensures notes and chat continue to work even during a partial provider outage, with the only observable difference being a moderate cost increase on the fallback path.

---

*All pricing sourced from provider public rate cards as of July 2026. Costs do not include infrastructure (compute, Postgres, network egress).*
