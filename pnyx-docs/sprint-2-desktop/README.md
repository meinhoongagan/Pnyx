# Sprint 2 — Desktop

**Started**: June 2026
**Status**: Phase 0 in progress
**Scope owner**: Phases 0–2 (per current owner scope)

---

## What this folder is

Sprint 1 built the **web app**. Sprint 2 builds the **desktop app** (Tauri 2.x) — native system-audio capture, no Recall bot, menubar recording — while hardening what we already shipped.

This folder holds **phase-wise documentation**: one doc per phase that captures *what we set out to do, what we actually changed, and why*. We write the plan up front and append a **Change Log** as we implement, so the history is recoverable later without digging through git.

The master technical plan lives in [../DESKTOP_PLAN.md](../DESKTOP_PLAN.md). This folder is where each phase's execution is tracked. Where the two differ, **the per-phase doc here records the deviation and the reason.**

---

## Sprint-wide scope decisions (apply to all phases)

| Decision | Detail | Rationale |
|----------|--------|-----------|
| **Do NOT change LLM models** | Keep the current best-in-market models (gpt-5.4 for notes/insights, etc.). **Phase 0.1 and 0.2 of DESKTOP_PLAN.md are deferred.** | While building, we want to isolate the model as a *non-variable*. If quality issues appear, we must know they're from our code/pipeline — not a downgraded model. Cost-down (gpt-4o-mini / gemini-flash) is a **later, deliberate sprint** once outcomes are stable. |
| **Security is a first-class Phase 0 goal** | Full pass: LLM-side (prompt injection) through software-side (auth, webhooks, secrets, deps). | We're adding native capabilities and new attack surface (desktop, screenshots). Lock the foundation first. |
| **Keep refactor + version work** | `page.tsx` decomposition and Python 3.11 dev-env standardization stay in Phase 0. | De-risks the desktop-detection branch added in Phase 2 and removes "works locally, breaks in prod" defects. |

---

## Phases (this owner's scope: 0–2)

| Phase | Doc | Focus | Status |
|-------|-----|-------|--------|
| 0 | [PHASE_0_SECURITY_AND_HARDENING.md](./PHASE_0_SECURITY_AND_HARDENING.md) | Security hardening + refactor + dev-env (no model changes) | 🚧 In progress |
| 1 | _PHASE_1_TAURI_SCAFFOLDING.md_ (todo) | Tauri 2.x shell loading the hosted Next.js app | ⬜ Not started |
| 2 | [PHASE_2_MACOS_SYSTEM_AUDIO.md](./PHASE_2_MACOS_SYSTEM_AUDIO.md) | Native macOS system-audio + mic capture, no bot | 🚧 Code complete (cargo check clean); runtime verification pending |

Phases 3–7 (Windows audio, menubar, screen capture, drop-bot, distribution) remain in [../DESKTOP_PLAN.md](../DESKTOP_PLAN.md) and are out of this sprint's owner scope for now.

---

## Doc convention for each phase

Each `PHASE_N_*.md` follows the same shape:

1. **Goal** — one line.
2. **Scope & deviations** — what's in, what's cut vs DESKTOP_PLAN.md, and why.
3. **Work items** — grounded in actual files/line numbers, each with What / Why / Test.
4. **Change Log** — appended *as we implement* (date, commit, what changed, follow-ups). This is the durable record.
5. **Success criteria** — how we know the phase is done.
</content>
