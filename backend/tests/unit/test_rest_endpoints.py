"""Unit tests for SiliconAgent REST API endpoints.

Covers:
- GET /api/health returns 200 (Req 16.7)
"""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

# Ensure startup env validation does not exit during tests.
os.environ.setdefault("SILICON_AGENT_SKIP_ENV_CHECK", "1")

import main  # noqa: E402


@pytest.fixture()
def client():
    """TestClient for the FastAPI app."""
    with TestClient(main.app) as test_client:
        yield test_client


def test_health_returns_200(client):
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"
