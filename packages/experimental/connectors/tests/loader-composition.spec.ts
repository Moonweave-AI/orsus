import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, FiberState } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader from '@moonweaveai/cordis-plugin-loader'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { DutyService } from '@moonweaveai/cantilune-experimental-duty'
import type { ApprovalService } from '@moonweaveai/cantilune-user-approval'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Connectors from '../src/index.ts'
import * as GoogleModule from '../src/google.ts'
import * as ImapCaldavModule from '../src/imap-caldav.ts'
import * as MicrosoftModule from '../src/microsoft.ts'
import { fixture, LoopbackServer, MemoryCredentials, RecordingDuties } from './harness.ts'
import { FakeTransports } from './imap-caldav-support.ts'
import { AUDIENCE, Signer } from './google-support.ts'

let root: string | undefined
let context: Context | undefined
let server: LoopbackServer | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await server?.close()
  server = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

interface Composition {
  readonly ctx: Context
  readonly duties: RecordingDuties
  readonly transports: FakeTransports
  readonly signer: Signer
  readonly base: string
}

/** Boot a test-only cordis.yml through the real Loader; `accounts` is the YAML of the connector entries. */
async function compose(accounts: (base: string) => string[]): Promise<Composition> {
  root = await mkdtemp(join(tmpdir(), 'dsh-connectors-loader-'))
  const signer = new Signer()
  server = await LoopbackServer.start(async (request) => {
    const graph = (name: string): JsonValue => JSON.parse(JSON.stringify(fixture(name)).replaceAll('GRAPH', `${server?.url ?? ''}/v1.0`)) as JsonValue
    switch (`${request.method} ${request.path}`) {
      case 'GET /certs': return { body: { keys: [signer.jwk as JsonValue] } }
      case 'POST /gmail/v1/users/me/watch': return { body: fixture('google/watch.json') }
      case 'GET /gmail/v1/users/me/history': return { body: fixture('google/history-page-1.json') }
      case 'GET /gmail/v1/users/me/messages/m-1': return { body: fixture('google/message-m-1.json') }
      case 'GET /gmail/v1/users/me/messages/m-2': return { body: fixture('google/message-m-2.json') }
      case 'GET /gmail/v1/users/me/messages/m-3': return { body: fixture('google/message-m-3.json') }
      case 'POST /v1.0/subscriptions': return { status: 201, body: graph('microsoft/subscription-mail.json') }
      case 'GET /v1.0/me/mailFolders/inbox/messages/delta': return { body: graph('microsoft/delta-baseline.json') }
      default: return { status: 404, body: {} }
    }
  })
  const base = server.url
  const duties = new RecordingDuties()
  const transports = new FakeTransports()
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@moonweaveai/cantilune-experimental-connectors'",
    '  config:',
    '    listener: true',
    '    listenPort: 0',
    ...accounts(base),
    '',
  ].join('\n'))

  const modules = new Map<string, object>([
    ['@moonweaveai/cantilune-experimental-connectors', Connectors],
    ['@moonweaveai/cantilune-experimental-connectors/google', GoogleModule],
    ['@moonweaveai/cantilune-experimental-connectors/microsoft', MicrosoftModule],
    ['@moonweaveai/cantilune-experimental-connectors/imap-caldav', ImapCaldavModule],
  ])
  context = new Context()
  context.baseUrl = `${pathToFileURL(root).href}/`
  await mountMemoryStorageDomain(context, { media: new MemoryStorageMedia() })
  await mountAgentLoopTestDependencies(context)
  await context.plugin(AgentLoop, { agents: [] })
  await context.plugin(MemoryCredentials, { GOOGLE_TOKEN: 'google-token', MS_TOKEN: 'ms-token', MS_STATE: 'state-secret', APP_PASSWORD: 'app-secret' })
  context.provide('duties', duties as Pick<DutyService, 'deliver'> as DutyService)
  context.provide('approval', { request: async () => 'allowed-once' } as Pick<ApprovalService, 'request'> as ApprovalService)
  context.provide('imapCaldavTransports', transports)
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const unsupported = (): never => { throw new Error('the test loader resolves only the fixed module map') }
  context.loader.internal = {
    version: 'v2',
    loadCache: new Map(),
    async import(specifier: string) {
      const found = modules.get(specifier)
      if (found === undefined) throw new Error(`unexpected Loader import: ${specifier}`)
      return found
    },
    register: unsupported,
    getOrCreateModuleJob: () => Promise.reject(new Error('the test loader resolves only the fixed module map')),
    resolveSync: unsupported,
    load: () => Promise.reject(new Error('the test loader resolves only the fixed module map')),
  }
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  await vi.waitFor(() => { expect(context?.connectors).toBeDefined() })
  return { ctx: context, duties, transports, signer, base }
}

const google = (base: string): string[] => [
  "- name: '@moonweaveai/cantilune-experimental-connectors/google'",
  '  config:',
  '    enabled: true',
  '    instance: g1',
  '    accessTokenCredential: GOOGLE_TOKEN',
  '    emailAddress: owner@example.com',
  '    pubsubTopic: projects/demo/topics/gmail',
  `    pubsubAudience: '${AUDIENCE}'`,
  '    pubsubServiceAccount: push@demo.iam.gserviceaccount.com',
  `    pubsubKeysUrl: '${base}/certs'`,
  `    gmailBaseUrl: '${base}/gmail/v1'`,
  '    calendar: false',
]

const microsoft = (base: string): string[] => [
  "- name: '@moonweaveai/cantilune-experimental-connectors/microsoft'",
  '  config:',
  '    enabled: true',
  '    instance: m1',
  '    accessTokenCredential: MS_TOKEN',
  '    clientStateCredential: MS_STATE',
  "    notificationUrl: 'https://push.example.com/connectors/m1'",
  `    graphBaseUrl: '${base}/v1.0'`,
  '    calendar: false',
]

const imap = [
  "- name: '@moonweaveai/cantilune-experimental-connectors/imap-caldav'",
  '  config:',
  '    enabled: true',
  '    instance: i1',
  '    username: owner@example.com',
  '    passwordCredential: APP_PASSWORD',
  '    imapHost: imap.example.com',
  '    smtpHost: smtp.example.com',
  "    caldavUrl: 'https://cal.example.com/dav/'",
]

describe('real Loader composition', () => {
  it('boots all three providers from cordis.yml, authenticates a push, and releases everything on dispose', { timeout: 60_000 }, async () => {
    const { ctx, duties, transports, signer } = await compose(base => [...google(base), ...microsoft(base), ...imap])
    expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
    await ctx.connectors.settled()
    expect(ctx.connectors.list().map(account => account.instance).sort()).toEqual(['g1', 'i1', 'm1'])
    expect(transports.endpoints.map(endpoint => endpoint.password)).toContain('app-secret')

    const address = ctx.connectors.listenAddress
    if (address === undefined) throw new Error('listener did not bind')
    const target = `http://${address.host}:${address.port}`
    const forged = await fetch(`${target}/connectors/g1`, { method: 'POST', headers: { authorization: 'Bearer forged' }, body: JSON.stringify(fixture('google/pubsub-push.json')) })
    expect(forged.status).toBe(401)
    const token = signer.token({ exp: Math.floor(Date.now() / 1000) + 3600 })
    const accepted = await fetch(`${target}/connectors/g1`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(fixture('google/pubsub-push.json')) })
    expect(accepted.status).toBe(204)
    await vi.waitFor(() => { expect(duties.types()).toContain('ai.moonweave.cantilune.connector.mail.received') })
    const handshake = await fetch(`${target}/connectors/m1?validationToken=hello`, { method: 'POST' })
    expect(await handshake.text()).toBe('hello')
    const wrongState = await fetch(`${target}/connectors/m1`, { method: 'POST', body: JSON.stringify({ value: [{ subscriptionId: 'sub-mail', clientState: 'forged', resource: 'me/messages/m' }] }) })
    expect(wrongState.status).toBe(401)

    await ctx.fiber.dispose()
    context = undefined
    await expect(fetch(`${target}/connectors/g1`, { method: 'POST', body: '{}' })).rejects.toThrow()
  })

  it('leaves a connector disabled unless it is enabled, registering nothing', { timeout: 60_000 }, async () => {
    const { ctx } = await compose(() => ['google', 'microsoft', 'imap-caldav'].flatMap(module => [`- name: '@moonweaveai/cantilune-experimental-connectors/${module}'`, '  config:', `    instance: unused-${module}`]))
    expect(ctx.connectors.list()).toEqual([])
  })

  it('fails loud at load for an enabled connector without its required settings', { timeout: 60_000 }, async () => {
    const { ctx } = await compose(() => ["- name: '@moonweaveai/cantilune-experimental-connectors/google'", '  config:', '    enabled: true', '    instance: g1'])
    expect(ctx.connectors.list()).toEqual([])
    const failed = [...ctx.loader.entries()].filter(entry => entry.fiber?.state === FiberState.FAILED).map(entry => entry.options.name)
    expect(failed).toEqual(['@moonweaveai/cantilune-experimental-connectors/google'])
  })
})
