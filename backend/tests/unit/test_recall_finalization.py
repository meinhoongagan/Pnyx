"""R1 — Recall bot finalization & reconciliation.

Highest-risk reliability code (regressions here cause "bot sits for 24h" or
"completed meeting deleted"). We isolate RecallManager via __new__ and inject a
fake DB + fake RecallClient.
"""

import pytest

from app.services.recall.manager import RecallManager


class _FakeDB:
    def __init__(self, *, has_segments=False, bots=None, duration=120):
        self._has_segments = has_segments
        self._bots = bots or {}
        self._duration = duration
        self.deleted = []
        self.status_updates = []

    async def get_bot_session(self, recall_bot_id):
        return self._bots.get(recall_bot_id)

    async def get_meeting_audio_duration_seconds(self, meeting_id):
        return self._duration

    async def update_bot_status(self, recall_bot_id, status, duration_seconds):
        self.status_updates.append((recall_bot_id, status, duration_seconds))

    async def has_transcript_segments(self, meeting_id):
        return self._has_segments

    async def delete_meeting(self, meeting_id):
        self.deleted.append(meeting_id)

    async def get_active_bot_sessions_older_than_minutes(self, minutes):
        return list(self._bots.values())


class _FakeClient:
    def __init__(self, *, remote=None, raise_exc=None):
        self._remote = remote or {}
        self._raise = raise_exc
        self.removed = []

    async def get_bot_status(self, recall_bot_id):
        if self._raise:
            raise self._raise
        return self._remote

    async def remove_bot(self, recall_bot_id):
        self.removed.append(recall_bot_id)


def _manager(db, client):
    mgr = RecallManager.__new__(RecallManager)
    mgr.db = db
    mgr.client = client
    mgr.ai_engines = {}
    mgr.bot_segments = {}
    return mgr


@pytest.mark.asyncio
async def test_completed_empty_transcript_schedules_notes_no_delete(monkeypatch):
    bot = {"recall_bot_id": "b1", "meeting_id": "m1", "user_email": "u@x.com", "status": "recording"}
    db = _FakeDB(has_segments=False, bots={"b1": bot})
    mgr = _manager(db, _FakeClient())

    # Post-meeting transcript fetch returns 0 (nothing yet) — must NOT delete.
    async def _no_transcript(recall_bot_id, meeting_id):
        return 0
    mgr._fetch_and_store_recall_transcript = _no_transcript

    sent = {}
    import app.celery_app as celery_mod
    monkeypatch.setattr(
        celery_mod.celery_app, "send_task",
        lambda *a, **k: sent.update(task=a, kwargs=k.get("kwargs")),
    )

    await mgr._finalize_bot("b1", status="completed")

    assert db.deleted == []  # completed meeting must never be deleted here
    assert sent.get("kwargs", {}).get("meeting_id") == "m1"  # notes scheduled


@pytest.mark.asyncio
async def test_fatal_no_segments_deletes_meeting():
    bot = {"recall_bot_id": "b2", "meeting_id": "m2", "user_email": "u@x.com", "status": "recording"}
    db = _FakeDB(has_segments=False, bots={"b2": bot})
    mgr = _manager(db, _FakeClient())

    await mgr._finalize_bot("b2", status="fatal")

    assert db.deleted == ["m2"]


@pytest.mark.asyncio
async def test_fatal_with_segments_kept():
    bot = {"recall_bot_id": "b3", "meeting_id": "m3", "user_email": "u@x.com", "status": "recording"}
    db = _FakeDB(has_segments=True, bots={"b3": bot})
    mgr = _manager(db, _FakeClient())

    await mgr._finalize_bot("b3", status="fatal")

    assert db.deleted == []  # has transcript → keep


@pytest.mark.asyncio
async def test_reconcile_terminal_bot_finalized(monkeypatch):
    bot = {"recall_bot_id": "b4", "meeting_id": "m4", "user_email": "u@x.com", "status": "recording"}
    db = _FakeDB(bots={"b4": bot})
    client = _FakeClient(remote={"status_changes": [{"code": "done"}]})
    mgr = _manager(db, client)

    finalized = []
    async def _fin(recall_bot_id, status="completed"):
        finalized.append((recall_bot_id, status))
    mgr._finalize_bot = _fin

    result = await mgr.reconcile_stuck_bots(stuck_after_minutes=15)
    assert result["reconciled"] == 1
    assert finalized and finalized[0][0] == "b4"


@pytest.mark.asyncio
async def test_reconcile_stuck_joining_force_leaves(monkeypatch):
    bot = {"recall_bot_id": "b5", "meeting_id": "m5", "user_email": "u@x.com", "status": "joining"}
    db = _FakeDB(bots={"b5": bot})
    # Recall says still non-terminal (e.g. "in_waiting_room") → force leave.
    client = _FakeClient(remote={"status_changes": [{"code": "in_waiting_room"}]})
    mgr = _manager(db, client)

    async def _fin(recall_bot_id, status="completed"):
        pass
    mgr._finalize_bot = _fin

    result = await mgr.reconcile_stuck_bots(stuck_after_minutes=15)
    assert client.removed == ["b5"]  # forced to leave
    assert result["reconciled"] == 1


@pytest.mark.asyncio
async def test_reconcile_404_finalizes_as_gone():
    bot = {"recall_bot_id": "b6", "meeting_id": "m6", "user_email": "u@x.com", "status": "recording"}
    db = _FakeDB(bots={"b6": bot})
    client = _FakeClient(raise_exc=Exception("404 Not Found"))
    mgr = _manager(db, client)

    finalized = []
    async def _fin(recall_bot_id, status="completed"):
        finalized.append((recall_bot_id, status))
    mgr._finalize_bot = _fin

    result = await mgr.reconcile_stuck_bots(stuck_after_minutes=15)
    assert result["reconciled"] == 1
    assert finalized[0] == ("b6", "completed")
