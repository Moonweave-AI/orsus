import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import {
  forwardHarnessApproval,
  HarnessRegistry,
  type HarnessRunEvent,
} from '@moonweaveai/orsus-subagent'
import SubagentRuntime from '@moonweaveai/orsus-subagent'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import LocalSubprocessProvider from '@moonweaveai/orsus-subprocess-local'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import * as claudeCode from '../src/index.ts'
import { claudeQueryOptions, consumeClaudeQuery } from '../src/run.ts'

function makeAgentWithOpenTurn(): Agent {
  const session = Session.create(SessionId('claude-harness-parent'))
  session.append('turn/start', { turn: 1 })
  return { id: session.id, session, ctx: new Context(), inject: vi.fn() } as never
}

describe('subagent-claude-code harness registry & unified approval/event normalization', () => {
  it('registers live adapter with ctx.harnessRegistry on mount and unregisters on dispose', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(LocalSubprocessProvider)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)

    const fiber = ctx.plugin(claudeCode, { permissionMode: 'dontAsk' })
    await fiber.await()
    expect(ctx.harnessRegistry.getAdapter('claude-code')).toBeDefined()

    await fiber.dispose()
    expect(ctx.harnessRegistry.getAdapter('claude-code')).toBeUndefined()
  })

  it('forwards canUseTool through forwardHarnessApproval and emits normalized HarnessRunEvent stream', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(ApprovalService, { policy: 'ask' })

    const parent = makeAgentWithOpenTurn()
    const answerer = vi.fn<(_req: unknown) => Promise<'allowed-once'>>().mockResolvedValue('allowed-once')
    ctx.on('approval/request', req => answerer(req))

    const events: HarnessRunEvent[] = []
    const options = claudeQueryOptions(
      {
        cwd: process.cwd(),
        permissionMode: 'dontAsk',
        env: {},
        disposeGraceMs: 3_000,
        harnessId: 'claude-code',
        runId: 'cc-run-1',
        spawn: () => { throw new Error('not called in options test') },
        onEvent: (event) => { events.push(event) },
        requestApproval: prompt => forwardHarnessApproval(ctx, {
          harnessId: 'claude-code',
          toolName: prompt.toolName,
          kind: prompt.kind,
          reason: prompt.reason,
          parent,
        }),
      },
      new AbortController(),
      () => {},
      () => {},
    )

    const canUseTool = options.canUseTool
    if (canUseTool === undefined) throw new Error('expected canUseTool to be defined')
    const verdict = await canUseTool('Edit', { file_path: 'a.ts' }, {
      signal: new AbortController().signal,
      toolUseID: 'tool-1',
      requestId: 'req-1',
    })
    expect(verdict).toMatchObject({ behavior: 'allow' })
    expect(answerer).toHaveBeenCalledTimes(1)
    expect(events.some(event => event.kind === 'approval' && event.decision === 'allowed')).toBe(true)

    // Verify normalized output-chunk, tool-call, and telemetry extraction in consumeClaudeQuery.
    const streamed: HarnessRunEvent[] = []
    async function* fakeSdkStream() {
      yield {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Planning change...' },
            { type: 'tool_use', id: 'tu-1', name: 'Edit' },
          ],
        },
      }
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Done editing',
        usage: { input_tokens: 120, output_tokens: 45 },
        total_cost_usd: 0.0042,
      }
    }

    const res = await consumeClaudeQuery(fakeSdkStream() as never, undefined, undefined, {
      runId: 'cc-run-1',
      harnessId: 'claude-code',
      onEvent: (event) => { streamed.push(event) },
    })
    expect(res.stopReason).toBe('completed')
    expect(streamed.some(e => e.kind === 'output-chunk' && e.text === 'Planning change...')).toBe(true)
    expect(streamed.some(e => e.kind === 'tool-call' && e.toolName === 'Edit')).toBe(true)
    expect(streamed.some(e => e.kind === 'telemetry' && e.telemetry.totalTokens === 165 && e.telemetry.costUsd === 0.0042)).toBe(true)
  })
})

describe('subagent-claude-code tool detail', () => {
  it('reports thinking, what a tool was given and what it answered', async () => {
    const events: HarnessRunEvent[] = []
    async function* stream() {
      yield { type: 'assistant', message: { content: [
        { type: 'thinking', thinking: 'look first' }, { type: 'tool_use', id: 't', name: 'Read', input: { file_path: 'a.ts' } },
      ] } }
      yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'body' }] }] } }
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok' }
    }
    await consumeClaudeQuery(stream() as never, undefined, undefined, { onEvent: (event) => { events.push(event) } })
    expect(events).toMatchObject([
      { kind: 'thinking', text: 'look first' },
      { kind: 'tool-call', toolName: 'Read', status: 'started', input: '{\n  "file_path": "a.ts"\n}' },
      { kind: 'tool-call', toolName: 'Read', status: 'completed', output: 'body' },
    ])
  })
})
