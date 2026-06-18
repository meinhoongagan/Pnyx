# Pnyx — Strategy, Differentiation & Build-vs-Buy

**Created**: June 2026
**Status**: Living document
**Audience**: Internal — founders, engineering, anyone deciding *whether* and *why* to keep building this
**Relationship to other docs**: This is the layer **above** [PRD.md](./architecture/PRD.md) (what we build) and [DESKTOP_PLAN.md](./DESKTOP_PLAN.md) (how we build the desktop app). It answers *why this exists, why us, and why build instead of buy*. Where the two views conflict, the PRD's [Reality vs Original Vision audit](./architecture/PRD.md) is the source of truth — this doc is consistent with it on purpose.

> **A note on numbers**: Dollar figures in this doc are pulled from [COST_ESTIMATION.md](./COST_ESTIMATION.md), which flags `gpt-5.4` / `gemini-3.5-flash` pricing as *estimated* (frontier models priced off the nearest known tier). Treat every cost claim as directional, not finance-grade. Verify on the provider dashboard before quoting externally.

---

## 1. Outcomes We're Trying to Achieve

Pnyx exists to fix two failures that every recurring meeting culture suffers from (stated in the [PRD](./architecture/PRD.md), restated here as outcomes, not features):

| # | Outcome | What "done" looks like |
|---|---------|------------------------|
| O1 | **No momentum lost mid-meeting** | A question gets answered from past context instantly; a zoned-out person catches up privately; "decided vs still-debating" is always visible — without anyone leaving the room or derailing the discussion. |
| O2 | **No context lost after the meeting** | Decisions, owners, and actions are captured as structured, searchable output — not scattered notes. "What did we decide last time?" is answerable in seconds. |
| O3 | **Corporate amnesia is eliminated** | Cross-meeting memory: past decisions and recurring topics surface automatically, so the same debate doesn't restart from zero next week. |
| O4 | **Works for *our* meetings** | Hindi / Hinglish / code-switched meetings transcribe well, India-region latency is low, and pricing is in ₹. This is a first-class outcome, not a localization afterthought. |
| O5 | **Near-zero friction to record** | Eventually: one click from a menubar icon, no bot to invite, no link to paste. Recording a meeting should cost the user a single gesture. |

These outcomes — not "transcription" — are the product. Transcription is table stakes; the moat is what happens *during* and *across* meetings.

---

## 2. Why We Went This Way (the honest arc)

The path here was **not** a straight line, and we should be candid about it because the detours taught us the constraints.

```
Meetily (desktop, single-user, privacy-first)
        │  forked
        ▼
"Google Docs for Meetings"  ──► web app, multi-user, real-time collaborative editing  (original vision)
        │  reality check (Jan 2026 audit)
        ▼
"Super-Powered Recorder"    ──► web app, single-host, AI assistance + post-hoc sharing  (what we actually have)
        │  cost + capability gaps
        ▼
Web + Desktop (Tauri wrapper) ──► native system-audio capture, menubar, no bot  (current direction)
```

**Three lessons drove each pivot:**

1. **Multi-user real-time collaboration was the wrong first bet.** CRDT/OT state sync was high-risk, and the PRD audit found that ~95% of users just want *better notes* — not another live tool to babysit during a meeting. We collapsed to a single-host recorder and got value out the door faster.

2. **Pure web hit a hard ceiling.** The browser can't capture system audio, so online meetings (Zoom/Meet/Teams) forced us onto Recall.ai bots — which cost money per hour and add a bot-reliability surface we have to babysit ([recall-bot-robustness], [recall-api-gotchas]). The web app stays, but a native desktop wrapper is the only way to capture system audio directly.

3. **Going back to desktop is not a reversal — it's a wrapper, not a rewrite.** Tauri loads the *same hosted Next.js app*. The desktop build reuses the entire streaming/reliability pipeline (`AudioStreamClient.ts`) unchanged and only swaps the *source* of audio frames. We get native capabilities without forking the product into two codebases. (Full mechanics in [DESKTOP_PLAN.md](./DESKTOP_PLAN.md).)

The throughline: **start where value is cheapest to ship, then add native capability only where the web genuinely can't reach.**

---

## 3. How We're Different From Competitors

The meeting-AI space is crowded (Otter, Fireflies, Fathom, Granola, tl;dv, Zoom AI Companion, Microsoft Copilot, and others). To avoid hand-waving, this section stays at the **category level we're confident about** and leads with what Pnyx concretely does — not with claimed competitor feature checklists.

### 3.1 Differentiators we can defend

| Dimension | Most incumbents | Pnyx |
|-----------|-----------------|------|
| **Online-meeting capture** | Bot joins the call (visible "Otter/Fireflies has joined"), per-hour cost, bot-reliability failure modes | Native **system-audio capture on desktop — no bot** (Tauri + ScreenCaptureKit/WASAPI). Bot path retained only for web users. |
| **Model control** | Cloud-only, vendor-locked model | **BYOK** + provider choice (OpenAI / Gemini / Groq / Ollama), with a local-model path. Users can run their own keys or self-host reasoning. |
| **Language** | English-first; Hindi/Hinglish is uneven | **Hindi/Hinglish/code-switch is a primary target** — ElevenLabs Scribe for accuracy, Groq failover, India-region (`ap-northeast-1`) for latency. |
| **In-meeting AI** | Passive "insights" / post-meeting summary | **AI Participant** — a persona-driven, *active* member (Facilitator / Advisor / Chairperson + custom Markdown skill files) that surfaces role-specific intelligence live, not a fixed list of insight chips. See [AI_PARTICIPANT_ARCHITECTURE](./architecture/AI_PARTICIPANT_ARCHITECTURE.md). |
| **Memory** | Per-meeting notes | **Cross-meeting context** — vector search surfaces past decisions and recurring topics into the live meeting. |
| **Pricing / market** | USD, Western-SMB defaults | **₹ credit packs**, tuned for India-first cost structure. |
| **Provenance** | Closed SaaS | Forked from **Meetily** (open-source, 7k+ stars) — we own the stack end-to-end. |

### 3.2 Where we are *not* trying to win

Being honest about non-goals is itself strategy (from the PRD):
- We are **not** a conferencing tool (not Zoom/Teams/Meet) — we augment meetings, we don't host them.
- We are **not** chasing real-time collaborative editing (the abandoned "Google Docs for Meetings" bet).
- Mobile is out of scope.

The single sharpest wedge, if we pick one: **the best meeting assistant for Hindi/Hinglish on-site and online meetings, with no bot and no model lock-in.** That's a combination no incumbent is optimizing for.

> ⚠️ **On competitor specifics**: Do not quote competitor pricing or feature lists from memory in external material — they change and we'll be wrong. The defensible claims are *categorical* (bot vs native capture, cloud-only vs BYOK/local, English-first vs Hindi-first). If precise competitive intel is needed for a deck, do fresh primary research.

---

## 4. Build vs Buy

There are **two separate decisions** here, and collapsing them is the classic mistake. Keep them apart.

### 4.1 Product level — build Pnyx vs adopt Otter/Fireflies/Granola

**Why not just buy/resell an incumbent?**

| Reason | Detail |
|--------|--------|
| **Language fit** | The incumbents are English-first. Our core market is Hindi/Hinglish meetings. This is the single hardest thing to retrofit onto someone else's product — we can't tune their models or pipeline. |
| **Economics & control** | Per-seat SaaS pricing in USD doesn't map to ₹ credit packs and India-first margins. We control the cost levers (model choice, BYOK, native capture vs bot) only if we own the stack. |
| **Differentiated AI layer** | The AI Participant (persona/skill-file driven) and cross-meeting memory are *our* product surface. Buying a transcription product and bolting AI on top would mean rebuilding exactly the parts that differentiate us anyway. |
| **Head start** | Forking Meetily (mature, open-source) gave us ~60–70% of the plumbing for free. We are not building transcription from scratch — we're building the layer above it. |

**When buying would have won (and could still):** if we only needed English transcription + generic summaries for a Western SMB, building would be indefensible — Otter/Fireflies do that well and cheaply. We're building because our *specific* outcomes (O4 language, O5 no-bot capture, AI Participant) aren't on anyone's roadmap.

### 4.2 Component level — build native capture vs buy Recall.ai

This is itself a **buy → build** migration, and it's the economic heart of the desktop plan.

- **Today (buy)**: Online meetings use **Recall.ai** bots — ~$0.51/hr all-in (bot fee + Deepgram), plus a bot-reliability surface we maintain ([recall-bot-robustness]). Fast to ship, zero native code, but it's a recurring per-meeting cost and an external dependency.
- **Tomorrow (build)**: Desktop native capture (ScreenCaptureKit on macOS, WASAPI loopback on Windows) records the same online meeting at **$0 Recall cost** — saving ~$0.50–1.00/meeting — and removes the bot failure modes entirely.
- **Why build *now* and not earlier**: native capture only pays off once we have a desktop shell. The Tauri wrapper (Phase 1) unlocks it; before that, the bot was correctly the right buy.
- **Why keep both**: web users (no install) still get the bot. We don't strand them. Desktop is the cost-optimized path, not the only path.

**Net of the two decisions**: buy the commodity (transcription primitives, Recall while web-only), build the differentiators (AI Participant, cross-meeting memory, native no-bot capture, Hindi-first quality).

---

## 5. Risks & Honest Counterarguments

A strategy doc that only lists strengths is marketing. The real risks:

1. **Frontier-model cost is unverified.** Our headline savings assume `gpt-5.4`/`gemini-3.5-flash` pricing we haven't confirmed. If real pricing is 2–3× our estimate, the in-meeting AI economics shift. Mitigation: Phase 0 already moves defaults toward cheaper models; insights are short chips where quality barely differs.
2. **Desktop is a real maintenance surface.** Code signing, notarization, auto-update, per-OS audio backends (Phase 7) are ongoing cost. If desktop adoption is low, the web+bot path alone may be the pragmatic answer.
3. **Incumbents can add Hindi.** Our language moat is defensible *today* but not permanent. The compounding moat is the AI Participant + cross-meeting memory layered on top of language fit — harder to copy than transcription quality.
4. **We pivoted twice already.** Discipline matters: the non-goals in the PRD exist to stop the next "wouldn't it be cool if" detour. Build the wedge, not the platform.

---

## 6. One-Paragraph Summary

Pnyx fixes lost momentum *during* meetings and lost context *after* them, aimed squarely at Hindi/Hinglish on-site and online meetings — a market the English-first incumbents aren't optimizing for. We got here by shipping value cheaply first (forking open-source Meetily, single-host web recorder) and adding native capability only where the web genuinely can't reach (system-audio capture via a Tauri desktop wrapper). We **buy the commodity** (transcription primitives; Recall.ai bots while web-only) and **build the differentiators** (the persona-driven AI Participant, cross-meeting memory, native no-bot capture, and India-first language + pricing). The sharpest version of the bet: *the best no-bot, model-flexible meeting assistant for Hindi/Hinglish meetings.*

---

*Cross-references: [PRD.md](./architecture/PRD.md) · [DESKTOP_PLAN.md](./DESKTOP_PLAN.md) · [COST_ESTIMATION.md](./COST_ESTIMATION.md) · [AI_PARTICIPANT_ARCHITECTURE.md](./architecture/AI_PARTICIPANT_ARCHITECTURE.md)*
</content>
</invoke>
