import { createHash, webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { whatsappChannelFeeds } from '../src/feed-sources/wave4/d13-whatsapp.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://web.whatsapp.com'
const channel = '120363000000000001@newsletter'
const other = '120363000000000002@newsletter'
const invite = '0029Va4K0PZ5a245NkngBA2M'
const actor = '1555010001@c.us'
const source = whatsappChannelFeeds(async () => '/* fixture SDK */')

function browser(modules: Record<string, unknown>, options: {
  who?: () => string
  authenticated?: boolean
  currentOrigin?: string
} = {}) {
  const sdk = {
    isFullReady: true,
    conn: { isAuthenticated: () => options.authenticated ?? true,
      getMyUserId: () => ({ _serialized: options.who ? options.who() : actor }) },
  }
  const requireModule = vi.fn((name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected WhatsApp module: ${name}`)
    return modules[name]
  })
  const scope = { window: { WPP: sdk, require: requireModule }, WPP: sdk, location: { origin: options.currentOrigin ?? origin },
    setTimeout, crypto: webcrypto, TextEncoder }
  const page = feedPageFixture({
    goto: vi.fn(),
    evaluate: (program: string | ((...args: never[]) => unknown), ...args: unknown[]): unknown => {
      const js = typeof program === 'string' ? program : `(${program.toString()})(...args)`
      return runInNewContext(js, { ...scope, args, __name: (value: unknown) => value })
    },
  })
  return { page, sdk, requireModule }
}

function command(flow: 'F2' | 'F4' | 'F5') {
  const selected = source.commands[flow]
  if (selected?.driver !== 'local' || !selected.authPage) throw new Error('Missing WhatsApp browser command')
  return { selected, actorProbe: selected.authPage }
}

it('reads the server roster and excludes deleted channels and unfollowed guest previews', async () => {
  const data = (idJid: string, name: string, membershipType: string) => ({ idJid,
    newsletterNameMetadataMixin: { nameElementValue: name }, newsletterMembershipMetadataMixin: { membershipType },
    newsletterInviteLinkMetadataMixin: { inviteCode: invite } })
  const preview = '120363000000000003@newsletter'
  const queryAllNewslettersMetadata = vi.fn().mockResolvedValue({ newsletters: [data(channel, 'Followed', 'subscriber'),
    data(other, 'Deleted', 'admin'), data(preview, 'Preview', 'guest')], deletedNewsletters: { id: [{ jid: other }] } })
  const { page, requireModule } = browser({ WAWebNewsletterMetadataQueryJob: { queryAllNewslettersMetadata } })
  const { selected } = command('F2')
  await expect(selected.read({ page, args: { view: 'followedChannels' }, fetch })).resolves.toEqual([{ id: channel, title: 'Followed', url: `https://www.whatsapp.com/channel/${invite}` }])
  expect(requireModule.mock.calls.map(([name]) => name)).toEqual(['WAWebNewsletterMetadataQueryJob'])
  expect(queryAllNewslettersMetadata).toHaveBeenCalledOnce()
})

it('merges updates from the native follow roster and rejects an actor change during collection', async () => {
  const third = '120363000000000003@newsletter'
  const metadata = (idJid: string, nameElementValue: string, membershipType: string) => ({ idJid,
    newsletterNameMetadataMixin: { nameElementValue }, newsletterMembershipMetadataMixin: { membershipType } })
  let currentActor = actor
  let changeActor = false
  const getNewsletterMessages = vi.fn(async (jid: string) => {
    if (changeActor) currentActor = '1555010002@c.us'
    const update = (remote: string, id: string, t: number, type = 'chat') => ({ id: { id, remote }, t, type, body: id })
    return { msgs: jid === channel ? [update(channel, 'first', 1_790_000_000), update(third, 'unrelated', 1_790_000_005)]
      : [update(other, 'latest', 1_790_000_002), update(other, 'notification', 1_790_000_003, 'newsletter_notification')] }
  })
  const { page } = browser({
    WAWebNewsletterMetadataQueryJob: { queryAllNewslettersMetadata: async () => ({ newsletters: [
      metadata(channel, 'First channel', 'subscriber'), metadata(other, 'Second channel', 'admin'), metadata(third, 'Preview', 'guest'),
    ] }) },
    WAWebNewsletterValidationUtils: { toNewsletterJidOrThrow: (id: string) => id },
    WAWebNewsletterGetMessagesJob: { getNewsletterMessages },
    WAWebMsgModelFromData: { msgModelFromMsgData: (message: unknown) => message },
  }, { who: () => currentActor })
  const { selected } = command('F2')
  const args = { view: 'followedUpdates', limit: 5 }
  expect(selected.inputChoices?.values).toEqual(['followedUpdates', 'followedChannels'])
  await expect(selected.read({ page, args, fetch })).resolves.toMatchObject([
    { id: `${other}:latest`, summary: 'Second channel', content: { text: 'latest' } },
    { id: `${channel}:first`, summary: 'First channel', content: { text: 'first' } },
  ])
  expect(getNewsletterMessages.mock.calls).toEqual([[channel, 5], [other, 5]])
  changeActor = true
  await expect(selected.read({ page, args, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('returns updates from beyond the former channel cutoff and rejects a changed follow roster', async () => {
  const channels = Array.from({ length: 27 }, (_, index) => `${120363000000000001n + BigInt(index)}@newsletter`)
  const newsletters = channels.map((idJid, index) => ({ idJid, newsletterNameMetadataMixin: { nameElementValue: `Channel ${index}` },
    newsletterMembershipMetadataMixin: { membershipType: 'subscriber' } }))
  const queryAllNewslettersMetadata = vi.fn().mockResolvedValue({ newsletters })
  let repeats = false
  const getNewsletterMessages = vi.fn(async (jid: string, _count: number, cursor?: { before: number }) => {
    const update = { id: { id: 'update', remote: jid }, t: 1_790_000_000 + channels.indexOf(jid), type: 'chat', body: 'Provider update' }
    if (jid !== channels[26] || cursor && !repeats) return { msgs: [update] }
    return { msgs: [31, 32].map(serverId => ({ ...update, id: { id: `event-${serverId}`, remote: jid },
      serverId, type: 'newsletter_notification' })) }
  })
  const { page } = browser({ WAWebNewsletterMetadataQueryJob: { queryAllNewslettersMetadata },
    WAWebNewsletterValidationUtils: { toNewsletterJidOrThrow: (id: string) => id },
    WAWebNewsletterGetMessagesJob: { getNewsletterMessages }, WAWebMsgModelFromData: { msgModelFromMsgData: (value: unknown) => value } })
  const registered = openCliFeedDescriptors.find(descriptor => descriptor.sourceName === 'WhatsApp Channels')
  const selected = registered?.commands.F2
  if (!registered || !selected?.authPage) throw new Error('Missing registered WhatsApp reader')
  const accountKey = await feedPageActorKey(registered.id, selected.authPage, page)
  if (!accountKey) throw new Error('Missing WhatsApp account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const read = (view?: string) => runFeedCommand(registered, selected, page, 2, 16_384, view, timing)
  await expect(read()).resolves.toMatchObject([{ id: `${channels[26]}:update` }, { id: `${channels[25]}:update` }])
  expect(getNewsletterMessages.mock.calls).toEqual([...channels.map(id => [id, 2]), [channels[26], 2, { before: 31 }]])
  await expect(read('followedUpdates')).resolves.toMatchObject([{ id: `${channels[26]}:update` }, { id: `${channels[25]}:update` }])
  queryAllNewslettersMetadata.mockResolvedValueOnce({ newsletters }).mockResolvedValueOnce({ newsletters: newsletters.slice(1) })
  await expect(read()).rejects.toThrow('WhatsApp Channels are unavailable')
  repeats = true
  await expect(read()).rejects.toThrow('WhatsApp channel history cursor is unavailable')
})

it('preserves native regional Popular order and verifies the linked actor', async () => {
  const fetchNewsletterDirectories = vi.fn().mockResolvedValue({ newsletters: [
    { id: { _serialized: channel }, name: 'First', newsletterMetadata: { inviteCode: invite } },
    { id: { _serialized: other }, name: 'Second' },
    { id: { _serialized: channel }, name: 'Duplicate' },
  ] })
  const { page } = browser({ WAWebL10N: { getRegion: () => 'US' }, WAWebNewsletterDirectorySearchAction: { fetchNewsletterDirectories } })
  const { selected, actorProbe } = command('F4')
  await expect(actorProbe.verifyActor(page)).resolves.toBe(createHash('sha256').update(actor).digest('hex'))
  const rows = await selected.read({ page, args: { limit: 10 }, fetch })
  expect(rows).toEqual([{ id: channel, title: 'First', url: `https://www.whatsapp.com/channel/${invite}` }, { id: other, title: 'Second' }])
  expect(fetchNewsletterDirectories).toHaveBeenCalledExactlyOnceWith({ searchText: '', countryCodes: ['US'], skipSubscribedNewsletters: false, view: 'POPULAR', categories: [], cursorToken: '' })
})

it('reads exact channel history and excludes other chats and notifications without opening the chat', async () => {
  const update = (id: string, remote: string, type: string, t: number, serverId: number, body = '') => ({ id: { id, remote }, type, t, serverId, body })
  const newest = update('newest', channel, 'chat', 1_790_000_001, 32, 'Fresh update')
  const getRoleByIdentifier = vi.fn().mockReturnValue('guest')
  const queryNewsletterMetadataByInviteCode = vi.fn().mockResolvedValue({ idJid: channel,
    newsletterNameMetadataMixin: { nameElementValue: 'Source' }, newsletterInviteLinkMetadataMixin: { inviteCode: invite } })
  const getNewsletterMessages = vi.fn()
    .mockResolvedValueOnce({ msgs: [newest, update('unrelated', other, 'chat', 1_790_000_005, 33), update('event', channel, 'newsletter_notification', 1_790_000_000, 31)] })
    .mockResolvedValueOnce({ msgs: [newest, update('older', channel, 'chat', 1_790_000_000, 30, 'Old update')] })
  const { page } = browser({ WAWebNewsletterRoleIdentifier: { getRoleByIdentifier },
    WAWebNewsletterMetadataQueryJob: { queryNewsletterMetadataByInviteCode },
    WAWebNewsletterValidationUtils: { toNewsletterJidOrThrow: (id: string) => id },
    WAWebNewsletterGetMessagesJob: { getNewsletterMessages },
    WAWebMsgModelFromData: { msgModelFromMsgData: (message: unknown) => message } })
  const { selected } = command('F5')
  const rows = await selected.read({ page, args: { channel: `https://www.whatsapp.com/channel/${invite}`, limit: 3 }, fetch })
  expect(rows).toMatchObject([{ id: `${channel}:newest`, content: { text: 'Fresh update', format: 'text' } },
    { id: `${channel}:older`, content: { text: 'Old update', format: 'text' } }])
  expect(queryNewsletterMetadataByInviteCode).toHaveBeenCalledExactlyOnceWith(invite, 'guest')
  expect(getNewsletterMessages.mock.calls).toEqual([[channel, 3], [channel, 3, { before: 31 }]])
})

it('rejects a different account after the read and never probes an unrelated origin', async () => {
  let currentActor = actor
  const { page } = browser({ WAWebL10N: { getRegion: () => 'US' }, WAWebNewsletterDirectorySearchAction: {
    async fetchNewsletterDirectories() {
      currentActor = '1555010002@c.us'
      return { newsletters: [{ id: { _serialized: channel }, name: 'Sensitive' }] }
    },
  } }, { who: () => currentActor })
  const { selected, actorProbe } = command('F4')
  await expect(selected.read({ page, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const offOrigin = browser({}, { currentOrigin: 'https://example.com' })
  await expect(actorProbe.verifyActor(offOrigin.page)).rejects.toThrow('WhatsApp Web is unavailable')
  expect(offOrigin.requireModule).not.toHaveBeenCalled()
  const loggedOut = browser({}, { authenticated: false })
  await expect(actorProbe.verifyActor(loggedOut.page)).resolves.toBeNull()
})
