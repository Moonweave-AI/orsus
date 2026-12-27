import { describe, expect, it } from 'vitest'
import { automationWorkProjection } from '../src/index.ts'

describe('automation work projection', () => {
  const message = (source: object) => ({ type: 'user/message', data: { source } }) as never

  it('marks a Session once an automation trigger is recorded and no other', () => {
    const { init, apply } = automationWorkProjection
    expect(apply(init(), message({ kind: 'user' }))).toBe(false)
    expect(apply(init(), message({ kind: 'duty-trigger', source: 'space-chat' }))).toBe(false)
    const marked = apply(init(), message({ kind: 'duty-trigger', source: 'automations' }))
    expect(marked).toBe(true)
    expect(apply(marked, message({ kind: 'user' }))).toBe(true)
  })
})
