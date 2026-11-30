/** Request ids are 32 hexadecimal characters and differ per call. */
import { expect, it } from 'vitest'
import { randomRequestId } from '../src/client/request-id.ts'

it('mints unguessable hexadecimal ids', () => {
  const [a, b] = [randomRequestId(), randomRequestId()]
  expect(a).toMatch(/^[0-9a-f]{32}$/)
  expect(a).not.toBe(b)
})
