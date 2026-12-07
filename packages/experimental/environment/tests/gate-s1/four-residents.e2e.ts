/**
 * Gate G-S1 X3 probe: four residents each bind `own` to a Docker environment of `env-gui` at the same time. Every
 * resident runs bash, a terminal, a browser (browser-use-env) and a virtual desktop (computer-use-env) through its
 * real binding, and the cross-environment checks show that none of them observes another's files, processes,
 * cookies or windows. It also starts the image's on-demand GUI services through the production process launcher.
 * No model is called. Skips unless a Docker Engine answers and `DSH_ENV_IMAGE` names a digest-pinned `env-gui` image
 * (set `DSH_ENV_DOCKER_SOCKET` for a non-default socket, `DSH_ENV_E2E_ROOT` to a directory the Engine can bind-mount, and
 * `DSH_ENV_E2E_PREFIX` to a name prefix that no other run on the same Engine uses; the run removes every object with it).
 */
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Group from '@moonweaveai/cordis-plugin-group'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import AgentPresets from '@moonweaveai/cantilune-agent-preset-registry'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import SandboxedFileSystem from '@moonweaveai/cantilune-fs-sandbox'
import LocalSandboxProvider from '@moonweaveai/cantilune-sandbox-local'
import * as FsPolicy from '@moonweaveai/cantilune-fs-observation-policy'
import { RemoteHelperService } from '@moonweaveai/cantilune-remote-helper'
import SandboxBashExecutor from '@moonweaveai/cantilune-bash-sandbox'
import * as BashEnvPlugin from '@moonweaveai/cantilune-shell-env'
import LocalSubprocessRuntime from '@moonweaveai/cantilune-subprocess-local'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import TerminalSessionService from '@moonweaveai/cantilune-terminal'
import ComputerUseRegistry from '@moonweaveai/cantilune-computer-use'
import { SessionId } from '@moonweaveai/cantilune-session'
import WorkingDirectory from '@moonweaveai/cantilune-working-directory'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { Config as DockerConfig, createEnvironmentDockerPlugin, EngineClient } from '../../../environment-docker/src/index.ts'
import { Config as BrowserConfig, createBrowserEnvironmentPlugin } from '../../../browser-use-env/src/index.ts'
import { Config as DesktopConfig, createComputerEnvironmentPlugin } from '../../../computer-use-env/src/index.ts'
import { loadCatalog } from '../../../environment-images/src/index.ts'
import { Config, createEnvironmentPlugin, EnvironmentBindings, EnvironmentBindingConfig, ImageRef, type EnvironmentId } from '../../src/index.ts'

const SOCKET = process.env.DSH_ENV_DOCKER_SOCKET ?? (process.env.DOCKER_HOST?.startsWith('unix://') === true ? process.env.DOCKER_HOST.slice('unix://'.length) : '/var/run/docker.sock')
const IMAGE = process.env.DSH_ENV_IMAGE
const SOCKET_ROOT = process.env.DSH_ENV_E2E_ROOT ?? tmpdir()
const PREFIX = process.env.DSH_ENV_E2E_PREFIX ?? 'dshg1fix8'
const RESIDENTS = 4
const SITE_PORT = 8765
const CATALOG = fileURLToPath(new URL('../../../environment-images/images/images.json', import.meta.url))
const FIXTURE = readFileSync(fileURLToPath(new URL('../../../browser-use-env/tests/support/fixture-server.mjs', import.meta.url)), 'utf8')

const engine = new EngineClient({ socketPath: SOCKET, apiVersion: '', requestTimeoutMs: 5_000 })
const answers = IMAGE !== undefined && await engine.version().then(() => true, () => false)

interface Resident {
  readonly index: number
  readonly agent: Agent
  readonly environmentId: EnvironmentId
  readonly workspace: string
}

/** Decoded JSON result of one `cua` tool call. */
type CuaResult = Record<string, unknown>
const marker = (index: number, kind: string): string => `probe-${kind}-${String(index)}`
const sleepArg = (index: number): string => String(424200 + index)
const residents = [...Array(RESIDENTS).keys()]

describe.skipIf(!answers)(`G-S1 X3: four residents in four Docker environments${answers ? '' : ' (skipped: set DSH_ENV_IMAGE to an env-gui image and start a Docker Engine)'}`, () => {
  let ctx: Context
  let hostWorkspace: string
  const bound: Resident[] = []
  const browsers: Browser[] = []
  const timings: Record<string, number> = {}
  const resident = (index: number): Resident => bound[index] as Resident
  const containerOf = (index: number): string => `${PREFIX}-${resident(index).environmentId}`

  async function timed<T>(label: string, operation: () => Promise<T>): Promise<T> {
    const began = performance.now()
    try { return await operation() } finally { timings[label] = Math.round(performance.now() - began) }
  }

  async function call(agent: Agent, name: string, args: unknown): Promise<string> {
    const result = await ctx.tools.execute({
      signal: AbortSignal.timeout(120_000), callId: ToolCallId(`call-${Math.random()}`), name, arguments: args, agent,
    })
    const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    if (result.isError) throw new Error(`${name} failed: ${text}`)
    return text
  }
  const bash = (index: number, command: string): Promise<string> =>
    call(resident(index).agent, 'bash', { command, description: 'gate probe', timeout: 60_000 })
  const cua = async (index: number, method: string, params: Record<string, unknown> = {}): Promise<CuaResult> =>
    JSON.parse(await call(resident(index).agent, 'cua', { method, params })) as CuaResult
  /** Reads through the Engine, never through the tools under test. */
  const outOfBand = async (index: number, command: string): Promise<string> =>
    (await engine.exec(containerOf(index), ['sh', '-c', command])).stdout
  const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
  async function waitFor(what: string, ready: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 90_000
    while (!await ready()) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
      await pause(500)
    }
  }
  /** Names the processes of one container as one text, from /proc so no `ps` is needed. */
  const processesOf = (index: number): Promise<string> =>
    outOfBand(index, 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < "$f" 2>/dev/null; echo; done')

  /**
   * Describes the desktop state of one resident's container for a failure report: its processes, memory and pid
   * counters (`memory.events` shows an out-of-memory kill, `pids.events` a refused fork), the X lock and socket
   * files, the desktop runtime directory, whether the display answers, and the environment service's on-demand state.
   */
  async function desktopDiagnostics(index: number): Promise<string> {
    const id = resident(index).environmentId
    const read = async (label: string, command: string): Promise<string> =>
      `--- ${label}\n${(await outOfBand(index, `${command} 2>&1`).catch((error: unknown) => `unreadable: ${String(error)}`)).trim()}`
    return [
      `=== resident ${String(index)} (${containerOf(index)})`,
      // One line per process: newlines inside a command line become spaces and long command lines are cut.
      await read('processes', 'for f in /proc/[0-9]*/cmdline; do p=${f%/cmdline}; printf "%s " "${p#/proc/}"; tr "\\0\\n" "  " < "$f" 2>/dev/null | cut -c1-120; echo; done | grep -E "^[0-9]+ ."'),
      await read('memory and pids (current, limit, events)', 'cd /sys/fs/cgroup && cat memory.current memory.max memory.events pids.current pids.max pids.events'),
      await read('X locks and sockets', 'ls -la /tmp/.X*-lock /tmp/.X11-unix'),
      await read('desktop runtime directory', 'ls -la /tmp/cantilune-desktop'),
      await read('display probe', 'DISPLAY=:99 xdotool getdisplaygeometry'),
      await read('window names', 'for w in $(DISPLAY=:99 xdotool search --name "."); do DISPLAY=:99 xdotool getwindowname $w; done | sort | uniq -c'),
      `--- environment GUI services\n${JSON.stringify(ctx.environments.guiStatus(id))}`,
    ].join('\n')
  }
  /** Runs a step and, when it fails, appends every resident's desktop diagnostics to the failure. */
  async function withDesktopDiagnostics<T>(step: () => Promise<T>): Promise<T> {
    try {
      return await step()
    } catch (error) {
      const dumps = await Promise.all(residents.map(async index => await desktopDiagnostics(index)))
      const failure = error instanceof Error ? error : new Error(String(error))
      failure.message = `${failure.message}\n${dumps.join('\n')}`
      throw failure
    }
  }

  beforeAll(async () => {
    hostWorkspace = await mkdtemp(join(tmpdir(), 'gate-s1-x3-'))
    ctx = new Context()
    ctx.baseUrl = import.meta.url
    await ctx.plugin(Loader)
    ctx.loader.builtins.group = Group
    await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: '' } })
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(LocalSandboxProvider)
    await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: hostWorkspace })
    await ctx.plugin(SandboxedFileSystem, { cwd: hostWorkspace })
    await ctx.plugin(WorkingDirectory, { defaultDirectory: hostWorkspace })
    await ctx.plugin(FsPolicy)
    await ctx.plugin(BashEnvPlugin, {})
    await ctx.plugin(SandboxBashExecutor, { timeoutMs: 60_000 })
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(TerminalSessionService)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(AgentPresets, { default: 'standard' })
    await ctx.agentPresets.register({ id: 'standard', plugins: [
      { id: 'tool-fs', name: '@moonweaveai/cantilune-tool-fs' },
      { id: 'tool-bash', name: '@moonweaveai/cantilune-tool-bash' },
      { id: 'tool-terminal', name: '@moonweaveai/cantilune-tool-terminal' },
    ] })
    // Capacity is explicit: exactly the four residents fit by count, and four 1536 MiB environments fit by memory.
    await ctx.plugin(createEnvironmentPlugin({ clock: systemClock, hostWorkspacePath: () => hostWorkspace }), Config({
      defaultImage: IMAGE,
      providers: ['docker'],
      defaultEgressPosture: 'disabled',
      defaultCpus: 1,
      defaultMemoryMiB: 1536,
      maxRunningEnvironments: RESIDENTS,
      maxTotalMemoryMiB: RESIDENTS * 1536,
      guiIdleStopMinutes: 10,
    }))
    await ctx.plugin(createEnvironmentDockerPlugin({}), DockerConfig({
      socketPath: SOCKET, namePrefix: PREFIX, socketRoot: SOCKET_ROOT,
      // The default of 512 pids is exhausted (`pids.events max`, "Cannot fork") by two Chromium instances, the desktop
      // session, and the stream bridges of one resident; the desktop and its applications then die.
    }))
    await ctx.plugin(EnvironmentBindings, EnvironmentBindingConfig({ mode: 'none' }))
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createBrowserEnvironmentPlugin({}), BrowserConfig({ startTimeoutMs: 90_000 }))
    await ctx.plugin(createComputerEnvironmentPlugin({}), DesktopConfig({
      // The image puts a uv-managed python3 first on PATH, and only the system interpreter has the AT-SPI bindings.
      pythonCommand: '/usr/bin/python3',
      startTimeoutMs: 120_000, commandTimeoutMs: 60_000, launchTimeoutMs: 90_000, idleStopMs: 600_000, pollIntervalMs: 500,
    }))
    // The shipped catalog declares the services; the probe image is the catalog's `env-gui` under the registry prefix.
    const guiServices = loadCatalog(CATALOG).images.find(entry => entry.name === 'env-gui')?.lazyServices ?? []
    ctx.environments.registerLazyServiceSource({
      lazyServicesOf: image => (image === ImageRef(IMAGE as string) ? guiServices : []),
    })
    const created = await Promise.all(residents.map(async (index) => {
      const { agent } = await ctx.agents.create({
        sessionId: SessionId(`gate-x3-resident-${String(index)}`),
        meta: { cwd: hostWorkspace },
        setup: async (agentCtx: Context) => { await ctx.agentPresets.mount(agentCtx) },
      })
      return { index, agent }
    }))
    await timed('bindFourMs', async () => {
      const bindings = await Promise.all(created.map(({ index, agent }) => ctx.environmentBindings.bind(
        agent,
        { mode: 'own', request: { provider: 'docker', image: IMAGE, network: { posture: 'disabled' } } },
        { source: 'command', residentId: `gate-x3-resident-${String(index)}` },
      )))
      created.forEach(({ index, agent }, position) => {
        const data = (bindings[position] as NonNullable<(typeof bindings)[number]>).data
        bound[index] = { index, agent, environmentId: data.environmentId, workspace: data.workspacePath }
      })
    })
  }, 600_000)

  afterAll(async () => {
    for (const browser of browsers) await browser.close().catch(() => {})
    for (const record of ctx?.environments.list() ?? []) {
      if (record.state !== 'destroyed') await ctx.environments.destroy(record.id, { kind: 'system', id: 'gate' }, { keepVolumes: false }).catch(() => {})
    }
    await ctx?.fiber.dispose()
    const left = await engine.listOwned(PREFIX)
    for (const name of left.containers) await engine.removeContainer(name)
    for (const name of left.networks) await engine.removeNetwork(name)
    for (const name of left.volumes) await engine.removeVolume(name)
    await rm(hostWorkspace, { recursive: true, force: true })
  }, 300_000)

  it('runs four distinct environments of the image at once', async () => {
    const ids = new Set(bound.map(item => item.environmentId))
    expect(ids.size).toBe(RESIDENTS)
    for (const item of bound) {
      const binding = ctx.environmentBindings.current(item.agent)
      expect(binding?.data).toMatchObject({ provider: 'docker', mode: 'own', isolation: 'container' })
      expect(ctx.environments.get(item.environmentId)).toMatchObject({ state: 'running', image: ImageRef(IMAGE as string) })
    }
    const status = ctx.environments.capacityStatus()
    expect(status).toMatchObject({ running: RESIDENTS, maxRunning: RESIDENTS, maxTotalMemoryMiB: RESIDENTS * 1536 })
    expect((await engine.listOwned(PREFIX)).containers).toHaveLength(RESIDENTS)
  })

  it('runs bash in each resident and leaves a file and a process in its own environment', async () => {
    await timed('bashFourMs', () => Promise.all(residents.map(async (index) => {
      const output = await bash(index, `echo ${marker(index, 'file')} > /workspace/${marker(index, 'file')}.txt; `
        + `setsid nohup sleep ${sleepArg(index)} >/dev/null 2>&1 & echo started; hostname`)
      expect(output).toContain('started')
      expect(output).not.toContain(execFileSync('hostname', { encoding: 'utf8' }).trim())
      expect(await outOfBand(index, `cat /workspace/${marker(index, 'file')}.txt`)).toBe(`${marker(index, 'file')}\n`)
    })))
  }, 180_000)

  it('runs a terminal in each resident', async () => {
    await timed('terminalFourMs', () => Promise.all(residents.map(async (index) => {
      const agent = resident(index).agent
      // The listing below needs this resident's file, which the bash test also writes; writing it here lets the test run alone.
      await outOfBand(index, `echo ${marker(index, 'file')} > /workspace/${marker(index, 'file')}.txt`)
      const opened = await call(agent, 'terminal_open', { type: 'shell', name: 'main' })
      const sessionId = /\b(?:[0-9a-f]{8}-[0-9a-f-]{27}|term[-_][\w-]+|pty-\d+)\b/u.exec(opened)?.[0]
      expect(sessionId, opened).toBeDefined()
      const sent = await call(agent, 'terminal_send', { sessionId, text: `echo ${marker(index, 'terminal')}; ls /workspace` })
      expect(sent).toContain(marker(index, 'terminal'))
      expect(sent).toContain(`${marker(index, 'file')}.txt`)
      for (const other of residents.filter(candidate => candidate !== index)) expect(sent).not.toContain(marker(other, 'file'))
      await call(agent, 'terminal_close', { sessionId })
    })))
  }, 180_000)

  it('starts the on-demand GUI services through the production launcher and stops them on request', async () => {
    const id = resident(3).environmentId
    const services = async (): Promise<string> => await processesOf(3)
    await timed('startGuiMs', async () => { await ctx.environments.ensureGui(id) })
    expect(ctx.environments.guiStatus(id)).toMatchObject({ running: true, services: ['display', 'vnc', 'browser'] })
    try {
      for (const name of ['Xvfb', 'x11vnc', 'chromium']) await waitFor(`${name} to run`, async () => (await services()).includes(name))
    } finally {
      await timed('stopGuiMs', async () => { await ctx.environments.stopGui(id) })
    }
    await waitFor('the GUI processes to end', async () => !/Xvfb|x11vnc/u.test(await services()))
    expect(ctx.environments.guiStatus(id).running).toBe(false)
  }, 300_000)

  it('serves a page with a per-resident cookie from each resident\'s own browser', async () => {
    await timed('browserFourMs', () => Promise.all(residents.map(async (index) => {
      const { agent } = resident(index)
      await bash(index, `cat > /workspace/site.mjs <<'EOF'\n${FIXTURE}\nEOF\nsetsid nohup node /workspace/site.mjs ${String(SITE_PORT)} >/dev/null 2>&1 & echo up`)
      const endpoint = await ctx.browserEnvironment.open(agent)
      await endpoint.ready()
      const browser = await chromium.connectOverCDP(endpoint.endpoint)
      browsers.push(browser)
      const context = browser.contexts()[0] ?? await browser.newContext()
      const site = `http://127.0.0.1:${String(SITE_PORT)}/`
      await context.addCookies([{ name: 'who', value: marker(index, 'cookie'), url: site }])
      const page = await context.newPage()
      await waitFor('the fixture site', async () => await page.goto(site).then(() => true, () => false))
      expect(await page.locator('#cookie').innerText()).toBe(`who=${marker(index, 'cookie')}`)
    })))
  }, 300_000)

  it('shows a window of each resident\'s own virtual desktop', async () => {
    // The four environments run at once; the desktops are driven one after another because the 4-CPU Colima VM answers
    // the engine's exec requests too late when four desktops start together next to four loaded browsers.
    await withDesktopDiagnostics(async () => { await timed('desktopFourMs', async () => { for (const index of residents) {
      const folder = `/workspace/${marker(index, 'screen')}`
      await bash(index, `mkdir -p ${folder}`)
      let app = await cua(index, 'getApp', { selector: 'thunar' }) as { appHandle: string }
      // The accessibility registry can list the application late or under a new handle; the lookup is repeated until it answers.
      let lastTree = ''
      const state = async (): Promise<string> => {
        try {
          return lastTree = ((await cua(index, 'getState', { appHandle: app.appHandle })) as { tree: string }).tree
        } catch (error) {
          app = await cua(index, 'getApp', { selector: 'thunar' }) as { appHandle: string }
          throw error
        }
      }
      await waitFor('the file manager window', async () => /Thunar/u.test(await state().catch(() => '')))
      // A file manager window of the marker folder is opened with the file manager's own command line, so the
      // window title carries the resident's marker; the typed-path route through the location bar is unreliable.
      // The command joins the desktop's session bus and runtime directory (computer-use-env's default `runtimeDir`), so
      // the running file manager opens the window and the accessibility registry lists it under the same application.
      const desktop = '/tmp/cantilune-desktop'
      await bash(index, `DISPLAY=:99 XDG_RUNTIME_DIR=${desktop} DBUS_SESSION_BUS_ADDRESS=unix:path=${desktop}/bus HOME=${desktop}/home setsid thunar ${folder} >/dev/null 2>&1 < /dev/null &`)
      await waitFor('the marker folder', async () => (await state().catch(() => '')).includes(`${marker(index, 'screen')} - Thunar`))
        .catch((error: unknown) => { throw new Error(`${String(error)}\napplication ${JSON.stringify(app)}, last accessibility tree of the application (window lines):\n${lastTree.split('\n').filter(line => /application|frame|window/u.test(line)).join('\n')}`) })
    } }) })
  }, 600_000)

  it('shows no resident the files, processes, cookies or screens of another', () => withDesktopDiagnostics(async () => {
    for (const index of residents) {
      const others = residents.filter(candidate => candidate !== index)
      const mine = await processesOf(index)
      expect(mine).toContain(`sleep ${sleepArg(index)}`)
      const screen = await outOfBand(index, `DISPLAY=:99 xdotool search --name '${marker(index, 'screen')}' | wc -l`)
      expect(Number(screen.trim()), 'own screen marker').toBeGreaterThan(0)
      const listing = await bash(index, 'ls /workspace')
      // `listWindows` needs an application handle; the file manager the desktop test opened is looked up again.
      const files = await cua(index, 'getApp', { selector: 'thunar' }) as { appHandle: string }
      const windows = JSON.stringify(await cua(index, 'listWindows', { appHandle: files.appHandle }))
      const jars = await Promise.all(browsers.map(async browser => await browser.contexts()[0]?.cookies() ?? []))
      const cookies = jars.flat().map(cookie => cookie.value)
      for (const other of others) {
        expect(listing, `files of ${String(other)} seen by ${String(index)}`).not.toContain(marker(other, 'file'))
        expect(await bash(index, `cat /workspace/${marker(other, 'file')}.txt 2>&1 || true`)).not.toContain(marker(other, 'file') + '\n')
        expect(mine, `process of ${String(other)} seen by ${String(index)}`).not.toContain(`sleep ${sleepArg(other)}`)
        expect(windows, `window of ${String(other)} seen by ${String(index)}`).not.toContain(marker(other, 'screen'))
        const foreign = await outOfBand(index, `DISPLAY=:99 xdotool search --name '${marker(other, 'screen')}' | wc -l`)
        expect(Number(foreign.trim()), `screen of ${String(other)} seen by ${String(index)}`).toBe(0)
      }
      expect(cookies.filter(value => value === marker(index, 'cookie'))).toHaveLength(1)
    }
  }), 300_000)

  it('installs the managed Chromium policy where Chromium reads it', async () => {
    const policy = await outOfBand(0, 'ls /etc/chromium/policies/managed')
    expect(policy).toContain('cantilune-profile.json')
  })

  it('starts the on-demand GUI services with the shipped catalog arguments', async () => {
    const id = resident(3).environmentId
    await ctx.environments.ensureGui(id)
    await ctx.environments.stopGui(id)
  }, 300_000)

  it('reports the memory and timings of four loaded environments', async () => {
    const memory: Record<string, number> = {}
    for (const item of bound) memory[item.environmentId] = (await ctx.environments.stats(item.environmentId)).memoryMiB
    const total = Object.values(memory).reduce((sum, value) => sum + value, 0)
    process.stderr.write(`X3_MEASUREMENT ${JSON.stringify({ timings, memoryMiB: memory, totalMiB: total })}\n`)
    expect(total).toBeLessThan(RESIDENTS * 1536)
  })
})
