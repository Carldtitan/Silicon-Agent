// Feature: silicon-agent, Property 5: For any string of length L submitted to
// the chat input, if L > 2000 the input SHALL be rejected or truncated to 2000
// characters. For any message list of length M, if M > 500 the list SHALL
// retain only the 500 most recent messages in chronological order.
//
// Validates: Requirements 5.1

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  appendBounded,
  capMessages,
  clampInput,
  MAX_INPUT_LENGTH,
  MAX_MESSAGES,
} from "../../components/chatPanelUtils";

describe("Property 5: Chat input and message list bounds", () => {
  // -------------------------------------------------------------------------
  // clampInput
  // -------------------------------------------------------------------------

  // Validates: Requirements 5.1 — result length never exceeds max (default 2000).
  it("clampInput result length is <= max for any string and max", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 1, max: 5000 }),
        (text, max) => {
          expect(clampInput(text, max).length).toBeLessThanOrEqual(max);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Validates: Requirements 5.1 — default cap of 2000 characters.
  it("clampInput honours the default 2000-char cap", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        expect(clampInput(text).length).toBeLessThanOrEqual(MAX_INPUT_LENGTH);
      }),
      { numRuns: 300 },
    );
  });

  // Validates: Requirements 5.1 — input at or under the cap is unchanged.
  it("clampInput leaves strings at or under max unchanged", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 3000 }),
        fc.integer({ min: 0, max: 100 }),
        (text, extra) => {
          // max is always >= the string length, so it must be returned as-is.
          const max = text.length + extra + 1;
          expect(clampInput(text, max)).toBe(text);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Validates: Requirements 5.1 — result is always a prefix of the input.
  it("clampInput result is a prefix of the input", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 1, max: 5000 }),
        (text, max) => {
          const out = clampInput(text, max);
          expect(text.startsWith(out)).toBe(true);
          // And when unchanged-length applies, content matches the slice.
          expect(out).toBe(text.slice(0, out.length));
        },
      ),
      { numRuns: 300 },
    );
  });

  // Validates: Requirements 5.1 — when length <= max the value is identical.
  it("clampInput is identity when length <= max", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 1, max: 5000 }),
        (text, max) => {
          if (text.length <= max) {
            expect(clampInput(text, max)).toBe(text);
          } else {
            expect(clampInput(text, max).length).toBe(max);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  // -------------------------------------------------------------------------
  // capMessages
  // -------------------------------------------------------------------------

  // Validates: Requirements 5.1 — capped list length <= max and equals the
  // most-recent slice in chronological order.
  it("capMessages retains the most recent max items in chronological order", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer(), { maxLength: 1200 }),
        fc.integer({ min: 1, max: 800 }),
        (list, max) => {
          const out = capMessages(list, max);
          expect(out.length).toBeLessThanOrEqual(max);
          const expected = list.slice(Math.max(0, list.length - max));
          expect(out).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Validates: Requirements 5.1 — capMessages does not mutate its input.
  it("capMessages does not mutate the input array", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer(), { maxLength: 700 }),
        fc.integer({ min: 1, max: 500 }),
        (list, max) => {
          const copy = list.slice();
          capMessages(list, max);
          expect(list).toEqual(copy);
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------
  // appendBounded — driven sequence of appends
  // -------------------------------------------------------------------------

  // Validates: Requirements 5.1 — after each append the list length stays at
  // or under the cap and equals the most-recent slice of all appended items in
  // chronological order. Items carry a strictly increasing seq so we can verify
  // ordering and recency precisely against a reference model.
  it("appendBounded keeps the most recent max items in order after every append", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 200 }),
        (max, appendCount) => {
          let list: { seq: number }[] = [];
          const all: { seq: number }[] = [];

          for (let seq = 0; seq < appendCount; seq++) {
            const item = { seq };
            all.push(item);
            list = appendBounded(list, item, max);

            // Length never exceeds the cap.
            expect(list.length).toBeLessThanOrEqual(max);
            // Exactly the most recent items, in chronological order.
            const expectedLen = Math.min(all.length, max);
            expect(list.length).toBe(expectedLen);
            expect(list[0].seq).toBe(all.length - expectedLen);
            expect(list[list.length - 1].seq).toBe(all.length - 1);
            // seq values are strictly increasing (chronological order preserved).
            for (let i = 1; i < list.length; i++) {
              expect(list[i].seq).toBe(list[i - 1].seq + 1);
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 30000);

  // Validates: Requirements 5.1 — appendBounded with the default 500 cap.
  it("appendBounded honours the default 500-message cap", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 700 }), (appendCount) => {
        let list: number[] = [];
        for (let i = 0; i < appendCount; i++) {
          list = appendBounded(list, i);
          expect(list.length).toBeLessThanOrEqual(MAX_MESSAGES);
        }
        const expectedLen = Math.min(appendCount, MAX_MESSAGES);
        expect(list.length).toBe(expectedLen);
        // Tail is the most recent items.
        expect(list[list.length - 1]).toBe(appendCount - 1);
      }),
      { numRuns: 100 },
    );
  }, 30000);
});
