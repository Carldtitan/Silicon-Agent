/**
 * ConnectionBanner — surfaces the initial backend-connectivity state to the
 * user (Requirement 17.5).
 *
 * On mount it probes the backend REST API health endpoint with a 10-second
 * per-attempt timeout, retrying up to 3 times at 5-second intervals (see
 * `connectionProbe.ts`). As soon as the first attempt fails it shows a
 * user-visible message; while retries are pending it shows a "retrying"
 * message; once all attempts are exhausted it shows a persistent failure
 * message with a manual retry action. On success the banner renders nothing.
 *
 * This complements `WebSocketProvider`, which owns the ongoing WebSocket
 * reconnection lifecycle (Requirements 7.3 / 7.6).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { env } from "../env";
import { checkBackendHealth, probeConnection } from "../connectionProbe";

type ProbeState = "checking" | "retrying" | "failed" | "ok";

export interface ConnectionBannerProps {
  /**
   * Override the connection attempt (primarily for tests). Defaults to a REST
   * health probe against {@link env.apiUrl}.
   */
  attempt?: (signal: AbortSignal) => Promise<void>;
}

export function ConnectionBanner({ attempt }: ConnectionBannerProps) {
  const [state, setState] = useState<ProbeState>("checking");
  // Incremented to re-trigger the probe effect on manual retry.
  const [runId, setRunId] = useState(0);
  const attemptRef = useRef(attempt);
  attemptRef.current = attempt;

  useEffect(() => {
    let cancelled = false;
    setState("checking");

    const connect =
      attemptRef.current ?? ((signal: AbortSignal) => checkBackendHealth(env.apiUrl, signal));

    void probeConnection(connect, {
      onAttemptFailed: (_attemptNum, willRetry) => {
        if (cancelled) return;
        // Requirement 17.5: show the failure message as soon as an attempt
        // fails; keep it visible (as "retrying") while further attempts run.
        setState(willRetry ? "retrying" : "failed");
      },
    }).then((result) => {
      if (cancelled) return;
      setState(result.ok ? "ok" : "failed");
    });

    return () => {
      cancelled = true;
    };
  }, [runId]);

  const handleRetry = useCallback(() => {
    setRunId((id) => id + 1);
  }, []);

  if (state === "ok" || state === "checking") {
    return null;
  }

  const retrying = state === "retrying";

  return (
    <div className="connection-banner" role="alert" aria-live="assertive">
      <span className="connection-banner__message">
        {retrying
          ? "Can't reach the SiliconAgent backend. Retrying…"
          : "Can't reach the SiliconAgent backend. Check your connection and try again."}
      </span>
      {!retrying && (
        <button
          type="button"
          className="connection-banner__retry"
          onClick={handleRetry}
        >
          Retry
        </button>
      )}
    </div>
  );
}

export default ConnectionBanner;
