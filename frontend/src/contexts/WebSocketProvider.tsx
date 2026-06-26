/**
 * WebSocketProvider — manages the WebSocket connection to the backend and
 * exposes connection state plus messaging helpers through React Context.
 *
 * Requirements:
 * - 7.3: Reconnect with exponential backoff (start 1s, max 30s, max 10 attempts)
 *        and expose a status indicator ("connected" | "reconnecting" |
 *        "disconnected").
 * - 7.6: After the maximum number of attempts (10), show a persistent
 *        "disconnected" indicator and provide a manual reconnect action.
 * - 5.5: Stream incoming server messages so consumers can render them.
 * - 5.6: Surface connection-lost state so the UI can react (disable input,
 *        show indicator) and automatically attempt to reconnect.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { env } from "../env";
import type {
  ClientMessage,
  ConnectionStatus,
  ServerMessage,
  WebSocketContextValue,
} from "../types";

// ---------------------------------------------------------------------------
// Reconnection policy constants
// ---------------------------------------------------------------------------

/** Maximum number of automatic reconnection attempts (Requirement 7.3/7.6). */
export const MAX_RECONNECT_ATTEMPTS = 10;

/** Maximum backoff delay, in seconds (Requirement 7.3). */
export const MAX_BACKOFF_SECONDS = 30;

/**
 * Pure computation of the reconnection delay for a given attempt number.
 *
 * For attempt N (1-based), the delay is `min(2^(N-1), 30)` seconds, yielding
 * the sequence 1, 2, 4, 8, 16, 30, 30, ... capped at {@link MAX_BACKOFF_SECONDS}.
 *
 * This is exported as a pure function so it can be unit/property tested in
 * isolation (see Property 8: Exponential backoff computation).
 *
 * @param attempt 1-based attempt number (values < 1 are treated as 1).
 * @returns delay in seconds.
 */
export function backoffDelay(attempt: number): number {
  const n = attempt < 1 ? 1 : Math.floor(attempt);
  return Math.min(2 ** (n - 1), MAX_BACKOFF_SECONDS);
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

/**
 * Extended context value: the shared {@link WebSocketContextValue} plus a
 * manual `reconnect` action used after automatic attempts are exhausted
 * (Requirement 7.6).
 */
export interface WebSocketProviderValue extends WebSocketContextValue {
  /** Manually restart the connection lifecycle (resets the attempt counter). */
  reconnect: () => void;
}

const WebSocketContext = createContext<WebSocketProviderValue | null>(null);

export interface WebSocketProviderProps {
  children: ReactNode;
  /** Override the WebSocket URL; defaults to {@link env.wsUrl}. Useful for tests. */
  url?: string;
}

export function WebSocketProvider({ children, url }: WebSocketProviderProps) {
  const wsUrl = url ?? env.wsUrl;

  const [status, setStatus] = useState<ConnectionStatus>("reconnecting");
  const [lastMessage, setLastMessage] = useState<ServerMessage | null>(null);

  // Mutable refs that should not trigger re-renders.
  const socketRef = useRef<WebSocket | null>(null);
  const attemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards against scheduling reconnects after the provider unmounts.
  const closedByUserRef = useRef(false);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  // connect() is declared via ref so scheduleReconnect can call it without a
  // circular dependency between the two callbacks.
  const connectRef = useRef<() => void>(() => {});

  const scheduleReconnect = useCallback(() => {
    if (closedByUserRef.current) return;

    attemptsRef.current += 1;
    const attempt = attemptsRef.current;

    // Requirement 7.6: stop after the maximum number of attempts and surface a
    // persistent "disconnected" state with a manual reconnect action.
    if (attempt > MAX_RECONNECT_ATTEMPTS) {
      setStatus("disconnected");
      return;
    }

    setStatus("reconnecting");
    const delaySeconds = backoffDelay(attempt);
    clearReconnectTimer();
    reconnectTimerRef.current = setTimeout(() => {
      connectRef.current();
    }, delaySeconds * 1000);
  }, [clearReconnectTimer]);

  const connect = useCallback(() => {
    if (closedByUserRef.current) return;

    // Tear down any existing socket before opening a new one.
    if (socketRef.current) {
      socketRef.current.onopen = null;
      socketRef.current.onmessage = null;
      socketRef.current.onerror = null;
      socketRef.current.onclose = null;
      try {
        socketRef.current.close();
      } catch {
        // ignore close errors
      }
      socketRef.current = null;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      // Construction can throw for malformed URLs; treat as a failed attempt.
      scheduleReconnect();
      return;
    }
    socketRef.current = socket;

    socket.onopen = () => {
      attemptsRef.current = 0;
      setStatus("connected");
    };

    socket.onmessage = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data as string) as ServerMessage;
        setLastMessage(parsed);
      } catch {
        // Ignore malformed payloads rather than crashing the connection.
      }
    };

    socket.onerror = () => {
      // onclose will follow and drive the reconnect logic.
    };

    socket.onclose = () => {
      socketRef.current = null;
      if (closedByUserRef.current) return;
      scheduleReconnect();
    };
  }, [wsUrl, scheduleReconnect]);

  // Keep the ref pointed at the latest connect implementation.
  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);

  // Establish the initial connection and clean up on unmount.
  useEffect(() => {
    closedByUserRef.current = false;
    attemptsRef.current = 0;
    connect();

    return () => {
      closedByUserRef.current = true;
      clearReconnectTimer();
      if (socketRef.current) {
        socketRef.current.onopen = null;
        socketRef.current.onmessage = null;
        socketRef.current.onerror = null;
        socketRef.current.onclose = null;
        try {
          socketRef.current.close();
        } catch {
          // ignore close errors
        }
        socketRef.current = null;
      }
    };
    // connect/clearReconnectTimer are stable for a given wsUrl.
  }, [connect, clearReconnectTimer]);

  const sendMessage = useCallback((msg: ClientMessage) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
    // If not connected we no-op; the caller can rely on `status` to gate input.
  }, []);

  // Manual reconnect (Requirement 7.6): reset the attempt counter and restart.
  const reconnect = useCallback(() => {
    closedByUserRef.current = false;
    clearReconnectTimer();
    attemptsRef.current = 0;
    setStatus("reconnecting");
    connect();
  }, [clearReconnectTimer, connect]);

  const value = useMemo<WebSocketProviderValue>(
    () => ({ status, sendMessage, lastMessage, reconnect }),
    [status, sendMessage, lastMessage, reconnect],
  );

  return (
    <WebSocketContext.Provider value={value}>
      {children}
    </WebSocketContext.Provider>
  );
}

/**
 * Consume the WebSocket context. Throws if used outside a
 * {@link WebSocketProvider}.
 */
export function useWebSocket(): WebSocketProviderValue {
  const ctx = useContext(WebSocketContext);
  if (ctx === null) {
    throw new Error("useWebSocket must be used within a WebSocketProvider");
  }
  return ctx;
}
