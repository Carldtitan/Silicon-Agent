/**
 * Initial backend-connectivity probe (Requirement 17.5).
 *
 * Requirement 17.5: "IF the Frontend cannot establish a connection to the
 * Backend WebSocket or REST API within 10 seconds, THEN THE Frontend SHALL
 * display a user-visible message indicating the connection failure and retry
 * the connection up to 3 times with a 5-second interval between attempts."
 *
 * The ongoing WebSocket lifecycle (reconnection with exponential backoff) is
 * owned by `WebSocketProvider` (Requirements 7.3 / 7.6). This module covers the
 * distinct concern of the *initial* connectivity check: a lightweight REST
 * health probe with a 10-second per-attempt timeout that retries up to 3 times
 * at 5-second intervals and surfaces a user-visible message on failure.
 *
 * The core logic is dependency-injected (attempt function, sleep, timeout) so
 * it can be unit tested without real timers or network access.
 */

/** Per-attempt connection timeout, in milliseconds (Requirement 17.5). */
export const CONNECTION_TIMEOUT_MS = 10_000;

/** Maximum number of retries after the initial attempt (Requirement 17.5). */
export const MAX_CONNECTION_RETRIES = 3;

/** Delay between attempts, in milliseconds (Requirement 17.5). */
export const RETRY_INTERVAL_MS = 5_000;

/** An attempt: resolves if connectivity is established, rejects otherwise. */
export type ConnectionAttempt = (signal: AbortSignal) => Promise<void>;

export interface ProbeOptions {
  /** Per-attempt timeout in ms. Defaults to {@link CONNECTION_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Number of retries after the first attempt. Defaults to {@link MAX_CONNECTION_RETRIES}. */
  maxRetries?: number;
  /** Delay between attempts in ms. Defaults to {@link RETRY_INTERVAL_MS}. */
  retryIntervalMs?: number;
  /** Injectable sleep (for tests). Defaults to a real setTimeout-based delay. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Notified each time an attempt fails. `willRetry` is true when another
   * attempt will follow after {@link RETRY_INTERVAL_MS}. Used by the UI to show
   * the connection-failure message as soon as the first 10s attempt fails.
   */
  onAttemptFailed?: (attempt: number, willRetry: boolean) => void;
}

export interface ProbeResult {
  /** True if any attempt succeeded. */
  ok: boolean;
  /** Total number of attempts made (1 initial + up to maxRetries). */
  attempts: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run a single connection attempt, rejecting if it does not complete within
 * `timeoutMs`. Aborts the attempt's AbortSignal on timeout so cooperating
 * callers (e.g. fetch) can cancel in-flight work.
 */
export function runWithTimeout(
  attempt: ConnectionAttempt,
  timeoutMs: number,
): Promise<void> {
  const controller = new AbortController();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Connection attempt timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    attempt(controller.signal).then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Attempt to establish backend connectivity, retrying on failure.
 *
 * Makes an initial attempt plus up to `maxRetries` additional attempts, each
 * bounded by `timeoutMs`, sleeping `retryIntervalMs` between attempts. Resolves
 * as soon as one attempt succeeds; otherwise resolves with `ok: false` after
 * all attempts are exhausted.
 */
export async function probeConnection(
  attempt: ConnectionAttempt,
  options: ProbeOptions = {},
): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? CONNECTION_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? MAX_CONNECTION_RETRIES;
  const retryIntervalMs = options.retryIntervalMs ?? RETRY_INTERVAL_MS;
  const sleep = options.sleep ?? defaultSleep;

  const totalAttempts = maxRetries + 1;

  for (let attemptNum = 1; attemptNum <= totalAttempts; attemptNum += 1) {
    try {
      await runWithTimeout(attempt, timeoutMs);
      return { ok: true, attempts: attemptNum };
    } catch {
      const willRetry = attemptNum < totalAttempts;
      options.onAttemptFailed?.(attemptNum, willRetry);
      if (willRetry) {
        await sleep(retryIntervalMs);
      }
    }
  }

  return { ok: false, attempts: totalAttempts };
}

/**
 * Default connection attempt: a GET against the backend REST health endpoint.
 * Throws if the response is not ok or the request is aborted/fails.
 */
export async function checkBackendHealth(
  apiUrl: string,
  signal: AbortSignal,
): Promise<void> {
  const base = apiUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/health`, { signal });
  if (!res.ok) {
    throw new Error(`Backend health check failed with status ${res.status}`);
  }
}
