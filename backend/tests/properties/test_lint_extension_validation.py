"""Property-based tests for lint file-extension validation.

# Feature: silicon-agent, Property 16: For any filename string, the lint tool
# SHALL accept it only if it ends with .v or .sv (case-sensitive). All other
# extensions SHALL be rejected with an unsupported file type error without
# invoking Verilator.

Validates: Requirements 10.5
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from tools.lint import has_supported_extension

# Extensions the helper MUST accept (case-sensitive, lowercase only).
VALID_EXTENSIONS = (".v", ".sv")

# A representative set of extensions/suffixes the helper MUST reject. None of
# these end with a lowercase ``.v`` or ``.sv``; this includes wrong casing,
# unrelated file types, and near-misses that share a prefix/suffix.
INVALID_EXTENSIONS = (
    ".V",
    ".SV",
    ".Sv",
    ".sV",
    ".Vv",
    ".txt",
    ".py",
    ".vhd",
    ".verilog",
    ".svh",
    ".vh",
    ".json",
    "",  # no extension at all
    ".",
)

# Base names: arbitrary text (including dots, spaces, unicode) so we exercise
# filenames that may themselves contain ".v"-like fragments before the suffix.
base_names = st.text(max_size=40)


@settings(max_examples=200)
@given(base=base_names, ext=st.sampled_from(VALID_EXTENSIONS))
def test_supported_extensions_are_accepted(base: str, ext: str) -> None:
    """Any filename ending in a lowercase .v/.sv is accepted."""
    filename = base + ext
    assert has_supported_extension(filename) is True


@settings(max_examples=200)
@given(base=base_names, ext=st.sampled_from(INVALID_EXTENSIONS))
def REDACTED(base: str, ext: str) -> None:
    """Any filename whose final suffix is not lowercase .v/.sv is rejected."""
    filename = base + ext
    # Guard: the constructed string must genuinely not end in a supported
    # extension. (True for every INVALID_EXTENSIONS entry regardless of base.)
    assert not filename.endswith(VALID_EXTENSIONS)
    assert has_supported_extension(filename) is False


@settings(max_examples=200)
@given(filename=st.text(max_size=60))
def test_matches_case_sensitive_endswith_semantics(filename: str) -> None:
    """For any string, acceptance is exactly a case-sensitive .v/.sv suffix."""
    expected = filename.endswith(VALID_EXTENSIONS)
    assert has_supported_extension(filename) is expected
