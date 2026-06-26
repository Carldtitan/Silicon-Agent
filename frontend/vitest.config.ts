import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Vitest configuration for SiliconAgent frontend.
// Property tests (fast-check) live under src/__tests__/properties,
// example-based unit tests under src/__tests__/unit, and integration
// tests under src/__tests__/integration (see design Testing Strategy).
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/__tests__/setup.ts'],
    include: ['src/**/*.{test,spec,prop.test}.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      reportsDirectory: './coverage',
    },
  },
})
