import { describe, it, expect } from 'vitest'
import fc from 'fast-check'
import { env } from '../../env'

// Smoke test verifying the test toolchain (Vitest + fast-check) and the
// build-time env validation wiring are functional. Real feature tests are
// added in subsequent tasks.
describe('project setup', () => {
  it('exposes validated build-time env values', () => {
    expect(env.wsUrl).toBeTruthy()
    expect(env.apiUrl).toBeTruthy()
  })

  it('runs fast-check property assertions', () => {
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => {
        return a + b === b + a
      }),
    )
  })
})
