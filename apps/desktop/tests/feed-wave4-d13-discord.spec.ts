import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

function vmModule(source: string): unknown {
  return runInNewContext(source)
}

const origin = 'https://discord.com'
const app = `${origin}/channels/@me`
const guild = '110000000000000001'
const secondGuild = '110000000000000002'
const channel = '120000000000000001'
const secondChannel = '120000000000000002'
const author = '130000000000000001'
const other = '130000000000000002'
const selection = `web/${guild}/${channel}`
const source = openCliFeedDescriptors.find(row => row.sourceName === 'Discord公开公告频道')
const following = source?.commands.F2
const messages = source?.commands.F3
const announcements = source?.commands.F5
if (!source || !following?.authPage || !messages?.authPage || !announcements?.authPage) throw new Error('Missing Discord Web descriptors')
const probe = messages.authPage

function pageModel(options: {
  changeActor?: boolean
  lostPermission?: boolean
  type?: number
  noHistory?: boolean
  follows?: boolean
  noManageWebhooks?: boolean
  multiDestination?: boolean
  multiGuild?: boolean
  wrongGuildFollow?: boolean
  missingFollowSource?: boolean
  changedFollow?: boolean
} = {}) {
  let location = new URL(app)
  let actor = author
  let history = !options.noHistory
  const goto = vi.fn((url: string) => { location = new URL(url) })
  const row = (id: string, writer: string, body: string) => ({ id, channel_id: channel, author: { id: writer },
    timestamp: '2026-06-18T22:06:07.000Z', type: 0, content: body })
  const first = Array.from({ length: 25 }, (_, index) => row(String(1_400_000_000_000_000_100n - BigInt(index)), other, 'Other author'))
  const match = row('1400000000000000075', author, 'Release notes\nFirst-party body')
  const hook = '1500000000000000001'
  const upstreamGuild = '1500000000000000002'
  const upstreamChannel = '1500000000000000003'
  const upstreamMessage = '1500000000000000004'
  const forwarded = { ...match, webhook_id: hook, flags: 2,
    message_reference: { guild_id: upstreamGuild, channel_id: upstreamChannel, message_id: upstreamMessage } }
  const nativeFollow = { type: 2, id: hook, guild_id: guild, channel_id: channel, source_guild: { id: upstreamGuild, name: 'Publisher' },
    source_channel: { id: upstreamChannel, name: 'release-announcements' } }
  const secondFollow = { ...nativeFollow, id: '1500000000000000005', channel_id: secondChannel,
    guild_id: options.multiGuild && !options.wrongGuildFollow ? secondGuild : guild }
  let guildReads = 0
  const get = vi.fn((request: { url: string; query?: { before?: string }; retries: number }) => {
    expect(location.href).toBe(app)
    if (request.url === `/guilds/${secondGuild}/webhooks`) return { ok: true, status: 200, body: [secondFollow] }
    if (request.url === `/guilds/${guild}/webhooks`) {
      guildReads++
      if (options.missingFollowSource) return { ok: true, status: 200, body: [
        { type: 2, id: hook, guild_id: guild, channel_id: channel },
      ] }
      if (options.changedFollow && guildReads > 1) return { ok: true, status: 200, body: [] }
      if (options.multiGuild) return { ok: true, status: 200, body: [nativeFollow] }
      return { ok: true, status: 200, body: [nativeFollow, secondFollow, { type: 1, token: 'fixture-only-token' }] }
    }
    if (request.url === `/channels/${secondChannel}/webhooks`) return { ok: true, status: 200, body: [secondFollow] }
    if (request.url === `/channels/${secondChannel}/messages`) return { ok: true, status: 200, body: [
      { ...forwarded, id: '1400000000000000077', channel_id: secondChannel, webhook_id: secondFollow.id, timestamp: '2026-06-19T22:06:07.000Z' },
    ] }
    if (request.url === `/channels/${channel}/webhooks`) {
      expect(options.follows).toBe(true)
      expect(request).toMatchObject({ retries: 0 })
      expect(request.query).toBeUndefined()
      return { ok: true, status: 200, body: [
        { type: 1, id: other, token: 'synthetic-incoming-secret', url: 'https://example.com/secret' },
        nativeFollow,
      ] }
    }
    expect(request).toMatchObject({ url: `/channels/${channel}/messages`, query: { limit: 25 }, retries: 0 })
    if (options.changeActor) actor = other
    if (options.lostPermission) history = false
    if (options.follows) return { ok: true, status: 200, body: [first[0], forwarded,
      { ...forwarded, id: upstreamMessage, flags: 10 }, { ...forwarded, id: upstreamChannel, webhook_id: other }] }
    return { ok: true, status: 200, body: request.query?.before ? [match] : first }
  })
  class UserStore {
    static readonly displayName = 'UserStore'
    getCurrentUser() { return { id: actor } }
  }
  class GatewayConnectionStore {
    static readonly displayName = 'GatewayConnectionStore'
    isConnected() { return true }
  }
  class ChannelStore {
    static readonly displayName = 'ChannelStore'
    getChannel(id: string) {
      return id === channel || (options.multiDestination && id === secondChannel) ? { id, guild_id: id === secondChannel
        && options.multiGuild ? secondGuild : guild, type: options.type ?? 5, nsfw: false } : undefined
    }
  }
  class PermissionStore {
    static readonly displayName = 'PermissionStore'
    can(flag: number) { return flag === 1024 || flag === 65536 && history || flag === 536870912 && !options.noManageWebhooks }
  }
  const webpack = {
    m: {
      287809: vmModule('() => { class Store { static displayName="UserStore" } }'),
      403010: vmModule('() => { class Store { static displayName="GatewayConnectionStore" } }'),
      734057: vmModule('() => { class Store { static displayName="ChannelStore" } }'),
      576705: vmModule('() => { class Store { static displayName="PermissionStore" } }'),
      636537: vmModule('() => "rateLimitExpirationHandler:"'),
    },
    c: {
      287809: { exports: { default: new UserStore() } }, 403010: { exports: { A: new GatewayConnectionStore() } },
      734057: { exports: { A: new ChannelStore() } }, 576705: { exports: { A: new PermissionStore() } },
      652215: { exports: { xBc: { VIEW_CHANNEL: 1024, READ_MESSAGE_HISTORY: 65536, MANAGE_WEBHOOKS: 536870912 } } },
      636537: { exports: { Bo: { get, del: () => { throw new Error('Unexpected delete') }, patch: () => { throw new Error('Unexpected write') } } } },
    },
  }
  const chunks: unknown[] = []
  chunks.push = (probe: unknown) => {
    if (!Array.isArray(probe) || typeof probe[2] !== 'function') throw new Error('Invalid webpack lookup')
    const callback: unknown = probe[2]
    if (typeof callback !== 'function') throw new Error('Invalid webpack callback')
    Reflect.apply(callback, probe, [webpack])
    return Array.prototype.push.call(chunks, probe)
  }
  const evaluate = (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
    args, location, window: { webpackChunkdiscord_app: chunks }, URL, TextEncoder, AbortController, AbortSignal,
    crypto: webcrypto, setTimeout,
    __name: (value: unknown) => value,
  })
  return { page: feedPageFixture({ goto, evaluate }), goto, get, match }
}

it('reads only the selected channel without navigating into it', async () => {
  const { page, goto, get } = pageModel({ type: 0 })
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const rows = await runFeedCommand(source, messages, page, 2, 10_000, selection,
    { accountKey, signal: new AbortController().signal, timeoutMs: 9000 })
  expect(rows).toHaveLength(2)
  expect(rows[0]?.url).toBe(`${origin}/channels/${guild}/${channel}/1400000000000000100`)
  expect(goto.mock.calls).toEqual([[app]])
  expect(get).toHaveBeenCalledTimes(1)
})

it('checks announcement type, finds only the selected author and reads one older page', async () => {
  const { page, match, get } = pageModel()
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const rows = await runFeedCommand(source, announcements, page, 5, 10_000, `${selection}/author/${author}`,
    { accountKey, signal: new AbortController().signal, timeoutMs: 9000 })
  expect(rows).toMatchObject([{ id: match.id, title: 'Release notes', content: { text: match.content } }])
  expect(get.mock.calls[1]?.[0].query?.before).toBe('1400000000000000076')
})

it('collects only actual followed crossposts in the selected destination and never returns webhook credentials', async () => {
  const model = pageModel({ follows: true, type: 0 })
  const accountKey = await feedPageActorKey(source.id, probe, model.page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 9000 }
  const rows = await runFeedCommand(source, following, model.page, 5, 10_000, selection, timing)
  expect(rows).toMatchObject([{ id: model.match.id, content: { text: model.match.content } }])
  expect(JSON.stringify(rows)).not.toContain('synthetic-incoming-secret')
  expect(model.get.mock.calls.map(([call]) => call.url)).toEqual([`/channels/${channel}/webhooks`, `/channels/${channel}/messages`])
  const denied = pageModel({ follows: true, type: 0, noManageWebhooks: true })
  await expect(runFeedCommand(source, following, denied.page, 5, 10_000, selection, timing))
    .rejects.toThrow('Discord Web channel access was denied')
  expect(denied.get).not.toHaveBeenCalled()
})

it('lists the selected guild follow roster and merges authorized destinations without opening either channel', async () => {
  const model = pageModel({ follows: true, type: 0, multiDestination: true })
  const accountKey = await feedPageActorKey(source.id, probe, model.page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 9000 }
  const roster = await runFeedCommand(source, following, model.page, 5, 10_000, `web/${guild}/following`, timing)
  expect(roster).toMatchObject([
    { id: '1500000000000000001', title: 'release-announcements', summary: 'Publisher' },
    { id: '1500000000000000005', title: 'release-announcements', summary: 'Publisher' },
  ])
  expect(JSON.stringify(roster)).not.toContain('fixture-only-token')
  expect(model.get.mock.calls.map(([call]) => call.url)).toEqual([`/guilds/${guild}/webhooks`])
  const rows = await runFeedCommand(source, following, model.page, 5, 10_000, `${selection}+${secondChannel}`, timing)
  expect(rows.map(row => row.id)).toEqual(['1400000000000000077', model.match.id])
  expect(model.goto.mock.calls).toEqual([[app], [app]])
  const denied = pageModel({ follows: true, type: 0 })
  await expect(runFeedCommand(source, following, denied.page, 5, 10_000, `${selection}+${secondChannel}`, timing))
    .rejects.toThrow('Discord Web channel access was denied')
  expect(denied.get).not.toHaveBeenCalled()
})

it('merges follow deliveries discovered in each selected guild and rejects a cross-guild webhook', async () => {
  const model = pageModel({ follows: true, type: 0, multiDestination: true, multiGuild: true })
  const accountKey = await feedPageActorKey(source.id, probe, model.page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 9000 }
  const target = `web/${guild}+${secondGuild}/updates`
  const read = (page: typeof model.page) => runFeedCommand(source, following, page, 5, 10_000, target, timing)
  await expect(read(model.page)).resolves.toMatchObject([
    { id: '1400000000000000077', url: `${origin}/channels/${secondGuild}/${secondChannel}/1400000000000000077` },
    { id: model.match.id },
  ])
  expect(model.get.mock.calls.map(([call]) => call.url)).toEqual([
    `/guilds/${guild}/webhooks`, `/channels/${channel}/messages`, `/guilds/${secondGuild}/webhooks`, `/channels/${secondChannel}/messages`,
    `/guilds/${guild}/webhooks`, `/guilds/${secondGuild}/webhooks`,
  ])
  const wrong = pageModel({ follows: true, type: 0, multiDestination: true, multiGuild: true, wrongGuildFollow: true })
  await expect(read(wrong.page)).rejects.toThrow('mismatched channel follow')
  expect(wrong.get.mock.calls.some(([call]) => call.url === `/channels/${secondChannel}/messages`)).toBe(false)
})

it('rejects whole-server collection when the native follow source is hidden or the roster changes', async () => {
  const hidden = pageModel({ follows: true, type: 0, missingFollowSource: true })
  const changed = pageModel({ follows: true, type: 0, changedFollow: true })
  const accountKey = await feedPageActorKey(source.id, probe, hidden.page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 9000 }
  const read = (page: typeof hidden.page) => runFeedCommand(source, following, page, 5, 10_000, `web/${guild}/updates`, timing)
  await expect(read(hidden.page)).rejects.toThrow('channel follow source is unavailable')
  expect(hidden.get.mock.calls.map(([call]) => call.url)).toEqual([`/guilds/${guild}/webhooks`])
  await expect(read(changed.page)).rejects.toThrow('channel follows changed during collection')
  expect(changed.get.mock.calls.map(([call]) => call.url)).toEqual([
    `/guilds/${guild}/webhooks`, `/channels/${channel}/messages`, `/guilds/${guild}/webhooks`,
  ])
})

it('fails closed before reading mismatched types and permissions or retaining another actor', async () => {
  const changing = pageModel({ changeActor: true })
  const accountKey = await feedPageActorKey(source.id, probe, changing.page)
  if (!accountKey) throw new Error('Missing Discord actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 9000 }
  for (const model of [pageModel({ type: 0 }), pageModel({ noHistory: true })]) {
    await expect(runFeedCommand(source, announcements, model.page, 5, 10_000, `${selection}/author/${author}`, timing))
      .rejects.toThrow('Discord Web channel access was denied')
    expect(model.get).not.toHaveBeenCalled()
  }
  const lost = pageModel({ lostPermission: true })
  await expect(runFeedCommand(source, messages, lost.page, 5, 10_000, selection, timing)).rejects.toThrow('Discord Web channel access was denied')
  await expect(runFeedCommand(source, messages, changing.page, 5, 10_000, selection, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
