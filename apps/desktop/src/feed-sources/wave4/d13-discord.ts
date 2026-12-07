/** Read selected Discord channels through the owner’s isolated Discord Web session. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://discord.com'
const APP = `${ORIGIN}/channels/@me`
const ID = '[1-9][0-9]{15,21}'
const CHANNEL = `web/(${ID})/(${ID})`
const FOLLOWING = `web/(${ID})/(following|${ID}(?:\\+${ID}){0,2})`
const GUILD_UPDATES = `web/(${ID}(?:\\+${ID})*)/updates`
const AUTHOR = `${CHANNEL}/author/(${ID})`
const LIMIT = 25

type GuildSelection = { guild: string; channelIds: string[]; author?: string; followed?: true; roster?: true }
type Selection = { guilds: GuildSelection[]; limit: number }
type MessageQuery = { limit: number; before?: string }
type DiscordRead = { status: 'actor'; id: string } | { status: 'ok'; items: ParsedFeedItem[] } | { status: 'signed-out' } | { status: 'denied' }

interface DiscordChannel {
  id: string
  guild_id: string
  type: number
  nsfw?: boolean
}

interface DiscordWebModules {
  m?: Record<string, unknown>
  c?: Record<string, { exports?: Record<string, unknown> }>
}

interface DiscordWebWindow extends Window {
  webpackChunkdiscord_app?: Array<[string[], Record<string, never>, (modules: DiscordWebModules) => void]>
}

interface DiscordWebTransport {
  get(options: {
    url: string
    query?: MessageQuery
    retries: number
    signal: AbortSignal
    rejectWithError: true
    onRequestProgress(event: unknown): void
  }): Promise<{ ok: boolean; status: number; body: unknown; text?: string } | null | undefined>
}

async function readDiscordPage(origin: string, selection?: Selection): Promise<DiscordRead> {
  const scope: DiscordWebWindow = window
  const signedOut = () => /^\/(?:login|register)(?:\/|$)/.test(location.pathname)
  if (location.origin !== origin || signedOut()) return { status: 'signed-out' }
  const idPattern = /^[1-9][0-9]{15,21}$/
  const abort = new AbortController()
  const signal = AbortSignal.any([AbortSignal.timeout(8_000), abort.signal])
  const maxBytes = 1024 * 1024
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const capture: { modules?: DiscordWebModules } = {}
  let user: { getCurrentUser(): { id?: string } | undefined } | undefined
  let gateway: { isConnected(): boolean } | undefined
  let channels: { getChannel(id: string): DiscordChannel | undefined } | undefined
  let permissions: { can(permission: unknown, channel: DiscordChannel): unknown } | undefined
  let channelFlags: { VIEW_CHANNEL: unknown; READ_MESSAGE_HISTORY: unknown; MANAGE_WEBHOOKS: unknown } | undefined
  let transport: DiscordWebTransport | undefined
  let actor: string | undefined
  while (!signal.aborted && location.origin === origin && !signedOut()) {
    const chunks = scope.webpackChunkdiscord_app
    if (!capture.modules && Array.isArray(chunks)) {
      const probe: NonNullable<DiscordWebWindow['webpackChunkdiscord_app']>[number] = [
        [`cantilune-feed-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`], {}, (value) => { capture.modules = value },
      ]
      chunks.push(probe)
      if (chunks.at(-1) === probe) chunks.pop()
    }
    const modules = capture.modules
    if (modules?.m && modules.c) {
      const factories = modules.m
      const cache = modules.c
      // Inspect initialized Discord modules and match named provider stores and HTTPUtils.
      // None of the authentication modules or token-bearing stores is opened.
      const fromModule = (current: string, marker: string, accepts: (value: unknown) => boolean): unknown => {
        const match = (id: string) => typeof factories[id] === 'function'
          && Function.prototype.toString.call(factories[id]).includes(marker)
        const id = cache[current] && match(current) ? current : Object.keys(cache).find(match)
        return id ? Object.values(cache[id]?.exports ?? {}).find(accepts) : undefined
      }
      const named = (name: string, method: string) => (value: unknown) => {
        const member = record(value)
        return typeof member?.[method] === 'function' && typeof member.constructor === 'function'
          && Object.getOwnPropertyDescriptor(member.constructor, 'displayName')?.value === name
      }
      user ??= fromModule('287809', 'displayName="UserStore"', named('UserStore', 'getCurrentUser')) as typeof user
      gateway ??= fromModule('403010', 'displayName="GatewayConnectionStore"', named('GatewayConnectionStore', 'isConnected')) as typeof gateway
      if (selection) {
        channels ??= fromModule('734057', 'displayName="ChannelStore"', named('ChannelStore', 'getChannel')) as typeof channels
        permissions ??= fromModule('576705', 'displayName="PermissionStore"', named('PermissionStore', 'can')) as typeof permissions
        const permissionFlags = record(cache['652215']?.exports?.xBc)
        if (permissionFlags?.VIEW_CHANNEL !== undefined && permissionFlags.READ_MESSAGE_HISTORY !== undefined) {
          channelFlags ??= { VIEW_CHANNEL: permissionFlags.VIEW_CHANNEL, READ_MESSAGE_HISTORY: permissionFlags.READ_MESSAGE_HISTORY,
            MANAGE_WEBHOOKS: permissionFlags.MANAGE_WEBHOOKS }
        }
        transport ??= fromModule('636537', '"rateLimitExpirationHandler:', (value) => {
          const member = record(value)
          return typeof member?.get === 'function' && typeof member.del === 'function' && typeof member.patch === 'function'
        }) as typeof transport
      }
      actor = gateway?.isConnected() ? user?.getCurrentUser()?.id : undefined
      if (actor && idPattern.test(actor) && (!selection || (channels && permissions && channelFlags && transport))) break
    }
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  if (location.origin !== origin || signedOut()) return { status: 'signed-out' }
  if (!actor || !idPattern.test(actor) || signal.aborted) throw new Error('Discord Web account is unavailable')
  const active = () => location.origin === origin && gateway?.isConnected() && user?.getCurrentUser()?.id === actor
  if (!selection) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(actor))
    return active() ? { status: 'actor', id: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') }
      : { status: 'signed-out' }
  }
  if (!transport || !channels || !permissions || !channelFlags) throw new Error('Discord Web channel reads are unavailable')
  if (location.pathname.replace(/\/$/, '') !== '/channels/@me') throw new Error('Discord Web opened an unexpected page')
  const actorGone = new Error('Discord Web account changed')
  const denied = new Error('Discord Web channel access denied')
  const newestFirst = (a: ParsedFeedItem, b: ParsedFeedItem) =>
    (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '') || b.id.localeCompare(a.id)
  const limit = selection.limit
  const recheckDestinations: (() => Promise<void>)[] = []
  const readGuild = async (selection: GuildSelection): Promise<ParsedFeedItem[]> => {
    const access = (channelId: string) => {
      const channel = channels.getChannel(channelId)
      return channel?.id === channelId && channel.guild_id === selection.guild && channel.nsfw !== true
        && (selection.followed ? channel.type === 0 : selection.author ? channel.type === 5 : channel.type === 0 || channel.type === 5)
        && permissions.can(channelFlags.VIEW_CHANNEL, channel) === true
        && permissions.can(channelFlags.READ_MESSAGE_HISTORY, channel) === true
        && (!selection.followed || (channelFlags.MANAGE_WEBHOOKS !== undefined
          && permissions.can(channelFlags.MANAGE_WEBHOOKS, channel) === true))
    }
    const verify = (channelId?: string) => {
      if (!active()) throw actorGone
      signal.throwIfAborted()
      if (channelId && !access(channelId)) throw denied
    }
    const read = async (kind: 'webhooks' | 'messages', channelId?: string, query?: MessageQuery): Promise<unknown[]> => {
      verify(channelId)
      let response: Awaited<ReturnType<DiscordWebTransport['get']>>
      try {
        // The Web client uses this transport for message history and channel integrations.
        // A direct GET does not invoke the Web app’s channel-selection acknowledgement.
        const url = channelId ? `/channels/${channelId}/${kind}` : `/guilds/${selection.guild}/webhooks`
        response = await transport.get({ url,
          ...(query && { query }), retries: 0, signal, rejectWithError: true,
          onRequestProgress(event) {
            const progress = record(event)
            if ([progress?.total, progress?.loaded].some(size => typeof size === 'number' && size > maxBytes)) abort.abort()
          } })
      } catch (error) {
        const status = record(error)?.status
        if (status === 401) throw actorGone
        if (status === 403 || status === 404) throw denied
        throw new Error('Discord Web channel read failed')
      }
      verify(channelId)
      if (!response?.ok || (response.text?.length ?? 0) > maxBytes || !Array.isArray(response.body) || (kind === 'messages' && response.body.length > 25)) {
        throw new Error('Discord Web channel response is invalid')
      }
      const rows: unknown[] = response.body
      return rows
    }
    const nativeFollow = (row: unknown, channelId?: string) => {
      const hook = record(row)
      if (hook?.type !== 2) return
      const { id, channel_id: destination } = hook
      if (hook.guild_id !== selection.guild || typeof id !== 'string' || !idPattern.test(id)
        || typeof destination !== 'string' || !idPattern.test(destination) || (channelId && destination !== channelId)) {
        throw new Error('Discord Web returned a mismatched channel follow')
      }
      if (!channelId && !access(destination)) return
      const guild = record(hook.source_guild)
      const channel = record(hook.source_channel)
      if (guild === undefined && channel === undefined) throw new Error('Discord Web channel follow source is unavailable')
      if (typeof guild?.id !== 'string' || !idPattern.test(guild.id) || typeof channel?.id !== 'string' || !idPattern.test(channel.id)) {
        throw new Error('Discord Web channel follow is invalid')
      }
      return { id, destination, guild: guild.id, channel: channel.id, name: channel.name, serverName: guild.name }
    }
    const readDestination = async (
      channelId: string, guildFollows?: Map<string, { guild: string; channel: string }>,
    ): Promise<ParsedFeedItem[]> => {
      const follows = guildFollows ?? new Map<string, { guild: string; channel: string }>()
      if (selection.followed && !guildFollows) {
        for (const row of await read('webhooks', channelId)) {
          const follow = nativeFollow(row, channelId)
          if (follow) follows.set(follow.id, follow)
        }
        if (!follows.size) return []
      }
      const items = new Map<string, ParsedFeedItem>()
      let before: string | undefined
      for (let page = 0; (selection.followed || page < 2) && items.size < limit; page++) {
        const rows = await read('messages', channelId, { limit: 25, ...(before && { before }) })
        let tail = before
        for (const value of rows) {
          const message = record(value)
          const id = message?.id
          if (typeof id !== 'string' || !idPattern.test(id) || message?.channel_id !== channelId
            || (before && BigInt(id) >= BigInt(before))) throw new Error('Discord Web returned a mismatched channel message')
          if (!tail || BigInt(id) < BigInt(tail)) tail = id
          const flags = typeof message.flags === 'number' ? message.flags : 0
          if (items.has(id) || (message.type !== 0 && message.type !== 19) || (flags & 64)
            || (selection.author && (record(message.author)?.id !== selection.author || message.webhook_id))) continue
          if (selection.followed) {
            const follow = typeof message.webhook_id === 'string' ? follows.get(message.webhook_id) : undefined
            const reference = record(message.message_reference)
            if (!follow || !(flags & 2) || (flags & 8) || reference?.guild_id !== follow.guild || reference.channel_id !== follow.channel
              || typeof reference.message_id !== 'string' || !idPattern.test(reference.message_id)) continue
          }
          const stamp = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : Number.NaN
          if (!Number.isFinite(stamp) || typeof message.content !== 'string') throw new Error('Discord Web message is invalid')
          const summary = Array.isArray(message.embeds) ? message.embeds.slice(0, 5).flatMap((value) => {
            const embed = record(value)
            return [embed?.title, embed?.description].flatMap(text => typeof text === 'string' ? [text.slice(0, 4_000)] : [])
          }).join('\n') : ''
          const body = [message.content.slice(0, 8_193), summary].filter(Boolean).join('\n').trim()
          if (!body) continue
          items.set(id, { id, title: body.replace(/\n[\s\S]*$/, '').slice(0, 512),
            url: `${origin}/channels/${selection.guild}/${channelId}/${id}`, publishedAt: new Date(stamp).toISOString(),
            content: { format: 'text', text: body.slice(0, 8_192), ...(body.length > 8_192 && { truncated: true }) } })
          if (items.size === limit) break
        }
        if (rows.length < 25 || !tail || tail === before) break
        before = tail
      }
      return [...items.values()]
    }
    if (selection.roster || !selection.channelIds.length) {
      const readFollows = async () => {
        const hooks = new Map<string, NonNullable<ReturnType<typeof nativeFollow>>>()
        for (const row of await read('webhooks')) {
          const follow = nativeFollow(row)
          if (!follow) continue
          if (hooks.has(follow.id)) throw new Error('Discord Web returned a duplicate channel follow')
          hooks.set(follow.id, follow)
        }
        return hooks
      }
      const initial = await readFollows()
      if (selection.roster) {
        return [...initial.values()].slice(0, limit).map((follow) => {
          const title = typeof follow.name === 'string' ? follow.name.trim().slice(0, 512) : ''
          const summary = typeof follow.serverName === 'string' ? follow.serverName.trim().slice(0, 512) : ''
          return { id: follow.id, title: title || `#${follow.channel}`, ...(summary && { summary }),
            url: `${origin}/channels/${follow.guild}/${follow.channel}` }
        })
      }
      const follows = new Map<string, Map<string, { guild: string; channel: string }>>()
      for (const follow of initial.values()) {
        const hooks = follows.get(follow.destination) ?? new Map<string, { guild: string; channel: string }>()
        hooks.set(follow.id, follow)
        follows.set(follow.destination, hooks)
      }
      let updates: ParsedFeedItem[] = []
      for (const [channelId, hooks] of follows) {
        updates.push(...await readDestination(channelId, hooks))
        updates.sort(newestFirst)
        updates = updates.slice(0, limit)
      }
      recheckDestinations.push(async () => {
        for (const channelId of follows.keys()) verify(channelId)
        const current = await readFollows()
        if (current.size !== initial.size || [...current.values()].some((follow) => {
          const previous = initial.get(follow.id)
          return previous?.destination !== follow.destination || previous.guild !== follow.guild || previous.channel !== follow.channel
        })) throw new Error('Discord Web channel follows changed during collection')
      })
      return updates
    }
    for (const id of selection.channelIds) verify(id)
    const items = (await Promise.all(selection.channelIds.map(id => readDestination(id)))).flat()
    for (const id of selection.channelIds) verify(id)
    if (selection.channelIds.length > 1) items.sort(newestFirst)
    return items.slice(0, limit)
  }
  try {
    let items: ParsedFeedItem[] = []
    for (const guild of selection.guilds) {
      items.push(...await readGuild(guild))
      if (selection.guilds.length > 1) items.sort(newestFirst)
      items = items.slice(0, limit)
    }
    for (const recheck of recheckDestinations) await recheck()
    if (!active()) throw actorGone
    return { status: 'ok', items }
  } catch (error) {
    abort.abort()
    if (error === actorGone) return { status: 'signed-out' }
    if (error === denied) return { status: 'denied' }
    throw error
  }
}

const authPage: FeedPageActor = {
  url: APP,
  async verifyActor(page) {
    const result = await page.evaluate(readDiscordPage, ORIGIN)
    if (result.status === 'signed-out') return null
    if (result.status !== 'actor' || !/^[0-9a-f]{64}$/.test(result.id)) throw new Error('Discord Web account is unavailable')
    return result.id
  },
}

function readChannel(flow: 'F2' | 'F3' | 'F5'): FeedCommand {
  const author = flow === 'F5'
  const pattern = flow === 'F2' ? `(?:${GUILD_UPDATES}|${FOLLOWING})` : author ? AUTHOR : CHANNEL
  const resource = new RegExp(`^${pattern}$`)
  return {
    driver: 'local', browser: true, authentication: 'required', origin: APP, authPage,
    input: { kind: 'channel', argument: 'channel', pattern }, args: { limit: LIMIT },
    parameters: [{ name: 'channel', required: true }, { name: 'limit' }],
    async read({ page, args }) {
      if (!page) throw new Error('Discord requires a connected browser')
      const matched = typeof args.channel === 'string' ? resource.exec(args.channel) : null
      if (!matched || matched[0] !== args.channel) throw new Error('Invalid Discord Web selection')
      let guilds: GuildSelection[]
      if (flow === 'F2' && matched[1]) {
        const ids = matched[1].split('+')
        if (new Set(ids).size !== ids.length) throw new Error('Duplicate Discord follow server')
        guilds = ids.map(guild => ({ guild, channelIds: [], followed: true }))
      } else {
        const [guild, channel, actor] = matched.slice(flow === 'F2' ? 2 : 1)
        if (!guild || !channel || (author && !actor)) throw new Error('Invalid Discord Web selection')
        const roster = channel === 'following'
        const channelIds = roster ? [] : channel.split('+')
        if (new Set(channelIds).size !== channelIds.length) throw new Error('Duplicate Discord follow destination')
        guilds = [{ guild, channelIds, ...(actor && { author: actor }),
          ...(flow === 'F2' && { followed: true as const }), ...(roster && { roster: true as const }) }]
      }
      const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(args.limit, LIMIT)) : LIMIT
      const result = await page.evaluate(readDiscordPage, ORIGIN, { guilds, limit })
      if (result.status === 'signed-out') throw new FeedAuthRequiredError()
      if (result.status === 'denied') throw new Error('Discord Web channel access was denied')
      if (result.status !== 'ok' || !Array.isArray(result.items)) throw new Error('Discord Web channel is unavailable')
      return result.items
    },
  }
}

/** Desktop Discord Web followed crossposts, channel history and selected announcement author. */
export const discordWebFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Discord公开公告频道', ORIGIN, { F2: readChannel('F2'), F3: readChannel('F3'), F5: readChannel('F5') }, { loginUrl: `${ORIGIN}/login` }),
]
