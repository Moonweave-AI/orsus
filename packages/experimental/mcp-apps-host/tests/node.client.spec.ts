/** The conversation node folds app events per Turn and the tail reads only apps before the closing reply. */
import { describe, expect, it } from 'vitest'
import { appsForClosing, mcpAppsDefinition, type McpAppEntry } from '../src/client/node.ts'

type State = NonNullable<ReturnType<typeof mcpAppsDefinition.start>>
const event = (type: string, data: Record<string, unknown>, seq = 1) => ({ type, data, seq }) as never

function fold(...events: Array<ReturnType<typeof event>>): State {
  let state = mcpAppsDefinition.start({} as never, { event: event('turn/start', { turn: 1 }), id: '1', role: 'start' } as never, {} as never)
  for (const next of events) {
    state = mcpAppsDefinition.update({ state } as never, { event: next } as never)
  }
  return state
}

const resource = (seq: number, callId: string) => event('mcp-apps/resource', { turn: 1, callId, uri: `ui://demo/${callId}`, server: 'demo' }, seq)
const result = (seq: number, callId: string, text: string, isError = false) => event('tool/result', {
  turn: 1, message: { isError, source: { callId }, content: [{ type: 'text', text }, { type: 'image' }] },
}, seq)

describe('match', () => {
  it('claims turn starts, resources and tool results by turn, and nothing else', () => {
    const match = (value: ReturnType<typeof event>) => mcpAppsDefinition.match(value)
    expect(match(event('turn/start', { turn: 3 }))).toEqual({ id: '3', role: 'start' })
    expect(match(event('mcp-apps/resource', { turn: 3 }))).toEqual({ id: '3', role: 'update' })
    expect(match(event('tool/result', { turn: 3 }))).toEqual({ id: '3', role: 'update' })
    expect(match(event('assistant/message', { turn: 3 }))).toBeNull()
  })

  it('refuses a start that is not a turn start', () => {
    expect(() => mcpAppsDefinition.start({} as never, { event: event('tool/result', {}) } as never, {} as never)).toThrow('turn/start')
  })
})

describe('update', () => {
  it('collects apps in order and attaches the text of their own tool result', () => {
    const state = fold(resource(2, 'a'), result(3, 'a', 'first'), resource(4, 'b'), result(5, 'other', 'ignored'), result(6, 'b', 'second'))
    expect(state.apps.map(app => [app.callId, app.resultText])).toEqual([['a', 'first'], ['b', 'second']])
  })

  it('ignores failed results and results for calls without an app', () => {
    const state = fold(resource(2, 'a'), result(3, 'a', 'failed', true), result(4, 'none', 'x'))
    expect(state.apps[0]?.resultText).toBeUndefined()
  })

  it('keeps the first result text when a call settles twice', () => {
    const state = fold(resource(2, 'a'), result(3, 'a', 'first'), result(4, 'a', 'second'))
    expect(state.apps[0]?.resultText).toBe('first')
  })
})

describe('location data', () => {
  const build = (state: State | undefined, scope: 'turn' | 'step', previous: unknown = null) =>
    mcpAppsDefinition.buildLocationData!({ state } as never, scope, previous as never)

  it('publishes turn data only, and reuses the previous value while the apps are unchanged', () => {
    const state = fold(resource(2, 'a'))
    expect(build(state, 'step')).toBeNull()
    expect(build(undefined, 'turn')).toBeNull()
    const first = build(state, 'turn')
    expect(first).toMatchObject({ kind: 'turn', turn: 1, key: 'mcpApps', value: { apps: state.apps } })
    expect(build(state, 'turn', first)).toBe(first)
    expect(build(fold(resource(2, 'a'), resource(3, 'b')), 'turn', first)).not.toBe(first)
  })
})

describe('appsForClosing', () => {
  it('returns apps received before the closing sequence', () => {
    const apps: McpAppEntry[] = [3, 8].map(seq => ({ seq, callId: `c${seq}`, uri: 'u', server: 's', resultText: undefined }) as McpAppEntry)
    const owner = (seq: number, data: unknown) => ({ seq, turn: { data: { get: () => data } } }) as never
    expect(appsForClosing(owner(5, { apps })).map(app => app.seq)).toEqual([3])
    expect(appsForClosing(owner(5, undefined))).toEqual([])
  })
})
