// Feature: silicon-agent, Property 8: For any reconnection attempt number N
// (where 1 <= N <= 10), the computed delay SHALL equal min(2^(N-1), 30) seconds.
//
// Validates: Requirements 7.3

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  backoffDelay,
  MAX_BACKOFF_SECONDS,
  MAX_RECONNECT_ATTEMPTS,
} from "../../contexts/WebSocketProvider";

describe("Property 8: Exponential backoff computation", () => {
  // Validates: Requirements 7.3
  it("delay equals min(2^(N-1), 30) for any attempt N in [1, 10]", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_RECONNECT_ATTEMPTS }),
        (attempt) => {
          const expected = Math.min(2 ** (attempt - 1), MAX_BACKOFF_SECONDS);
          expect(backoffDelay(attempt)).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 7.3 — delay is monotonically non-decreasing.
  it("is monotonically non-decreasing across consecutive attempts", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_RECONNECT_ATTEMPTS - 1 }),
        (attempt) => {
          expect(backoffDelay(attempt + 1)).toBeGreaterThanOrEqual(
            backoffDelay(attempt),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  // Validates: Requirements 7.3 — delay never exceeds the 30s cap.
  it("never exceeds the maximum backoff of 30 seconds", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX_RECONNECT_ATTEMPTS }),
        (attempt) => {
          expect(backoffDelay(attempt)).toBeLessThanOrEqual(
            MAX_BACKOFF_SECONDS,
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  // Explicit boundary checks called out in the property specification.
  it("matches expected delays at boundary attempts", () => {
    expect(backoffDelay(1)).toBe(1); // 2^0 = 1
    expect(backoffDelay(2)).toBe(2); // 2^1 = 2
    expect(backoffDelay(3)).toBe(4); // 2^2 = 4
    expect(backoffDelay(4)).toBe(8); // 2^3 = 8
    expect(backoffDelay(5)).toBe(16); // 2^4 = 16
    expect(backoffDelay(6)).toBe(30); // 2^5 = 32 capped to 30
    expect(backoffDelay(10)).toBe(30); // 2^9 = 512 capped to 30
  });
});
