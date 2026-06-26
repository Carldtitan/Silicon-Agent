"""GMI Cloud Models-as-a-Service (MaaS) client.

Wraps the OpenAI-compatible Python SDK (``AsyncOpenAI``) configured with GMI
Cloud environment variables and adds the retry behavior required for robust
agent operation:

- HTTP 429 (rate limit): retry after the ``Retry-After`` header value, or a
  default of 5 seconds when the header is absent, up to 3 retries.
- HTTP 5xx and request timeouts: retry with exponential backoff, up to 3
  retries.
- HTTP 4xx other than 429: non-retryable, propagated immediately.

The env-var validation and the retry-decision logic are factored into small,
side-effect-free helpers (:func:`find_missing_env_vars` and
:func:`decide_retry`) so they can be exercised in isolation by property tests.

Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import Mapping
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone

import openai
from openai import AsyncOpenAI

# --- Constants ---

#: Environment variables required to construct a :class:`MaaSClient`, in the
#: order they should appear in error messages (Requirement 8.1, 8.2).
REQUIRED_ENV_VARS: tuple[str, ...] = (
    "GMI_MAAS_BASE_URL",
    "GMI_MAAS_API_KEY",
    "GMI_MAAS_MODEL",
)

#: Maximum number of retries after the initial attempt (Requirements 8.4, 8.6).
MAX_RETRIES: int = 3

#: Default delay (seconds) used for a 429 response when no ``Retry-After``
#: header is present (Requirement 8.4).
DEFAULT_RETRY_AFTER_SECONDS: float = 5.0

#: Default per-request timeout (seconds) for chat completion (Requirement 8.3).
DEFAULT_TIMEOUT_SECONDS: float = 60.0

#: Base delay (seconds) for exponential backoff on 5xx/timeout retries.
_BACKOFF_BASE_SECONDS: float = 1.0

#: Upper bound (seconds) on a single computed backoff delay.
_BACKOFF_CAP_SECONDS: float = 30.0


class ConfigurationError(Exception):
    """Raised when required MaaS configuration is missing or empty.

    The message names every missing environment variable (Requirement 8.2).
    """


# --- Base URL normalization (pure, testable helper) ---


def _normalize_base_url(base_url: str) -> str:
    """Ensure the MaaS base URL ends with the ``/v1`` API version segment.

    GMI AgentBox injects ``GMI_MAAS_BASE_URL`` as ``https://api.gmi-serving.com``
    (no version segment) and locks it, while a local ``.env`` typically already
    includes ``/v1``. The OpenAI-compatible SDK appends ``/chat/completions`` to
    whatever base URL it is given, so a missing ``/v1`` would produce a 404.
    Appending it here makes both forms work identically.
    """
    cleaned = base_url.rstrip("/")
    if not cleaned:
        return cleaned
    if not cleaned.endswith("/v1"):
        cleaned = cleaned + "/v1"
    return cleaned


# --- Environment variable validation (pure, testable helper) ---


def find_missing_env_vars(
    env: Mapping[str, str | None] | None = None,
    required: tuple[str, ...] = REQUIRED_ENV_VARS,
) -> list[str]:
    """Return the required env vars that are missing or empty.

    A variable is considered missing when it is absent from ``env`` or maps to
    an empty/whitespace-only string. The returned list preserves the order of
    ``required`` so error messages list variables deterministically.

    Validates: Requirements 8.2
    """
    if env is None:
        env = os.environ
    missing: list[str] = []
    for name in required:
        value = env.get(name)
        if value is None or value.strip() == "":
            missing.append(name)
    return missing


# --- Retry-After header parsing (pure, testable helper) ---


def parse_retry_after(value: str | None, *, now: datetime | None = None) -> float | None:
    """Parse a ``Retry-After`` header value into seconds.

    Supports both forms permitted by the HTTP spec: an integer number of
    seconds, or an HTTP-date. Returns ``None`` when the value is absent or
    cannot be parsed, allowing callers to fall back to a default delay.
    """
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None

    # Form 1: delta-seconds.
    try:
        seconds = float(text)
        return max(seconds, 0.0)
    except ValueError:
        pass

    # Form 2: HTTP-date.
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    if when is None:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    reference = now or datetime.now(timezone.utc)
    delta = (when - reference).total_seconds()
    return max(delta, 0.0)


# --- Retry decision logic (pure, testable helper) ---


@dataclass(frozen=True)
class RetryDecision:
    """Outcome of evaluating whether a failed request should be retried."""

    should_retry: bool
    delay: float
    reason: str


def _backoff_delay(attempt: int) -> float:
    """Exponential backoff for the given (1-indexed) attempt number."""
    delay = _BACKOFF_BASE_SECONDS * (2 ** (attempt - 1))
    return min(delay, _BACKOFF_CAP_SECONDS)


def decide_retry(
    *,
    status_code: int | None,
    is_timeout: bool,
    attempt: int,
    retry_after: float | None = None,
    max_retries: int = MAX_RETRIES,
) -> RetryDecision:
    """Decide whether a failed request should be retried, and after how long.

    Args:
        status_code: HTTP status code of the error response, or ``None`` when
            the failure was not an HTTP status error (timeout/connection).
        is_timeout: True when the failure was a request timeout or transport
            connection error.
        attempt: The 1-indexed number of the attempt that just failed (the
            initial attempt is 1).
        retry_after: Seconds requested by a ``Retry-After`` header, if any.
        max_retries: Maximum number of retries permitted after the initial
            attempt.

    Returns:
        A :class:`RetryDecision`. ``delay`` is only meaningful when
        ``should_retry`` is True.

    Policy (Requirements 8.4, 8.5, 8.6):
        - 429: retryable, delay = ``retry_after`` or
          :data:`DEFAULT_RETRY_AFTER_SECONDS`.
        - 5xx or timeout/connection: retryable, delay = exponential backoff.
        - 4xx other than 429: not retryable.
        - All retryable cases stop once ``attempt`` exceeds ``max_retries``.
    """
    # Determine whether this class of failure is retryable at all.
    if status_code == 429:
        retryable = True
        delay = retry_after if retry_after is not None else DEFAULT_RETRY_AFTER_SECONDS
        reason = "rate_limit"
    elif is_timeout:
        retryable = True
        delay = _backoff_delay(attempt)
        reason = "timeout"
    elif status_code is not None and 500 <= status_code <= 599:
        retryable = True
        delay = _backoff_delay(attempt)
        reason = "server_error"
    elif status_code is not None and 400 <= status_code <= 499:
        # 4xx other than 429 is a client error: do not retry.
        return RetryDecision(should_retry=False, delay=0.0, reason="client_error")
    else:
        # Unknown/non-HTTP failure that is not a timeout: do not retry.
        return RetryDecision(should_retry=False, delay=0.0, reason="non_retryable")

    # Retryable in principle, but honor the retry budget.
    if attempt > max_retries:
        return RetryDecision(should_retry=False, delay=0.0, reason=f"{reason}_exhausted")
    return RetryDecision(should_retry=True, delay=delay, reason=reason)


# --- MaaS client ---


class MaaSClient:
    """OpenAI-compatible client for GMI Cloud MaaS with retry handling."""

    def __init__(
        self,
        env: Mapping[str, str | None] | None = None,
        *,
        client: AsyncOpenAI | None = None,
        max_retries: int = MAX_RETRIES,
    ) -> None:
        """Initialize from env vars: GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY, GMI_MAAS_MODEL.

        Args:
            env: Optional mapping to read configuration from (defaults to
                ``os.environ``). Primarily for testing.
            client: Optional pre-constructed ``AsyncOpenAI`` instance. When
                omitted, one is created from the resolved configuration.
            max_retries: Maximum retries after the initial attempt.

        Raises:
            ConfigurationError: If any required variable is missing or empty.
                The error message names every missing variable, and no API
                client is constructed (Requirement 8.2).
        """
        resolved_env = os.environ if env is None else env

        # GMI AgentBox injects the model id as ``GMI_MODELS`` (not
        # ``GMI_MAAS_MODEL``). Accept it as an alias so the same image runs both
        # locally and on AgentBox without code changes.
        working_env = dict(resolved_env)
        if not (working_env.get("GMI_MAAS_MODEL") or "").strip():
            alias_model = (working_env.get("GMI_MODELS") or "").strip()
            if alias_model:
                working_env["GMI_MAAS_MODEL"] = alias_model

        missing = find_missing_env_vars(working_env)
        if missing:
            raise ConfigurationError(
                "Missing required MaaS environment variable(s): "
                + ", ".join(missing)
                + "."
            )

        self._base_url = _normalize_base_url(
            (working_env.get("GMI_MAAS_BASE_URL") or "").strip()
        )
        REDACTED = (working_env.get("GMI_MAAS_API_KEY") or "").strip()
        self._model = (working_env.get("GMI_MAAS_MODEL") or "").strip()
        self.max_retries = max_retries

        # Requirement 8.1: configure the OpenAI SDK with the GMI base URL/key.
        self._client = client or AsyncOpenAI(
            base_url=self._base_url,
            api_key=REDACTED,
        )

    @property
    def model(self) -> str:
        """The configured model identifier."""
        return self._model

    async def chat_completion(
        self,
        messages: list[dict],
        tools: list[dict] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
    ):
        """Send a chat completion request with retry handling.

        Sends ``messages`` and tool definitions to the configured model with a
        per-request timeout. Retries on 429 and 5xx/timeout per the policy in
        :func:`decide_retry`; propagates non-retryable 4xx errors immediately
        and re-raises the last error once retries are exhausted.

        Args:
            messages: Conversation messages in OpenAI chat format.
            tools: Tool/function definitions to expose to the model.
            timeout: Per-request timeout in seconds (Requirement 8.3).

        Returns:
            The chat completion response object from the SDK.

        Raises:
            openai.APIStatusError | openai.APITimeoutError | openai.APIConnectionError:
                The last failure, when non-retryable or after retries are
                exhausted (Requirements 8.5, 8.6).
        """
        request_kwargs: dict = {
            "model": self._model,
            "messages": messages,
            "timeout": timeout,
        }
        if tools:
            request_kwargs["tools"] = tools

        attempt = 1
        last_exc: Exception | None = None
        while True:
            try:
                return await self._client.chat.completions.create(**request_kwargs)
            except openai.APITimeoutError as exc:
                # Timeout is a subclass of APIConnectionError; handle first.
                last_exc = exc
                decision = decide_retry(
                    status_code=None,
                    is_timeout=True,
                    attempt=attempt,
                    max_retries=self.max_retries,
                )
            except openai.APIConnectionError as exc:
                # Transport-level failure: treat like a timeout (retry w/ backoff).
                last_exc = exc
                decision = decide_retry(
                    status_code=None,
                    is_timeout=True,
                    attempt=attempt,
                    max_retries=self.max_retries,
                )
            except openai.APIStatusError as exc:
                last_exc = exc
                retry_after = self._extract_retry_after(exc)
                decision = decide_retry(
                    status_code=exc.status_code,
                    is_timeout=False,
                    attempt=attempt,
                    retry_after=retry_after,
                    max_retries=self.max_retries,
                )

            if not decision.should_retry:
                raise last_exc
            await asyncio.sleep(decision.delay)
            attempt += 1

    @staticmethod
    def _extract_retry_after(exc: openai.APIStatusError) -> float | None:
        """Pull the ``Retry-After`` value (seconds) from an error response."""
        response = getattr(exc, "response", None)
        headers = getattr(response, "headers", None)
        if headers is None:
            return None
        try:
            raw = headers.get("retry-after")
        except AttributeError:
            return None
        return parse_retry_after(raw)
