/** Edge paths of the taint service: replaced messages, unlabeled calls, rules without arguments, and missing optional services. */

import { describe, expect, it, vi } from 'vitest'
import { createUserMessage, ToolCallId } from '@moonweaveai/cantilune-llm'
import { defineContentToolFixture } from '@moonweaveai/cantilune-tools'
import type { EgressService } from '@moonweaveai/cantilune-experimental-environment-egress'
import { textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { Config, resolveTaintSpec } from '../src/config.ts'
import { bootHost, observations, pathTool, prompt, recordingTool } from './support/harness.ts'

describe('taint service edges', () => {
  it('reads the state as untrusted while the projection is not registered', async () => {
    const host = await bootHost({ script: [] })
    const agent = await host.agent('no-projection')
    vi.spyOn(host.ctx.sessionProjections, 'stateOf').mockReturnValue(undefined)
    expect(host.ctx.taint.stateOf(agent.session).level).toBe('untrusted')
  })

  it('does not change the state when a user message is replaced', async () => {
    const host = await bootHost({ script: [textResponse('ok')] })
    const agent = await host.agent('replace')
    await prompt(agent, 'Hello.')
    const first = agent.session.snapshotEvents().find(event => event.type === 'user/message')
    if (first === undefined) throw new Error('no user message')
    const message = createUserMessage({ content: [{ type: 'text', text: 'replaced' }], source: { kind: 'bus_envelope', envelopeId: 'e', threadId: 't', act: 'request', sender: 's' } })
    agent.session.append('user/message', message, { surfaceOp: { op: 'replace', startSeq: first.seq, endSeq: first.seq }, sourceEventSeqs: [first.seq] })
    expect(host.ctx.taint.isTainted(agent.session)).toBe(false)
  })

  it('stamps the label of the call and reads it back inside the tool', async () => {
    const seen: (string | undefined)[] = []
    const host = await bootHost({ script: [toolCallResponse('c1', 'probe', {}), textResponse('Done.')] })
    host.ctx.tools.register(defineContentToolFixture({
      name: 'probe', description: 'probe', parameters: {},
      execute: (_args, exec) => { seen.push(host.ctx.taint.labelOf(exec)); return Promise.resolve([{ type: 'text', text: 'x' }]) },
    }))
    const agent = await host.agent('label-of')
    await prompt(agent, 'Probe.')
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBeDefined()
  })

  it('applies a rule without an argument, and falls through classifiers and labelers that decline', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [
        toolCallResponse('c1', 'web_fetch', {}),
        toolCallResponse('c2', 'other', {}),
        toolCallResponse('c3', 'memory_remember', {}),
        textResponse('Done.'),
      ],
      config: { sinkTools: [{ tool: 'memory_remember', sink: 'memory-write' }], routineTools: ['other', 'web_fetch'] },
    })
    host.ctx.taint.registerSinkClassifier(() => undefined)
    host.ctx.taint.registerResultLabeler(() => undefined)
    for (const name of ['web_fetch', 'other', 'memory_remember']) host.ctx.tools.register(recordingTool(name, 'x', executed))
    const agent = await host.agent('rules')
    await prompt(agent, 'Go.')
    expect(host.asked.map(entry => entry.tool)).toEqual(['memory_remember'])
    expect(observations(agent.session)[0]).toEqual(['web_fetch', 'untrusted', 'result-rule'])
  })

  it('returns the downstream denial instead of asking when a later listener denies the call', async () => {
    const executed: string[] = []
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'memory_remember', {}), textResponse('Done.')],
      config: { sinkTools: [{ tool: 'memory_remember', sink: 'memory-write' }] },
    })
    host.ctx.on('tools/pre-execute', (exec, next) => exec.name === 'memory_remember'
      ? Promise.resolve({ kind: 'deny', reason: 'blocked downstream' })
      : next())
    host.ctx.tools.register(recordingTool('web_fetch', 'x', executed))
    host.ctx.tools.register(recordingTool('memory_remember', 'x', executed))
    const agent = await host.agent('downstream')
    await prompt(agent, 'Go.')
    expect(host.asked).toEqual([])
    expect(executed).toEqual(['web_fetch'])
  })

  it('handles an unknown tool, non-object arguments, and a write without a path', async () => {
    const executed: string[] = []
    const host = await bootHost({ script: [toolCallResponse('c1', 'web_fetch', {}), toolCallResponse('c2', 'write', {}), toolCallResponse('c3', 'ghost', {}), textResponse('Done.')] })
    host.ctx.tools.register(recordingTool('web_fetch', 'x', executed))
    host.ctx.tools.register(defineContentToolFixture({
      name: 'write', description: 'write', parameters: { file_path: { type: 'string' } },
      execute: () => { executed.push('write'); return Promise.resolve([{ type: 'text', text: 'x' }]) },
    }))
    host.ctx.tools.register(recordingTool('environment', 'x', executed))
    host.ctx.tools.register(recordingTool('read', 'x', executed))
    const agent = await host.agent('odd-calls')
    await prompt(agent, 'Go.')
    const result = await host.ctx.tools.execute({
      agent, name: 'environment', arguments: 'not an object', callId: ToolCallId('c9'), signal: new AbortController().signal,
    })
    expect(result.error?.info?.code).toBe('INVALID_ARGS')
    // A failed call with a non-object argument still reaches the result observer, which has no path to resolve.
    const read = await host.ctx.tools.execute({ agent, name: 'read', arguments: 'bad', callId: ToolCallId('c10'), signal: new AbortController().signal })
    expect(read.error?.info?.code).toBe('INVALID_ARGS')
    expect(executed).toContain('write')
  })

  it('resolves relative file paths against the Session header when no working-directory service is mounted', async () => {
    const executed: string[] = []
    const host = await bootHost({
      workingDirectory: false,
      script: [toolCallResponse('c1', 'write', { file_path: 'a.md' }), textResponse('Done.')],
    })
    host.ctx.tools.register(pathTool('write', executed))
    const agent = await host.agent('no-cwd')
    await prompt(agent, 'Write.')
    expect(executed).toEqual(['write'])
  })

  it('does not look up leases when only the egress service is mounted', async () => {
    const calls: boolean[] = []
    const egress: Pick<EgressService, 'setTainted' | 'isTainted'> = { setTainted: (_id, tainted) => { calls.push(tainted) }, isTainted: () => false }
    const host = await bootHost({
      script: [toolCallResponse('c1', 'web_fetch', {}), textResponse('Done.')],
      setup: (ctx) => { ctx.provide('egress', egress as EgressService) },
    })
    host.ctx.tools.register(recordingTool('web_fetch', 'x', []))
    await prompt(await host.agent('egress-only'), 'Go.')
    expect(calls).toEqual([])
  })

  it('accepts a sink rule that omits its values', () => {
    const spec = resolveTaintSpec(Object.assign(Config({}), { sinkTools: [{ tool: 'send', sink: 'external-send' as const }] }))
    expect(spec.sinkTools).toEqual([{ tool: 'send', sink: 'external-send', argument: undefined, values: [] }])
  })
})
