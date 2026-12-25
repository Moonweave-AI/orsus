import { afterEach, describe, expect, it, vi } from 'vitest'
import { provideWorkingDirectoryFixture, unsupportedInbox } from '@moonweaveai/orsus-agent-loop-testkit'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ToolRuntime from '@moonweaveai/orsus-tools'
import AgentRegistry, { type Agent } from '@moonweaveai/orsus-agent'
import SkillRegistry from '@moonweaveai/orsus-skill'
import * as SkillFileSystem from '@moonweaveai/orsus-skill-filesystem'
import type { McpPlacementProvider, McpPlacementRequest } from '@moonweaveai/orsus-mcp-client'
import type { ConfinedArgv, SandboxExecutionPolicy, SandboxMode, SandboxPolicy } from '@moonweaveai/orsus-sandbox'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import * as toolSkill from '@moonweaveai/orsus-tool-skill'
import { observeHostSandboxModes } from '../src/confinement.ts'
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

/** A distinct runtime object that delegates to `runtime`, standing in for a Host runtime the placement wrapped. */
function wrapRuntime(runtime: SubprocessRuntime): SubprocessRuntime {
  const wrapped: Partial<SubprocessRuntime> = { spawn: spec => runtime.spawn(spec) }
  return wrapped as SubprocessRuntime
}

async function tempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'orsus-skill-script-')))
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
  confined: { argv: readonly string[]; policy: SandboxPolicy }[]
  asked: { toolName: string; reason?: string }[]
}

/** How the Host composition confines and approves: the mode the Session starts in and the user's answer to an ask. */
interface HostSandbox {
  mode: SandboxMode
  answer?: ApprovalOutcome
  /** Skip the policy service while still mounting the sandbox provider. */
  withoutPolicy?: boolean
  /** The Session denies reads of Harness secrets. */
  readDeny?: boolean
  /** The Session has Harness secret read protection that confined runs enforce. */
  protection?: 'enforced' | 'absent'
}

const DENIAL = 'sandbox-run: operation not permitted'
const RUNNER_FAILURE = 'sandbox-run: fatal: cannot start'

/** A provider that wraps argv in a visible `sandbox-run <mode>` prefix and records each call. */
function fakeSandbox(confined: Mounted['confined']): Context['sandbox'] {
  return {
    confine: (argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> => {
      confined.push({ argv, policy })
      return Promise.resolve({
        argv: ['sandbox-run', policy.mode, ...argv], enforcement: 'full',
        denialSignatures: [DENIAL], runnerFailureRules: [{ fatalSignatures: [RUNNER_FAILURE] }],
      })
    },
  } as Context['sandbox']
}

/** The slice of `ctx.sandboxPolicy` the tool uses, resolving the mode and workspace of the calling Session. */
function fakePolicy(options: HostSandbox): Context['sandboxPolicy'] {
  const denial = { roots: ['/secrets'], files: [], allow: [] }
  const policy: Partial<Context['sandboxPolicy']> = {
    resolve: ({ session }: { session: Agent['session'] }): SandboxExecutionPolicy => ({
      mode: options.mode, workspaceRoot: session.header.cwd ?? '/', sessionId: session.id,
      ...options.readDeny === true ? { readDeny: denial } : {},
    }),
    readDenyOf: () => options.readDeny === true ? denial : undefined,
    protectionOf: () => options.protection === undefined ? undefined : denial,
    shellProtectionOf: () => options.protection,
  }
  return policy as Context['sandboxPolicy']
}

/**
 * Mount the registry, filesystem provider, and tool. `placement` picks the runtime the fake placement grants:
 * `environment`, `host` (the Host's own runtime), or `none` (no placement provider mounted).
 */
async function mount(
  options: {
    placement: 'environment' | 'host' | 'none'
    scripts?: toolSkill.ScriptsConfig
    hostRuntime?: FakeRuntime
    envRuntime?: FakeRuntime
    sandbox?: HostSandbox
    /** What a placement of kind `environment` reports as its world; `host` placements report `host` unless overridden. */
    world?: 'host' | 'environment'
    /** Hand out the Host runtime wrapped in another object, as a provider that adds its own layer would. */
    wrapHost?: boolean
  },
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
  ctx.skills.registerReviewAuthority({ confirm: () => ({ kind: 'human', via: 'command', sessionId: 's1', commandId: 'cmd-1' }) })
  await ctx.plugin(SkillFileSystem, {
    orsusHome: join(home, '.orsus'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false,
    customSkillDirs: [owner], thirdPartySkillDirs: [third],
  })
  const confined: Mounted['confined'] = []
  const asked: Mounted['asked'] = []
  if (options.sandbox !== undefined) {
    ctx.provide('sandbox', fakeSandbox(confined))
    if (options.sandbox.withoutPolicy !== true) ctx.provide('sandboxPolicy', fakePolicy(options.sandbox))
    const answer = options.sandbox.answer ?? 'allowed-once'
    const approval: Partial<Context['approval']> = {
      request: (request: { toolName: string; reason?: string }) => { asked.push(request); return Promise.resolve(answer) },
    }
    ctx.provide('approval', approval as Context['approval'])
  }
  const hostRuntime = options.hostRuntime ?? fakeRuntime()
  if (options.placement !== 'none' || options.hostRuntime !== undefined) ctx.provide('subprocess', hostRuntime.runtime)
  const closes: number[] = []
  const opens: McpPlacementRequest[] = []
  if (options.placement !== 'none') {
    const envRuntime = options.envRuntime ?? fakeRuntime({ stdout: 'from the environment\n' })
    const provider: McpPlacementProvider = {
      open: (request) => {
        opens.push(request)
        const world = options.world ?? (options.placement === 'host' ? 'host' : 'environment')
        const runtime = options.placement === 'host' ? hostRuntime.runtime : envRuntime.runtime
        return Promise.resolve({
          world,
          subprocess: options.wrapHost === true ? wrapRuntime(runtime) : runtime,
          workspace: '/workspace', closed: new Promise<void>(() => {}),
          close: () => { closes.push(opens.length); return Promise.resolve() },
        })
      },
    }
    ctx.provide('mcpPlacement', provider)
  }
  await ctx.plugin(toolSkill, { scripts: { enabled: true, ...options.scripts } })
  return { ctx, agent: agentFor(home), owner, third, closes, opens, confined, asked }
}

async function approve(ctx: Context, name: string): Promise<void> {
  const pending = (await ctx.skills.pendingReviews()).find(entry => entry.name === name)
  if (pending === undefined) throw new Error('nothing pending')
  await ctx.skills.review({ action: 'approve', name, digest: pending.publication.digest })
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

describe('skill_script on the Host under the sandbox policy', () => {
  const script = { name: 'owner-skill', script: 'scripts/check.py' }

  it('spawns the interpreter through the sandbox provider under the Session mode', async () => {
    const host = fakeRuntime({ stdout: 'confined out' })
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only' } })
    const result = await run(mounted, { ...script, args: ['x'] })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('(host)')
    expect(mounted.confined).toHaveLength(1)
    const scriptPath = join(mounted.owner, 'owner-skill', 'scripts', 'check.py')
    expect(mounted.confined[0]).toMatchObject({ argv: ['python3', scriptPath, 'x'], policy: { mode: 'read-only', sessionId: mounted.agent.id } })
    expect(host.spawned[0]?.argv).toEqual(['sandbox-run', 'read-only', 'python3', scriptPath, 'x'])
    expect(host.spawned[0]?.stdio.stdin).toBe('ignore')
    await mounted.ctx.fiber.dispose()
  })

  it('confines a run with no environment placement mounted at all', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'none', hostRuntime: host, sandbox: { mode: 'workspace-write' } })
    expect((await run(mounted, script)).isError).toBe(false)
    expect(host.spawned[0]?.argv.slice(0, 2)).toEqual(['sandbox-run', 'workspace-write'])
    await mounted.ctx.fiber.dispose()
  })

  it('reports a denial with the escalation hint, as bash does', async () => {
    const host = fakeRuntime({ exitCode: 1, stderr: `${DENIAL}\n` })
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only' } })
    const result = await run(mounted, script)
    expect(result.text).toContain('[sandbox: file access denied under read-only mode]')
    expect(result.text).toContain('[sandbox: escalation available')
    await mounted.ctx.fiber.dispose()
  })

  it('fails when the sandbox runner itself failed instead of reporting the script as failed', async () => {
    const host = fakeRuntime({ exitCode: 71, stderr: `${RUNNER_FAILURE}\n` })
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only' } })
    const result = await run(mounted, script)
    expect(result.isError).toBe(true)
    expect(result.text).toContain('no sandbox backend is usable')
    await mounted.ctx.fiber.dispose()
  })

  it('asks the user before widening the mode and runs the approved call under it', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only' } })
    const result = await run(mounted, { ...script, sandbox_permissions: 'workspace-write', justification: 'write the report' })
    expect(result.isError).toBe(false)
    expect(mounted.asked).toEqual([expect.objectContaining({ toolName: 'skill_script', reason: 'escalate sandbox to workspace-write: write the report' })])
    expect(mounted.confined[0]?.policy.mode).toBe('workspace-write')
    expect(host.spawned[0]?.argv.slice(0, 2)).toEqual(['sandbox-run', 'workspace-write'])
    await mounted.ctx.fiber.dispose()
  })

  it('runs unwrapped after an approved escalation to danger-full-access', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only', protection: 'absent' } })
    const result = await run(mounted, { ...script, sandbox_permissions: 'danger-full-access', justification: 'needs the network' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('Harness secret read protection is absent for this script')
    expect(mounted.confined).toEqual([])
    expect(host.spawned[0]?.argv).toEqual(['python3', join(mounted.owner, 'owner-skill', 'scripts', 'check.py')])
    await mounted.ctx.fiber.dispose()
  })

  it('stays confined and runs nothing when the user rejects the escalation', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only', answer: 'rejected' } })
    const result = await run(mounted, { ...script, sandbox_permissions: 'danger-full-access', justification: 'because' })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('rejected escalating this script')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('refuses malformed escalation fields and a mode that is not wider before running anything', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'workspace-write' } })
    const cases: [Record<string, unknown>, string][] = [
      [{ ...script, sandbox_permissions: 'danger-full-access' }, 'requires a justification'],
      [{ ...script, justification: 'why' }, 'only valid together with sandbox_permissions'],
      [{ ...script, sandbox_permissions: 'danger-full-access', justification: ' ' }, 'non-empty sentence'],
      [{ ...script, sandbox_permissions: 'read-only', justification: 'narrow' }, 'must be one of'],
    ]
    for (const [args, message] of cases) {
      const result = await run(mounted, args)
      expect(result.isError, JSON.stringify(args)).toBe(true)
      expect(result.text).toContain(message)
    }
    expect(host.spawned).toEqual([])
    expect(mounted.asked).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('refuses an escalation that is not wider than the Session mode', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'danger-full-access' } })
    const result = await run(mounted, { ...script, sandbox_permissions: 'workspace-write', justification: 'narrow' })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('not strictly wider')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('accepts the Session mode repeated without a justification and confines under it', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'workspace-write' } })
    expect((await run(mounted, { ...script, sandbox_permissions: 'workspace-write' })).isError).toBe(false)
    expect(mounted.asked).toEqual([])
    expect(host.spawned[0]?.argv.slice(0, 2)).toEqual(['sandbox-run', 'workspace-write'])
    await mounted.ctx.fiber.dispose()
  })

  it('refuses to run unconfined for a Session that must not read Harness secrets', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.ctx.provide('sandboxPolicy', fakePolicy({ mode: 'read-only', readDeny: true }))
    const result = await run(mounted, script)
    expect(result.isError).toBe(true)
    expect(result.text).toContain('cannot enforce that')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it.each(['read-only', 'workspace-write'] as const)('refuses a %s Host run without a sandbox provider', async (mode) => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.ctx.provide('sandboxPolicy', fakePolicy({ mode, protection: 'absent' }))
    const result = await run(mounted, script)
    expect(result.isError).toBe(true)
    expect(result.text).toContain(mode)
    expect(result.text).toContain('no sandbox backend is usable')
    const escalated = await run(mounted, { ...script, sandbox_permissions: 'danger-full-access', justification: 'why' })
    expect(escalated.isError).toBe(true)
    expect(escalated.text).toContain('not available in this composition')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('runs a danger-full-access Host script without a sandbox provider and marks the absent protection', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.ctx.provide('sandboxPolicy', fakePolicy({ mode: 'danger-full-access', protection: 'absent' }))
    const result = await run(mounted, script)
    expect(result.isError).toBe(false)
    expect(result.text).toContain('Harness secret read protection is absent for this script')
    expect(host.spawned[0]?.argv).toEqual(['python3', join(mounted.owner, 'owner-skill', 'scripts', 'check.py')])
    await mounted.ctx.fiber.dispose()
  })

  it.each(['read-only', 'workspace-write'] as const)(
    'refuses a reopened Session with persisted %s mode when neither sandbox nor sandboxPolicy is mounted',
    async (mode) => {
      // Path 1: via sessionPersistence (reopened Session without sandbox, sandboxPolicy, or sessionProjections).
      const host = fakeRuntime()
      const mounted = await mount({ placement: 'none', hostRuntime: host })
      mounted.agent.session.append('sandbox/mode', { mode })
      mounted.ctx.provide('sessionPersistence' as never, {
        open: () => Promise.resolve({
          read: () => Promise.resolve({ events: mounted.agent.session.snapshotEvents() }),
          close: () => Promise.resolve(),
        }),
      } as never)
      const result = await run(mounted, script)
      expect(result.isError).toBe(true)
      expect(result.text).toContain(mode)
      expect(result.text).toContain('no sandbox backend is usable')
      expect(host.spawned).toEqual([])
      await mounted.ctx.fiber.dispose()

      // Path 2: via live session/event when neither sandbox, sandboxPolicy, nor persistence is mounted.
      const liveHost = fakeRuntime()
      const liveMounted = await mount({ placement: 'none', hostRuntime: liveHost })
      liveMounted.ctx.emit('session/event', liveMounted.agent.session, { type: 'sandbox/mode', seq: SessionSeq(0), time: 0, data: { mode } })
      const liveResult = await run(liveMounted, script)
      expect(liveResult.isError).toBe(true)
      expect(liveResult.text).toContain(mode)
      expect(liveResult.text).toContain('no sandbox backend is usable')
      expect(liveHost.spawned).toEqual([])
      await liveMounted.ctx.fiber.dispose()
    },
  )

  it('allows a reopened Session whose latest persisted sandbox mode is danger-full-access without sandbox services', async () => {
    const host = fakeRuntime({ stdout: 'allowed' })
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.agent.session.append('sandbox/mode', { mode: 'read-only' })
    mounted.agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
    mounted.ctx.provide('sessionPersistence' as never, {
      open: () => Promise.resolve({
        read: () => Promise.resolve({ events: mounted.agent.session.snapshotEvents() }),
        close: () => Promise.resolve(),
      }),
    } as never)
    const result = await run(mounted, script)
    expect(result.isError).toBe(false)
    expect(result.text).toContain('allowed')
    expect(host.spawned[0]?.argv).toEqual(['python3', join(mounted.owner, 'owner-skill', 'scripts', 'check.py')])
    await mounted.ctx.fiber.dispose()
  })

  it('fails loudly when a sandbox is mounted without the policy service', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'read-only', withoutPolicy: true } })
    const result = await run(mounted, script)
    expect(result.isError).toBe(true)
    expect(result.text).toContain('ctx.sandboxPolicy is missing')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('lets a danger-full-access Session run unwrapped and notes the bypassed read denial', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, sandbox: { mode: 'danger-full-access', readDeny: true } })
    const warn = vi.spyOn(mounted.ctx.logger, 'warn').mockImplementation(() => {})
    expect((await run(mounted, script)).isError).toBe(false)
    expect(host.spawned[0]?.argv).toEqual(['python3', join(mounted.owner, 'owner-skill', 'scripts', 'check.py')])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bypassing readDeny'))
    await mounted.ctx.fiber.dispose()
  })

  it('leaves the environment world to its own isolation and refuses escalation there', async () => {
    const env = fakeRuntime({ stdout: 'in env' })
    const mounted = await mount({ placement: 'environment', envRuntime: env, sandbox: { mode: 'read-only' } })
    expect((await run(mounted, script)).isError).toBe(false)
    expect(mounted.confined).toEqual([])
    expect(env.spawned[0]?.argv).toEqual(['python3', '-'])
    const escalated = await run(mounted, { ...script, sandbox_permissions: 'danger-full-access', justification: 'why' })
    expect(escalated.isError).toBe(true)
    expect(escalated.text).toContain('only to scripts that run on the Host')
    await mounted.ctx.fiber.dispose()
  })

  it('aborts an in-flight skill_script run when skill/disabled-change disables its skill', async () => {
    const host = fakeRuntime({ hang: true })
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.ctx.provide('sandboxPolicy', fakePolicy({ mode: 'danger-full-access', protection: 'absent' }))
    const running = run(mounted, script)
    await vi.waitFor(() => { expect(host.spawned).toHaveLength(1) })
    mounted.ctx.emit('skill/disabled-change', new Set(['owner-skill']))
    const result = await running
    expect(result.isError).toBe(true)
    expect(result.text).toContain('disabled')
    await mounted.ctx.fiber.dispose()
  })

  it('aborts before spawn when skill/disabled-change fires during async script retrieval (Q02-09)', async () => {
    const host = fakeRuntime({ stdout: 'should-not-run' })
    const mounted = await mount({ placement: 'none', hostRuntime: host })
    mounted.ctx.provide('sandboxPolicy', fakePolicy({ mode: 'danger-full-access', protection: 'absent' }))
    const readResource = mounted.ctx.skills.readResource.bind(mounted.ctx.skills)
    vi.spyOn(mounted.ctx.skills, 'readResource').mockImplementation(async (...args) => {
      const text = await readResource(...args)
      mounted.ctx.emit('skill/disabled-change', new Set(['owner-skill']))
      return text
    })
    const result = await run(mounted, script)
    expect(result.isError).toBe(true)
    expect(result.text).toContain('disabled')
    expect(host.spawned).toEqual([])
    await mounted.ctx.fiber.dispose()
  })
})

describe('skill_script placement world', () => {
  it('treats a target that reports the host world as the Host even when its runtime is wrapped', async () => {
    const host = fakeRuntime()
    const mounted = await mount({ placement: 'host', hostRuntime: host, wrapHost: true, sandbox: { mode: 'read-only' } })
    await approve(mounted.ctx, 'acme-skill')
    const refused = await run(mounted, { name: 'acme-skill', script: 'scripts/check.py' })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('third-party')
    expect((await run(mounted, { name: 'owner-skill', script: 'scripts/check.py' })).text).toContain('(host)')
    expect(mounted.confined).toHaveLength(1)
    expect(host.spawned).toHaveLength(1)
    await mounted.ctx.fiber.dispose()
  })

  it('treats a target that reports the environment world as an environment even when it shares the Host runtime object', async () => {
    const shared = fakeRuntime({ stdout: 'shared' })
    const mounted = await mount({ placement: 'host', hostRuntime: shared, world: 'environment', sandbox: { mode: 'read-only' } })
    await approve(mounted.ctx, 'acme-skill')
    const result = await run(mounted, { name: 'acme-skill', script: 'scripts/check.py' })
    expect(result.isError).toBe(false)
    expect(result.text).toContain('(environment)')
    expect(mounted.confined).toEqual([])
    await mounted.ctx.fiber.dispose()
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

describe('observeHostSandboxModes', () => {
  it('registers the sandbox mode projection once per context', async () => {
    const ctx = new Context()
    const register = vi.fn(() => () => {})
    ctx.provide('sessionProjections' as never, { register, stateOf: () => undefined } as never)
    observeHostSandboxModes(ctx)
    observeHostSandboxModes(ctx)
    await vi.waitFor(() => { expect(register).toHaveBeenCalled() })
    expect(register).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })
})
