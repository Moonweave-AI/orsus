/** Real runtime smoke test launching the host's installed Chromium / chrome-headless-shell through browser-use-env. */
import { spawn as spawnChild, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import { ToolRuntime } from '@moonweaveai/orsus-tools'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { Config, createBrowserEnvironmentPlugin, resolveChromiumCommand } from '../src/index.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

function createRealSubprocessRuntime(spawned: ChildProcess[]): SubprocessRuntime {
  const spawn = (spec: SubprocessSpawnSpec): SubprocessHandle => {
    const [command, ...args] = spec.argv
    if (command === undefined) throw new Error('subprocess argv cannot be empty')
    const child = spawnChild(command, args, {
      cwd: spec.cwd,
      env: spec.env === undefined ? process.env : { ...process.env, ...spec.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    spawned.push(child)
    const done = new Promise<SubprocessOutcome>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (exitCode, signal) => {
        resolve({ exitCode, signal })
      })
    })
    void done.catch(() => undefined)
    let exited = false
    void done.then(() => { exited = true }, () => { exited = true })
    return {
      stdin: child.stdin ?? undefined,
      stdout: child.stdout ?? undefined,
      stderr: child.stderr ?? undefined,
      control: undefined,
      collected: {},
      done,
      terminate() {
        if (exited || child.killed) return
        try { child.kill('SIGTERM') } catch (_alreadyExited) { /* process already gone */ }
      },
      async waitForExit(signal?: AbortSignal): Promise<boolean> {
        if (exited) return true
        return await new Promise<boolean>((resolve) => {
          const onAbort = (): void => {
            try { child.kill('SIGKILL') } catch (_alreadyExited) { /* process already gone */ }
            resolve(false)
          }
          signal?.addEventListener('abort', onAbort, { once: true })
          void done.then(
            () => { signal?.removeEventListener('abort', onAbort); resolve(true) },
            () => { signal?.removeEventListener('abort', onAbort); resolve(true) },
          )
        })
      },
    }
  }
  return { spawn } as SubprocessRuntime
}

const resolvedHostBrowser = resolveChromiumCommand({ chromiumCommand: 'chromium' }, true)
const hasRealHostBrowser = resolvedHostBrowser !== 'chromium' && existsSync(resolvedHostBrowser)

describe.skipIf(!hasRealHostBrowser)('browser-use-env real host Chromium smoke', () => {
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop()
  })

  it('navigates, snapshots, clicks, and auto-recovers after crash against a real installed Chromium without CDP 502', async () => {
    const html = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Orsus Real Browser Smoke</title></head>',
      '<body><h1>Hello Real Chromium CDP</h1><p id="status">Initial State</p>',
      '<input id="entry" value="replace" oninput="document.getElementById(\'status\').textContent=this.value">',
      '<input id="secret" type="password">',
      '<a id="next" href="/next?token=private#sensitive">Next</a>',
      '<button id="go" onclick="document.getElementById(\'status\').textContent=\'Clicked via CDP!\'">Trigger</button>',
      '</body></html>',
    ].join('')
    const server: Server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' })
      if (req.url?.startsWith('/next')) setTimeout(() => res.end(html), 100)
      else res.end(html)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const pageUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    cleanups.push(async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })

    const children: ChildProcess[] = []
    cleanups.push(async () => {
      for (const child of children) {
        if (child.exitCode === null && !child.killed) {
          try { child.kill('SIGKILL') } catch (_gone) { /* already exited */ }
        }
      }
    })
    const subprocess = createRealSubprocessRuntime(children)

    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })

    const agent = fakeOf<Agent>({ id: brandString<SessionId>('s-real-smoke'), ctx: new Context() })
    const hostEnvId = brandString<EnvironmentId>('host-smoke')
    const inputLeases = new InputLeaseController(systemClock)
    const supervisedBrowsers = new SupervisedBrowserRegistry()

    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => id === agent.id ? agent : undefined }))
    ctx.provide('environments', fakeOf<Context['environments']>({
      holdGui: () => () => {},
      acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
        inputLeases.acquireInputLease(id, op),
      beginExclusiveInput: (id: EnvironmentId, owner: string, opts?: { drainTimeoutMs?: number; signal?: AbortSignal }) =>
        inputLeases.beginExclusiveInput(id, owner, opts),
      endExclusiveInput: (id: EnvironmentId, token: Parameters<InputLeaseController['endExclusiveInput']>[1]) =>
        inputLeases.endExclusiveInput(id, token),
      isInputBlocked: (id: EnvironmentId) => inputLeases.isInputBlocked(id),
      activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
      registerSupervisedBrowser: (b: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(b),
      getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
      listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (candidate: Agent) => candidate === agent
        ? fakeOf<EnvironmentBinding>({
          data: {
            environmentId: hostEnvId,
            isolation: 'same-world',
            workspacePath: tmpdir(),
          },
        })
        : undefined,
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50,
      section: () => () => {},
      tools: () => () => {},
    }))

    await ctx.plugin(ToolRuntime)
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: async ({ workspace }) => ({
        subprocess,
        workspace,
        hostWorld: true,
        close: async () => {},
      }),
    }), Config({
      allowHostWorld: true,
      registerTools: true,
      requireBearerAuth: true,
      startTimeoutMs: 20_000,
      pollIntervalMs: 100,
    }))

    const nav = ctx.tools.get('browser_navigate')
    const snap = ctx.tools.get('browser_snapshot')
    const click = ctx.tools.get('browser_click')
    const type = ctx.tools.get('browser_type')
    expect(nav).toBeDefined()
    expect(snap).toBeDefined()
    expect(click).toBeDefined()
    if (nav === undefined || snap === undefined || click === undefined || type === undefined) throw new Error('browser tools not registered')

    const execCtx = () => ({ callId: 'smoke', signal: new AbortController().signal, agent }) as Parameters<typeof nav.execute>[1]

    const navResult = await nav.execute({ url: pageUrl }, execCtx()) as { summary: string }
    expect(navResult.summary).toContain('Title: Orsus Real Browser Smoke')
    expect(navResult.summary).toContain('Hello Real Chromium CDP')
    expect(navResult.summary).toContain('Initial State')

    const snapResult = await snap.execute({}, execCtx()) as { summary: string }
    expect(snapResult.summary).toContain('Title: Orsus Real Browser Smoke')
    expect(snapResult.summary).toContain('Hello Real Chromium CDP')

    const clickResult = await click.execute({ selector: '#go' }, execCtx()) as { summary: string }
    expect(clickResult.summary).toContain('Clicked via CDP!')

    await expect(click.execute({ selector: '#missing' }, execCtx())).rejects.toThrow('Element not found')
    const typed = await type.execute({ selector: '#entry', text: 'Orsus 实测' }, execCtx()) as { summary: string }
    expect(typed.summary).toContain('Orsus 实测')
    expect(typed.summary).not.toContain('replace')
    await expect(type.execute({ selector: '#secret', text: 'dummy' }, execCtx())).rejects.toThrow('sensitive field')

    for (let i = 0; i < 3; i += 1) {
      const next = await click.execute({ selector: '#next' }, execCtx()) as { summary: string }
      expect(next.summary).toContain(pageUrl + 'next')
      expect(next.summary).not.toContain('private')
      expect(next.summary).not.toContain('sensitive')
      await nav.execute({ url: pageUrl }, execCtx())
    }

    // Simulate Chromium crashing between tool calls and verify transparent recovery with a new process.
    const firstBrowser = children[0]
    expect(firstBrowser?.pid).toBeDefined()
    firstBrowser?.kill('SIGKILL')
    await new Promise<void>((resolve) => {
      if (firstBrowser === undefined || firstBrowser.exitCode !== null || firstBrowser.signalCode !== null) {
        resolve()
        return
      }
      firstBrowser.once('exit', () => { resolve() })
    })

    const recoveredNav = await nav.execute({ url: pageUrl }, execCtx()) as { summary: string }
    expect(recoveredNav.summary).toContain('Title: Orsus Real Browser Smoke')
    expect(recoveredNav.summary).toContain('Hello Real Chromium CDP')
    expect(children.length).toBeGreaterThanOrEqual(2)
  }, 45_000)
})
