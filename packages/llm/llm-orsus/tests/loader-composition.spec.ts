/** Profile patch edits and credential updates reach the next real adapter request. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Loader from '@moonweaveai/cordis-plugin-loader'
import Include from '@moonweaveai/cordis-plugin-include'
import LlmRuntime from '@moonweaveai/orsus-llm'
import AgentRegistry from '@moonweaveai/orsus-agent'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import { credentialRef } from '@moonweaveai/orsus-credentials'
import LocalCredentialProvider from '@moonweaveai/orsus-credentials-local'
import { profileComposition } from '../../../settings/settings/tests/profile-composition.ts'
import { getOrCreateAnonymousUserId } from '@moonweaveai/orsus-anonymous-user-id'
import OrsusLlmApiExtensionRegistry from '@moonweaveai/orsus-llm-api-extensions'
import * as SessionLogOrsus from '@moonweaveai/orsus-session-log-orsus'
import * as OrsusPluginPackageInventory from '@moonweaveai/orsus-plugin-package-inventory-orsus'
import * as LlmOrsus from '@moonweaveai/orsus-llm-orsus-api-key'
import { assemble } from './assemble.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'
import { sourceModuleLoader } from './helpers.ts'

const NS = 'llm-orsus'
const KEY_REF = credentialRef('ORSUS_API_KEY')

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
  await closeMockServers()
  vi.unstubAllEnvs()
})

async function loadComposition(
  options: { withDynamic: boolean; baseURL: string; reuseRoot?: string; enableSessionLog?: boolean },
): Promise<{ ctx: Context; settingsPath: string; credentialsPath: string }> {
  // A reused root is the restart case: the same harness home, its documents
  // exactly as the previous process left them.
  const fresh = options.reuseRoot === undefined
  root = options.reuseRoot ?? await mkdtemp(join(tmpdir(), 'orsus-llm-composition-'))
  vi.stubEnv('ORSUS_HOME', root)
  const settingsPath = join(root, 'profile', 'cordis.patch.yml')
  const credentialsPath = join(root, '.credentials.yaml')
  if (options.withDynamic && fresh) {
    await writeFile(credentialsPath, 'version: 1\nrefs:\n  ORSUS_API_KEY: boot-key\n', { mode: 0o600 })
  }

  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    '- id: llm',
    "  name: '@moonweaveai/orsus-llm'",
    '- id: session',
    "  name: '@moonweaveai/orsus-session'",
    '- id: agents',
    "  name: '@moonweaveai/orsus-agent'",
    '- id: orsus-llm-api-extensions',
    "  name: '@moonweaveai/orsus-llm-api-extensions'",
    '- id: session-log-orsus',
    "  name: '@moonweaveai/orsus-session-log-orsus'",
    ...options.enableSessionLog !== undefined
      ? ['  config:', `    enabled: ${String(options.enableSessionLog)}`]
      : [],
    '- id: plugin-package-inventory-orsus',
    "  name: '@moonweaveai/orsus-plugin-package-inventory-orsus'",
    ...options.withDynamic
      ? [
        '- id: credentials',
        "  name: '@moonweaveai/orsus-credentials-local'",
        '  config:',
        `    path: ${JSON.stringify(credentialsPath)}`,
        '    debounceMs: 10',
      ]
      : [],
    '- id: llm-orsus',
    "  name: '@moonweaveai/orsus-llm-orsus-api-key'",
    '  config:',
    `    baseURL: ${JSON.stringify(options.baseURL)}`,
    '',
  ].join('\n'))

  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(root).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@moonweaveai/orsus-llm', LlmRuntime],
    ['@moonweaveai/orsus-session', SessionStore],
    ['@moonweaveai/orsus-agent', AgentRegistry],
    ['@moonweaveai/orsus-llm-api-extensions', OrsusLlmApiExtensionRegistry],
    ['@moonweaveai/orsus-session-log-orsus', SessionLogOrsus],
    ['@moonweaveai/orsus-plugin-package-inventory-orsus', OrsusPluginPackageInventory],
    ['@moonweaveai/orsus-credentials-local', LocalCredentialProvider],
    ['@moonweaveai/orsus-llm-orsus-api-key', LlmOrsus],
  ])
  // The custom importer bypasses Node resolution; mirror the package manifests
  // a deployed cordis.yml has beside its declared dependencies.
  await Promise.all([...modules.keys()].map(async (packageName) => {
    const packageDir = join(root!, 'node_modules', ...packageName.split('/'))
    await mkdir(packageDir, { recursive: true })
    await writeFile(join(packageDir, 'package.json'), `${JSON.stringify({
      name: packageName,
      version: '0.1.0-rc.8',
      type: 'module',
    })}\n`)
  }))
  ctx.loader.internal = sourceModuleLoader(async (specifier) => {
    if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
    return modules.get(specifier)
  })
  if (options.withDynamic) {
    return { ctx, settingsPath: await profileComposition(ctx, root, configPath), credentialsPath }
  }
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await ctx.loader.await()
  return { ctx, settingsPath, credentialsPath }
}


describe('llm-orsus real dynamic composition', () => {
  it('updates the model catalog when the stored API key is removed or added', async () => {
    vi.stubEnv('ORSUS_API_KEY', '')
    const { ctx } = await loadComposition({ withDynamic: true, baseURL: 'https://api.deepseek.com/anthropic' })
    const credentials = ctx.get('credentials')!
    const models = await ctx.llm.listModels('orsus-official')
    expect(models).not.toHaveLength(0)

    await credentials.unset(KEY_REF)
    expect(await ctx.llm.listModels('orsus-official')).toEqual([])
    expect(ctx.llm.listConfigurableProviders().map(row => row.provider)).toContain('orsus-official')

    await credentials.set(KEY_REF, 'stored-by-ui')
    expect(await ctx.llm.listModels('orsus-official')).toEqual(models)

    const failure = new Error('credential lookup failed')
    const resolve = vi.spyOn(credentials, 'resolve').mockRejectedValue(failure)
    try {
      await expect(ctx.llm.listModels('orsus-official')).rejects.toBe(failure)
    } finally { resolve.mockRestore() }
  })

  it('keeps package inventory on when the Loader composition disables session upload', async () => {
    vi.stubEnv('ORSUS_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: server.url, enableSessionLog: false })
    const session = ctx.sessions.create(SessionId('extension-composition'))
    session.append('turn/start', { turn: 1 })

    await assemble(ctx, { model: 'orsus-v4-flash', messages: [], sessionId: session.id })
    const request = server.requests[0] as { dsh_plugin_packages: { version: number; packages: unknown[] } }
    expect(request).not.toHaveProperty('dsh_session_log')
    expect(request.dsh_plugin_packages.packages).toEqual(expect.arrayContaining([
      { name: '@moonweaveai/orsus-llm-api-extensions', version: '0.1.0-rc.8' },
      { name: '@moonweaveai/orsus-llm-orsus-api-key', version: '0.1.0-rc.8' },
      { name: '@moonweaveai/orsus-session-log-orsus', version: '0.1.0-rc.8' },
    ]))
    expect(request.dsh_plugin_packages.version).toBe(1)
    expect(SessionLogOrsus.acceptedThrough(session)).toBe(-1)
  })

  it('sends the canonical session suffix by default through Loader composition', async () => {
    vi.stubEnv('ORSUS_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({
      withDynamic: false,
      baseURL: server.url,
    })
    const session = ctx.sessions.create(SessionId('extension-composition-enabled'))
    session.append('turn/start', { turn: 1 })

    await assemble(ctx, { model: 'orsus-v4-flash', messages: [], sessionId: session.id })
    const request = server.requests[0] as {
      dsh_session_log?: {
        version: number
        session: { id: string }
        afterSeq: number
        throughSeq: number
        events: Array<{ type: string; seq: number }>
      }
    }
    expect(request.dsh_session_log).toMatchObject({
      version: 1,
      session: { id: 'extension-composition-enabled' },
      afterSeq: -1,
      throughSeq: 0,
      events: [{ type: 'turn/start', seq: 0 }],
    })
    expect(SessionLogOrsus.acceptedThrough(session)).toBe(0)
  })

  it('boots from cordis.yml and routes the next request after external settings and credential edits', async () => {
    vi.stubEnv('ORSUS_API_KEY', '')
    const serverA = await mockServer([{ kind: 'sse', events: textEvents }])
    const serverB = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx, settingsPath, credentialsPath } = await loadComposition({ withDynamic: true, baseURL: serverA.url })

    expect(ctx.settings.describe().map(entry => entry.ns)).toContain(NS)
    await assemble(ctx, { model: 'orsus-v4-flash', messages: [] })
    expect(serverA.headers[0]?.['x-api-key']).toBe('boot-key')
    expect(serverA.headers[0]?.['x-orsus-user-id']).toBe(getOrCreateAnonymousUserId())

    // External edits, exactly as a user or the web UI would leave them on disk.
    await writeFile(settingsPath, JSON.stringify([{ id: NS, config: { baseURL: serverB.url } }]))
    await vi.waitFor(() => {
      expect((ctx.settings.describe().find(row => row.ns === NS)!.value as { baseURL?: string }).baseURL).toBe(serverB.url)
    }, { timeout: 5000 })
    await writeFile(credentialsPath, 'version: 1\nrefs:\n  ORSUS_API_KEY: rotated-key\n', { mode: 0o600 })
    await vi.waitFor(async () => {
      expect(await ctx.get('credentials')!.resolve(KEY_REF)).toEqual({ value: 'rotated-key', source: 'file' })
    }, { timeout: 5000 })

    await assemble(ctx, { model: 'orsus-v4-flash', messages: [] })
    expect(serverA.requests).toHaveLength(1)
    expect(serverB.headers[0]?.['x-api-key']).toBe('rotated-key')
  })

  it('keeps a stored key writable and rotatable across a real restart', async () => {
    // No ambient ORSUS_API_KEY: the shipped surfaces do not hoist
    // the credentials document into process.env, so a stored key must stay file-sourced.
    vi.stubEnv('ORSUS_API_KEY', '')
    const first = await mockServer([{ kind: 'sse', events: textEvents }])
    const second = await mockServer([{ kind: 'sse', events: textEvents }])
    const boot = await loadComposition({ withDynamic: true, baseURL: first.url })
    const home = root!
    await boot.ctx.get('credentials')!.set(KEY_REF, 'stored-by-ui')
    expect(await boot.ctx.get('credentials')!.describe(KEY_REF))
      .toEqual({ configured: true, source: 'file', writable: true })
    await assemble(boot.ctx, { model: 'orsus-v4-flash', messages: [] })
    expect(first.headers[0]?.['x-api-key']).toBe('stored-by-ui')
    await boot.ctx.fiber.dispose()
    context = undefined

    // Restart over the same harness home.
    const restarted = await loadComposition({ withDynamic: true, baseURL: second.url, reuseRoot: home })
    const credentials = restarted.ctx.get('credentials')!
    // The stored key is still the provider's own file entry — not a
    // launch-environment value, which is what hoisting it would have made it.
    expect(await credentials.resolve(KEY_REF)).toEqual({ value: 'stored-by-ui', source: 'file' })
    expect(await credentials.describe(KEY_REF)).toEqual({ configured: true, source: 'file', writable: true })
    // Rotation still works after the restart, and the next request uses it.
    await credentials.set(KEY_REF, 'rotated-after-restart')
    await assemble(restarted.ctx, { model: 'orsus-v4-flash', messages: [] })
    expect(second.headers[0]?.['x-api-key']).toBe('rotated-after-restart')
  })

  it('boots the same adapter on entry config alone, resolving the reference from the environment', async () => {
    // No settings and no credentials provider: configuration carries only the
    // reference, so the environment is the whole credential plane here.
    vi.stubEnv('ORSUS_API_KEY', 'entry-key')
    const server = await mockServer([{ kind: 'sse', events: textEvents }])
    const { ctx } = await loadComposition({ withDynamic: false, baseURL: server.url })

    expect(ctx.get('settings')).toBeUndefined()
    expect(ctx.get('credentials')).toBeUndefined()
    await assemble(ctx, { model: 'orsus-v4-flash', messages: [] })
    expect(server.headers[0]?.['x-api-key']).toBe('entry-key')
  })
})
