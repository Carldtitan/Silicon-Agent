// Feature: silicon-agent, Property 6: Clock period input validation — For any
// value V entered in the clock period field, if V is non-numeric or V < 1 or
// V > 100,000, the system SHALL reject the input and display an error. If V is
// an integer in [1, 100000], the system SHALL accept it.
//
// Validates: Requirements 5.4

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  validateClockPeriod,
  CLOCK_PERIOD_MIN,
  CLOCK_PERIOD_MAX,
} from "../../components/chatPanelUtils";

describe("Property 6: Clock period input validation", () => {
  // Validates: Requirements 5.4 — integers in [1, 100000] are accepted, in both
  // numeric and string form, and the parsed value is returned unchanged.
  it("accepts any integer in [1, 100000] as number and as string", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: CLOCK_PERIOD_MIN, max: CLOCK_PERIOD_MAX }),
        (v) => {
          const fromNumber = validateClockPeriod(v);
          expect(fromNumber.valid).toBe(true);
          expect(fromNumber.value).toBe(v);
          expect(fromNumber.error).toBeUndefined();

          const fromString = validateClockPeriod(String(v));
          expect(fromString.valid).toBe(true);
          expect(fromString.value).toBe(v);
          expect(fromString.error).toBeUndefined();
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 5.4 — integers outside [1, 100000] are rejected with
  // an error, in both numeric and string form.
  it("rejects integers below the minimum or above the maximum", () => {
    const outOfRange = fc.oneof(
      fc.integer({ min: CLOCK_PERIOD_MAX + 1, max: Number.MAX_SAFE_INTEGER }),
      fc.integer({ min: Number.MIN_SAFE_INTEGER, max: CLOCK_PERIOD_MIN - 1 }),
    );
    fc.assert(
      fc.property(outOfRange, (v) => {
        const fromNumber = validateClockPeriod(v);
        expect(fromNumber.valid).toBe(false);
        expect(fromNumber.error).toBeTruthy();
        expect(fromNumber.value).toBeUndefined();

        const fromString = validateClockPeriod(String(v));
        expect(fromString.valid).toBe(false);
        expect(fromString.error).toBeTruthy();
        expect(fromString.value).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 5.4 — non-integer numbers (decimals) are rejected.
  it("rejects non-integer (decimal) numeric values", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }).filter((x) => !Number.isInteger(x)),
        (v) => {
          const result = validateClockPeriod(v);
          expect(result.valid).toBe(false);
          expect(result.error).toBeTruthy();
          expect(result.value).toBeUndefined();
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 5.4 — non-finite numbers (NaN/Infinity) are rejected.
  it("rejects non-finite numeric values", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(NaN, Infinity, -Infinity),
        (v) => {
          const result = validateClockPeriod(v);
          expect(result.valid).toBe(false);
          expect(result.value).toBeUndefined();
        },
      ),
      { numRuns: 10 },
    );
  });

  // Validates: Requirements 5.4 — decimal/exponent string literals are rejected.
  it("rejects decimal and exponent string literals", () => {
    const decimalString = fc
      .double({ min: 1, max: CLOCK_PERIOD_MAX, noNaN: true })
      .filter((x) => !Number.isInteger(x))
      .map((x) => String(x));
    const exponentString = fc
      .integer({ min: 1, max: 9 })
      .map((e) => `1e${e}`);
    fc.assert(
      fc.property(fc.oneof(decimalString, exponentString), (s) => {
        const result = validateClockPeriod(s);
        expect(result.valid).toBe(false);
        expect(result.error).toBeTruthy();
        expect(result.value).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 5.4 — arbitrary non-numeric / blank / whitespace
  // strings are rejected.
  it("rejects non-numeric, blank, and whitespace-only strings", () => {
    const nonNumeric = fc
      .string()
      .filter((s) => !/^[+-]?\d+$/.test(s.trim()));
    const blankish = fc.constantFrom("", " ", "   ", "\t", "\n", "  \t \n ");
    fc.assert(
      fc.property(fc.oneof(nonNumeric, blankish), (s) => {
        const result = validateClockPeriod(s);
        expect(result.valid).toBe(false);
        expect(result.error).toBeTruthy();
        expect(result.value).toBeUndefined();
      }),
      { numRuns: 300 },
    );
  });

  // Explicit boundary checks called out in the property specification.
  it("accepts the inclusive boundaries and rejects just outside them", () => {
    expect(validateClockPeriod(1).valid).toBe(true);
    expect(validateClockPeriod("1").valid).toBe(true);
    expect(validateClockPeriod(100000).valid).toBe(true);
    expect(validateClockPeriod("100000").valid).toBe(true);

    expect(validateClockPeriod(0).valid).toBe(false);
    expect(validateClockPeriod("0").valid).toBe(false);
    expect(validateClockPeriod(100001).valid).toBe(false);
    expect(validateClockPeriod("100001").valid).toBe(false);
  });
});
