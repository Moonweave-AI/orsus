import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@moonweaveai/orsus-session'
import {
  computerEndingProjection, computerSignInProjection, computerStepsProjection, computerUseProjection, lostSignInReturn,
  workDeviceProjection,
  type ComputerUseState,
} from '../src/computer-use-projection.ts'

const event = (type: string, data: object): SessionEvent => ({ type, data }) as SessionEvent
const call = (name: string, callId = 'c') => event('tool/call', { name, callId })
const result = (isError: boolean, callId = 'c') => event('tool/result', { message: { isError, source: { callId } } })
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

describe('work device projection', () => {
  it('names the kind of device the Session is bound to', () => {
    const { apply, init } = workDeviceProjection
    const place = (provider: string, isolation: string) => ({ provider, isolation })
    expect(init()).toBeNull()
    expect(apply(null, event('environment/bound', place('host', 'same-world')))).toBe('host')
    expect(apply(null, event('environment/bound', place('docker', 'container')))).toBe('container')
    expect(apply('host', event('environment/changed', { current: place('ssh', 'remote') }))).toBe('ssh')
    expect(apply('ssh', event('environment/changed', {}))).toBeNull()
    expect(apply('ssh', event('user/message', {}))).toBe('ssh')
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

  it('does not call a turn done when its latest computer operation failed', () => {
    const ptc = (type: string, data: object) => event(type, { name: 'cua', subCallId: 's', ...data })
    expect(read(call('browser_click'), result(true), end('completed'))).toEqual({ ending: null, doneTurns: [] })
    expect(read(call('browser_click', 'a'), result(true, 'a'), call('browser_click', 'b'), result(false, 'b'), end('completed')))
      .toEqual({ ending: 'done', doneTurns: [1] })
    expect(read(call('browser_click'), result(false), call('read', 'r'), result(true, 'r'), end('completed')).ending).toBe('done')
    expect(read(ptc('tool/ptc-dispatch-start', {}), ptc('tool/ptc-dispatch', { isError: true }), end('completed')).ending).toBeNull()
  })

  it('reopens on a later turn and keeps the state for events that change nothing', () => {
    expect(view(call('cua'), end('completed'), event('turn/start', {}))).toBeNull()
    const state = computerEndingProjection.apply(computerEndingProjection.init(), call('cua'))
    expect(computerEndingProjection.apply(state, result(false))).toBe(state)
    expect(computerEndingProjection.stateSchema.parse(state)).toEqual(state)
  })
})

describe('computer step list projection', () => {
  const at = (type: string, time: number, data: object): SessionEvent => ({ type, time, data }) as SessionEvent

  it('lists computer operations and returned takeovers, newest first', () => {
    const steps = [
      at('tool/call', 1, { callId: 'c1', name: 'cua', arguments: '{"method":"getState","params":{}}' }),
      at('tool/call', 2, { callId: 'c2', name: 'read', arguments: '{}' }),
      at('tool/ptc-dispatch-start', 3, { subCallId: 'c3', name: 'browser_navigate', arguments: { url: 'https://example.com' } }),
      at('computer/takeover', 4, { phase: 'returned', takeoverId: 'tk-1', durationMs: 12_400 }),
    ].reduce((state, next) => computerStepsProjection.apply(state, next), computerStepsProjection.init())
    expect(steps).toEqual([
      { id: 'tk-1', at: 4, operation: 'takeover', seconds: 12 },
      { id: 'c3', at: 3, operation: 'page', target: 'https://example.com' },
      { id: 'c1', at: 1, operation: 'look' },
    ])
    expect(computerStepsProjection.stateSchema.parse(steps)).toEqual(steps)
  })
})
