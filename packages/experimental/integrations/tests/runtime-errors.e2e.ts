/** Built package exports must agree on the errors that affect sign-in and receipt handling. */
import { createRequire } from 'node:module'
import { expect, it } from 'vitest'

it('shares the Host error constructor with built app plugins and HTTP operations', () => {
  const load = createRequire(import.meta.url)
  const host = load('@moonweaveai/orsus-experimental-integrations') as typeof import('../src/index.ts')
  const app = load('@moonweaveai/orsus-experimental-integrations/errors') as typeof import('../src/errors.ts')
  const http = load('@moonweaveai/orsus-experimental-integrations/http') as typeof import('../src/http.ts')
  expect(host.IntegrationError).toBe(app.IntegrationError)
  expect(() => http.requestUrl('https://example.test', { path: 'repos/{missing}' })).toThrow(host.IntegrationError)
  expect(new app.IntegrationError('Sign in again', 'INTEGRATION_FAILED', { problem: 'signed-out' })).toBeInstanceOf(host.IntegrationError)
})
