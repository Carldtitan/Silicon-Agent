"""SiliconAgent Backend - FastAPI application entry point.

Serves the AI-powered chip design IDE backend with WebSocket support
for real-time agent communication and REST endpoints for static assets.

Requirements:
- 16.1: Backend Docker image includes Python 3, cocotb, and FastAPI
- 16.2: Backend exposes port 8080, uvicorn bound to 0.0.0.0:8080
- 16.3: Backend fails to start if GMI_MAAS_BASE_URL or GMI_MAAS_API_KEY is missing
- 16.7: GET /api/health returns 200 when ready
"""

from __future__ import annotations

import logging
import os
import sys

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import ws_handler

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)


def validate_environment() -> None:
    """Validate required environment variables are set.

    Raises SystemExit if required variables are missing.
    """
    required_vars = ["GMI_MAAS_BASE_URL", "GMI_MAAS_API_KEY"]
    missing = [var for var in required_vars if not os.environ.get(var)]

    if missing:
        logger.error(
            f"Missing required environment variables: {', '.join(missing)}. "
            "Cannot start backend."
        )
        sys.exit(1)


# Create FastAPI application
app = FastAPI(
    title="SiliconAgent Backend",
    description="AI-powered chip design IDE backend",
    version="0.1.0",
)

# Configure CORS for frontend communication
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Restrict in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Wire the WebSocket endpoint at /ws (Req 7.2). The orchestrator is constructed
# lazily per prompt by ws_handler's default factory, so registering the route here
# does not require GMI_MAAS_* credentials at app-start time.
ws_handler.register(app)


@app.on_event("startup")
async def startup_event() -> None:
    """Validate environment and initialize services on startup."""
    # Skip env validation during development/testing if flag is set
    if os.environ.get("SILICON_AGENT_SKIP_ENV_CHECK") != "1":
        validate_environment()
    logger.info("SiliconAgent backend started successfully")


@app.get("/api/health")
async def health_check() -> dict:
    """Health check endpoint. Returns 200 when the application is ready."""
    return {"status": "healthy", "service": "silicon-agent-backend"}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8080)
