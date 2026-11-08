/** Read selected Discord channels using separate account and publisher bot authorization. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const API = 'https://discord.com/api/v10'
const SNOWFLAKE = /^[1-9]\d{15,19}$/
const ADMINISTRATOR = 1n << 3n
const VIEW_CHANNEL = 1n << 10n
const READ_MESSAGE_HISTORY = 1n << 16n
const MANAGE_WEBHOOKS = 1n << 29n
const CHANNEL_HISTORY = VIEW_CHANNEL | READ_MESSAGE_HISTORY
const PAGE_SIZE = 25
const MAX_PAGES = 2

function denied() {
  return new Response(null, { status: 403 })
}

function bits(value) {
  if (typeof value !== 'string' || !/^\d{1,24}$/.test(value)) throw invalidWorkspaceResponse()
  return BigInt(value)
}

function snowflake(value) {
  return typeof value === 'string' && SNOWFLAKE.test(value)
}

function channelPermission(guild, member, actorId, channel, required) {
  if (guild.owner_id === actorId) return true
  if (!Array.isArray(guild.roles) || !Array.isArray(member.roles) || !Array.isArray(channel.permission_overwrites)) {
    throw invalidWorkspaceResponse()
  }
  const roles = new Map(guild.roles.map(role => [role.id, bits(role.permissions)]))
  let permissions = roles.get(guild.id)
  if (permissions === undefined) throw invalidWorkspaceResponse()
  const memberRoles = new Set(member.roles)
  for (const role of memberRoles) {
    const permission = roles.get(role)
    if (permission === undefined) throw invalidWorkspaceResponse()
    permissions |= permission
  }
  if (permissions & ADMINISTRATOR) return true

  let roleAllow = 0n
  let roleDeny = 0n
  let memberOverwrite
  const seen = new Set()
  for (const overwrite of channel.permission_overwrites) {
    const key = `${overwrite?.type}:${overwrite?.id}`
    if (!snowflake(overwrite?.id) || ![0, 1].includes(overwrite.type) || seen.has(key)) throw invalidWorkspaceResponse()
    seen.add(key)
    if (overwrite.type === 0 && overwrite.id === guild.id) {
      permissions = (permissions & ~bits(overwrite.deny)) | bits(overwrite.allow)
    } else if (overwrite.type === 0 && memberRoles.has(overwrite.id)) {
      roleDeny |= bits(overwrite.deny)
      roleAllow |= bits(overwrite.allow)
    } else if (overwrite.type === 1 && overwrite.id === actorId) {
      memberOverwrite = overwrite
    }
  }
  permissions = (permissions & ~roleDeny) | roleAllow
  if (memberOverwrite) permissions = (permissions & ~bits(memberOverwrite.deny)) | bits(memberOverwrite.allow)
  if (Date.parse(member.communication_disabled_until) > Date.now()) permissions &= CHANNEL_HISTORY
  return (permissions & required) === required
}

/**
 * Parse a fixed Discord guild channel and, for F5, its selected author.
 * @param {string} flow - Requested Discord flow.
 * @param {string | undefined} resource - Canonical channel URL or guild and channel pair.
 * @returns {{guildId: string, channelId: string, authorId: string | undefined} | undefined} Validated selection.
 */
export function discordSelector(flow, resource) {
  const match = /^(?:https:\/\/discord\.com\/channels\/)?([1-9]\d{15,19})\/([1-9]\d{15,19})(?:\/author\/([1-9]\d{15,19}))?$/.exec(resource ?? '')
  if (!['F2', 'F3', 'F5'].includes(flow) || !match || match[0] !== resource || (flow === 'F5') !== Boolean(match[3])) return undefined
  return { guildId: match[1], channelId: match[2], authorId: match[3] }
}

function followerReferences(raw, guildId, channelId) {
  const followed = new Map()
  for (const hook of workspaceRows(raw, 50)) {
    if (hook?.type !== 2) continue
    if (hook.guild_id !== guildId || hook.channel_id !== channelId || !snowflake(hook.id)) {
      throw invalidWorkspaceResponse()
    }
    if (!hook.source_guild && !hook.source_channel) continue
    if (!snowflake(hook.source_guild?.id) || !snowflake(hook.source_channel?.id)) throw invalidWorkspaceResponse()
    followed.set(hook.id, { guildId: hook.source_guild.id, channelId: hook.source_channel.id })
  }
  return followed
}

function followedCrosspost(message, followed) {
  const source = followed.get(message.webhook_id)
  return Boolean(source && (message.flags & 2) && !(message.flags & 8)
    && message.message_reference?.guild_id === source.guildId && message.message_reference?.channel_id === source.channelId
    && snowflake(message.message_reference?.message_id))
}

function messageItem(message, guildId, channelId, channelName) {
  if (typeof message.content !== 'string' || !Number.isFinite(Date.parse(message.timestamp))) throw invalidWorkspaceResponse()
  const content = message.content.trim() || workspaceRows(message.embeds ?? [], 10)
    .flatMap(embed => [embed.title, embed.description]).filter(value => typeof value === 'string' && value.trim()).join('\n')
  const title = content.split('\n', 1)[0] || `#${channelName}`
  return workspaceItem(message.id, title, `https://discord.com/channels/${guildId}/${channelId}/${message.id}`, message.timestamp, content)
}

/**
 * Read one eligible guild text channel, announcement author, or destination for followed crossposts.
 * @param {'F2'|'F3'|'F5'} flow - Discord feed dataset.
 * @param {NonNullable<ReturnType<typeof discordSelector>>} selection - Validated guild, channel, and author.
 * @param {string} actorToken - User OAuth token with identify and guilds.members.read scopes.
 * @param {{DISCORD_BOT_TOKEN?: string, DISCORD_MESSAGE_CONTENT_ENABLED?: string}} env - Publisher bot and its content grant.
 * @param {typeof fetch} [fetcher] - Broker transport for Discord HTTP requests.
 * @returns {Promise<object[]>} Selected channel messages visible to both the account and the bot.
 */
export async function readDiscordFeed(flow, selection, actorToken, env, fetcher = fetch) {
  const botToken = env.DISCORD_BOT_TOKEN
  if (!botToken || env.DISCORD_MESSAGE_CONTENT_ENABLED !== 'true') throw new Response(null, { status: 503 })
  const { guildId, channelId, authorId } = selection
  const get = (path, params = {}) => workspaceUrl(`${API}${path}`, params)
  const guarded = (url, init) => fetcher(url, { ...init, redirect: 'error' })
  const oauth = workspaceRequest(actorToken, guarded)
  const botRequest = workspaceRequest(botToken, guarded, { authorization: `Bot ${botToken}` })
  const bot = async url => {
    try {
      return await botRequest(url)
    } catch (error) {
      if (error instanceof Response && error.status === 401) throw new Response(null, { status: 503 })
      throw error
    }
  }
  const actor = await oauth(get('/users/@me'))
  if (!snowflake(actor?.id)) throw invalidWorkspaceResponse()
  const member = await oauth(get(`/users/@me/guilds/${guildId}/member`))
  if (!Array.isArray(member?.roles) || member.user !== undefined && member.user?.id !== actor.id || member.pending === true) throw denied()
  const [guild, channel] = await Promise.all([bot(get(`/guilds/${guildId}`)), bot(get(`/channels/${channelId}`))])
  if (guild?.id !== guildId || channel?.id !== channelId || channel.guild_id !== guildId) throw denied()
  const types = flow === 'F5' ? [5] : flow === 'F2' ? [0] : [0, 5]
  const required = flow === 'F2' ? CHANNEL_HISTORY | MANAGE_WEBHOOKS : CHANNEL_HISTORY
  if (!types.includes(channel.type) || channel.nsfw === true || !channelPermission(guild, member, actor.id, channel, required)) throw denied()

  const followed = flow === 'F2' ? followerReferences(await bot(get(`/channels/${channelId}/webhooks`)), guildId, channelId) : undefined
  if (followed?.size === 0) return []
  const rows = new Map()
  let before
  for (let page = 0; page < MAX_PAGES; page++) {
    const messages = workspaceRows(await bot(get(`/channels/${channelId}/messages`, {
      limit: String(PAGE_SIZE), ...(before && { before }),
    })), PAGE_SIZE)
    for (const message of messages) {
      if (message?.channel_id !== channelId || !snowflake(message.id)) throw invalidWorkspaceResponse()
      if (followed && !followedCrosspost(message, followed)) continue
      if (authorId && (message.author?.id !== authorId || message.webhook_id)) continue
      if (message.type !== 0 && message.type !== 19) continue
      if (!rows.has(message.id)) rows.set(message.id, messageItem(message, guildId, channelId, channel.name))
      if (rows.size === PAGE_SIZE) return [...rows.values()]
    }
    if (messages.length < PAGE_SIZE) break
    const next = messages.at(-1)?.id
    if (before && BigInt(next) >= BigInt(before)) throw invalidWorkspaceResponse()
    before = next
  }
  return [...rows.values()]
}
