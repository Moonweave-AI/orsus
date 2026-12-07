import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import Include from '@moonweaveai/cordis-plugin-include'
import Loader, { type ModuleLoaderV2 } from '@moonweaveai/cordis-plugin-loader'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import type CredentialProvider from '@moonweaveai/cantilune-credentials'
import { TriggerEventId, type AdmissionDecision, type DutyService, type TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import WebServer from '@moonweaveai/cantilune-host-webserver'
import ApprovalService, { type ApprovalOutcome } from '@moonweaveai/cantilune-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ChannelsModule from '../src/index.ts'
import {
  channelThreadIdOf,
  channelIdentityDomainSpec,
  channelThreadDomainSpec,
  createChannelsPlugin,
  fetchHttpClient,
  type InboundMail,
  type MailTransport,
} from '../src/index.ts'
import { fakeAgent, fakeCredentials, fakeTelegramApi, type FakeTelegramApi } from './support.ts'

const SECRET = 'loader-secret'
const BOT_TOKEN = '777:loader-bot-token'

let root: string | undefined
let context: Context | undefined
let api: FakeTelegramApi | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  await api?.close()
  api = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

interface Scenario {
  delivered: TriggerEvent[]
  asked: Array<{ reason: string | undefined; toolName: string; capability: string | undefined }>
  answer: { outcome: ApprovalOutcome }
  credentials: ReturnType<typeof fakeCredentials>
  fetches: number
}

/** The services a Host provides before channels loads; only the storage, duty sink, and credential values are fakes. */
async function provideDependencies(ctx: Context, scenario: Scenario, media: MemoryStorageMedia): Promise<void> {
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(ApprovalService)
  const credentials: Partial<CredentialProvider> = { resolve: scenario.credentials.resolve }
  ctx.provide('credentials', credentials as CredentialProvider)
  const duties: Partial<DutyService> = {
    deliver: async (event): Promise<AdmissionDecision> => {
      scenario.delivered.push(event)
      return { decision: 'dropped', eventId: TriggerEventId(event.id), reason: 'no-route' }
    },
  }
  ctx.provide('duties', duties as DutyService)
  ctx.on('approval/request', async (request) => {
    scenario.asked.push({ reason: request.reason, toolName: request.toolName, capability: request.capability })
    return scenario.answer.outcome
  })
}

function mail(overrides: Partial<InboundMail> = {}): InboundMail {
  return {
    messageId: '<loader-1@example.test>',
    from: 'boss@example.test',
    threadKey: 'loader-thread',
    subject: 'Status',
    text: 'status please',
    sentAt: Date.parse('2026-12-03T09:00:00Z'),
    dkim: 'pass',
    cursor: 'uid-1',
    ...overrides,
  }
}

interface Booted {
  context: Context
  scenario: Scenario
  media: MemoryStorageMedia
  transport: { fetches: number; sends: number; batch: InboundMail[] }
  port: number
}

async function boot(options: { email: boolean; telegram: boolean; defaultModule?: boolean }): Promise<Booted> {
  root = await mkdtemp(join(tmpdir(), 'dsh-channels-loader-'))
  const configPath = join(root, 'cordis.yml')
  api = await fakeTelegramApi()
  const lines = [
    "- name: '@moonweaveai/cantilune-host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: '@moonweaveai/cantilune-experimental-channels'",
    '  config:',
    '    adapters:',
  ]
  if (options.telegram) {
    lines.push(
      '      telegram:',
      '        enabled: true',
      '        path: /channels/telegram',
      '        botTokenCredential: TG_BOT_TOKEN',
      '        secretTokenCredential: TG_SECRET',
      `        apiBaseUrl: '${api.baseUrl}'`,
      '        principals:',
      "          - { externalId: '1001', role: owner }",
      "          - { externalId: '1002', role: member }",
    )
  }
  if (options.email) {
    lines.push(
      '      email:',
      '        enabled: true',
      '        address: bot@example.test',
      '        imap: { host: mail.example.test, port: 993, user: bot, passwordCredential: IMAP_PASSWORD }',
      '        smtp: { host: mail.example.test, port: 465, user: bot, passwordCredential: SMTP_PASSWORD }',
      '        pollSeconds: 3600',
      '        principals:',
      '          - { externalId: boss@example.test, role: owner }',
    )
  }
  if (!options.email && !options.telegram) lines.push('      {}')
  await writeFile(configPath, `${lines.join('\n')}\n`)

  const scenario: Scenario = {
    delivered: [],
    asked: [],
    answer: { outcome: 'rejected' },
    credentials: fakeCredentials({ TG_BOT_TOKEN: BOT_TOKEN, TG_SECRET: SECRET, IMAP_PASSWORD: 'i', SMTP_PASSWORD: 's' }),
    fetches: 0,
  }
  const transport = { fetches: 0, sends: 0, batch: [mail()] }
  const mailTransport: MailTransport = {
    fetchNew: async () => { transport.fetches++; return transport.batch.splice(0) },
    send: async () => { transport.sends++; return { messageId: '<out@example.test>' } },
  }
  const media = new MemoryStorageMedia()
  context = new Context()
  await provideDependencies(context, scenario, media)
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@moonweaveai/cantilune-host-webserver', WebServer],
    ['@moonweaveai/cantilune-experimental-channels', options.defaultModule === true
      ? ChannelsModule
      : createChannelsPlugin({ clock: (await import('@moonweaveai/cantilune-util-time')).systemClock, httpClient: fetchHttpClient, mailTransport })],
  ])
  const internal: Partial<ModuleLoaderV2> = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  }
  context.loader.internal = internal as ModuleLoaderV2
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  return { context, scenario, media, transport, port: portOf(context.webServer) }
}

/** Bound port of a listening web server. */
function portOf(server: { readonly port: number | undefined }): number {
  if (server.port === undefined) throw new Error('the web server is not listening')
  return server.port
}

function update(from: number, text: string, messageId = 9): string {
  return JSON.stringify({
    update_id: 1,
    message: { message_id: messageId, date: 1_764_756_000, text, from: { id: from, is_bot: false, first_name: 'P' }, chat: { id: from, type: 'private' } },
  })
}

async function webhook(port: number, body: string, secret: string | null = SECRET): Promise<number> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/channels/telegram`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret } },
    body,
  })
  return response.status
}

describe('real Loader composition', () => {
  it('serves the Telegram webhook, gates outbound sends, and releases everything on disposal', { timeout: 60_000 }, async () => {
    const { context: ctx, scenario, port } = await boot({ email: false, telegram: true, defaultModule: true })
    expect(ctx.channels.listAdapters()).toEqual(['telegram'])

    expect(await webhook(port, update(1001, 'hello'), 'wrong')).toBe(401)
    expect(await webhook(port, update(1001, 'hello'), null)).toBe(401)
    expect(scenario.delivered).toEqual([])

    expect(await webhook(port, update(1001, 'hello from the owner'))).toBe(200)
    expect(await webhook(port, update(1002, 'hello from a member', 10))).toBe(200)
    expect(scenario.delivered.map(event => event.trust)).toEqual(['untrusted', 'untrusted'])
    const roles = scenario.delivered.map((event) => {
      const [block] = event.payload
      return (JSON.parse(block?.type === 'text' ? block.text : '{}') as { data: { principal: string } }).data.principal
    })
    expect(roles).toEqual(['owner', 'member'])

    const ownerThread = channelThreadIdOf('telegram', '1001')
    const memberThread = channelThreadIdOf('telegram', '1002')
    expect(await ctx.channels.send({ threadId: ownerThread, text: 'owner reply' })).toMatchObject({ status: 'sent', route: 'routine' })
    expect(scenario.asked).toEqual([])
    expect(api?.requests.map(request => JSON.parse(request.body) as Record<string, string>)).toEqual([{ chat_id: '1001', text: 'owner reply' }])

    scenario.answer.outcome = 'rejected'
    expect(await ctx.channels.send({ threadId: memberThread, text: 'member reply', agent: fakeAgent() })).toEqual({ status: 'denied', outcome: 'rejected' })
    expect(api?.requests).toHaveLength(1)
    scenario.answer.outcome = 'allowed-once'
    expect(await ctx.channels.send({ threadId: memberThread, text: 'member reply', agent: fakeAgent() })).toMatchObject({ status: 'sent', route: 'approved' })
    expect(api?.requests.map(request => JSON.parse(request.body) as Record<string, string>)).toEqual([{ chat_id: '1001', text: 'owner reply' }, { chat_id: '1002', text: 'member reply' }])
    expect(scenario.asked).toHaveLength(2)
    expect(scenario.asked[0]).toMatchObject({ toolName: 'channel_send', capability: 'external-send' })
    expect(scenario.asked[0]?.reason).toContain('Exact text:\nmember reply')

    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@moonweaveai/cantilune-experimental-channels')
    await entry?.fiber?.dispose()
    expect(ctx.get('channels')).toBeUndefined()
    expect(await webhook(port, update(1001, 'after disposal'))).toBe(404)
    expect(scenario.delivered).toHaveLength(2)
    const reopened = await ctx.storageDomain.open(channelIdentityDomainSpec)
    expect(reopened.table('identities').get(ChannelsModule.externalPrincipalIdOf('telegram', '1001'))?.role).toBe('owner')
    await reopened.close()
    const reopenedThreads = await ctx.storageDomain.open(channelThreadDomainSpec)
    await reopenedThreads.close()
  })

  it('polls the mailbox and answers the owner by mail, then stops polling on disposal', { timeout: 60_000 }, async () => {
    const { context: ctx, scenario, transport } = await boot({ email: true, telegram: false })
    await vi.waitFor(() => { expect(scenario.delivered).toHaveLength(1) })
    expect(scenario.delivered[0]?.kind).toBe('channel')
    expect(scenario.delivered[0]?.trust).toBe('untrusted')
    expect(await ctx.channels.send({ threadId: channelThreadIdOf('email', 'loader-thread'), text: 'All good.' })).toMatchObject({ status: 'sent', route: 'routine' })
    expect(transport.sends).toBe(1)
    expect(scenario.asked).toEqual([])

    const entry = [...ctx.loader.entries()].find(candidate => candidate.options.name === '@moonweaveai/cantilune-experimental-channels')
    await entry?.fiber?.dispose()
    expect(ctx.get('channels')).toBeUndefined()
    expect(transport.fetches).toBe(1)
  })

  it('starts no adapter unless the configuration enables one', { timeout: 60_000 }, async () => {
    const { context: ctx, port } = await boot({ email: false, telegram: false, defaultModule: true })
    expect(ctx.channels.listAdapters()).toEqual([])
    expect(await webhook(port, update(1001, 'hello'))).toBe(404)
  })
})

describe('plugin load', () => {
  async function bare(): Promise<Context> {
    const ctx = new Context()
    const scenario: Scenario = { delivered: [], asked: [], answer: { outcome: 'rejected' }, credentials: fakeCredentials({ TG_BOT_TOKEN: BOT_TOKEN, TG_SECRET: SECRET }), fetches: 0 }
    await provideDependencies(ctx, scenario, new MemoryStorageMedia())
    context = ctx
    return ctx
  }

  it('fails loud when email is enabled without a mail transport', async () => {
    const ctx = await bare()
    const config = { adapters: { email: { enabled: true, address: 'b@e.test', imap: { host: 'h', port: 1, user: 'u', passwordCredential: 'A' }, smtp: { host: 'h', port: 1, user: 'u', passwordCredential: 'B' } } } }
    await expect(ctx.plugin(ChannelsModule, config)).rejects.toThrow(/no mail transport is composed/)
    expect(ctx.get('channels')).toBeUndefined()
  })

  it('serves the Telegram route only while a web server is loaded', async () => {
    const ctx = await bare()
    const config = { adapters: { telegram: { enabled: true, path: '/channels/telegram', botTokenCredential: 'TG_BOT_TOKEN', secretTokenCredential: 'TG_SECRET' } } }
    await ctx.plugin(ChannelsModule, config)
    expect(ctx.channels.listAdapters()).toEqual(['telegram'])
    const server = await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    expect(await webhook(portOf(ctx.webServer), update(1001, 'hi'), 'wrong')).toBe(401)
    await server.dispose()
    expect(ctx.channels.listAdapters()).toEqual(['telegram'])
  })

  it('mounts one route and one adapter per enabled chat platform and removes them on disposal', async () => {
    const ctx = new Context()
    const scenario: Scenario = {
      delivered: [],
      asked: [],
      answer: { outcome: 'rejected' },
      credentials: fakeCredentials({ QQ_APP_SECRET: 'qq-secret' }),
      fetches: 0,
    }
    await provideDependencies(ctx, scenario, new MemoryStorageMedia())
    context = ctx
    const credential = (name: string): string => name
    const config = {
      adapters: {
        wecomWechat: {
          enabled: true,
          path: '/channels/wecom',
          corpIdCredential: credential('WECOM_CORP_ID'),
          agentIdCredential: credential('WECOM_AGENT_ID'),
          secretCredential: credential('WECOM_SECRET'),
          tokenCredential: credential('WECOM_TOKEN'),
          encodingAesKeyCredential: credential('WECOM_AES_KEY'),
          principals: [{ externalId: 'boss', role: 'owner' as const }],
        },
        qq: { enabled: true, path: '/channels/qq', appIdCredential: 'QQ_APP_ID', appSecretCredential: 'QQ_APP_SECRET' },
        slack: { enabled: true, path: '/channels/slack', botTokenCredential: 'SLACK_BOT_TOKEN', signingSecretCredential: 'SLACK_SIGNING_SECRET' },
        discord: { enabled: true, path: '/channels/discord', botTokenCredential: 'DISCORD_BOT_TOKEN', publicKeyCredential: 'DISCORD_PUBLIC_KEY' },
      },
    }
    const channels = await ctx.plugin(ChannelsModule, config)
    expect(ctx.channels.listAdapters()).toEqual(['wecom-wechat', 'qq', 'slack', 'discord'])
    expect(ctx.channels.identities('wecom-wechat').map(identity => identity.role)).toEqual(['owner'])
    const server = await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
    const port = portOf(ctx.webServer)
    const statuses = async (): Promise<number[]> => Promise.all(['wecom', 'qq', 'slack', 'discord'].map(async (platform) => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/channels/${platform}`, { method: 'POST', body: '{}' })
      return response.status
    }))
    // Each route refuses an unsigned request before it admits anything: 400 for the missing WeCom query, 401 for the rest.
    expect(await statuses()).toEqual([400, 401, 401, 401])
    expect(scenario.delivered).toEqual([])
    await channels.dispose()
    expect(await statuses()).toEqual([404, 404, 404, 404])
    await server.dispose()
  })

  it('fails loud on an invalid configuration before opening any storage', async () => {
    const ctx = await bare()
    await expect(ctx.plugin(ChannelsModule, { adapters: { telegram: { enabled: true } } })).rejects.toThrow(/needs `path`/)
  })

  it('releases its domains when startup fails after they open', async () => {
    const ctx = await bare()
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    const failure = new Error('thread domain unavailable')
    vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, ...rest) => {
      if (spec.name === 'channel_thread') throw failure
      return open(spec, ...rest)
    })
    await expect(ctx.plugin(ChannelsModule, {})).rejects.toThrow('thread domain unavailable')
    vi.restoreAllMocks()
    const reopened = await ctx.storageDomain.open(channelIdentityDomainSpec)
    await reopened.close()
  })

  it('releases both domains when seeding the configured senders fails', async () => {
    const ctx = await bare()
    const open = ctx.storageDomain.open.bind(ctx.storageDomain)
    vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec, ...rest) => {
      const domain = await open(spec, ...rest)
      if (spec.name === 'channel_identity') vi.spyOn(domain, 'transaction').mockRejectedValue(new Error('seed write failed'))
      return domain
    })
    const config = { adapters: { telegram: { enabled: true, path: '/t', botTokenCredential: 'A', secretTokenCredential: 'B' } } }
    await expect(ctx.plugin(ChannelsModule, config)).rejects.toThrow('seed write failed')
    vi.restoreAllMocks()
    for (const spec of [channelIdentityDomainSpec, channelThreadDomainSpec]) {
      const reopened = await ctx.storageDomain.open(spec)
      await reopened.close()
    }
  })
})
