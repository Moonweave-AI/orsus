import { describe, expect, it } from 'vitest'
import { AutomationId, AutomationRunId, createMcpCallExecutor, type ExternalAction, type ExternalContext } from '../src/index.ts'

const call: ExternalAction = { kind: 'mcp-call', server: 'docs', tool: 'search', args: { q: 'a' } }
const http: ExternalAction = { kind: 'http', method: 'GET', url: 'https://example.com/' }

function context(signal = new AbortController().signal): ExternalContext {
  return { ruleId: AutomationId('rule'), runId: AutomationRunId('run'), approver: 'ada', signal }
}

describe('mcp-call executor', () => {
  it('calls the public tool name and returns its text', async () => {
    const names: string[] = []
    const executor = createMcpCallExecutor(() => ({
      execute: (input: { name: string; signal: AbortSignal; arguments: { q: string } }) => {
        names.push(input.name)
        expect(input.arguments).toEqual({ q: 'a' })
        expect(input.signal).toBeInstanceOf(AbortSignal)
        return Promise.resolve({
          isError: false,
          content: [{ type: 'text', text: 'found' }, { type: 'image' }, { type: 'text', text: '' }, { type: 'text', text: 1 }, 'nope'],
        })
      },
    }))
    await expect(executor.run(call, context())).resolves.toBe('found')
    expect(names).toEqual(['mcp__docs__search'])
  })

  it('fails a missing runtime, a tool error, an unreadable result, and an abort', async () => {
    const executor = createMcpCallExecutor(() => ({
      execute: () => Promise.resolve({ isError: true, content: [{ type: 'text', text: 'bad tool' }] }),
    }))
    await expect(executor.run(http, context())).rejects.toThrow(/expected an mcp-call/)
    await expect(createMcpCallExecutor(() => undefined).run(call, context())).rejects.toThrow(/not available/)
    await expect(createMcpCallExecutor(() => ({ execute: 'no' })).run(call, context())).rejects.toThrow(/not available/)
    await expect(executor.run(call, context())).rejects.toThrow(/bad tool/)
    const blank = createMcpCallExecutor(() => ({
      execute: () => Promise.resolve({ isError: true, content: [] }),
    }))
    await expect(blank.run(call, context())).rejects.toThrow(/MCP tool failed/)
    const unreadable = createMcpCallExecutor(() => ({ execute: () => Promise.resolve({ ok: true }) }))
    await expect(unreadable.run(call, context())).rejects.toThrow(/unreadable/)
    const aborted = new AbortController()
    aborted.abort()
    await expect(executor.run(call, context(aborted.signal))).rejects.toThrow(/uncertain/)
    const late = new AbortController()
    const slow = createMcpCallExecutor(() => ({
      execute: () => {
        late.abort()
        return Promise.resolve({ isError: false, content: [{ type: 'text', text: 'late' }] })
      },
    }))
    await expect(slow.run(call, context(late.signal))).rejects.toThrow(/uncertain/)
  })
})
