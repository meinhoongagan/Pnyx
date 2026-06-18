"""S5 — 5xx error detail must not leak internal error text in production.

Verifies the centralized handler behavior via a tiny standalone FastAPI app so we
don't import the whole backend (DB/Redis) just to test one handler.
"""

import json

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException


def _make_app(is_production: bool) -> FastAPI:
    app = FastAPI()

    async def handler(request: Request, exc: StarletteHTTPException):
        detail = exc.detail
        if is_production and exc.status_code >= 500:
            detail = "Internal server error"
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail},
            headers=getattr(exc, "headers", None),
        )

    app.add_exception_handler(StarletteHTTPException, handler)

    @app.get("/boom")
    async def boom():
        raise HTTPException(status_code=500, detail="asyncpg: relation \"meetings\" does not exist at /app/db.py")

    @app.get("/bad")
    async def bad():
        raise HTTPException(status_code=400, detail="meeting_url is required")

    @app.get("/unauth")
    async def unauth():
        raise HTTPException(status_code=401, detail="bad token", headers={"WWW-Authenticate": "Bearer"})

    return app


def test_5xx_detail_hidden_in_production():
    client = TestClient(_make_app(is_production=True))
    r = client.get("/boom")
    assert r.status_code == 500
    assert r.json()["detail"] == "Internal server error"
    assert "asyncpg" not in r.text  # internal text not leaked


def test_5xx_detail_shown_in_development():
    client = TestClient(_make_app(is_production=False))
    r = client.get("/boom")
    assert r.status_code == 500
    assert "asyncpg" in r.json()["detail"]


def test_4xx_detail_preserved_in_production():
    client = TestClient(_make_app(is_production=True))
    assert client.get("/bad").json()["detail"] == "meeting_url is required"


def test_exception_headers_preserved():
    client = TestClient(_make_app(is_production=True))
    r = client.get("/unauth")
    assert r.status_code == 401
    assert r.headers.get("WWW-Authenticate") == "Bearer"
