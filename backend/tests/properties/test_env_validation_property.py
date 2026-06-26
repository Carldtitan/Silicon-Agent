"""Property-based tests for MaaS client environment variable validation.

# Feature: silicon-agent, Property 11: Environment variable configuration
# validation — For any subset of required environment variables
# {GMI_MAAS_BASE_URL, GMI_MAAS_API_KEY, GMI_MAAS_MODEL} that is empty or
# missing, the MaaS client initialization SHALL raise a configuration error
# whose message names every missing variable.

**Validates: Requirements 8.2**
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from maas_client import (
    REQUIRED_ENV_VARS,
    ConfigurationError,
    MaaSClient,
)


class _FakeAsyncOpenAI:
    """Stand-in for ``AsyncOpenAI`` so construction performs no real setup.

    The real client is only built once configuration validation passes, so a
    fake lets us assert "no ConfigurationError" without network/SDK behavior.
    """

    def __init__(self, *args, **kwargs) -> None:  # noqa: D401, ANN002, ANN003
        self.args = args
        self.kwargs = kwargs


# Values considered "empty" by the validation contract: missing entirely,
# the empty string, or whitespace-only strings.
_EMPTY_VALUES = st.sampled_from(["", " ", "   ", "\t", "\n", " \t\n "])

# Non-empty values must contain at least one non-whitespace character.
_NON_EMPTY_VALUES = st.text(min_size=1, max_size=20).filter(
    lambda s: s.strip() != ""
)


def _env_value(present: bool) -> st.SearchStrategy:
    """Strategy for a single var's value given whether it should be present."""
    if present:
        return _NON_EMPTY_VALUES
    # Absent vars are represented by the sentinel ``None`` (key omitted) or an
    # empty/whitespace value (key present but blank). Both count as "missing".
    return st.one_of(st.none(), _EMPTY_VALUES)


@st.composite
def env_configs(draw):
    """Generate (env mapping, expected_missing) across the power set of vars.

    For each of the 3 required variables we independently decide whether it is
    present (with a non-empty value) or missing (omitted, empty, or whitespace).
    This explores the full power set of present/missing combinations.
    """
    presence = {
        name: draw(st.booleans()) for name in REQUIRED_ENV_VARS
    }
    env: dict[str, str] = {}
    expected_missing: list[str] = []
    for name in REQUIRED_ENV_VARS:
        present = presence[name]
        value = draw(_env_value(present))
        if value is None:
            # Key omitted entirely.
            if not present:
                expected_missing.append(name)
            continue
        env[name] = value
        if value.strip() == "":
            expected_missing.append(name)
    # Add some unrelated noise keys to ensure they are ignored.
    if draw(st.booleans()):
        env["UNRELATED_VAR"] = draw(_NON_EMPTY_VALUES)
    return env, expected_missing


@settings(max_examples=200)
@given(data=env_configs())
def test_missing_vars_raise_configuration_error_naming_each(data):
    """At least one missing var => ConfigurationError naming every missing var.

    All three present and non-empty => no ConfigurationError during init.

    **Validates: Requirements 8.2**
    """
    env, expected_missing = data

    if expected_missing:
        try:
            MaaSClient(env=env, client=_FakeAsyncOpenAI())
        except ConfigurationError as exc:
            message = str(exc)
            for name in expected_missing:
                assert name in message, (
                    f"missing var {name!r} not named in error: {message!r}"
                )
            # Present (non-empty) vars must NOT be reported as missing.
            present_vars = [
                name
                for name in REQUIRED_ENV_VARS
                if name not in expected_missing
            ]
            for name in present_vars:
                assert name not in message, (
                    f"present var {name!r} wrongly named as missing: {message!r}"
                )
        else:
            raise AssertionError(
                f"expected ConfigurationError for missing {expected_missing}, "
                f"env={env!r}"
            )
    else:
        # All three present and non-empty: validation must not raise.
        client = MaaSClient(env=env, client=_FakeAsyncOpenAI())
        assert client.model == env["GMI_MAAS_MODEL"].strip()
