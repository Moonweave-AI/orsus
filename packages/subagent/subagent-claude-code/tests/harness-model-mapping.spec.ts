/** What a Claude Code worker is started with: the model it was given and a mode that can ask. */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { HarnessRegistry, type HarnessExecutionRequest } from '@moonweaveai/orsus-subagent'
import SubagentRuntime from '@moonweaveai/orsus-subagent'
import LocalSubprocessProvider from '@moonweaveai/orsus-subprocess-local'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import * as claudeCode from '../src/index.ts'

const started = vi.hoisted(() => [] as { model?: string; permissionMode?: string }[])

vi.mock('@anthropic-ai/claude-agent-sdk', async importOriginal => ({
  ...await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>(),
  query: ({ options }: { options: { model?: string; permissionMode?: string } }) => {
    started.push(options)
    throw new Error('options captured')
  },
}))

describe('subagent-claude-code worker model and permission mode', () => {
  it('passes the worker’s model, else the deployment’s, and never a mode that refuses without asking', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(LocalSubprocessProvider)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(claudeCode, { permissionMode: 'dontAsk', model: 'deployment-model' }).await()
    const adapter = ctx.harnessRegistry.getAdapter('claude-code')
    if (adapter === undefined) throw new Error('expected the Claude Code adapter')
    const start = async (model: string | undefined) => {
      const request: HarnessExecutionRequest = {
        runId: 'run', prompt: 'count', label: 'count', cwd: process.cwd(), signal: new AbortController().signal,
        descriptor: { ...ctx.harnessRegistry.getHarness('claude-code')!, ...model === undefined ? {} : { model } },
        onEvent: () => {},
      }
      await adapter.start(request).then(async (handle) => { await handle.result; await handle.dispose() }).catch((error: unknown) => {
        expect(String(error)).not.toBe('')
      })
    }
    await start('chosen-model')
    await start(undefined)
    expect(started.map(options => [options.model, options.permissionMode])).toEqual([
      ['chosen-model', 'default'], ['deployment-model', 'default'],
    ])
  })
})
