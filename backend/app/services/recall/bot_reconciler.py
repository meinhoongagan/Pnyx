"""
Bot Reconciler — background watchdog for Recall.ai bot sessions.

Recall enforces the per-bot `automatic_leave` timeouts server-side, so a bot
will always leave a meeting on its own. But if the corresponding webhook is
dropped, our DB can be left believing a bot is still active forever — which is
how a bot appears to "sit in a meeting for 24 hours."

This loop periodically asks Recall what actually happened to any bot we still
think is active and finalizes / force-leaves accordingly. Mirrors the design of
AudioSessionReconciler.
"""

import asyncio
import logging
import os
import uuid
from typing import Optional

try:
    from .manager import RecallManager
except (ImportError, ValueError):
    from services.recall.manager import RecallManager

logger = logging.getLogger(__name__)


class BotReconciler:
    def __init__(self):
        self.enabled = os.getenv("RECALL_BOT_RECONCILER_ENABLED", "true").lower() == "true"
        self.interval_seconds = int(
            os.getenv("RECALL_BOT_RECONCILER_INTERVAL_SECONDS", "120")
        )
        # Only inspect bots that have been "active" at least this long, so we
        # don't fight with the normal join flow.
        self.stuck_after_minutes = int(
            os.getenv("RECALL_BOT_STUCK_AFTER_MINUTES", "15")
        )
        self._manager: Optional[RecallManager] = None
        self._task: Optional[asyncio.Task] = None
        self._stop_event = asyncio.Event()
        # Single-flight across workers: the reconciler runs in-process per
        # gunicorn/uvicorn worker, so N workers would race on the same stuck
        # bots and issue duplicate remove_bot calls. A short-lived Redis lock
        # ensures only one worker reconciles per interval.
        self._lock_key = "recall:reconciler:lock"
        self._worker_id = f"{os.getpid()}:{uuid.uuid4().hex[:8]}"

    def start(self):
        if not self.enabled:
            logger.info("[BotReconciler] Disabled by env")
            return
        if self._task and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._run())
        logger.info(
            "[BotReconciler] Started (interval=%ss, stuck_after=%smin)",
            self.interval_seconds, self.stuck_after_minutes,
        )

    async def stop(self):
        self._stop_event.set()
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        logger.info("[BotReconciler] Stopped")

    async def _run(self):
        # Lazily construct the manager so a missing Redis/DB at import time
        # never crashes startup.
        try:
            self._manager = RecallManager()
        except Exception as e:
            logger.error("[BotReconciler] Could not init RecallManager: %s", e)
            return

        while not self._stop_event.is_set():
            try:
                if await self._acquire_lock():
                    try:
                        result = await self._manager.reconcile_stuck_bots(
                            stuck_after_minutes=self.stuck_after_minutes
                        )
                        if result.get("reconciled"):
                            logger.info("[BotReconciler] %s", result)
                    finally:
                        await self._release_lock()
                else:
                    logger.debug("[BotReconciler] lock held by another worker, skipping cycle")
            except Exception as e:
                logger.error("[BotReconciler] Loop error: %s", e, exc_info=True)
            try:
                await asyncio.wait_for(
                    self._stop_event.wait(), timeout=self.interval_seconds
                )
            except asyncio.TimeoutError:
                pass

    async def _acquire_lock(self) -> bool:
        """Try to become the single reconciler for this cycle.

        Returns True only if we set the lock. If Redis is unavailable we fail
        OPEN (return True) so reconciliation still runs in a single-worker /
        degraded deployment — the watchdog must never silently stop.
        """
        redis = getattr(self._manager, "redis", None)
        if redis is None:
            return True
        # EX is a crash safety-net (interval + grace); we release explicitly in
        # the happy path so the next interval's winner can re-acquire promptly.
        ttl = self.interval_seconds + 30
        try:
            return bool(
                await redis.set(self._lock_key, self._worker_id, nx=True, ex=ttl)
            )
        except Exception as e:
            logger.warning("[BotReconciler] lock acquire failed, running unguarded: %s", e)
            return True

    async def _release_lock(self) -> None:
        """Release only if we still own the lock (compare-and-delete).

        Done in two ops rather than a Lua script for portability; the tiny
        TOCTOU window is harmless here because the EX safety-net means a stale
        lock self-heals and reconciliation is idempotent.
        """
        redis = getattr(self._manager, "redis", None)
        if redis is None:
            return
        try:
            current = await redis.get(self._lock_key)
            current = current.decode() if isinstance(current, (bytes, bytearray)) else current
            if current == self._worker_id:
                await redis.delete(self._lock_key)
        except Exception as e:
            logger.debug("[BotReconciler] lock release failed (will expire): %s", e)
