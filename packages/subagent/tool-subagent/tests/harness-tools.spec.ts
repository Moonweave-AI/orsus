import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import {
  HarnessRegistry,
  HarnessScheduler,
  type HarnessExecutionAdapter,
} from '@moonweaveai/orsus-subagent'
import ToolRegistry from '@moonweaveai/orsus-tools'
import { registerHarnessTools } from '../src/harness-tools.ts'

function stubAdapter(harnessId: string): HarnessExecutionAdapter {
  return {
    harnessId,
    start(_request) {
      return Promise.resolve({
        result: Promise.resolve({
          output: `ok:${harnessId}`,
          stopReason: 'completed',
          telemetry: { inputTokens: 10, outputTokens: 10, totalTokens: 20, costUsd: 0.001 },
        }),
        interrupt() {},
        dispose: () => Promise.resolve(),
      })
    },
  }
}

describe('tool-subagent multi-harness discovery, dispatch, and fan-out tools', () => {
  it('registers and executes list_harnesses, dispatch_harness, and fan_out_harnesses', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRegistry)
    await ctx.plugin(HarnessRegistry, {
      probeDeps: {
        resolveBinary: (cmd: string) => Promise.resolve(cmd === 'claude' || cmd === 'codex' ? `/bin/${cmd}` : undefined),
        execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.2.3', stderr: '' }),
        env: { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'b' },
      },
    })
    ctx.harnessRegistry.registerAdapter(stubAdapter('orsus'))
    ctx.harnessRegistry.registerAdapter(stubAdapter('claude-code'))
    ctx.harnessRegistry.registerAdapter(stubAdapter('codex'))
    await ctx.plugin(HarnessScheduler, { defaultCwd: process.cwd() })
    registerHarnessTools(ctx)

    const signal = new AbortController().signal
    const listRes = await ctx.tools.execute({
      callId: ToolCallId('h-list'),
      name: 'list_harnesses',
      arguments: { probe: true },
      signal,
    })
    expect(listRes.isError).toBe(false)
    expect(JSON.stringify(listRes.content)).toContain('claude-code')
    expect(JSON.stringify(listRes.content)).toContain('codex')

    const dispatchRes = await ctx.tools.execute({
      callId: ToolCallId('h-dispatch'),
      name: 'dispatch_harness',
      arguments: {
        description: 'Run check',
        prompt: 'Verify module',
        harness: 'claude-code',
        priority: 'high',
      },
      signal,
    })
    expect(dispatchRes.isError).toBe(false)
    expect(JSON.stringify(dispatchRes.content)).toContain('claude-code')

    const fanOutRes = await ctx.tools.execute({
      callId: ToolCallId('h-fanout'),
      name: 'fan_out_harnesses',
      arguments: {
        description: 'Compare fix',
        prompt: 'Implement helper',
        harnesses: ['claude-code', 'codex'],
        isolate_worktree: false,
      },
      signal,
    })
    expect(fanOutRes.isError).toBe(false)
    expect(JSON.stringify(fanOutRes.content)).toContain('fanout-')
  })
})
