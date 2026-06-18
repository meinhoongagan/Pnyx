"""S1 — Recall webhook signature verification must fail closed in production.

verify_signature is synchronous and only depends on ``self.webhook_secret`` and
the ENVIRONMENT/NODE_ENV vars, so we isolate it with ``__new__`` to avoid the
manager's DB/Redis init.
"""

import pytest

from app.services.recall.manager import RecallManager


def _manager_with_secret(secret: str) -> RecallManager:
    mgr = RecallManager.__new__(RecallManager)
    mgr.webhook_secret = secret
    return mgr


def test_unset_secret_rejects_in_production(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.delenv("NODE_ENV", raising=False)
    mgr = _manager_with_secret("")
    assert mgr.verify_signature(b"any-body", "any-sig") is False


def test_unset_secret_accepts_in_development(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    mgr = _manager_with_secret("")
    assert mgr.verify_signature(b"any-body", "any-sig") is True


def test_unset_secret_rejects_when_env_absent(monkeypatch):
    # No ENVIRONMENT/NODE_ENV set at all → treat as not-development → fail closed.
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.delenv("NODE_ENV", raising=False)
    mgr = _manager_with_secret("")
    assert mgr.verify_signature(b"any-body", "any-sig") is False


def test_bad_signature_rejected_with_secret(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "production")
    mgr = _manager_with_secret("whsec_testsecret")
    assert mgr.verify_signature(b"body", "deadbeef") is False


def test_valid_legacy_hmac_accepted(monkeypatch):
    import hashlib
    import hmac as hmac_mod

    monkeypatch.setenv("ENVIRONMENT", "production")
    secret = "plain-shared-secret"
    body = b'{"event":"transcript"}'
    expected = hmac_mod.new(secret.encode(), body, hashlib.sha256).hexdigest()

    mgr = _manager_with_secret(secret)
    assert mgr.verify_signature(body, expected) is True
