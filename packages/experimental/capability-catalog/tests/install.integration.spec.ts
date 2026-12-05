/** `capability_find` and `capability_request` with the real tool pipeline, approval service, plugin manager, and preset registry. */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { initProfile, readProfileManifest, type ProfileContext } from '@moonweaveai/dsh-app-boot'
import PluginManager from '@moonweaveai/dsh-plugin-manager'
import * as githubConnection from '@moonweaveai/dsh-plugin-manager/src/github-connection.ts'
import * as operations from '@moonweaveai/dsh-plugin-manager/src/operations.ts'
import { scopeOf } from '@moonweaveai/dsh-scope'
import type { ToolCallId } from '@moonweaveai/dsh-llm'
import ApprovalService from '@moonweaveai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentOn, contribution, declare, harness } from '../../../preset/agent-preset-registry/tests/harness.ts'
import { Config, createCapabilityCatalogPlugin, capabilityEntryId, type CapabilityEntry } from '../src/index.ts'
import { fetchTransport } from '../src/transport.ts'
import { NOW } from './install-support.ts'
import { entry } from './support.ts'

const PLUGIN_URL = pathToFileURL(fileURLToPath(new URL('./fixtures/diagram-render.mjs', import.meta.url))).href
const FIXTURE: CapabilityEntry = entry('diagram-kit', {
  publisher: 'cantilune', version: '1.0.0', description: 'Render diagrams to SVG', digest: 'git:fixture',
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

/** Registry harness plus a real plugin manager over a temporary profile whose package install is simulated from disk. */
async function boot(options: { pnpmFails?: boolean; allowDeployment?: boolean } = {}) {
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
  const profile: ProfileContext = {
    name: 'test', startedBundles: [], dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, cwd: home, home, overlays: [],
    telemetryDisabledEnv: undefined,
  }
  context.provide('profileContext', profile)
  vi.spyOn(operations, 'readProfileRegistry').mockResolvedValue('https://registry.npmjs.org/')
  vi.spyOn(githubConnection, 'checkGithubConnection').mockResolvedValue(undefined)
  const pnpm = vi.spyOn(operations, 'runProfilePnpm').mockImplementation((_context, args) => {
    const spec = String(args[1])
    if (options.pnpmFails === true) return Promise.resolve({ exitCode: 1, output: 'network down', truncated: false, logPath: join(dir, 'pnpm.log') })
    const [name = spec, version = '0.0.0'] = spec.split('@')
    const path = join(dir, 'node_modules', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
    writeFileSync(join(path, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'diagram-render', name: PLUGIN_URL }] }]))
    const manifest = readProfileManifest('test', dir)
    manifest.dependencies = { ...manifest.dependencies, [name]: version }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest))
    return Promise.resolve({ exitCode: 0, output: 'installed', truncated: false, logPath: join(dir, 'pnpm.log') })
  })
  await context.plugin(PluginManager, PluginManager.Config({}))
  await context.plugin(ApprovalService)
  await declare(context, contribution('standard'))
  await context.plugin(
    createCapabilityCatalogPlugin({ clock: createFakeClock(NOW), transport: fetchTransport }),
    Config({ install: { allowDeploymentScope: options.allowDeployment === true, timeoutSeconds: 60 } }),
  )
  context.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [FIXTURE], rejected: [] }) })
  await context.capabilities.refresh()
  const asked: string[] = []
  const answer = (outcome: 'allowed-once' | 'rejected') => {
    context.on('approval/request', (request) => { asked.push(request.reason ?? ''); return Promise.resolve(outcome) })
  }
  return { ctx: context, dir, pnpm, asked, answer, manifestOf: () => readFileSync(join(dir, 'package.json'), 'utf8') }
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
async function call(context: Context, target: Agent, name: string, args: object) {
  return await context.tools.execute({ callId: `call-${++calls}` as ToolCallId, name, arguments: args, agent: target, signal: new AbortController().signal })
}

describe('find, request, approve, use', () => {
  it('installs into the requesting Agent only, after the approver saw the exact diff', async () => {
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
    const requested = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'draw the architecture' })
    expect(requested.isError).toBe(false)
    expect(h.asked).toHaveLength(1)
    for (const part of [
      'Install plugin diagram-kit 1.0.0 (publisher cantilune', 'For agent requester, preset standard', 'Scope: this agent only',
      'Reason: draw the architecture', 'Content pin: git:fixture', '+ Install package diagram-kit@1.0.0 into the profile, disabled for the deployment.',
    ]) expect(h.asked[0]).toContain(part)

    expect(toolNames(h.ctx, requester)).toContain('diagram_render')
    expect(toolNames(h.ctx, other)).not.toContain('diagram_render')
    expect(changes.length).toBeGreaterThan(0)
    const used = await call(h.ctx, requester, 'diagram_render', {})
    expect(JSON.stringify(used.content)).toContain('<svg id=\\"fixture\\"/>')

    const event = requester.session.snapshotEvents().find(item => item.type === 'capability/installed')
    expect(event?.data).toMatchObject({ entry: FIXTURE.id, scope: 'agent', preset: 'standard', packageName: 'diagram-kit', installedVersion: '1.0.0' })
    expect(readProfileManifest('test', h.dir).dsh?.profile?.bundles).toEqual(['core'])
  })

  it('leaves the tool set and the profile unchanged after a denial', async () => {
    const h = await boot()
    h.answer('rejected')
    const requester = await agent(h.ctx, 'requester')
    const before = h.manifestOf()
    const denied = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'draw' })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain('rejected')
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(h.manifestOf()).toBe(before)
    expect(h.pnpm).not.toHaveBeenCalled()
    expect(requester.session.snapshotEvents().some(item => item.type === 'capability/installed')).toBe(false)
  })

  it('fails closed with a typed result when no approval channel exists', async () => {
    const h = await boot()
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'draw' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('no approval channel')
    expect(h.pnpm).not.toHaveBeenCalled()
  })

  it('reports a failed package install as a typed failure and changes nothing', async () => {
    const h = await boot({ pnpmFails: true })
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'draw' })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('did not install diagram-kit')
    expect(toolNames(h.ctx, requester)).not.toContain('diagram_render')
    expect(requester.session.snapshotEvents().some(item => item.type === 'capability/installed')).toBe(false)
  })

  it('denies unknown entries and the deployment scope without an owner setting before asking', async () => {
    const h = await boot()
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const unknown = await call(h.ctx, requester, 'capability_request', { entry: capabilityEntryId('plugin', 'ghost', '1.0.0'), reason: 'r' })
    const wide = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'r', scope: 'deployment' })
    expect([unknown.isError, wide.isError]).toEqual([true, true])
    expect(JSON.stringify(unknown.content)).toContain('capability_find')
    expect(JSON.stringify(wide.content)).toContain('install.allowDeploymentScope')
    expect(h.asked).toEqual([])
  })

  it('enables the capability for the deployment when the owner allows that scope', async () => {
    const h = await boot({ allowDeployment: true })
    h.answer('allowed-once')
    const requester = await agent(h.ctx, 'requester')
    const result = await call(h.ctx, requester, 'capability_request', { entry: FIXTURE.id, reason: 'r', scope: 'deployment' })
    expect(result.isError).toBe(false)
    expect(h.asked[0]).toContain('Scope: the whole deployment')
    expect(readProfileManifest('test', h.dir).dsh?.profile?.bundles).toContain('diagram-kit')
  })
})
