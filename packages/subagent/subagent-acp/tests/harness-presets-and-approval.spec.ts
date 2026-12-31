import { fileURLToPath } from 'node:url'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import LocalSubprocessProvider from '@moonweaveai/orsus-subprocess-local'
import SubagentRuntime, {
  HarnessRegistry,
  type HarnessRunEvent,
} from '@moonweaveai/orsus-subagent'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import ApprovalService, { setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import * as acp from '../src/index.ts'
import { acpChildArgv } from '../src/run.ts'

const MOCK_SERVER = fileURLToPath(new URL('./mock-acp-server.ts', import.meta.url))

function makeParentAgent(id = 'acp-approval-parent'): Agent {
  const session = Session.create(SessionId(id))
  session.append('turn/start', { turn: 1 })
  return {
    id: session.id,
    session,
    ctx: new Context(),
    inject: vi.fn(),
  } as never
}

describe('subagent-acp built-in presets and unified ctx.approval forwarding', () => {
  it('defines OpenCode, Antigravity (agy), Gemini CLI, and custom ACP preset configs on one engine', () => {
    const opencode = acp.createAcpPresetConfig('opencode')
    const agy = acp.createAcpPresetConfig('antigravity')
    const gemini = acp.createAcpPresetConfig('gemini-cli')
    const custom = acp.createCustomAcpConfig({
      id: 'acme-acp',
      displayName: 'Acme ACP',
      command: 'acme-cli',
      args: ['serve', '--acp'],
    })

    expect(opencode).toMatchObject({ command: 'opencode', args: ['acp'], permission: 'orsus-approval' })
    expect(agy).toMatchObject({ command: 'agy', args: ['acp'], permission: 'orsus-approval' })
    expect(gemini).toMatchObject({ command: 'gemini', args: ['--acp'], permission: 'orsus-approval' })
    expect(custom).toMatchObject({
      harnessId: 'acme-acp',
      command: 'acme-cli',
      args: ['serve', '--acp'],
      permission: 'orsus-approval',
    })
  })

  it('keeps a launcher for custom ACP harnesses while any ACP plugin stays mounted', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(LocalSubprocessProvider)
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    const first = await ctx.plugin(acp, { preset: 'opencode' })
    const second = await ctx.plugin(acp, { preset: 'gemini-cli' })

    await first.dispose()
    expect(ctx.harnessRegistry.getDynamicAcpLauncher()).toBeDefined()
    await second.dispose()
    expect(ctx.harnessRegistry.getDynamicAcpLauncher()).toBeUndefined()
  })

  it('forwards ACP permissions through ctx.approval (ask allow/reject, never) and streams normalized events', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(LocalSubprocessProvider)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
    await ctx.plugin(SubagentRuntime)
    await ctx.plugin(acp, {
      preset: 'opencode',
      command: process.execPath,
      args: ['--import', 'tsx/esm', MOCK_SERVER],
      permission: 'orsus-approval',
      env: { MOCK_PERMISSION: '1', MOCK_TEXT: 'approved-acp-answer' },
    })

    expect(ctx.harnessRegistry.getAdapter('opencode')).toBeDefined()
    expect(ctx.harnessRegistry.getDynamicAcpLauncher()).toBeDefined()

    const parent = makeParentAgent()
    const answerer = vi.fn<(_req: unknown) => Promise<'allowed-once'>>().mockResolvedValue('allowed-once')
    const disposeAnswerer = ctx.on('approval/request', req => answerer(req))

    const events: HarnessRunEvent[] = []
    const adapter = ctx.harnessRegistry.getAdapter('opencode')
    const descriptor = ctx.harnessRegistry.getHarness('opencode')
    if (adapter === undefined || descriptor === undefined) {
      throw new Error('expected opencode adapter and descriptor to be registered')
    }

    const run1 = await adapter.start({
      runId: 'run-acp-allow',
      descriptor,
      prompt: 'Edit file',
      label: 'allow-test',
      cwd: process.cwd(),
      signal: new AbortController().signal,
      parent,
      onEvent: (event) => { events.push(event) },
    })
    const res1 = await run1.result
    await run1.dispose()

    expect(res1.stopReason).toBe('completed')
    expect(res1.output).toContain('approved-acp-answer')
    expect(answerer).toHaveBeenCalledTimes(1)
    expect(events.some(event => event.kind === 'approval' && event.decision === 'allowed')).toBe(true)
    expect(events.some(event => event.kind === 'output-chunk' && event.text.includes('approved-acp-answer'))).toBe(true)

    // Switch session approval policy to 'never' -> ACP permission is denied cleanly without invoking answerer.
    setApprovalPolicy(parent.session, 'never')
    answerer.mockClear()
    const deniedEvents: HarnessRunEvent[] = []
    const run2 = await adapter.start({
      runId: 'run-acp-never',
      descriptor,
      prompt: 'Edit file under never',
      label: 'never-test',
      cwd: process.cwd(),
      signal: new AbortController().signal,
      parent,
      onEvent: (event) => { deniedEvents.push(event) },
    })
    const res2 = await run2.result
    await run2.dispose()

    // One refused action does not end the worker's turn.
    expect(res2).toMatchObject({ stopReason: 'completed', output: 'refused, so I went on without it' })
    expect(answerer).not.toHaveBeenCalled()
    expect(deniedEvents.some(event => event.kind === 'approval' && event.decision === 'denied' && event.mode === 'never')).toBe(true)
    disposeAnswerer()
  })

  it.each([['always-first', 'yes'], ['always-only', 'forever']])(
    'asks with the command an earlier update announced and answers one time where the child offers it (%s)',
    async (offer, chosen) => {
      const ctx = new Context()
      onTestFinished(() => ctx.fiber.dispose())
      await mountWorkingDirectoryFixture(ctx)
      await ctx.plugin(LocalSubprocessProvider)
      await ctx.plugin(ApprovalService, { policy: 'ask' })
      await ctx.plugin(HarnessRegistry, { probeDeps: { resolveBinary: () => Promise.resolve(undefined) } })
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(acp, {
        preset: 'opencode', command: process.execPath, args: ['--import', 'tsx/esm', MOCK_SERVER],
        permission: 'orsus-approval', env: { MOCK_PERMISSION: '1', MOCK_ANNOUNCE: offer },
      })
      const reasons: (string | undefined)[] = []
      ctx.on('approval/request', (request) => {
        reasons.push(request.reason)
        return Promise.resolve('allowed-once' as const)
      })
      const run = await ctx.harnessRegistry.getAdapter('opencode')!.start({
        runId: `run-acp-${offer}`,
        descriptor: ctx.harnessRegistry.getHarness('opencode')!,
        prompt: 'Run tests',
        label: offer,
        cwd: process.cwd(),
        signal: new AbortController().signal,
        parent: makeParentAgent(`acp-${offer}`),
        onEvent: () => {},
      })
      const result = await run.result
      await run.dispose()
      expect(reasons).toEqual(['opencode wants to run the command: npm test'])
      expect(result.output).toContain(`chose ${chosen}`)
    },
  )

  it('unwraps Windows .cmd shims found through custom ACP environment overrides', () => {
    const shim = 'D:\\custom-tools\\acme-cli.cmd'
    const env = { Path: 'D:\\custom-tools', PATHEXT: '.EXE;.CMD' }
    const argv = acpChildArgv('acme-cli', ['serve', '--acp'], env, {
      platform: 'win32',
      home: 'C:\\Users\\li',
      env,
      isExecutable: candidate => candidate === shim,
      readText: candidate => candidate === shim
        ? '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\acme-cli\\bin\\acme" %*\r\n'
        : undefined,
    })
    expect(argv).toEqual([process.execPath, 'D:\\custom-tools\\node_modules\\acme-cli\\bin\\acme', 'serve', '--acp'])
  })
})
