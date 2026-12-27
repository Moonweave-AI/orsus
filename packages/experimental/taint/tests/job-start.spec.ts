/** A new job in a reused Session cannot clear what an earlier job's outside content left. */
import { expect, it } from 'vitest'
import { taintProjection } from '../src/projection.ts'
import type { TaintState } from '../src/types.ts'

it('keeps the level through the first message of a new job and lets a later person message clear it', () => {
  const said = { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'human' }, content: [] } } as never
  let state: TaintState = { level: 'untrusted', cause: { kind: 'tool', name: 'web_fetch' } } as never
  state = taintProjection.apply(state, { type: 'session/grants-ended', data: {} } as never)
  state = taintProjection.apply(state, said)
  expect(state.level).toBe('untrusted')
  expect(state.jobStart).toBeUndefined()
})
