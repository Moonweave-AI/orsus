import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/dsh-agent-loop-testkit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@moonweaveai/dsh-session'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime from '@moonweaveai/dsh-tools'
import AgentRegistry, { type Agent } from '@moonweaveai/dsh-agent'
import SkillRegistry from '@moonweaveai/dsh-skill'
import * as SkillFileSystem from '@moonweaveai/dsh-skill-filesystem'
import type { McpPlacementProvider, McpPlacementRequest } from '@moonweaveai/dsh-mcp-client'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/dsh-subprocess'
import * as toolSkill from '@moonweaveai/dsh-tool-skill'
import { resolveScripts } from '../src/script.ts'

const tempDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

interface FakeRuntime {
  readonly runtime: SubprocessRuntime
  readonly spawned: SubprocessSpawnSpec[]
}

interface Behavior {
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  stdout?: string
  stderr?: string
  lossy?: boolean
  /** Settles only when the spawn signal aborts. */
  hang?: boolean
  /** The provider returns no collected readers. */
  bare?: boolean
}

/** A subprocess runtime that records spawn specs and answers from `behavior`. */
function fakeRuntime(behavior: Behavior = {}): FakeRuntime {
  const spawned: SubprocessSpawnSpec[] = []
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: text.length, lossy: behavior.lossy === true }) })
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    spawned.push(spec)
    const done = behavior.hang === true
      ? new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((_resolve, reject) => {
        spec.signal?.addEventListener('abort', () => { reject(spec.signal?.reason as Error) }, { once: true })
      })
      : Promise.resolve({ exitCode: behavior.exitCode === undefined ? 0 : behavior.exitCode, signal: behavior.signal ?? null })
    return {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: behavior.bare === true ? {} : { stdout: reader(behavior.stdout ?? ''), stderr: reader(behavior.stderr ?? '') },
      done, terminate: () => {}, waitForExit: () => Promise.resolve(true),
    }
  }
  const runtime: Partial<SubprocessRuntime> = { spawn }
  return { runtime: runtime as SubprocessRuntime, spawned }
}

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'dsh-skill-script-')))
  tempDirs.push(dir)
  return dir
}

async function writeBundle(root: string, name: string, extra = '', body = 'Use scripts/check.py.'): Promise<void> {
  await mkdir(join(root, name, 'scripts'), { recursive: true })
  await writeFile(join(root, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}.\n${extra}---\n\n${body}\n`)
  await writeFile(join(root, name, 'scripts', 'check.py'), `print("${name}")\n`)
  await writeFile(join(root, name, 'scripts', 'notes.txt'), 'x\n')
}

function agentFor(cwd: string): Agent {
  const id = SessionId(`skill-script-${cwd}`)
  return {
    ctx: new Context(), id, options: {}, inbox: unsupportedInbox(), status: 'idle',
    session: Session.create(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, cwd, isSeeded: false }),
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel() {},
    runMaintenance: task => task(new AbortController().signal), whenIdle: () => Promise.resolve(),
  }
}

interface Mounted {
  ctx: Context
  agent: Agent
  owner: string
  third: string
  closes: number[]
  opens: McpPlacementRequest[]
}

/**
 * Mount the registry, filesystem provider, and tool. `placement` picks the runtime the fake placement grants:
 * `environment`, `host` (the Host's own runtime), or `none` (no placement provider mounted).
 */
async function mount(
  options: { placement: 'environment' | 'host' | 'none'; scripts?: toolSkill.ScriptsConfig; hostRuntime?: FakeRuntime; envRuntime?: FakeRuntime },
): Promise<Mounted> {
  const home = await tempDir()
  const owner = join(home, 'owner')
  const third = join(home, 'third')
  await writeBundle(owner, 'owner-skill')
  await writeBundle(owner, 'hidden-skill', 'disable-model-invocation: true\n')
  await writeBundle(third, 'acme-skill', 'metadata:\n  publisher: acme\n  version: "1"\n')
  const ctx = new Context()
  provideWorkingDirectoryFixture(ctx, home)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SkillFileSystem, {
    dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false,
    customSkillDirs: [owner], thirdPartySkillDirs: [third], reviewLedgerPath: join(home, 'reviews.jsonl'),
  })
  const hostRuntime = options.hostRuntime ?? fakeRuntime()
  if (options.placement !== 'none' || options.hostRuntime !== undefined) ctx.provide('subprocess', hostRuntime.runtime)
  const closes: number[] = []
  const opens: McpPlacementRequest[] = []
  if (options.placement !== 'none') {
    const envRuntime = options.envRuntime ?? fakeRuntime({ stdout: 'from the environment\n' })
    const provider: McpPlacementProvider = {
      open: (request) => {
        opens.push(request)
        return Promise.resolve({
          subprocess: options.placement === 'host' ? hostRuntime.runtime : envRuntime.runtime,
          workspace: '/workspace', closed: new Promise<void>(() => {}),
          close: () => { closes.push(opens.length); return Promise.resolve() },
        })
      },
    }
    ctx.provide('mcpPlacement', provider)
  }
  await ctx.plugin(toolSkill, { scripts: { enabled: true, ...options.scripts } })
  return { ctx, agent: agentFor(home), owner, third, closes, opens }
}

async function approve(ctx: Context, name: string): Promise<void> {
  const pending = (await ctx.skills.pendingReviews()).find(entry => entry.name === name)
  if (pending === undefined) throw new Error('nothing pending')
  await ctx.skills.review({ action: 'approve', name, digest: pending.publication.digest, reviewer: { kind: 'human', id: 'owner' } })
}

async function run(
  mounted: Mounted, args: Record<string, unknown>, signal: AbortSignal = new AbortController().signal,
): Promise<{ isError: boolean; text: string }> {
  const result = await mounted.ctx.tools.execute({
    signal, callId: ToolCallId('call'), name: 'skill_script', arguments: args, agent: mounted.agent,
  })
  return { isError: result.isError, text: JSON.stringify(result.content) }
}

describe('skill_script', () => {
  it('runs a bundled script inside the environment, sends it on stdin, and releases the placement', async () => {
    const env = fakeRuntime({ stdout: 'from the environment\n', stderr: 'warn\n' })
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'environment', envRuntime: env, hostRuntime: host })
    const result = await run(mounted, { name: 'owner-skill', script: 'scripts/check.py', args: ['one', 'two'] })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('from the environment')
    expect(result.text).toContain('(environment)')
    expect(result.text).toContain('stderr:')
    expect(env.spawned).toHaveLength(1)
    expect(env.spawned[0]).toMatchObject({
      argv: ['python3', '-', 'one', 'two'], cwd: '/workspace', stdio: { stdin: { data: 'print("owner-skill")\n' } },
    })
    expect(host.spawned).toEqual([])
    expect(mounted.opens[0]?.serverName).toBe('skill:owner-skill')
    expect(mounted.opens[0]?.owner).toBe(mounted.agent)
    expect(mounted.closes).toHaveLength(1)
    await mounted.ctx.fiber.dispose()
  })

  it('refuses a reviewed third-party skill on the Host and releases the placement', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host })
    await approve(mounted.ctx, 'acme-skill')
    const result = await run(mounted, { name: 'acme-skill', script: 'scripts/check.py' })
    expect(result).toMatchObject({ isError: true })
    expect(result.text).toContain('third-party')
    expect(host.spawned).toEqual([])
    expect(mounted.closes).toHaveLength(1)
    await mounted.ctx.fiber.dispose()
  })

  it('runs a reviewed third-party skill inside an isolated environment', async () => {
    const env = fakeRuntime({ stdout: 'ok' })
    const mounted = await mount({ placement: 'environment', envRuntime: env })
    await approve(mounted.ctx, 'acme-skill')
    expect((await run(mounted, { name: 'acme-skill', script: 'scripts/check.py' })).isError).toBe(false)
    expect(env.spawned[0]?.stdio.stdin).toEqual({ data: 'print("acme-skill")\n' })
    await mounted.ctx.fiber.dispose()
  })

  it('refuses an unreviewed third-party skill as unknown', async () => {
    const env = fakeRuntime()
    const mounted = await mount({ placement: 'environment', envRuntime: env })
    const result = await run(mounted, { name: 'acme-skill', script: 'scripts/check.py' })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('unknown or no longer available')
    expect(env.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('runs an owner-installed skill on the Host only when the Agent is Host-bound', async () => {
    const host = fakeRuntime({ stdout: 'host out' })
    const bound = await mount({ placement: 'host', hostRuntime: host })
    const viaPlacement = await run(bound, { name: 'owner-skill', script: 'scripts/check.py' })
    expect(viaPlacement.text).toContain('(host)')
    expect(bound.closes).toHaveLength(1)
    await bound.ctx.fiber.dispose()

    const bare = await mount({ placement: 'none', hostRuntime: fakeRuntime({ stdout: 'bare' }) })
    const direct = await run(bare, { name: 'owner-skill', script: 'scripts/check.py' })
    expect(direct.text).toContain('(host)')
    await approve(bare.ctx, 'acme-skill')
    expect((await run(bare, { name: 'acme-skill', script: 'scripts/check.py' })).text).toContain('third-party')
    await bare.ctx.fiber.dispose()
  })

  it('fails when neither a placement nor a Host runtime exists', async () => {
    const mounted = await mount({ placement: 'none' })
    mounted.ctx.get('subprocess')
    const noRuntime = await run(mounted, { name: 'owner-skill', script: 'scripts/check.py' })
    expect(noRuntime.isError).toBe(true)
    await mounted.ctx.fiber.dispose()
  })

  it('reports non-zero exits, signals, and truncated output', async () => {
    const failing = await mount({ placement: 'environment', envRuntime: fakeRuntime({ exitCode: 3, stderr: 'bad', lossy: true }) })
    const result = await run(failing, { name: 'owner-skill', script: 'scripts/check.py' })
    expect(result.text).toContain('exit: 3')
    expect(result.text).toContain('truncated')
    await failing.ctx.fiber.dispose()
    const killed = await mount({ placement: 'environment', envRuntime: fakeRuntime({ exitCode: null, signal: 'SIGKILL' }) })
    expect((await run(killed, { name: 'owner-skill', script: 'scripts/check.py' })).text).toContain('signal SIGKILL')
    await killed.ctx.fiber.dispose()
    const bare = await mount({ placement: 'environment', envRuntime: fakeRuntime({ exitCode: null, bare: true }) })
    const unknown = await run(bare, { name: 'owner-skill', script: 'scripts/check.py' })
    expect(unknown.text).toContain('signal unknown')
    expect(unknown.text).not.toContain('stdout:')
    await bare.ctx.fiber.dispose()
  })

  it('terminates a script after the configured timeout and honors caller cancellation', async () => {
    const env = fakeRuntime({ hang: true })
    const mounted = await mount({ placement: 'environment', scripts: { timeoutMs: 5000 }, envRuntime: env })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const spawnedCount = async (count: number): Promise<void> => {
      while (env.spawned.length < count) await new Promise<void>((resolve) => { setImmediate(resolve) })
    }
    const timedOut = run(mounted, { name: 'owner-skill', script: 'scripts/check.py' })
    await spawnedCount(1)
    await vi.advanceTimersByTimeAsync(5001)
    const result = await timedOut
    expect(result.isError).toBe(true)
    expect(result.text).toContain('timed out after 5000 ms')
    const controller = new AbortController()
    const cancelled = run(mounted, { name: 'owner-skill', script: 'scripts/check.py' }, controller.signal)
    await spawnedCount(2)
    controller.abort(new Error('user cancelled'))
    expect((await cancelled).isError).toBe(true)
    expect(mounted.closes).toHaveLength(2)
    await mounted.ctx.fiber.dispose()
  })

  it('rejects malformed requests before any placement opens', async () => {
    const mounted = await mount({ placement: 'environment' })
    const cases: [Record<string, unknown>, string][] = [
      [{ name: 'Bad Name', script: 'scripts/check.py' }, 'invalid skill name'],
      [{ name: 'owner-skill', script: 'check.py' }, 'paths start with'],
      [{ name: 'owner-skill', script: 'scripts/../SKILL.md' }, 'must be relative'],
      [{ name: 'owner-skill', script: 'scripts/notes.txt' }, 'no interpreter'],
      [{ name: 'missing-skill', script: 'scripts/check.py' }, 'unknown or no longer available'],
      [{ name: 'hidden-skill', script: 'scripts/check.py' }, 'unknown or no longer available'],
      [{ name: 'owner-skill', script: 'scripts/absent.py' }, 'has no script'],
    ]
    for (const [args, message] of cases) {
      const result = await run(mounted, args)
      expect(result.isError, JSON.stringify(args)).toBe(true)
      expect(result.text).toContain(message)
    }
    expect(mounted.opens).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('needs a calling agent', async () => {
    const mounted = await mount({ placement: 'environment' })
    const result = await mounted.ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('c'), name: 'skill_script', arguments: { name: 'owner-skill', script: 'scripts/check.py' },
    })
    expect(result.isError).toBe(true)
    await mounted.ctx.fiber.dispose()
  })

  it('presents the call', async () => {
    const mounted = await mount({ placement: 'environment' })
    expect(mounted.ctx.tools.get('skill_script')?.presentCall?.({ name: 'owner-skill', script: 'scripts/check.py' })).toMatchObject({
      title: 'Run scripts/check.py of skill owner-skill',
    })
    await mounted.ctx.fiber.dispose()
  })

  it('is absent unless enabled', async () => {
    const home = await tempDir()
    const ctx = new Context()
    provideWorkingDirectoryFixture(ctx, home)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(toolSkill, { scripts: { enabled: false } })
    expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(['skill'])
    await ctx.fiber.dispose()
  })
})

describe('resolveScripts', () => {
  it('stays off without the enabled flag', () => {
    expect(resolveScripts(undefined)).toBeUndefined()
    expect(resolveScripts({ timeoutMs: 5 })).toBeUndefined()
  })

  it('applies defaults and accepts custom interpreters', () => {
    const defaults = resolveScripts({ enabled: true })
    expect(defaults).toMatchObject({ timeoutMs: 60_000, graceMs: 2000, maxOutputBytes: 65_536 })
    expect(defaults?.interpreters.get('.py')).toEqual(['python3', '-'])
    const custom = resolveScripts({ enabled: true, interpreters: { '.ps1': ['pwsh', '-Command', '-'], '.py': ['python'] } })
    expect(custom?.interpreters.get('.ps1')).toEqual(['pwsh', '-Command', '-'])
    expect(custom?.interpreters.get('.py')).toEqual(['python'])
    expect(custom?.interpreters.get('.sh')).toEqual(['sh', '-s', '--'])
  })

  it('fails loudly on invalid settings', () => {
    expect(() => resolveScripts({ enabled: true, timeoutMs: 0 })).toThrow('scripts.timeoutMs')
    expect(() => resolveScripts({ enabled: true, graceMs: 1.5 })).toThrow('scripts.graceMs')
    expect(() => resolveScripts({ enabled: true, maxOutputBytes: -1 })).toThrow('scripts.maxOutputBytes')
    expect(() => resolveScripts({ enabled: true, interpreters: { py: ['python3'] } })).toThrow('lowercase extension')
    expect(() => resolveScripts({ enabled: true, interpreters: { '.py': [] } })).toThrow('needs a program')
  })
})
