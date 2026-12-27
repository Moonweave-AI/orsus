import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context, FiberState } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import {
  HarnessRegistry,
  HarnessScheduler,
  type HarnessExecutionAdapter,
} from '@moonweaveai/orsus-subagent'
import { createScope, scopeOf } from '@moonweaveai/orsus-scope'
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

  it('registers the tools once on a tool registry that is not a Cordis service', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const register = vi.fn(() => () => {})
    ctx.provide('tools', { register, attestEffect: () => () => {} } as never)
    ctx.provide('harnessRegistry', {} as never)
    ctx.provide('harnessScheduler', {} as never)
    await ctx.plugin({ name: 'spawn', apply: registerHarnessTools })
    await ctx.plugin({ name: 'fork', apply: registerHarnessTools })
    expect(register).toHaveBeenCalledTimes(3)
  })

  it('registers the tools once per scope when a preset mounts two delegation plugins, and again after a reload', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const failures: unknown[] = []
    ctx.on('internal/status', (fiber) => { if (fiber.state === FiberState.FAILED) failures.push(fiber.name) })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRegistry)
    await ctx.plugin(HarnessRegistry, {})
    await ctx.plugin(HarnessScheduler, { defaultCwd: process.cwd() })
    const presets = [createScope(ctx, { name: 'standard' }), createScope(ctx, { name: 'ptc' })]
    const mount = (host: Context, name: string) => host.plugin({ name, apply: registerHarnessTools })
    for (const host of [ctx, ...presets.map(preset => preset.ctx)]) {
      const own = () => ctx.tools.schemas(scopeOf(host)).filter(schema => schema.name === 'list_harnesses').length
      const [spawn, fork] = [mount(host, 'spawn'), mount(host, 'fork')]
      await spawn
      await fork
      expect(own()).toBe(1)
      await spawn.dispose()
      await fork.dispose()
      expect(own()).toBe(0)
      const reloaded = mount(host, 'spawn')
      await reloaded
      expect(own()).toBe(1)
      await reloaded.dispose()
    }
    expect(failures).toEqual([])
  })
})

describe('tool-subagent and a CLI nobody has checked yet', () => {
  it('checks it before it dispatches or fans out, instead of replacing or refusing it', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRegistry)
    const home = mkdtempSync(join(tmpdir(), 'orsus-tools-'))
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
    await ctx.plugin(HarnessRegistry, {
      persistencePath: join(home, 'harnesses.json'),
      probeDeps: {
        resolveBinary: (cmd: string) => Promise.resolve(cmd === 'crush' || cmd === 'pi' ? `/bin/${cmd}` : undefined),
        execCommand: () => Promise.resolve({ exitCode: 0, stdout: '1.2.3', stderr: '' }),
      },
    })
    await ctx.harnessRegistry.updateSettings('crush', { enabled: true })
    await ctx.harnessRegistry.updateSettings('pi', { enabled: true })
    vi.spyOn(ctx.harnessRegistry, 'launchCommand').mockReturnValue([process.execPath, '-e', ''])
    await ctx.plugin(HarnessScheduler, { defaultCwd: process.cwd(), disablePersistence: true })
    registerHarnessTools(ctx)
    const signal = new AbortController().signal

    const dispatched = await ctx.tools.execute({
      callId: ToolCallId('p-dispatch'), name: 'dispatch_harness', signal,
      arguments: { description: 'Run check', prompt: 'Verify module', harness: 'crush' },
    })
    expect(dispatched.isError).toBe(false)
    expect(JSON.stringify(dispatched.content)).toContain('on crush')

    const fanned = await ctx.tools.execute({
      callId: ToolCallId('p-fanout'), name: 'fan_out_harnesses', signal,
      arguments: { description: 'Compare', prompt: 'Verify module', harnesses: ['pi'], isolate_worktree: false },
    })
    expect(fanned.isError).toBe(false)
    expect(ctx.harnessScheduler.listRuns().map(run => run.harnessId).toSorted()).toEqual(['crush', 'pi'])
    await Promise.all(ctx.harnessScheduler.listRuns().map(run => ctx.harnessScheduler.waitForRun(run.runId)))
  })
})
