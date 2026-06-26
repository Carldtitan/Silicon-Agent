import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Build-time environment variable validation.
 *
 * Requirement 17.2 / 17.3: The frontend configures the backend WebSocket URL
 * (VITE_WS_URL) and REST API base URL (VITE_API_URL) at build time. If either
 * variable is missing or empty when running a production build, the build MUST
 * fail with an error message naming every missing variable.
 */
const REQUIRED_BUILD_ENV_VARS = ['VITE_WS_URL', 'VITE_API_URL'] as const

function validateBuildEnv(env: Record<string, string>): void {
  const missing = REQUIRED_BUILD_ENV_VARS.filter(
    (name) => !env[name] || env[name].trim() === '',
  )

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s) for the frontend build: ` +
        `${missing.join(', ')}. ` +
        `Set them (e.g. in a .env file or your CI environment) before running \`npm run build\`. ` +
        `See .env.example for the expected format.`,
    )
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode, command }) => {
  // Load env vars (including those without the VITE_ prefix) from .env files
  // and process.env so the build can validate them.
  const env = loadEnv(mode, process.cwd(), '')

  // Only enforce the presence of build-time variables for production builds.
  // The dev server can run without them so contributors can iterate locally.
  if (command === 'build') {
    validateBuildEnv(env)
  }

  return {
    plugins: [react()],
  }
})
