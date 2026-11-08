import assert from 'node:assert/strict'
import test from 'node:test'
import { discordSelector, readDiscordFeed } from '../src/discord-announcements.mjs'

const guild = '100000000000000001'
const channel = '100000000000000002'
const actor = '100000000000000003'
const author = '100000000000000004'
const role = '100000000000000005'
const hook = '100000000000000006'
const upstreamGuild = '100000000000000007'
const upstreamChannel = '100000000000000008'
const upstreamMessage = '100000000000000009'
const guildHistory = (1n << 10n) | (1n << 16n)
const webhookManagement = 1n << 29n
function readDiscordAnnouncements(flow, actorToken, resource, botToken, contentEnabled, fetcher) {
  const selection = discordSelector(flow, resource)
  if (!selection) return Promise.reject(new Response(null, { status: 400 }))
  return readDiscordFeed(flow, selection, actorToken, {
    DISCORD_BOT_TOKEN: botToken, DISCORD_MESSAGE_CONTENT_ENABLED: String(contentEnabled),
  }, fetcher)
}

const timestamp = '2026-11-05T19:00:00.000Z'
const message = (id, extra = {}) => ({ id: String(id), channel_id: channel, type: 0, timestamp, author: { id: author }, content: 'Release update', ...extra })

function endpoint(overrides = {}) {
  const calls = []
  const fetcher = async (url, options) => {
    assert.equal(url.origin, 'https://discord.com')
    assert.equal(options.redirect, 'error')
    assert.equal(options.method, undefined)
    const path = url.pathname.slice('/api/v10'.length)
    const userRequest = path.startsWith('/users/@me')
    assert.equal(options.headers.authorization, userRequest ? 'Bearer actor-oauth' : 'Bot publisher-bot')
    calls.push(`${path}${url.search}`)
    const responses = {
      '/users/@me': { id: actor },
      [`/users/@me/guilds/${guild}/member`]: { user: { id: actor }, roles: [role], pending: false },
      [`/guilds/${guild}`]: { id: guild, owner_id: author, roles: [{ id: guild, permissions: '0' }, { id: role, permissions: String(guildHistory | webhookManagement) }] },
      [`/channels/${channel}`]: { id: channel, guild_id: guild, name: 'announcements', type: 5, permission_overwrites: [] },
      [`/channels/${channel}/messages`]: [],
      ...overrides,
    }
    const data = responses[path]
    assert.ok(data, `unexpected read ${path}`)
    return Response.json(typeof data === 'function' ? data(url) : data)
  }
  return { calls, fetcher }
}

test('F5 bounds pages and retains only the chosen announcement author', async () => {
  const newest = Array.from({ length: 25 }, (_, i) => message(100000000000000100n - BigInt(i), { author: { id: actor } }))
  const expected = message('100000000000000075')
  const spoof = message('100000000000000074', { webhook_id: hook })
  const { calls, fetcher } = endpoint({
    [`/channels/${channel}/messages`]: url => url.searchParams.has('before') ? [expected, spoof] : newest,
  })
  const rows = await readDiscordAnnouncements('F5', 'actor-oauth', `${guild}/${channel}/author/${author}`, 'publisher-bot', true, fetcher)
  assert.deepEqual(rows, [{ id: expected.id, title: expected.content, url: `https://discord.com/channels/${guild}/${channel}/${expected.id}`, publishedAt: timestamp, content: { text: expected.content, format: 'text' } }])
  assert.deepEqual(calls.filter(path => path.includes('/messages')), [
    `/channels/${channel}/messages?limit=25`, `/channels/${channel}/messages?limit=25&before=${newest.at(-1).id}`,
  ])
})

test('a member overwrite denying visibility prevents reads despite bot access', async () => {
  const { calls, fetcher } = endpoint({
    [`/channels/${channel}`]: { id: channel, guild_id: guild, name: 'announcements', type: 5,
      permission_overwrites: [{ id: actor, type: 1, allow: '0', deny: String(1n << 10n) }] },
  })
  await assert.rejects(readDiscordAnnouncements('F3', 'actor-oauth', `${guild}/${channel}`, 'publisher-bot', true, fetcher), error => error.status === 403)
  assert.ok(calls.every(path => !path.includes('/messages')))
})

test('F2 publishes only attributed followed crossposts from the selected destination', async () => {
  const valid = { webhook_id: hook, flags: 2, message_reference: { guild_id: upstreamGuild, channel_id: upstreamChannel, message_id: upstreamMessage } }
  const { calls, fetcher } = endpoint({
    [`/channels/${channel}`]: { id: channel, guild_id: guild, name: 'destination', type: 0, permission_overwrites: [] },
    [`/channels/${channel}/webhooks`]: [
      { id: hook, type: 2, guild_id: guild, channel_id: channel, source_guild: { id: upstreamGuild }, source_channel: { id: upstreamChannel } },
      { id: role, type: 1, token: 'webhook-credential', url: 'https://discord.com/api/webhooks/secret' },
    ],
    [`/channels/${channel}/messages`]: [message('100000000000000110', valid),
      message('100000000000000109', { ...valid, flags: 10 }), message('100000000000000108', { ...valid, webhook_id: role }),
      message('100000000000000107', { ...valid, message_reference: { ...valid.message_reference, channel_id: actor } })],
  })
  const rows = await readDiscordAnnouncements('F2', 'actor-oauth', `${guild}/${channel}`, 'publisher-bot', true, fetcher)
  assert.deepEqual(rows.map(row => row.id), ['100000000000000110'])
  assert.match(rows[0].url, new RegExp(`/channels/${guild}/${channel}/`))
  assert.ok(calls.every(path => !path.includes(upstreamGuild) && !path.includes(upstreamChannel)))
  assert.doesNotMatch(JSON.stringify(rows), /webhook-credential|api\/webhooks/)
})

test('provider credentials and content entitlement gate every read', async () => {
  const { calls, fetcher } = endpoint()
  await assert.rejects(readDiscordAnnouncements('F3', 'actor-oauth', `${guild}/${channel}`, undefined, false, fetcher), error => error.status === 503)
  await assert.rejects(readDiscordAnnouncements('F5', 'actor-oauth', `${guild}/${channel}`, 'publisher-bot', true, fetcher), error => error.status === 400)
  assert.deepEqual(calls, [])
})

test('a rejected publisher bot credential reports provider unavailability instead of expiring user OAuth', async () => {
  const { fetcher } = endpoint()
  await assert.rejects(readDiscordAnnouncements('F3', 'actor-oauth', `${guild}/${channel}`, 'publisher-bot', true, (url, init) => {
    if (init.headers.authorization.startsWith('Bot ')) return Promise.resolve(new Response(null, { status: 401 }))
    return fetcher(url, init)
  }), error => error.status === 503)
})
