/** Read Telegram's native Recommended Channels board through the owner's Web K session. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor } from '../../feed-descriptor.ts'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'

const ORIGIN = 'https://web.telegram.org'
const APP = `${ORIGIN}/k/`
const LIMIT = 25

interface TelegramScope {
  getMyId(): number
  managers?: {
    appUsersManager: { getApiUsers(users: [{ _: 'inputUserSelf' }]): Promise<unknown> }
    appChatsManager: { getChannelRecommendations(): Promise<unknown> }
  }
}

type TelegramPageResult =
  | { status: 'signed-out' }
  | { status: 'actor'; id: string }
  | { status: 'items'; items: ParsedFeedItem[] }

async function readTelegramPage(origin: string, limit?: number): Promise<TelegramPageResult> {
  const current = () => (window as Window & { rootScope?: TelegramScope }).rootScope
  const accountPage = location.search
  const onPage = () => location.origin === origin && location.pathname === '/k/' && location.search === accountPage
    && (!accountPage || /^\?account=[1-9]\d?$/.test(accountPage))
  const signIn = () => document.querySelector('.has-auth-pages .auth-pages, .has-auth-pages .auth-form, .has-auth-pages canvas') !== null
  let scope = current()
  let actor = scope?.getMyId()
  while (onPage() && (!scope?.managers || !actor)) {
    if (signIn()) return { status: 'signed-out' }
    await new Promise(resolve => setTimeout(resolve, 150))
    scope = current()
    actor = scope?.getMyId()
  }
  if (!onPage() || !scope?.managers || !actor) throw new Error('Telegram Web account is unavailable')
  const managers = scope.managers
  const sameActor = () => onPage() && current() === scope && scope.getMyId() === actor && scope.managers === managers
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
  const idOf = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value)
    : typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) ? value : undefined
  const accountId = idOf(actor)
  if (!accountId) throw new Error('Telegram Web account is invalid')
  const verify = async () => {
    if (!sameActor()) return false
    try {
      const owners = await managers.appUsersManager.getApiUsers([{ _: 'inputUserSelf' }])
      const owner = Array.isArray(owners) && owners.length === 1 ? record(owners[0]) : undefined
      return sameActor() && owner?._ === 'user' && record(owner.pFlags)?.self === true && idOf(owner.id) === accountId
    } catch (error) {
      if (record(error)?.code === 401 || !sameActor()) return false
      throw error
    }
  }
  if (!await verify()) return { status: 'signed-out' }
  if (limit === undefined) return { status: 'actor', id: accountId }
  let result: Record<string, unknown> | undefined
  try {
    result = record(await managers.appChatsManager.getChannelRecommendations())
  } catch (error) {
    if (record(error)?.code === 401 || !sameActor()) return { status: 'signed-out' }
    throw error
  }
  if (!sameActor()) return { status: 'signed-out' }
  if ((result?._ !== 'messages.chats' && result?._ !== 'messages.chatsSlice') || !Array.isArray(result.chats)) {
    throw new Error('Telegram Recommended Channels returned an invalid result')
  }
  const items = new Map<string, ParsedFeedItem>()
  const names = new Set<string>()
  const validUsername = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_]{2,31}$/.test(value)
  for (const value of result.chats) {
    const channel = record(value)
    const flags = record(channel?.pFlags)
    const id = idOf(channel?.id)
    if (channel?._ !== 'channel' || flags?.broadcast !== true || flags.megagroup === true || !id || items.has(id)) {
      throw new Error('Telegram Recommended Channels returned an invalid channel')
    }
    const aliases = Array.isArray(channel.usernames) ? channel.usernames.map(record) : []
    const username = validUsername(channel.username) ? channel.username
      : aliases.find(alias => record(alias?.pFlags)?.active === true && validUsername(alias?.username))?.username
    if (!validUsername(username) || names.has(username.toLowerCase()) || typeof channel.title !== 'string' || !channel.title.trim()) {
      throw new Error('Telegram recommendation has no verifiable public channel')
    }
    names.add(username.toLowerCase())
    items.set(id, { id: `channel:${id}`, title: channel.title.trim().slice(0, 512), url: `https://t.me/${username}`, summary: `@${username}` })
  }
  return await verify() ? { status: 'items', items: [...items.values()].slice(0, limit) } : { status: 'signed-out' }
}

const authPage: FeedPageActor = {
  url: APP,
  async verifyActor(page) {
    const result = await page.evaluate(readTelegramPage, ORIGIN)
    if (result.status === 'signed-out') return null
    if (result.status !== 'actor') throw new Error('Telegram Web account is unavailable')
    return result.id
  },
}

/** Provider-ordered recommendations for public Telegram channels, scoped to the active Web K account. */
export const telegramRecommendedChannels = defineFeedSource('Telegram公开频道', ORIGIN, {
  F4: {
    driver: 'local', browser: true, authentication: 'required', origin: APP, authPage, args: { limit: LIMIT },
    parameters: [{ name: 'limit' }],
    async read({ page, args }) {
      if (!page) throw new FeedAuthRequiredError()
      const limit = typeof args.limit === 'number' ? Math.min(LIMIT, args.limit) : LIMIT
      const result = await page.evaluate(readTelegramPage, ORIGIN, limit)
      if (result.status === 'signed-out') throw new FeedAuthRequiredError()
      if (result.status !== 'items') throw new Error('Telegram Recommended Channels are unavailable')
      return result.items
    },
  },
}, { loginUrl: APP })
