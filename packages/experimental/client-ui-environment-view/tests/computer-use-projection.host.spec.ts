import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@moonweaveai/orsus-session'
import {
  computerEndingProjection, computerSignInProjection, computerUseProjection, lostSignInReturn, type ComputerUseState,
} from '../src/computer-use-projection.ts'

const event = (type: string, data: object): SessionEvent => ({ type, data }) as SessionEvent
const call = (name: string) => event('tool/call', { name })
const bound = (isolation: string) => event('environment/bound', { isolation })
const fold = (...events: SessionEvent[]): ComputerUseState =>
  events.reduce<ComputerUseState>((state, next) => computerUseProjection.apply(state, next), computerUseProjection.init())

describe('computer-use projection', () => {
  it('classifies the Session by the computer its Tool calls operate', () => {
    expect(fold(call('read')).place).toBeNull()
    expect(fold(call('browser_click')).place).toBe('tab')
    expect(fold(call('cua')).place).toBe('mine')
    expect(fold(bound('same-world'), call('cua')).place).toBe('mine')
    expect(fold(bound('container'), call('cua_replay_skill')).place).toBe('own')
    expect(fold(event('tool/ptc-dispatch-start', { name: 'browser_snapshot' }), call('read')).place).toBe('tab')
  })

  it('follows a changed environment binding', () => {
    const changed = (current: object | undefined) => event('environment/changed', { current })
    expect(fold(changed({ isolation: 'vm' }), call('cua')).place).toBe('own')
    expect(fold(bound('vm'), changed(undefined), call('cua')).place).toBe('mine')
  })

  it('returns the same state for events that change nothing', () => {
    const state = fold(call('cua'))
    expect(computerUseProjection.apply(state, call('read'))).toBe(state)
    expect(computerUseProjection.apply(state, event('user/message', {}))).toBe(state)
    expect(computerUseProjection.wire.view(state)).toBe('mine')
  })
})

describe('computer sign-in projection', () => {
  const takeover = (phase: string, reason: string) =>
    event('computer/takeover', { phase, reason, takeoverId: 'tk-1', target: 'tab', startedAt: 1_000 })

  it('reports a sign-in handoff until its return', () => {
    const waiting = computerSignInProjection.apply(computerSignInProjection.init(), takeover('started', 'signin'))
    expect(computerSignInProjection.wire.view(waiting)).toBe(true)
    const returned = computerSignInProjection.apply(waiting, takeover('returned', 'signin'))
    expect(computerSignInProjection.wire.view(returned)).toBe(false)
    expect(computerSignInProjection.apply(computerSignInProjection.init(), takeover('started', 'manual'))).toBeNull()
    expect(computerSignInProjection.stateSchema.parse(waiting)).toEqual(waiting)
    const other = event('computer/takeover', { phase: 'returned', reason: 'signin', takeoverId: 'tk-0' })
    expect(computerSignInProjection.apply(waiting, other)).toBe(waiting)
  })

  it('writes a released return for a handoff the log left open', () => {
    const waiting = computerSignInProjection.apply(computerSignInProjection.init(), takeover('started', 'signin'))
    const lost = lostSignInReturn(waiting, 6_000)
    expect(lost).toEqual({
      phase: 'returned', takeoverId: 'tk-1', target: 'tab', reason: 'signin', returnReason: 'released',
      surface: 'browser', startedAt: 1_000, endedAt: 6_000, durationMs: 5_000,
    })
    expect(computerSignInProjection.apply(waiting, event('computer/takeover', lost!))).toBeNull()
    expect(lostSignInReturn(null, 6_000)).toBeUndefined()
  })
})

describe('computer ending projection', () => {
  const read = (...events: SessionEvent[]) => computerEndingProjection.wire.view(
    events.reduce((state, next) => computerEndingProjection.apply(state, next), computerEndingProjection.init()))
  const view = (...events: SessionEvent[]) => read(...events).ending
  const end = (kind: string, turn = 1) => event('turn/end', { turn, reason: { kind } })

  it('states how a turn with computer operations ended', () => {
    expect(view(call('read'), end('completed'))).toBeNull()
    expect(view(call('browser_click'))).toBeNull()
    expect(view(call('browser_click'), end('completed'))).toBe('done')
    expect(view(event('tool/ptc-dispatch-start', { name: 'cua' }), end('aborted'))).toBe('stopped')
    expect(view(call('cua'), end('interrupted'))).toBe('stopped')
    expect(view(call('cua'), end('error'))).toBeNull()
  })

  it('lists only the completed turns that operated a computer', () => {
    const start = () => event('turn/start', {})
    expect(read(
      start(), call('cua'), end('completed', 1),
      start(), call('read'), end('completed', 2),
      start(), call('browser_click'), end('aborted', 3),
      start(), call('browser_click'), end('completed', 4),
    ).doneTurns).toEqual([1, 4])
  })

  it('reopens on a later turn and keeps the state for events that change nothing', () => {
    expect(view(call('cua'), end('completed'), event('turn/start', {}))).toBeNull()
    const state = computerEndingProjection.apply(computerEndingProjection.init(), call('cua'))
    expect(computerEndingProjection.apply(state, call('cua'))).toBe(state)
    expect(computerEndingProjection.stateSchema.parse(state)).toEqual(state)
  })
})
