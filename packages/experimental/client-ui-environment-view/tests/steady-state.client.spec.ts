/** State that ignores new frames of the same picture. */
import { expect, it } from 'vitest'
import type { EnvironmentViewState } from '../src/client/model.ts'
import { withoutFrames } from '../src/client/steady-state.ts'

it('changes only when more than the pixels of the picture changes', () => {
  const select = withoutFrames()
  const base = { connection: 'connecting', busy: false } as EnvironmentViewState
  expect(select(base)).toBe(base)
  const first = { ...base, connection: 'live', screen: { data: 'a', width: 1, height: 1 } } as EnvironmentViewState
  expect(select(first)).toBe(first)
  expect(select({ ...first, screen: { data: 'b', width: 1, height: 1 } })).toBe(first)
  const busy = { ...first, busy: true }
  expect(select(busy)).toBe(busy)
  const gone = { ...busy, screen: undefined }
  expect(select(gone)).toBe(gone)
})
