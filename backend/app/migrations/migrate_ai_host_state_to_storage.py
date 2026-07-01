"""
Migration: move ai_host_state from recording_sessions.metadata JSONB → object storage.

For every session where metadata contains an inline ai_host_state blob (and no
ai_host_state_path pointer yet), this script:
  1. Uploads the blob to storage at sessions/<session_id>/ai_host_state.json
  2. Removes the inline blob from metadata
  3. Writes the path pointer back as metadata.ai_host_state_path

Run once; safe to re-run (idempotent — skips sessions that already have a path).

Usage:
    cd backend
    python -m app.migrations.migrate_ai_host_state_to_storage
"""

import asyncio
import json
import logging
import os
import sys

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger(__name__)


async def run():
    from app.db.manager import DatabaseManager

    db = DatabaseManager()

    async with db._get_connection() as conn:
        rows = await conn.fetch(
            """
            SELECT session_id, metadata
            FROM recording_sessions
            WHERE metadata ? 'ai_host_state'
              AND NOT (metadata ? 'ai_host_state_path')
            ORDER BY created_at DESC
            """
        )

    total = len(rows)
    logger.info("Found %d sessions with inline ai_host_state to migrate", total)

    success = 0
    skipped = 0
    failed = 0

    for i, row in enumerate(rows, 1):
        session_id = row["session_id"]
        meta = row["metadata"]
        if isinstance(meta, str):
            try:
                meta = json.loads(meta)
            except Exception:
                logger.warning("[%d/%d] %s — could not parse metadata JSON, skipping", i, total, session_id)
                skipped += 1
                continue

        state = meta.get("ai_host_state") if isinstance(meta, dict) else None
        if not state:
            logger.info("[%d/%d] %s — ai_host_state is empty, removing key only", i, total, session_id)
            async with db._get_connection() as conn:
                await conn.execute(
                    """
                    UPDATE recording_sessions
                    SET metadata = COALESCE(metadata, '{}'::jsonb) - 'ai_host_state',
                        updated_at = NOW()
                    WHERE session_id = $1
                    """,
                    session_id,
                )
            skipped += 1
            continue

        try:
            path = await db.offload_ai_host_state(session_id)
            if path:
                logger.info("[%d/%d] %s → %s (%d bytes)", i, total, session_id, path, len(json.dumps(state)))
                success += 1
            else:
                logger.warning("[%d/%d] %s — offload returned None", i, total, session_id)
                skipped += 1
        except Exception as exc:
            logger.error("[%d/%d] %s — FAILED: %s", i, total, session_id, exc)
            failed += 1

    logger.info(
        "Migration complete — %d succeeded, %d skipped, %d failed (out of %d total)",
        success, skipped, failed, total,
    )
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(run())
