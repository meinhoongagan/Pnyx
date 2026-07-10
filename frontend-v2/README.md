# Pnyx Desktop App

The current, actively developed Pnyx client — a React app wrapped in a Tauri 2
desktop shell (macOS/Windows). See the [root README](../README.md) for what Pnyx does
and how this fits into the overall architecture.

> `frontend/` (Next.js) elsewhere in this repo is the legacy, pre-desktop-migration
> client. This directory is the one to build on.

## Stack

React 19 + TypeScript, Vite, TanStack Router + TanStack Query for routing/data, Tailwind
CSS 4, Tauri 2 (Rust) for the native shell.

## Running it

```bash
bun install

# desktop app (native window, hot reload)
bun run tauri:dev

# or just the web UI, no desktop wrapper — served on :3118
bun run dev
```

Requires a running backend (see [`../backend/README.md`](../backend/README.md)). Point
the app at your backend URL via the environment configuration used at build time.

## Building

```bash
bun run tauri:build   # → src-tauri/target/release/bundle/
```

macOS builds work directly from macOS. Windows builds require a Windows host or CI
(Tauri has no practical cross-compile path) — see
[`src-tauri/README.md`](src-tauri/README.md) for details.

## Structure

```
src/routes/       TanStack Router routes — home, login, recording, meeting detail,
                   settings, overlay window, OAuth callback
src/components/    Feature components (recording, notes, chat, settings, sidebar)
src/lib/           Client-side logic — including E2EE key management
                   (key_manager.ts, key_sync.ts, decryption.worker.ts)
src-tauri/         Rust/Tauri desktop shell — deep-link OAuth callback, notifications,
                   auto-updater, system tray
```

## Notable features implemented here

- **Live recording UI** streaming audio to the backend and rendering partial/final
  transcripts in real time.
- **Notes UI** with a chat panel to ask questions about a meeting and evidence/citation
  links back to the source transcript.
- **An overlay window** — a separate always-on-top Tauri window, for surfacing live
  context without switching away from a call.
- **Opt-in end-to-end encryption**: client-side key generation and sync, with
  decryption performed in a Web Worker so the main thread never blocks on it.
- **OS-level integration**: system tray, native notifications, `pnyx://` deep links for
  completing OAuth outside the app's webview, and auto-updates via GitHub Releases.
