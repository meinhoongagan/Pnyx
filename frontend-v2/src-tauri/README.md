# Pnyx Desktop Shell (Tauri 2)

Wraps the `frontend-v2` React app in a native desktop window (macOS/Windows), adding
system tray, native notifications, `pnyx://` deep-link OAuth callbacks, and
auto-updates via GitHub Releases.

## Run on macOS (development)

Prereqs: Rust toolchain (`rustup`), Xcode Command Line Tools.

```bash
cd frontend-v2
bun run tauri:dev
```

This starts the Vite dev server and the desktop window together. First run compiles
the Rust crates (a few minutes); subsequent runs are fast.

## Build a macOS app/dmg

```bash
cd frontend-v2
bun run tauri:build   # → src-tauri/target/release/bundle/{dmg,macos}/
```

## Windows

Windows binaries cannot be built from macOS — Tauri has no practical cross-compile
path. Build on a Windows host (Rust + MSVC build tools + Node/Bun, then
`bun run tauri:build`) or via CI on a `windows-latest` runner.

## Auth in the desktop webview

Google OAuth is completed via the system browser rather than the in-app webview
(Google blocks sign-in inside embedded webviews), using the `pnyx://` custom scheme
and the `tauri-plugin-deep-link` plugin to hand control back to the app.
