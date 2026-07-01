# Backend — Local Development Setup

> ⚠️ **Use Python 3.11.** Production runs on `python:3.11-slim` (see `Dockerfile`). The
> repo's `requirements.txt` pins packages that **require Python ≥ 3.10** (e.g.
> `google-genai`, current `pydantic-ai`), so a 3.9 venv can't even install them
> cleanly, and asyncio/typing behavior differs from prod. **Do not use Python 3.9.**
> A 3.9-vs-3.11 mismatch is a known source of "works locally, breaks in prod" defects.

## 1. Create a Python 3.11 virtualenv

```bash
# from backend/
python3.11 -m venv venv
source venv/bin/activate

# Verify BEFORE installing — this must print 3.11.x
python --version    # → Python 3.11.x  (NOT 3.9, NOT 3.10)
```

If `python3.11` is missing:
- macOS: `brew install python@3.11`
- Ubuntu: `sudo apt install python3.11 python3.11-venv`

## 2. Install dependencies

```bash
pip install --upgrade pip
pip install -r requirements.txt -r requirements-dev.txt
```

## 3. Run the server

```bash
uvicorn app.main:app --reload --port 5167
```

It should start with no import errors. API docs: http://localhost:5167/docs

## 4. Redis (for the bot reconciler & rate limiting)

The recommended path is Docker, which provides real Redis + Postgres:

```bash
docker compose up        # backend/docker-compose.yml — includes redis:7-alpine
```

Running the backend **bare** (no Docker) in `ENVIRONMENT=development` falls back to an
in-memory `fakeredis` if real Redis is unreachable. That's fine for casual dev, but
note: each worker gets its **own** fake store, so the cross-worker reconciler lock
(`bot_reconciler.py`) can't coordinate. **To test anything Redis-coordinated
(reconciler single-flight, rate limits), run with Docker Redis.**

## 5. Run the tests

```bash
pytest tests/unit -q                      # fast, hermetic (Redis is mocked via fakeredis)
pytest tests/integration -q -m "not live" # integration (no external API keys needed)
```

CI runs `pytest tests/unit -q` on every pre-deploy (`.github/workflows/pre-deploy.yml`).

## Quick sanity checklist

- [ ] `python --version` shows **3.11.x**
- [ ] `uvicorn app.main:app` starts without import errors
- [ ] `pytest tests/unit -q` is green
