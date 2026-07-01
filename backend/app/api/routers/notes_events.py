"""
SSE endpoint for notes generation progress.

Streams stage events to the frontend while notes are being generated.
Frontend connects on landing on the meeting page; closes when notes are ready.

Stages emitted:
  waiting   → process record not yet created
  saved     → transcript saved, pipeline queued (finalizing_audio)
  analyzing → notes pipeline running (PENDING)
  done      → notes ready (completed) — frontend fetches /get-summary/{id}
  error     → pipeline failed
  timeout   → still processing after ~72s
"""
import asyncio
import json
import logging
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

try:
    from ..deps import get_current_user
    from ...schemas.user import User
    from ...db import DatabaseManager
    from ...core.rbac import RBAC
except (ImportError, ValueError):
    from api.deps import get_current_user
    from schemas.user import User
    from db import DatabaseManager
    from core.rbac import RBAC

router = APIRouter()
logger = logging.getLogger(__name__)
db = DatabaseManager()
rbac = RBAC(db)

_TERMINAL = {"completed", "failed"}
_MAX_POLLS = 120  # 120 × 600ms = 72s max wait


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data)}\n\n"


async def _stream(meeting_id: str):
    last_stage: str | None = None

    for _ in range(_MAX_POLLS):
        try:
            result = await db.get_transcript_data(meeting_id)
        except Exception as exc:
            logger.warning("[notes_events] DB error for %s: %s", meeting_id, exc)
            await asyncio.sleep(0.6)
            continue

        if not result:
            stage, msg = "waiting", "Setting up…"
        else:
            raw = (result.get("status") or "").lower()
            if raw == "finalizing_audio":
                stage, msg = "saved", "Transcript saved"
            elif raw in ("pending", "processing"):
                stage, msg = "analyzing", "AI Analysis running…"
            elif raw == "completed":
                yield _sse({"stage": "done"})
                return
            elif raw == "failed":
                err = (result.get("error") or "Notes generation failed")[:200]
                yield _sse({"stage": "error", "message": err})
                return
            else:
                stage, msg = "analyzing", "Generating notes…"

        if stage != last_stage:
            yield _sse({"stage": stage, "message": msg})
            last_stage = stage

        await asyncio.sleep(0.6)

    yield _sse({"stage": "timeout", "message": "Still processing — check back soon"})


@router.get("/meetings/{meeting_id}/notes/events")
async def notes_events(
    meeting_id: str,
    current_user: User = Depends(get_current_user),
):
    """SSE stream for notes generation progress. Close after 'done' or 'error'."""
    if not await rbac.can(current_user, "view", meeting_id):
        raise HTTPException(status_code=403, detail="Access denied")

    return StreamingResponse(
        _stream(meeting_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
