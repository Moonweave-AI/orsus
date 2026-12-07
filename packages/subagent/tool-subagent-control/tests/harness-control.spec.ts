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
import { registerHarnessControlTool } from '../src/harness-control.ts'

describe('tool-subagent-control harness_run_control tool', () => {
  it('lists runs, steers, pauses/resumes, inspects diffs, cancels, and accepts fan-out winners', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRegistry)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })

    const gate = Promise.withResolvers<undefined>()
    const adapter: HarnessExecutionAdapter = {
      harnessId: 'orsus',
      start(request) {
        return Promise.resolve({
          result: (async () => {
            if (request.label === 'blocked') await gate.promise
            return {
              output: `done:${request.label}`,
              stopReason: request.signal.aborted ? 'aborted' : 'completed',
              telemetry: { inputTokens: 25, outputTokens: 25, totalTokens: 50, costUsd: 0.005 },
            }
          })(),
          steer: () => Promise.resolve(true),
          interrupt: () => { gate.resolve(undefined) },
          dispose: () => Promise.resolve(),
        })
      },
    }
    ctx.harnessRegistry.registerAdapter(adapter)
    await ctx.plugin(HarnessScheduler, { defaultCwd: process.cwd() })
    registerHarnessControlTool(ctx)

    const signal = new AbortController().signal
    const run = ctx.harnessScheduler.dispatch({
      prompt: 'Hold',
      label: 'blocked',
      preferredHarness: 'orsus',
    })

    const steerRes = await ctx.tools.execute({
      callId: ToolCallId('hc-steer'),
      name: 'harness_run_control',
      arguments: { action: 'steer', run_id: run.runId, message: 'Keep it concise' },
      signal,
    })
    expect(steerRes.isError).toBe(false)
    expect(JSON.stringify(steerRes.content)).toContain('Steered run')

    const pauseRes = await ctx.tools.execute({
      callId: ToolCallId('hc-pause'),
      name: 'harness_run_control',
      arguments: { action: 'pause', run_id: run.runId },
      signal,
    })
    expect(pauseRes.isError).toBe(false)

    const resumeRes = await ctx.tools.execute({
      callId: ToolCallId('hc-resume'),
      name: 'harness_run_control',
      arguments: { action: 'resume', run_id: run.runId },
      signal,
    })
    expect(resumeRes.isError).toBe(false)

    const diffRes = await ctx.tools.execute({
      callId: ToolCallId('hc-diff'),
      name: 'harness_run_control',
      arguments: { action: 'diff', run_id: run.runId },
      signal,
    })
    expect(diffRes.isError).toBe(false)
    expect(JSON.stringify(diffRes.content)).toContain('0 file(s)')

    const cancelRes = await ctx.tools.execute({
      callId: ToolCallId('hc-cancel'),
      name: 'harness_run_control',
      arguments: { action: 'cancel', run_id: run.runId },
      signal,
    })
    expect(cancelRes.isError).toBe(false)

    const fanOut = ctx.harnessScheduler.fanOut({
      prompt: 'Quick task',
      label: 'Compare',
      harnessIds: ['orsus'],
      isolateWorktree: false,
    })
    await ctx.harnessScheduler.waitForRun(fanOut.runIds[0] ?? '')

    const winnerRes = await ctx.tools.execute({
      callId: ToolCallId('hc-winner'),
      name: 'harness_run_control',
      arguments: {
        action: 'accept_winner',
        fan_out_id: fanOut.fanOutId,
        run_id: fanOut.runIds[0] ?? '',
      },
      signal,
    })
    expect(winnerRes.isError).toBe(false)
    expect(JSON.stringify(winnerRes.content)).toContain('Accepted winner')

    const listRes = await ctx.tools.execute({
      callId: ToolCallId('hc-list'),
      name: 'harness_run_control',
      arguments: { action: 'list' },
      signal,
    })
    expect(listRes.isError).toBe(false)
    expect(JSON.stringify(listRes.content)).toContain('Total budget:')
  })
})
