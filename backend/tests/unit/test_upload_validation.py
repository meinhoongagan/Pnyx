"""S6 — import-recording upload guardrails: extension allowlist + size cap.

Tests the validation logic in isolation (a standalone endpoint mirroring the
checks in audio.upload_meeting_recording) so we don't pull in DB/Storage.
"""

import os

import pytest
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.testclient import TestClient

_MAX_UPLOAD_MB = 1
_MAX_UPLOAD_BYTES = _MAX_UPLOAD_MB * 1024 * 1024
_ALLOWED = {".mp3", ".wav", ".mp4", ".m4a", ".webm"}


def _make_app() -> FastAPI:
    app = FastAPI()

    @app.post("/upload")
    async def upload(file: UploadFile = File(...), title: str = Form(None)):
        ext = (os.path.splitext(file.filename or "")[1] or "").lower()
        if ext not in _ALLOWED:
            raise HTTPException(status_code=400, detail="Unsupported file type")
        written = 0
        while chunk := await file.read(64 * 1024):
            written += len(chunk)
            if written > _MAX_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail="File too large")
        return {"ok": True, "bytes": written}

    return app


client = TestClient(_make_app())


def test_disallowed_extension_rejected():
    r = client.post("/upload", files={"file": ("evil.sh", b"#!/bin/sh\n", "text/x-sh")})
    assert r.status_code == 400


def test_allowed_extension_accepted():
    r = client.post("/upload", files={"file": ("meeting.mp3", b"audio-bytes", "audio/mpeg")})
    assert r.status_code == 200
    assert r.json()["bytes"] == len(b"audio-bytes")


def test_oversize_rejected():
    big = b"x" * (_MAX_UPLOAD_BYTES + 1)
    r = client.post("/upload", files={"file": ("big.wav", big, "audio/wav")})
    assert r.status_code == 413


def test_no_extension_rejected():
    r = client.post("/upload", files={"file": ("noext", b"data", "application/octet-stream")})
    assert r.status_code == 400
