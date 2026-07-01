# Pnyx UI Migration Plan
## Next.js → Vite + React + TanStack + coss.com/ui

**Status:** In Progress  
**Started:** June 18, 2026  
**Goal:** Granola-inspired UI with live AI insights, collapsible transcript, and past-meeting AI chat

---

## Stack

| Layer | Technology |
|-------|-----------|
| Desktop shell | Tauri (unchanged — Rust audio capture stays) |
| Frontend framework | Vite + React 18 + TypeScript |
| Package manager | Bun |
| Routing | TanStack Router |
| Data fetching | TanStack Query |
| UI components | coss.com/ui |
| Styling | Tailwind CSS |
| Backend | FastAPI on `http://localhost:5167` (unchanged) |

---

## Screens

### Screen 1 — Home
- Left sidebar: meeting list grouped by date, search, user avatar, settings icon
- Main: empty state with animated logo, Start Meeting button, Import Recording link
- Calendar preview: next upcoming meeting shown above the button
- **AI Chat panel**: "Ask about past meetings" input at bottom of main area

### Screen 2 — Recording (Active Meeting)
- Left sidebar: same as home, current meeting highlighted with red pulsing dot
- Center: live transcript with speaker labels, **collapsible** via toggle button
- Center bottom: scratchpad ("My Notes") — always visible even when transcript collapsed
- Right panel: AI Insights cards (Decision/Risk/Action Item/Open Question) with colored left borders
- Right panel bottom: **"Ask AI" input** for mid-meeting questions

### Screen 3 — Post-Meeting Notes
- Left sidebar: same
- Main document (max-width 780px, centered): title, date/duration, participants
- Tabs: Notes | Transcript | Insights
- Notes tab: Executive Summary (AI, gray), Key Decisions (with WHY), Action Items (checkboxes + owner), Open Questions, Risks (severity badges)
- Right panel: "Ask Pnyx" chat — query this specific meeting
- Top right: Copy + Share buttons

### Screen 4 — Settings
- Accessible from sidebar footer settings icon
- Tabs: Audio, Transcription, AI, Account, Billing

---

## Route Tree

```
__root (AppShell — sidebar always mounted)
  ├── /                    → Home
  ├── /meeting/$meetingId  → Meeting layout
  │     ├── /              → Notes view (post-meeting)
  │     ├── /transcript    → Full transcript
  │     └── /insights      → AI insights tab
  ├── /recording           → Active recording view
  └── /settings            → Settings
```

---

## Design Reference

Design files in Claude Design project `008155fa-6ef9-46a1-bcc9-02adedc2a52c`:
- `Pnyx.dc.html` — Home screen
- `Pnyx Recording.dc.html` — Recording screen
- `Pnyx Notes.dc.html` — Post-meeting notes

Colors:
- Background: `#0f0f0f`
- Sidebar: `#1a1a1a`
- Accent: `#7d6bff` (indigo/violet)
- AI panels: `rgba(28,26,38,0.55)` with `backdrop-filter: blur(24px)`
- AI text (gray): `#a0a0a0`
- User text (white): `#fff`

---

## Implementation Phases

### Phase 1 — Scaffold ✅ DONE
- [x] Created `frontend-v2/` with Vite + React 18 + TypeScript using Bun
- [x] Installed TanStack Router v1, TanStack Query v5, Tailwind v4, lucide-react
- [x] Configured TanStack Router with file-based routes + Vite plugin (auto-generates routeTree.gen.ts)
- [x] Route tree: `/`, `/recording`, `/meeting/$meetingId`, `/settings`
- [x] AppShell layout with persistent Sidebar
- [x] Global styles, animations, CSS variables
- [x] Clean build + dev server on port 3119
- [ ] Wire into Tauri shell (update `tauri.conf.json` devUrl + build distDir) — do when ready to test in desktop app

### Phase 2 — Shared Shell ✅ DONE (built alongside Phase 1)
- [x] `Sidebar` component: logo, traffic lights, search, meeting list grouped by date, settings footer
- [x] `useMeetings()` TanStack Query hook polling `/get-meetings` every 30s
- [x] Active route highlighting, purple dot for meetings with insights
- [x] Settings icon routes to `/settings`

### Phase 3 — Home Screen ✅ DONE
- [x] Floating animated logo, "Start Meeting" button, "Import Recording" link
- [x] Calendar preview pill (next event from backend)
- [x] AI chat panel at bottom: "Ask about past meetings" input + conversation

### Phase 4 — Recording Screen ✅ DONE (UI complete, backend wiring in next phase)
- [x] Recording header: red pulsing dot, live timer, Stop button
- [x] Live transcript panel with speaker color-coding
- [x] Collapse/expand toggle for transcript
- [x] Scratchpad ("My Notes") always visible below transcript
- [x] AI Insights right panel: Decision/Risk/Action/Open Question cards with colored borders + fade-in
- [x] Ask AI input at bottom of insights panel
- [ ] Wire Tauri audio IPC → WebSocket → backend (Phase 4 backend wiring)
- [ ] Wire WebSocket transcript events → transcript list (Phase 4 backend wiring)

### Phase 5 — Post-Meeting Notes Screen ✅ DONE (UI complete)
- [x] Meeting title, date/duration, participants chips
- [x] Notes/Transcript/Insights tabs
- [x] Executive Summary (gray, AI chip), Key Decisions (with WHY), Action Items (checkboxes + owner + due date), Open Questions, Risks (severity badges)
- [x] "Ask Pnyx" collapsible chat right panel
- [x] Copy + Share buttons

### Phase 6 — Settings + Polish ⬅ NEXT
- [ ] `AppShell` layout component (sidebar always mounted)
- [ ] `Sidebar` component: logo, search, meeting list grouped by date, footer nav
- [ ] TanStack Query hooks: `useMeetings()`, `useSession()`
- [ ] Active route highlighting in sidebar
- [ ] Settings icon → `/settings` route

### Phase 3 — Home Screen
- [ ] Empty state with floating animated logo
- [ ] "Start Meeting" button (triggers recording)
- [ ] "Import Recording" link
- [ ] Calendar preview pill (next event from backend)
- [ ] AI chat panel: "Ask about past meetings" input + response area

### Phase 4 — Recording Screen
- [ ] Recording header: red pulsing dot, timer, meeting title, Stop button
- [ ] Live transcript panel: speaker labels, auto-scroll, **collapse/expand toggle**
- [ ] Scratchpad ("My Notes") — always visible
- [ ] AI Insights right panel: Decision / Risk / Action / Open Question cards with fade-in
- [ ] "Ask AI" input at bottom of insights panel
- [ ] Wire Tauri audio IPC (`channel.onmessage` → WebSocket → backend)
- [ ] Wire WebSocket transcript events → transcript list
- [ ] Wire AI participant events → insights cards

### Phase 5 — Post-Meeting Notes Screen
- [ ] Meeting title (editable), date/duration, participants chips
- [ ] Notes / Transcript / Insights tabs (TanStack Router nested routes)
- [ ] Executive Summary block (gray, AI chip)
- [ ] Key Decisions section (with WHY line)
- [ ] Action Items section (checkboxes, owner, due date)
- [ ] Open Questions section
- [ ] Risks section (severity badges)
- [ ] "Ask Pnyx" chat right panel
- [ ] Copy button (copies full notes to clipboard)
- [ ] Share button

### Phase 6 — Settings + Polish
- [ ] Settings route with tabs (Audio, Transcription, AI, Account)
- [ ] Feedback tab in settings
- [ ] Page transitions (fade/slide)
- [ ] Scrollbar styling
- [ ] Error boundaries
- [ ] Loading skeletons for meeting list and notes

---

## Key Design Decisions

1. **Keep Tauri, drop Next.js** — audio capture in Rust is already working; Vite replaces Next.js as the web layer only
2. **No SSR** — Tauri serves static files locally, SSR adds zero value and slows cold start
3. **TanStack Query for all API calls** — replaces scattered `useEffect + fetch` with cached, auto-refreshing queries
4. **Collapsible transcript** — transcript takes up center space; collapsing it gives more room for scratchpad during active note-taking
5. **AI chat on home** — differentiator vs Granola; lets users query across all past meetings from the start screen
6. **Dual-color notes** — AI content in `#a0a0a0` gray, user content in `#fff` white, consistent across all screens

---

## Files to Migrate (from current frontend/)

| Current | New location | Notes |
|---------|-------------|-------|
| `src/lib/audio-streaming/` | `src/lib/audio/` | Keep as-is, just move |
| `src/lib/auth.ts` | `src/lib/auth.ts` | Keep |
| `src/lib/api.ts` | `src/lib/api/` | Wrap with TanStack Query hooks |
| `src/components/RecordingControls.tsx` | `src/components/Recording/` | Refactor into smaller pieces |
| `src-tauri/` | `src-tauri/` | Untouched — stays identical |

---

## Progress Log

| Date | Phase | What was done |
|------|-------|--------------|
| Jun 18, 2026 | Plan | Created this document, starting Phase 1 |
