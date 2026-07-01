"""S2 — Bot reconciler single-flight lock.

Only one worker may hold the reconciler lock at a time; releasing it lets the
next cycle re-acquire. Redis is mocked globally via fakeredis in conftest.
"""

import fakeredis.aioredis
import pytest

from app.services.recall.bot_reconciler import BotReconciler


def _reconciler_with_redis(redis):
    rec = BotReconciler()

    class _FakeManager:
        pass

    mgr = _FakeManager()
    mgr.redis = redis
    rec._manager = mgr
    return rec


@pytest.mark.asyncio
async def test_only_one_worker_acquires():
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    a = _reconciler_with_redis(redis)
    b = _reconciler_with_redis(redis)

    assert await a._acquire_lock() is True
    assert await b._acquire_lock() is False  # A holds it

    await a._release_lock()
    assert await b._acquire_lock() is True  # freed → B can take it


@pytest.mark.asyncio
async def test_release_only_frees_own_lock():
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    a = _reconciler_with_redis(redis)
    b = _reconciler_with_redis(redis)

    assert await a._acquire_lock() is True
    # B tries to release a lock it doesn't own — must be a no-op.
    await b._release_lock()
    assert await b._acquire_lock() is False  # A's lock is still intact


@pytest.mark.asyncio
async def test_fails_open_without_redis():
    rec = BotReconciler()
    rec._manager = type("M", (), {"redis": None})()
    assert await rec._acquire_lock() is True
