/** Native status projection never exposes paths or secret-shaped extra fields to the browser. */
import { expect, it } from 'vitest'
import { captureHealth } from '../src/capture-health.ts'

it('projects source states while dropping native paths and extra credential fields', () => {
  const snapshot = captureHealth({ sources: [{ source: { id: 'local', root: '/private/source', token: 'not-a-real-token' }, enabled: true, status: { state: 'waiting', observations: 10, last_success_ms: '1793717401740', token: 'not-a-real-token' } }] })
  expect(snapshot).toEqual({ runtime: 'ready', sources: [{ id: 'local', enabled: true, state: 'waiting', observations: 10, lastSuccessMs: '1793717401740', error: null }] })
  expect(JSON.stringify(snapshot)).not.toContain('/private/source')
  expect(JSON.stringify(snapshot)).not.toContain('not-a-real-token')
})

it.each([{ sources: null }, { sources: [{ source: { id: 'a' }, enabled: true, status: { state: 'unknown' } }] }, { sources: [{ source: { id: 'a' }, enabled: true, status: { state: 'waiting', observations: -1 } }] }])('refuses malformed native status', (value) => {
  expect(() => captureHealth(value)).toThrow('capture status')
})
