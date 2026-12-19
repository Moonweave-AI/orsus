/** `capability_find` and `capability_request` with the real tool pipeline, approval service, plugin manager, and preset registry. */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { initProfile, readProfileManifest, type ProfileContext } from '@moonweaveai/orsus-app-boot'
import PluginManager from '@moonweaveai/orsus-plugin-manager'
import * as githubConnection from '@moonweaveai/orsus-plugin-manager/src/github-connection.ts'
import * as operations from '@moonweaveai/orsus-plugin-manager/src/operations.ts'
import { scopeOf } from '@moonweaveai/orsus-scope'
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { AuditStreamService, NewAuditStreamRecord } from '@moonweaveai/orsus-experimental-human-inbox'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@moonweaveai/orsus-user-approval/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentOn, contribution, declare, harness } from '../../../preset/agent-preset-registry/tests/harness.ts'
import { Config, createCapabilityCatalogPlugin, capabilityEntryId, type CapabilityEntry } from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { COMMIT, NOW } from './install-support.ts'
import { entry } from './support.ts'

const PLUGIN_URL = pathToFileURL(fileURLToPath(new URL('./fixtures/diagram-render.mjs', import.meta.url))).href
const FAKE_PNPM = fileURLToPath(new URL('./fixtures/fake-pnpm.mjs', import.meta.url))
const SPEC = `git+https://example.test/acme/diagram-kit.git#${COMMIT}`
const FIXTURE: CapabilityEntry = entry('diagram-kit', {
  publisher: 'orsus', version: '1.0.0', description: 'Render diagrams to SVG', digest: `git:${COMMIT}`, installTarget: { spec: SPEC },
  permissions: ['effect:read'], network: [], credentials: [],
})

let ctx: Context | undefined
let home: string | undefined
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (home !== undefined) rmSync(home, { recursive: true, force: true })
  home = undefined
  vi.restoreAllMocks()
})

interface BootOptions {
  /** The fake pnpm cannot finish: it records its pid and hangs until it is killed. */
  blockPnpm?: boolean
  /** Commit the fake pnpm records in the lockfile, as the registry or git host served it. */
  servedCommit?: string
  allowDeployment?: boolean
}

/** Registry harness plus a real plugin manager over a temporary profile whose pnpm is a real child process, `fake-pnpm.mjs`. */
async function boot(options: BootOptions = {}) {
  const context = await harness()
  ctx = context
  home = await realpath(mkdtempSync(join(tmpdir(), 'capability-install-')))
  const dir = join(home, 'profiles', 'test')
  const anchor = join(home, 'package.json')
  writeFileSync(anchor, JSON.stringify({ name: 'installation', dependencies: {} }))
  initProfile(dir, ['core'])
  const core = join(dir, 'node_modules', 'core')
  mkdirSync(core, { recursive: true })
  writeFileSync(join(core, 'package.json'), JSON.stringify({ name: 'core', version: '1.0.0', dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  writeFileSync(join(core, 'cordis.patch.yml'), '[]\n')
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const pidFile = join(home, 'pnpm.pid')
  const pnpmEnv = (commit: string, block: boolean): Record<string, string> => ({
    FAKE_PNPM_NAME: 'diagram-kit', FAKE_PNPM_VERSION: '1.0.0', FAKE_PNPM_COMMIT: commit, FAKE_PNPM_PLUGIN_URL: PLUGIN_URL,
    FAKE_PNPM_MODE: block ? 'block' : 'install', FAKE_PNPM_PIDFILE: pidFile,
  })
  const profile: ProfileContext = {
    name: 'test', startedBundles: [], dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: home, home, overlays: [],
    telemetryDisabledEnv: undefined,
    packageManager: {
      command: process.execPath,
      args: [FAKE_PNPM],
      env: pnpmEnv(options.servedCommit ?? COMMIT, options.blockPnpm === true),
    },
  }
  context.provide('profileContext', profile)
  const testResidents = new Map<string, {
    id: string
    name: string
    state: 'active'
    charterRevision: number
    charter: { personaPage: { spaceId: string; pageId: string } }
  }>()
  const testThreads = new Map<string, { sessionId: string }[]>()
  const bindTestResident = (sessionId: string): void => {
    const id = `res-${sessionId}`
    testResidents.set(id, { id, name: id, state: 'active', charterRevision: 1, charter: { personaPage: { spaceId: 'sp-test', pageId: 'pg-test' } } })
    testThreads.set(id, [{ sessionId }])
  }
  bindTestResident('requester')
  bindTestResident('other')
  bindTestResident('victim')
  context.provide('residents' as never, {
    list: () => [...testResidents.values()],
    get: (id: string) => testResidents.get(id),
    threads: (id: string) => testThreads.get(id) ?? [],
    amendCharter: async () => undefined,
  } as never)
  vi.spyOn(operations, 'readProfileRegistry').mockResolvedValue('https://registry.npmjs.org/')
  vi.spyOn(githubConnection, 'checkGithubConnection').mockResolvedValue(undefined)
  const pnpm = vi.spyOn(operations, 'runProfilePnpm')
  await context.plugin(PluginManager, PluginManager.Config({}))
  await context.plugin(ApprovalService)
  await declare(context, contribution('standard'))
  const clock = createFakeClock(NOW)
  const catalog = await context.plugin(
    createCapabilityCatalogPlugin({ clock, transport: fetchTransport }),
    Config({ install: { allowDeploymentScope: options.allowDeployment === true, timeoutSeconds: 60 } }),
  )
  context.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [FIXTURE], rejected: [] }) })
  await context.capabilities.refresh()
  const asked: string[] = []
  const requests: ApprovalRequestEvent[] = []
  /** Answer every approval request as a person would: through the inbox, naming themselves. */
  const answer = (outcome: ApprovalOutcome) => {
    context.on('approval/request', (request) => {
      asked.push(request.reason ?? '')
      requests.push(request)
      context.approval.noteDecision(request, { by: 'alice', source: 'inbox' })
      return Promise.resolve(outcome)
    })
  }
  /** Hold every approval request open until the test settles it. */
  const hold = () => {
    const open = Promise.withResolvers<ApprovalOutcome>()
    context.on('approval/request', (request) => {
      asked.push(request.reason ?? '')
      requests.push(request)
      context.approval.noteDecision(request, { by: 'alice', source: 'inbox' })
      return open.promise
    })
    return open
  }
  /** Run the profile's fake pnpm as it would have run earlier, so the bundle is in the profile before the request. */
  const preinstall = (commit: string) => {
    execFileSync(process.execPath, [FAKE_PNPM, 'add', SPEC], { cwd: dir, env: { ...process.env, ...pnpmEnv(commit, false) } })
  }
  const filesOf = () => ({
    manifest: readFileSync(join(dir, 'package.json'), 'utf8'),
    lock: existsSync(join(dir, 'pnpm-lock.yaml')) ? readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8') : undefined,
    placed: existsSync(join(dir, 'node_modules', 'diagram-kit')),
  })
  const childAlive = (): boolean => {
    if (!existsSync(pidFile)) return false
    try {
      process.kill(Number(readFileSync(pidFile, 'utf8')), 0)
      return true
    } catch {
      return false
    }
  }
  const profileBundles = (dir: string): readonly string[] | undefined => {
    const manifest = readProfileManifest('test', dir)
    return (manifest.orsus ?? manifest.dsh)?.profile?.bundles
  }
  return {
    ctx: context, dir, pnpm, asked, requests, answer, hold, preinstall,
    filesOf, childAlive, clock, catalog, pidFile, profileBundles,
  }
}

async function agent(context: Context, id: string): Promise<Agent> {
  const created = await agentOn(context, id)
  created.session.append('turn/start', { turn: 1 })
  return created
}

function toolNames(context: Context, target: Agent): string[] {
  return context.tools.schemas(scopeOf(target.ctx)).map(schema => schema.name)
}

let calls = 0
async function call(context: Context, target: Agent, name: string, args: object, signal: AbortSignal = new AbortController().signal) {
  return await context.tools.execute({ callId: `call-${++calls}` as ToolCallId, name, arguments: args, agent: target, signal })
}

const REQUEST = { entry: FIXTURE.id, reason: 'draw the architecture' }

// Each case boots a profile, a plugin manager, and a pnpm child process, which takes seconds on a loaded machine.
vi.setConfig({ testTimeout: 60_000 })

describe('find, request, approve, use', () => {
  it('installs into the requesting Agent only, after the approver saw the exact diff and the content matched the pin', async () => {
    const h = await boot()
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const other = await agent(h.ctx, 'other')
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')

    const found = await call(h.ctx, requester, 'capability_find', { query: 'diagrams' })
    expect(found.isError).toBe(false)
    expect(JSON.stringify(found.content)).toContain(FIXTURE.id)

    const changes: number[] = []
    h.ctx.on('tools/change', () => { changes.push(1) })
    const requested = await call(h.ctx, requester, 'capability_request', REQUEST)
    expect(requested.isError).toBe(false)
    expect(h.asked).toHaveLength(1)
    for (const part of [
      'Install plugin diagram-kit 1.0.0 (id plugin:diagram-kit@1.0.0)', 'Publisher: orsus, verified by a permissions signature',
      'For agent requester, preset standard', 'Scope: this agent only', 'Reason: draw the architecture', `Content pin: git:${COMMIT}`,
      `+ Install package ${SPEC} into the profile, disabled for the deployment.`, `+ Verify the installed package against git:${COMMIT} before it is enabled`,
    ]) expect(h.asked[0]).toContain(part)

    expect(toolNames(h.ctx, requester)).toContain('diagram_render')
    expect(toolNames(h.ctx, other)).not.toContain('diagram_render')
    expect(changes.length).toBeGreaterThan(0)
    const used = await call(h.ctx, requester, 'diagram_render', {})
    expect(JSON.stringify(used.content)).toContain('<svg id=\\"fixture\\"/>')

    const event = requester.session.snapshotEvents().find(item => item.type === 'capability/installed')
    expect(event).toMatchObject({ ignorable: true })
    expect(event?.data).toMatchObject({
      entry: FIXTURE.id, scope: 'agent', preset: 'standard', packageName: 'diagram-kit', installedVersion: '1.0.0', digest: `git:${COMMIT}`, approvedBy: 'alice',
    })
    expect(h.profileBundles(h.dir)).toEqual(['core'])
  })

  it('leaves the tool set and the profile unchanged after a denial', async () => {
    const h = await boot()
    h.answer('rejected')
    const requester = await agent(h.ctx, 'requester')
    const before = h.filesOf()
    const denied = await call(h.ctx, requester, 'capability_request', REQUEST)
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('rejected')
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(h.filesOf()).toEqual(before)
    expect(h.pnpm).not.toHaveBeenCalled()
    expect(requester.session.snapshotEvents().some(item => item.type === 'capability/installed')).toBe(false)
  })

  it('fails closed with a typed result when no approval channel exists', async () => {
    const h = await boot()
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', REQUEST)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('no approval channel')
    expect(h.pnpm).not.toHaveBeenCalled()
  })

  it('denies unknown entries and the deployment scope without an owner setting before asking', async () => {
    const h = await boot()
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const unknown = await call(h.ctx, requester, 'capability_request', { entry: capabilityEntryId('plugin', 'ghost', '1.0.0'), reason: 'r' })
    const wide = await call(h.ctx, requester, 'capability_request', { ...REQUEST, scope: 'deployment' })
    expect([unknown.isError, wide.isError]).toEqual([true, true])
    expect(JSON.stringify(unknown.content)).toContain('capability_find')
    expect(JSON.stringify(wide.content)).toContain('install.allowDeploymentScope')
    expect(h.asked).toEqual([])
  })

  it('enables the capability for the deployment when the owner allows that scope', async () => {
    const h = await boot({ allowDeployment: true })
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', { ...REQUEST, scope: 'deployment' })
    expect(result.isError).toBe(false)
    expect(h.asked[0]).toContain('Scope: the whole deployment')
    expect(h.profileBundles(h.dir)).toContain('diagram-kit')
  })
})

describe('digest pinning', () => {
  it('refuses content that differs from the approved pin at the same version, and leaves nothing placed or enabled', async () => {
    const h = await boot({ servedCommit: 'b'.repeat(40), allowDeployment: true })
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const before = h.filesOf()
    for (const scope of ['agent', 'deployment']) {
      const result = await call(h.ctx, requester, 'capability_request', { ...REQUEST, scope })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('does not match the content that was approved')
    }
    expect(h.pnpm).toHaveBeenCalled()
    expect(h.filesOf()).toMatchObject({ manifest: before.manifest, lock: before.lock })
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(h.profileBundles(h.dir)).toEqual(['core'])
    expect(requester.session.snapshotEvents().some(item => item.type === 'capability/installed')).toBe(false)
  })

  it('reuses a package that is already in the profile, disabled, only when its lockfile records the pinned commit', async () => {
    const same = await boot()
    same.answer('allowed-once')
    same.preinstall(COMMIT)
    const requester = await agent(same.ctx, 'requester')
    const reused = await call(same.ctx, requester, 'capability_request', REQUEST)
    expect(reused.isError).toBe(false)
    expect(same.pnpm).not.toHaveBeenCalled()
    expect(toolNames(same.ctx, requester)).toContain('diagram_render')
    await same.ctx.fiber.dispose()
    rmSync(home ?? '', { recursive: true, force: true })

    const swapped = await boot()
    swapped.answer('allowed-once')
    swapped.preinstall('c'.repeat(40))
    const victim = await agent(swapped.ctx, 'victim')
    const refused = await call(swapped.ctx, victim, 'capability_request', REQUEST)
    expect(refused.isError).toBe(true)
    expect(JSON.stringify(refused.content)).toContain('does not match the content that was approved')
    expect(swapped.pnpm).not.toHaveBeenCalled()
    expect(toolNames(swapped.ctx, victim)).not.toContain('diagram_render')
    // The package that was there before the request stays where it was, disabled.
    expect(swapped.filesOf().placed).toBe(true)
    expect(swapped.profileBundles(swapped.dir)).toEqual(['core'])
  })

  it('enables a verified package that is already in the profile for the deployment', async () => {
    const h = await boot({ allowDeployment: true })
    h.answer('allowed-once')
    h.preinstall(COMMIT)
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', { ...REQUEST, scope: 'deployment' })
    expect(result.isError).toBe(false)
    expect(h.profileBundles(h.dir)).toContain('diagram-kit')
  })
})

describe('timeout, cancellation, and teardown stop the real install', () => {
  /** A request whose pnpm child is running and cannot finish; resolves with the call once the child exists. */
  async function blocked(options: BootOptions = {}) {
    const h = await boot({ blockPnpm: true, ...options })
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const before = h.filesOf()
    const controller = new AbortController()
    const running = call(h.ctx, requester, 'capability_request', REQUEST, controller.signal)
    await vi.waitFor(() => { expect(h.childAlive()).toBe(true) }, { timeout: 15_000 })
    expect(h.filesOf().manifest).not.toBe(before.manifest)
    return { h, requester, before, controller, running }
  }

  async function expectUnchanged(
    h: Awaited<ReturnType<typeof boot>>,
    requester: Agent,
    before: ReturnType<typeof h.filesOf>,
  ): Promise<void> {
    await vi.waitFor(() => { expect(h.childAlive()).toBe(false) }, { timeout: 15_000 })
    await vi.waitFor(() => { expect(h.filesOf()).toEqual(before) }, { timeout: 15_000 })
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(requester.session.snapshotEvents().some(item => item.type === 'capability/installed')).toBe(false)
  }

  it('stops pnpm and restores the profile when the install timeout elapses', async () => {
    const { h, requester, before, running } = await blocked()
    await h.clock.advance(60_000)
    const result = await running
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('timed out')
    await expectUnchanged(h, requester, before)
  }, 60_000)

  it('stops pnpm and restores the profile when the caller cancels the call', async () => {
    const { h, requester, before, controller, running } = await blocked()
    controller.abort(new Error('user cancelled'))
    const result = await running
    expect(result.isError).toBe(true)
    await expectUnchanged(h, requester, before)
  }, 60_000)

  it('stops pnpm and restores the profile when the catalog is torn down', async () => {
    const { h, requester, before, running } = await blocked()
    await h.catalog.dispose()
    const result = await running
    expect(result.isError).toBe(true)
    await expectUnchanged(h, requester, before)
  }, 60_000)
})

describe('cancellation at activation', () => {
  function expectNotInstalled(requester: Agent) {
    expect(requester.session.snapshotEvents().some(event => event.type === 'capability/installed')).toBe(false)
  }

  it('does not mount or enable a bundle when cancelled before activation', async () => {
    const h = await boot()
    h.preinstall(COMMIT)
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const controller = new AbortController()
    const listBundles = h.ctx.pluginManager.listBundles.bind(h.ctx.pluginManager)
    vi.spyOn(h.ctx.pluginManager, 'listBundles').mockImplementationOnce(async () => {
      const bundles = await listBundles()
      controller.abort(new Error('cancelled before activation'))
      return bundles
    })
    const mount = vi.spyOn(h.ctx.agentPresets, 'overlay')
    const enable = vi.spyOn(h.ctx.pluginManager, 'setBundleEnabled')

    expect((await call(h.ctx, requester, 'capability_request', REQUEST, controller.signal)).isError).toBe(true)
    expect(controller.signal.aborted).toBe(true)
    expect(mount).not.toHaveBeenCalled()
    expect(enable).not.toHaveBeenCalled()
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expectNotInstalled(requester)
  })

  it.each(['agent', 'deployment'] as const)('rolls back %s activation before reporting cancellation', async (scope) => {
    const h = await boot({ allowDeployment: true })
    if (scope === 'deployment') h.preinstall(COMMIT)
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const controller = new AbortController()
    const activated = Promise.withResolvers<undefined>()
    const finish = Promise.withResolvers<undefined>()

    if (scope === 'agent') {
      const overlay = h.ctx.agentPresets.overlay.bind(h.ctx.agentPresets)
      vi.spyOn(h.ctx.agentPresets, 'overlay').mockImplementationOnce(async (...args) => {
        await overlay(...args)
        activated.resolve(undefined)
        await finish.promise
      })
    } else {
      const enable = h.ctx.pluginManager.setBundleEnabled.bind(h.ctx.pluginManager)
      vi.spyOn(h.ctx.pluginManager, 'setBundleEnabled').mockImplementationOnce(async (...args) => {
        const result = await enable(...args)
        activated.resolve(undefined)
        await finish.promise
        return result
      })
    }

    let settled = false
    const running = call(h.ctx, requester, 'capability_request', { ...REQUEST, scope }, controller.signal).then((result) => {
      settled = true
      return result
    })
    try {
      await Promise.race([activated.promise, running.then((result) => { throw new Error(JSON.stringify(result)) })])
      if (scope === 'agent') expect(toolNames(h.ctx, requester)).toContain('diagram_render')
      else expect(h.profileBundles(h.dir)).toContain('diagram-kit')
      controller.abort(new Error('cancelled during activation'))
      await setImmediate()
      expect(settled).toBe(false)
    } finally {
      finish.resolve(undefined)
    }

    expect((await running).isError).toBe(true)
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(h.profileBundles(h.dir)).toEqual(['core'])
    expect(h.filesOf().placed).toBe(scope === 'deployment')
    expectNotInstalled(requester)
  })

  it('keeps the installed result and completes the Inbox audit write when cancelled during the audit write', async () => {
    const h = await boot()
    h.answer('allowed-once')
    const auditStarted = Promise.withResolvers<undefined>()
    const finishAudit = Promise.withResolvers<undefined>()
    const records: NewAuditStreamRecord[] = []
    const auditStream: Partial<AuditStreamService> = {
      append: async (record) => {
        records.push(record)
        auditStarted.resolve(undefined)
        await finishAudit.promise
        return {} as Awaited<ReturnType<AuditStreamService['append']>>
      },
    }
    h.ctx.provide('humanInbox', { auditStream: auditStream as AuditStreamService } as Context['humanInbox'])

    const requester = await agent(h.ctx, 'requester')
    const controller = new AbortController()
    const running = call(h.ctx, requester, 'capability_request', REQUEST, controller.signal)
    await auditStarted.promise
    controller.abort(new Error('cancelled during Inbox audit write'))
    finishAudit.resolve(undefined)

    const result = await running
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ status: 'installed', entry: FIXTURE.id, packageName: 'diagram-kit', version: '1.0.0' })
    expect(toolNames(h.ctx, requester)).toContain('diagram_render')
    expect(requester.session.snapshotEvents().some(event => event.type === 'capability/installed')).toBe(true)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ kind: 'capability-install', actor: { kind: 'human', principal: 'alice' }, subject: FIXTURE.id })
  })
})

describe('approval cannot be granted without a person', () => {
  it('asks for a fresh decision of this call alone, which no policy change or widening event grants', async () => {
    const h = await boot()
    const open = h.hold()
    const requester = await agent(h.ctx, 'requester')
    const running = call(h.ctx, requester, 'capability_request', REQUEST)
    await vi.waitFor(() => { expect(h.ctx.approval.listPending()).toHaveLength(1) })
    expect(h.requests[0]?.freshApproval).toBe(true)
    expect(h.ctx.approval.listPending()[0]).toMatchObject({ toolName: 'capability_request', freshApproval: true })

    requester.session.append('sandbox/mode', { mode: 'danger-full-access' })
    requester.session.append('permission/preset', { preset: 'danger-full-access' })
    h.ctx.approval.setPolicy(requester, 'never')
    await Promise.resolve()
    expect(h.ctx.approval.listPending()).toHaveLength(1)
    expect(h.pnpm).not.toHaveBeenCalled()
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')

    open.resolve('rejected')
    const denied = await running
    expect(denied.isError).toBe(true)
    expect(h.ctx.approval.listPending()).toHaveLength(0)
    expect(h.pnpm).not.toHaveBeenCalled()
  })

  it('does not install on an allowed decision that the Session policy or ACP produced', async () => {
    const h = await boot()
    const acpOrigin = Symbol.for('@moonweaveai/orsus-acp/approval-origin')
    h.ctx.on('approval/request', (request) => {
      Object.defineProperty(request, acpOrigin, { value: 'acp', configurable: true })
      h.ctx.approval.noteDecision(request, { source: 'policy' })
      return Promise.resolve('allowed-once' as const)
    })
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', REQUEST)
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('No approval is recorded')
    expect(h.pnpm).not.toHaveBeenCalled()
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(requester.session.snapshotEvents().some(event => event.type === 'capability/installed')).toBe(false)
  })

  it('frees the mark and the kept approval once the call ended, and keeps nothing for other tools', async () => {
    const h = await boot()
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    expect((await call(h.ctx, requester, 'capability_request', REQUEST)).isError).toBe(false)
    // The same call id asked again needs a new mark and a new decision.
    const again = h.ctx.approval.requireFreshApproval(requester.session.id, 'call-x' as ToolCallId)
    again()
    expect(h.ctx.approval.listPending()).toEqual([])
  })
})
