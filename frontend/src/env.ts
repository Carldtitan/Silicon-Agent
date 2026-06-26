/**
 * Validated access to build-time environment variables.
 *
 * Requirement 17.2: The frontend reads the backend WebSocket URL and REST API
 * base URL from VITE_WS_URL and VITE_API_URL, which are injected at build time.
 *
 * The Vite config (see vite.config.ts) fails the production build if either
 * variable is missing. This module provides a typed, validated accessor for the
 * rest of the application and guards against missing values at runtime as well.
 */

interface AppEnv {
  /** Backend WebSocket endpoint, e.g. wss://host/ws */
  wsUrl: string
  /** Backend REST API base URL, e.g. https://host/api */
  apiUrl: string
}

function readEnv(): AppEnv {
  const wsUrl = import.meta.env.VITE_WS_URL
  const apiUrl = import.meta.env.VITE_API_URL

  const missing: string[] = []
  if (!wsUrl) missing.push('VITE_WS_URL')
  if (!apiUrl) missing.push('VITE_API_URL')

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}.`,
    )
  }

  return { wsUrl, apiUrl }
}

export const env: AppEnv = readEnv()
