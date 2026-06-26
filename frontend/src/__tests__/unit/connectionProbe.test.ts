import { describe, expect, it, vi } from "vitest";
import {
  CONNECTION_TIMEOUT_MS,
  MAX_CONNECTION_RETRIES,
  RETRY_INTERVAL_MS,
  checkBackendHealth,
  probeConnection,
  runWithTimeout,
} from "../../connectionProbe";

// A sleep stub that resolves immediately so retry intervals do not slow tests,
// while still recording the requested delays.
function recordingSleep() {
  const delays: number[] = [];
  const sleep = (ms: number) => {
    delays.push(ms);
    return Promise.resolve();
  };
  return { delays, sleep };
}

describe("connectionProbe constants (Requirement 17.5)", () => {
  it("uses a 10s timeout, 3 retries, and 5s interval", () => {
    expect(CONNECTION_TIMEOUT_MS).toBe(10_000);
    expect(MAX_CONNECTION_RETRIES).toBe(3);
    expect(RETRY_INTERVAL_MS).toBe(5_000);
  });
});

describe("probeConnection", () => {
  it("resolves ok on the first successful attempt without sleeping", async () => {
    const { delays, sleep } = recordingSleep();
    const attempt = vi.fn().mockResolvedValue(undefined);

    const result = await probeConnection(attempt, { sleep });

    expect(result).toEqual({ ok: true, attempts: 1 });
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(delays).toHaveLength(0);
  });

  it("retries up to 3 times then succeeds", async () => {
    const { delays, sleep } = recordingSleep();
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail 1"))
      .mockRejectedValueOnce(new Error("fail 2"))
      .mockResolvedValueOnce(undefined);

    const result = await probeConnection(attempt, { sleep, retryIntervalMs: 5000 });

    expect(result).toEqual({ ok: true, attempts: 3 });
    expect(attempt).toHaveBeenCalledTimes(3);
    // Slept once after each of the two failures.
    expect(delays).toEqual([5000, 5000]);
  });

  it("gives up after the initial attempt plus max retries when all fail", async () => {
    const { delays, sleep } = recordingSleep();
    const attempt = vi.fn().mockRejectedValue(new Error("down"));

    const result = await probeConnection(attempt, { sleep, maxRetries: 3 });

    // 1 initial + 3 retries = 4 total attempts.
    expect(result).toEqual({ ok: false, attempts: 4 });
    expect(attempt).toHaveBeenCalledTimes(4);
    // Sleeps between attempts only (not after the final attempt).
    expect(delays).toEqual([5000, 5000, 5000]);
  });

  it("notifies onAttemptFailed with willRetry flag for each failure", async () => {
    const { sleep } = recordingSleep();
    const attempt = vi.fn().mockRejectedValue(new Error("down"));
    const failures: Array<{ attempt: number; willRetry: boolean }> = [];

    await probeConnection(attempt, {
      sleep,
      maxRetries: 2,
      onAttemptFailed: (attemptNum, willRetry) =>
        failures.push({ attempt: attemptNum, willRetry }),
    });

    expect(failures).toEqual([
      { attempt: 1, willRetry: true },
      { attempt: 2, willRetry: true },
      { attempt: 3, willRetry: false },
    ]);
  });

  it("treats a timed-out attempt as a failure and retries", async () => {
    const { sleep } = recordingSleep();
    // First attempt never resolves -> should hit the timeout; second succeeds.
    const attempt = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>(() => {}))
      .mockResolvedValueOnce(undefined);

    const result = await probeConnection(attempt, { sleep, timeoutMs: 10 });

    expect(result).toEqual({ ok: true, attempts: 2 });
  });
});

describe("runWithTimeout", () => {
  it("rejects when the attempt exceeds the timeout and aborts the signal", async () => {
    let abortedFlag = false;
    const attempt = (signal: AbortSignal) =>
      new Promise<void>(() => {
        signal.addEventListener("abort", () => {
          abortedFlag = true;
        });
      });

    await expect(runWithTimeout(attempt, 10)).rejects.toThrow(/timed out/);
    expect(abortedFlag).toBe(true);
  });

  it("resolves when the attempt completes in time", async () => {
    await expect(
      runWithTimeout(() => Promise.resolve(), 1000),
    ).resolves.toBeUndefined();
  });
});

describe("checkBackendHealth", () => {
  it("resolves when the health endpoint returns ok", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      checkBackendHealth("https://api.example.com/api", new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/api/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    vi.unstubAllGlobals();
  });

  it("strips trailing slashes before appending /health", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);

    await checkBackendHealth("https://api.example.com/api/", new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.com/api/health",
      expect.anything(),
    );

    vi.unstubAllGlobals();
  });

  it("throws when the health endpoint returns a non-ok status", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      checkBackendHealth("https://api.example.com/api", new AbortController().signal),
    ).rejects.toThrow(/503/);

    vi.unstubAllGlobals();
  });
});
