/** A real agent turn: every model-visible result and card is rebuilt from the Session log alone. */
import { afterEach, describe, expect, it } from 'vitest'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { SessionId, type SessionEvent } from '@moonweaveai/orsus-session'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { recallValue, rememberValue, runTurn, setup, teardown } from './harness.ts'

afterEach(teardown)

type ToolResultEvent = SessionEvent<'tool/result'>
type ToolCallEvent = SessionEvent<'tool/call'>

function textOfResult(event: ToolResultEvent): string {
  return event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('')
}

describe('memory tools in a recorded turn', () => {
  it('logs results that render identically from the logged value, and cites a logged event as the source', async () => {
    const fixture = await setup([
      toolCallResponse('c1', 'memory_remember', { statement: 'Deploys freeze on Fridays', entities: ['deploys'] }),
      toolCallResponse('c2', 'memory_recall', { query: 'deploys freeze' }),
      toolCallResponse('c3', 'memory_request_forget', { factId: 'fact-1', reason: 'freeze was lifted' }),
      textResponse('done'),
    ])
    await runTurn(fixture.agent, 'remember and recall')
    const events = fixture.agent.session.snapshotEvents()
    const calls = events.filter((event): event is ToolCallEvent => event.type === 'tool/call')
    const results = events.filter((event): event is ToolResultEvent => event.type === 'tool/result')
    expect(calls.map(event => event.data.name)).toEqual(['memory_remember', 'memory_recall', 'memory_request_forget'])
    expect(results).toHaveLength(3)

    const scope = scopeOf(fixture.agent.ctx)
    for (const [index, result] of results.entries()) {
      const call = calls[index]!
      const tool = fixture.ctx.tools.get(call.data.name, scope)!
      const text = textOfResult(result)
      const args = JSON.parse(call.data.arguments) as JsonValue
      expect(result.data.message.isError).toBe(false)
      expect(tool.output.render(args, JSON.parse(text) as JsonValue)).toEqual([{ type: 'text', text }])
      expect(tool.presentResult?.(args, {
        content: [...result.data.message.content],
        isError: false,
        ...result.data.meta === undefined ? {} : { meta: result.data.meta },
      })?.card).toBe('generic')
    }

    const remembered = rememberValue(results[0]!.data.message)
    const recalled = recallValue(results[1]!.data.message)
    expect(recalled.facts.map(item => item.id)).toEqual([remembered.id])
    expect(recalled.facts[0]?.source).toEqual(remembered.source)
    expect(remembered.source.session).toBe(SessionId('resident-session'))
    expect(events[remembered.source.seq]?.type).toBe('tool/call')
    expect(events[remembered.source.seq]?.data).toMatchObject({ name: 'memory_remember' })
    expect(fixture.link.requests).toHaveLength(1)
    expect(results[2]!.data.meta).toMatchObject({ requestId: 'forget-1', status: 'pending', factId: 'fact-1' })
  })
})
