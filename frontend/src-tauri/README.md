# Pnyx Desktop (Tauri 2.x) — Phase 1 shell

This wraps the **existing hosted Next.js app** in a native desktop window. It does
**not** bundle a static build — Tauri loads a URL (the locked "remote URL" approach,
because NextAuth server routes + middleware make static export impossible).

- `build.devUrl` / `build.frontendDist` → `http://localhost:3118` (your local Next dev server).
  For a production build, point these at the hosted domain instead.
- A trivial `ping` Rust command (`src/lib.rs`) + the `remote.urls` capability
  (`capabilities/default.json`) exist to prove IPC works from the remote-loaded page
  (the Phase 1 de-risk). From devtools: `window.__TAURI__.core.invoke('ping')` → `"pong"`.

## Run on macOS (development)
Prereqs: Rust toolchain (`rustup`), Xcode Command Line Tools.
```bash
# 1. start the web app (separate terminal)
cd frontend && pnpm dev          # http://localhost:3118

# 2. launch the desktop window (loads localhost:3118)
cd frontend && pnpm tauri:dev
```
First run compiles the Rust crates (several minutes); subsequent runs are fast.

## Build a macOS app/dmg
```bash
cd frontend && pnpm tauri:build  # → src-tauri/target/release/bundle/{dmg,macos}/
```

## Windows
**Windows binaries cannot be built from macOS** — Tauri has no practical cross-compile.
Two options:
1. **A Windows machine**: install Rust + the MSVC build tools + Node/pnpm, then
   `cd frontend && pnpm tauri:build` → produces an NSIS `.exe` installer
   (`bundle.targets` includes `"all"`; add/keep `"nsis"` for Windows).
2. **CI (recommended)**: a GitHub Actions job on `windows-latest` runs `pnpm tauri:build`
   and uploads the installer artifact. This is Phase 7.4 (`desktop-build.yml`) in
   `pnyx-docs/DESKTOP_PLAN.md` — the same workflow also signs/notarizes the Mac build.

For dev iteration on Windows, the same `pnpm tauri:dev` works **on a Windows host** and
loads the same `devUrl`.

## Known Phase-1 risk: Google OAuth inside the webview
Loading the app redirects to `/login` → "Continue with Google". Google may block sign-in
inside an embedded webview (`disallowed_useragent`). If so, the fix is to run the OAuth
flow in the system browser (`tauri-plugin-opener` / deep-link callback) rather than the
in-app webview. The window rendering the login page already proves the shell works; OAuth
success is the separate item to validate.
