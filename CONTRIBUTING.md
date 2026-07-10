# Contributing to Pnyx

Thanks for your interest in contributing! This document covers the workflow for
proposing changes.

## Development workflow

### Branch strategy

- `main` — stable branch
- Feature branches — created from `main`, named `feature/<short-description>` or
  `fix/<short-description>`

### Getting started

1. Fork the repository
2. Clone your fork:
   ```bash
   git clone https://github.com/YOUR_USERNAME/Pnyx.git
   ```
3. Add the original repository as upstream:
   ```bash
   git remote add upstream https://github.com/meinhoongagan/Pnyx.git
   ```
4. Create a branch from `main`:
   ```bash
   git checkout main
   git pull upstream main
   git checkout -b feature/your-feature-name
   ```
5. Set up the backend (see [`backend/README.md`](backend/README.md)) and the desktop
   app (see [`frontend-v2/README.md`](frontend-v2/README.md))

### Development process

1. Branch from `main` for each feature/fix
2. Make your changes, keeping the diff focused on the stated goal
3. Update relevant documentation if behavior changes
4. Test your changes end-to-end where practical, not just type-checking

### Before opening a PR

- Check whether an existing issue covers what you're working on; if not, open one
  describing the problem before large changes
- Make sure the backend starts cleanly (`docker compose up --build` in `backend/`)
  and, if you touched the desktop app, that `bun run tauri:dev` works in `frontend-v2/`

### Pull request process

1. Open a PR against `main`
2. Reference any related issue (e.g. "Fixes #123")
3. Describe what changed and why, not just what
4. Ensure CI checks pass
5. Address review feedback

## Commit message format

```
<type>(<scope>): <subject>
```

Types: `feat`, `fix`, `docs`, `style`, `refactor`, `test`, `chore`.

## Code style

- Match the existing style in the file/module you're editing
- Prefer clear naming over comments; comment only non-obvious *why*, not *what*
- Keep changes scoped — avoid unrelated refactors in the same PR

## License

By contributing, you agree that your contributions will be licensed under the
project's MIT License.
