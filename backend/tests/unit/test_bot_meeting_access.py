"""S4 — bot endpoints are owner-only (no RBAC/sharing for now).

A user may act only on their own meetings. A not-yet-created meeting passes
through (invite creates it; remove/status are no-ops). Only an existing meeting
owned by someone else is blocked (the IDOR case).
"""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

import app.api.routers.bot as bot


class _FakeDB:
    def __init__(self, meeting):
        self._meeting = meeting

    async def get_meeting(self, meeting_id):
        return self._meeting


def _install_manager(meeting, monkeypatch):
    monkeypatch.setattr(bot, "_get_manager", lambda: SimpleNamespace(db=_FakeDB(meeting)))


def _user(email):
    return SimpleNamespace(email=email)


@pytest.mark.asyncio
async def test_owner_allowed(monkeypatch):
    _install_manager({"id": "m1", "owner_id": "owner@x.com"}, monkeypatch)
    await bot._require_meeting_access("m1", _user("owner@x.com"))  # no raise


@pytest.mark.asyncio
async def test_non_owner_blocked(monkeypatch):
    _install_manager({"id": "m1", "owner_id": "owner@x.com"}, monkeypatch)
    with pytest.raises(HTTPException) as exc:
        await bot._require_meeting_access("m1", _user("attacker@x.com"))
    assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_missing_meeting_allowed(monkeypatch):
    # No row yet → invite will create it owned by this user; nothing to protect.
    _install_manager(None, monkeypatch)
    await bot._require_meeting_access("not-yet", _user("anyone@x.com"))  # no raise
