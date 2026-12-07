import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const app = 'https://web.telegram.org/k/'
const board = [
  { _: 'channel', id: 9001, pFlags: { broadcast: true }, username: 'ProviderFirst', title: 'Provider first channel' },
  { _: 'channel', id: 8001, pFlags: { broadcast: true }, title: 'Provider second channel',
    usernames: [{ username: 'unused', pFlags: {} }, { username: 'ProviderSecond', pFlags: { active: true } }] },
]

function webK(options: { actor?: number; signedOut?: boolean; foreignOwner?: boolean; changesOwner?: boolean; unsafe?: boolean } = {}) {
  let actor = options.signedOut ? 0 : options.actor ?? 1001
  const getApiUsers = vi.fn(async () => [{ _: 'user', id: options.foreignOwner ? 9999 : actor, pFlags: { self: true } }])
  const getChannelRecommendations = vi.fn(async () => {
    if (options.changesOwner) actor = 1002
    return { _: 'messages.chatsSlice', count: 5, chats: options.unsafe ? [board[0], { ...board[1], pFlags: { megagroup: true } }] : board }
  })
  const rootScope = { getMyId: () => actor, managers: { appUsersManager: { getApiUsers }, appChatsManager: { getChannelRecommendations } } }
  const location = new URL(app)
  const page = feedPageFixture({ goto: vi.fn(), evaluate: (program: (...args: never[]) => unknown, ...args: unknown[]): unknown =>
    runInNewContext(`(${program.toString()})(...args)`, {
      args, location, window: { rootScope }, document: { querySelector: () => options.signedOut ? {} : null },
      setTimeout, __name: (value: unknown) => value,
    }) })
  return { page, getApiUsers, getChannelRecommendations }
}

function registered() {
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Telegram公开频道')
  const command = source?.commands.F4
  if (!source || !command?.authPage) throw new Error('Missing native Telegram channel board')
  return { source, command, authPage: command.authPage }
}

it('retains the provider-ordered public recommendations under the verified Telegram account', async () => {
  const { source, command, authPage } = registered()
  const { page, getApiUsers, getChannelRecommendations } = webK()
  const accountKey = await feedPageActorKey(source.id, authPage, page)
  if (!accountKey) throw new Error('Missing Telegram account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const items = await runFeedCommand(source, command, page, 20, 16_384, undefined, timing)
  expect(getChannelRecommendations).toHaveBeenCalledExactlyOnceWith()
  expect(getApiUsers.mock.calls).toEqual(Array.from({ length: 5 }, () => [[{ _: 'inputUserSelf' }]]))
  expect(items).toEqual([
    { id: 'channel:9001', title: board[0]?.title, url: 'https://t.me/ProviderFirst', summary: '@ProviderFirst' },
    { id: 'channel:8001', title: board[1]?.title, url: 'https://t.me/ProviderSecond', summary: '@ProviderSecond' },
  ])
  const collection = new FeedCollection(16_384)
  const retained = collection.retain(source.id, 'F4', undefined, {
    status: 'ok', items: [...items], fetchedAt: '2026-11-06T00:00:00.000Z',
  }, accountKey)
  const ref = retained.items[1]?.ref
  if (!ref) throw new Error('Missing retained Telegram channel')
  const visible = collection.snapshots().filter(snapshot => snapshot.accountKey === accountKey)
  expect(collection.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'second' }, visible)).toMatchObject({ items: [{ ref }] })
  expect(collection.readItem(ref, visible)).toMatchObject({ hit: { item: { id: 'channel:8001' } },
    content: { kind: 'summary', text: '@ProviderSecond' } })
  const foreignKey = await feedPageActorKey(source.id, authPage, webK({ actor: 1002 }).page)
  expect(collection.readItem(ref, collection.snapshots().filter(snapshot => snapshot.accountKey === foreignKey)))
    .toEqual({ status: 'unavailable' })
})

it('rejects guests, mismatched actors, an account switch, and a non-channel in the board', async () => {
  const { source, command, authPage } = registered()
  const accountKey = await feedPageActorKey(source.id, authPage, webK().page)
  if (!accountKey) throw new Error('Missing Telegram account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const read = (page: ReturnType<typeof webK>['page']) => runFeedCommand(source, command, page, 20, 16_384, undefined, timing)
  for (const options of [{ signedOut: true }, { actor: 1002 }, { foreignOwner: true }]) {
    const denied = webK(options)
    await expect(read(denied.page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(denied.getChannelRecommendations).not.toHaveBeenCalled()
  }
  await expect(read(webK({ changesOwner: true }).page)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read(webK({ unsafe: true }).page)).rejects.toThrow('invalid channel')
})
