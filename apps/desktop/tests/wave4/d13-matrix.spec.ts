import { afterEach, expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, FeedUnavailableError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { matrixRoomFeeds } from '../../src/feed-sources/wave4/d13-matrix.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const room = '!selected:matrix.example'
const other = '!other:matrix.example'
const alias = '#announcements:matrix.example'
const user = '@owner:matrix.example'
const device = 'fixture-device'
const publishedAt = '2026-11-06T10:02:00.000Z'
const date = Date.parse(publishedAt)
const source = matrixRoomFeeds[0]!
const command = source.commands.F2
const preview = source.commands.F3
const byAuthor = source.commands.F5
if (command?.driver !== 'local' || preview?.driver !== 'local' || byAuthor?.driver !== 'local') throw new Error('Missing Matrix room reader')
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct fetch') }

function element(state = { user, device, active: true, membership: [room], tokenOwner: user, worldReadable: false },
  afterMessages?: () => void) {
  const whoami = vi.fn(async () => ({ user_id: state.tokenOwner, device_id: state.device }))
  const getJoinedRooms = vi.fn(async () => ({ joined_rooms: state.membership }))
  const getRoomIdForAlias = vi.fn(async () => ({ room_id: room }))
  const getRoomSummary = vi.fn(async () => ({ room_id: room, world_readable: state.worldReadable }))
  const createMessagesRequest = vi.fn(async (..._args: unknown[]): Promise<{ chunk: unknown[]; end?: string }> => {
    afterMessages?.()
    const content = { msgtype: 'm.notice', body: 'Room announcement\nFull text.' }
    return { chunk: [
      { type: 'm.room.message', event_id: '$selected', origin_server_ts: date, room_id: room, sender: user, content },
      { type: 'm.room.message', event_id: '$other', origin_server_ts: date, room_id: other, content },
      { type: 'm.room.message', event_id: '$redacted', origin_server_ts: date, room_id: room, content, unsigned: { redacted_because: {} } },
    ] }
  })
  const search = vi.fn()
  const findEventById = vi.fn()
  const timelineSet = { getTimelineForEvent: vi.fn((id: string) => findEventById(id) ? {} : null) }
  const getThread = vi.fn<(_id: string) => { timelineSet: typeof timelineSet } | null>(() => null)
  const roomModel = { roomId: room, findEventById, getUnfilteredTimelineSet: () => timelineSet, getThread }
  const getRoom = vi.fn(() => roomModel)
  const getEventTimeline = vi.fn()
  const decryptEventIfNeeded = vi.fn()
  const client = { getUserId: () => state.user, getDeviceId: () => state.device, getHomeserverUrl: () => 'https://matrix.example/',
    whoami, getJoinedRooms, getRoomIdForAlias, getRoomSummary, createMessagesRequest, search, getRoom, getEventTimeline,
    decryptEventIfNeeded }
  vi.stubGlobal('location', new URL('https://app.element.io/'))
  vi.stubGlobal('window', { mxMatrixClientPeg: { get: () => state.active ? client : null } })
  const page = feedPageFixture({ goto: vi.fn(), async evaluate<Args extends unknown[], T>(callback: (...args: Args) => T, ...args: Args) {
    return callback(...args)
  } })
  return { page, state, whoami, getJoinedRooms, getRoomIdForAlias, getRoomSummary, createMessagesRequest, search, getRoom, findEventById,
    timelineSet, getEventTimeline, getThread, decryptEventIfNeeded }
}

afterEach(() => vi.unstubAllGlobals())

it('reads actual visible events for the selected joined room with the existing Element account', async () => {
  const { page, whoami, getJoinedRooms, getRoomIdForAlias, createMessagesRequest } = element()
  expect(await command.authPage?.verifyActor(page)).toMatch(/^[0-9a-f]{64}$/)
  expect(await command.read({ page, args: { room: alias }, fetch: noFetch })).toEqual([{
    id: '$selected', title: 'Room announcement', publishedAt, url: 'https://matrix.to/#/!selected%3Amatrix.example/%24selected',
    content: { text: 'Room announcement\nFull text.', format: 'text' },
  }])
  expect(getRoomIdForAlias).toHaveBeenCalledWith(alias)
  expect(createMessagesRequest).toHaveBeenCalledWith(room, null, 20, 'b')
  expect(whoami).toHaveBeenCalledTimes(3)
  expect(getJoinedRooms).toHaveBeenCalledTimes(2)
})

it('binds the registered Desktop read to the account key selected by the caller', async () => {
  const registered = openCliFeedDescriptors.find(descriptor => descriptor.sourceName === source.sourceName)
  if (!registered || !command.authPage) throw new Error('Missing registered Matrix account reader')
  const { page, state, createMessagesRequest } = element()
  const accountKey = await feedPageActorKey(registered.id, command.authPage, page)
  if (!accountKey) throw new Error('Missing fixture account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const items = await runFeedCommand(registered, command, page, 20, 16_384, alias, timing)
  expect(items).toMatchObject([
    { id: '$selected', content: { text: 'Room announcement\nFull text.' } },
  ])
  const collection = new FeedCollection(16_384)
  const retained = collection.retain(registered.id, 'F2', alias, { status: 'ok', fetchedAt: publishedAt, items: [...items] }, accountKey)
  const ref = retained.items[0]?.ref
  if (!ref) throw new Error('Missing retained Matrix reference')
  const query = { mode: 'collected' as const, source: registered.id, query: 'Full text' }
  const visible = collection.snapshots().filter(entry => entry.accountKey === accountKey)
  expect(collection.search(query, visible)).toMatchObject({ items: [{ ref }] })
  expect(collection.readItem(ref, visible)).toMatchObject({ content: { kind: 'full', text: 'Room announcement\nFull text.' } })
  state.user = state.tokenOwner = '@second:matrix.example'
  const nextActor = await feedPageActorKey(registered.id, command.authPage, page)
  const hidden = collection.snapshots().filter(entry => entry.accountKey === nextActor)
  expect(collection.search(query, hidden)).toMatchObject({ items: [] })
  expect(collection.readItem(ref, hidden)).toEqual({ status: 'unavailable' })
  createMessagesRequest.mockClear()
  await expect(runFeedCommand(registered, command, page, 20, 16_384, alias, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(createMessagesRequest).not.toHaveBeenCalled()
})

it('requires verified membership and drops results after a change of device or membership', async () => {
  const state = { user, device, active: true, membership: [other], tokenOwner: user, worldReadable: false }
  const { page, createMessagesRequest } = element(state, () => { state.membership = [] })
  const read = () => command.read({ page, args: { room }, fetch: noFetch })
  await expect(read()).rejects.toThrow('The selected Matrix room is not joined')
  expect(createMessagesRequest).not.toHaveBeenCalled()
  state.membership = [room]
  await expect(read()).rejects.toThrow('The selected Matrix room is not joined')
  const replacement = element({ ...state, membership: [room] }, () => { replacement.state.device = 'other-device' })
  await expect(command.read({ page: replacement.page, args: { room }, fetch: noFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  replacement.state.tokenOwner = '@other:matrix.example'
  expect(await command.authPage?.verifyActor(replacement.page)).toBeNull()
  replacement.state.active = false
  location.hash = '#/login'
  expect(await command.authPage?.verifyActor(replacement.page)).toBeNull()
})

it('previews only world-readable unjoined rooms and verifies the selected sender and room visibility', async () => {
  const fixture = element({ user, device, active: true, membership: [], tokenOwner: user, worldReadable: true })
  await expect(command.read({ page: fixture.page, args: { room }, fetch: noFetch })).rejects.toThrow('not joined')
  expect(fixture.getRoomSummary).not.toHaveBeenCalled()
  await expect(preview.read({ page: fixture.page, args: { room: alias }, fetch: noFetch })).resolves.toMatchObject([{ id: '$selected' }])
  await expect(byAuthor.read({ page: fixture.page, args: { room: `${alias}|author/${user}` }, fetch: noFetch })).resolves.toMatchObject([{ id: '$selected' }])
  await expect(byAuthor.read({ page: fixture.page, args: { room: `${alias}|author/@other:matrix.example` }, fetch: noFetch })).resolves.toEqual([])
  expect(fixture.getRoomSummary).toHaveBeenCalledTimes(6)
  expect(fixture.getRoom).not.toHaveBeenCalled()
  const revoked = element({ ...fixture.state }, () => { revoked.state.worldReadable = false })
  await expect(preview.read({ page: revoked.page, args: { room }, fetch: noFetch })).rejects.toThrow('does not allow public history')
})

it('merges recent updates from explicitly selected joined rooms and rejects an unjoined member of the selection', async () => {
  const fixture = element({ user, device, active: true, membership: [room, other], tokenOwner: user, worldReadable: false })
  fixture.createMessagesRequest.mockImplementation(async (selected) => {
    if (selected !== room && selected !== other) throw new Error('Unexpected fixture room')
    return { chunk: [{
      type: 'm.room.message', event_id: selected === room ? '$first' : '$latest', origin_server_ts: selected === room ? date - 1 : date,
      room_id: selected, sender: user, content: { msgtype: 'm.notice', body: 'Room announcement' },
    }] }
  })
  const args = { room: `${alias}|${other}` }
  await expect(command.read({ page: fixture.page, args, fetch: noFetch })).resolves.toMatchObject([{ id: '$latest' }, { id: '$first' }])
  fixture.state.membership = [room]
  await expect(command.read({ page: fixture.page, args, fetch: noFetch })).rejects.toThrow('not joined')
})

it('checks all joined rooms before returning account-scoped updates and revalidates membership', async () => {
  const joined = [room, other, '!third:matrix.example', '!fourth:matrix.example']
  const state = { user, device, active: true, membership: joined, tokenOwner: user, worldReadable: false }
  const fixture = element(state)
  const registered = openCliFeedDescriptors.find(descriptor => descriptor.id === source.id)
  if (!registered || !command.authPage) throw new Error('Missing Matrix account reader')
  const accountKey = await feedPageActorKey(registered.id, command.authPage, fixture.page)
  if (!accountKey) throw new Error('Missing Matrix actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  let revoke = false
  fixture.createMessagesRequest.mockImplementation(async (selected) => {
    const index = joined.indexOf(String(selected))
    if (revoke && index === 3) state.membership = joined.slice(1)
    return { chunk: [
      { type: 'm.room.message', event_id: `$update${index}`, room_id: selected, origin_server_ts: date + index, sender: user,
        content: { msgtype: 'm.notice', body: 'Joined room update' } },
      { type: 'm.room.message', event_id: '$wrongroom', room_id: '!forbidden:matrix.example', origin_server_ts: date + 10, sender: user,
        content: { msgtype: 'm.notice', body: 'Wrong room' } },
    ] }
  })
  const read = () => runFeedCommand(registered, command, fixture.page, 2, 16_384, 'joined', timing)
  await expect(read()).resolves.toMatchObject([{ id: '$update3' }, { id: '$update2' }])
  expect(fixture.createMessagesRequest.mock.calls.map(([id]) => id)).toEqual(joined)
  fixture.createMessagesRequest.mockClear()
  await expect(runFeedCommand(registered, byAuthor, fixture.page, 2, 16_384, `joined|author/${user}`, timing))
    .resolves.toMatchObject([{ id: '$update3' }, { id: '$update2' }])
  expect(fixture.createMessagesRequest.mock.calls.map(([id]) => id)).toEqual(joined)
  const filter = fixture.createMessagesRequest.mock.calls[0]?.[4]
  if (!filter || typeof filter !== 'object' || !('getRoomTimelineFilterComponent' in filter)
    || typeof filter.getRoomTimelineFilterComponent !== 'function') throw new Error('Missing Matrix sender filter')
  const component: unknown = Reflect.apply(filter.getRoomTimelineFilterComponent, filter, [])
  if (!component || typeof component !== 'object' || !('toJSON' in component) || typeof component.toJSON !== 'function') {
    throw new Error('Missing Matrix timeline filter JSON')
  }
  const json: unknown = Reflect.apply(component.toJSON, component, [])
  expect(json).toMatchObject({ senders: [user] })
  revoke = true
  await expect(read()).rejects.toThrow('Matrix joined rooms changed during collection')
})

it('finds sparse exact-author messages across native pages and rejects a repeated cursor', async () => {
  const fixture = element()
  const message = { type: 'm.room.message', event_id: '$authorUpdate', room_id: room, origin_server_ts: date, sender: user,
    content: { msgtype: 'm.notice', body: 'Author update' } }
  fixture.createMessagesRequest
    .mockResolvedValueOnce({ chunk: [{ ...message, event_id: '$otherAuthor', sender: '@other:matrix.example' }], end: 'first-cursor' })
    .mockResolvedValueOnce({ chunk: [], end: 'second-cursor' })
    .mockResolvedValueOnce({ chunk: [message] })
  const read = () => byAuthor.read({ page: fixture.page, args: { room: `${alias}|author/${user}` }, fetch: noFetch })
  await expect(read()).resolves.toMatchObject([{ id: '$authorUpdate' }])
  const filter = fixture.createMessagesRequest.mock.calls[0]?.[4]
  const filterMethod: unknown = expect.any(Function)
  expect(filter).toMatchObject({ getRoomTimelineFilterComponent: filterMethod })
  expect(fixture.createMessagesRequest).toHaveBeenNthCalledWith(2, room, 'first-cursor', 20, 'b', filter)
  expect(fixture.createMessagesRequest).toHaveBeenNthCalledWith(3, room, 'second-cursor', 20, 'b', filter)
  fixture.createMessagesRequest.mockClear().mockResolvedValue({ chunk: [], end: 'same-cursor' })
  await expect(read()).rejects.toThrow('Invalid Matrix room history cursor')
  expect(fixture.createMessagesRequest).toHaveBeenCalledTimes(2)
})

it('queries the native homeserver search in the selected joined room and rejects off-scope hits', async () => {
  const fixture = element()
  const operation = source.search?.command
  if (!operation?.authPage) throw new Error('Missing Matrix native search')
  const accountKey = await feedPageActorKey(source.id, operation.authPage, fixture.page)
  if (!accountKey) throw new Error('Missing Matrix search account')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  const hit = { event_id: '$nativeHit', type: 'm.room.message', room_id: room, sender: user, origin_server_ts: date,
    content: { msgtype: 'm.text', body: 'Announcement match' } }
  const results = (value: unknown[], next_batch?: string) => ({
    search_categories: { room_events: { results: value.map(result => ({ result })), ...(next_batch && { next_batch }) } },
  })
  fixture.search.mockResolvedValueOnce(results([], 'next-search')).mockResolvedValueOnce(results([hit]))
  const read = () => runFeedCommand(source, operation, fixture.page, 10, 16_384, `${alias}|announcement`, timing)
  await expect(read()).resolves.toMatchObject([{ id: '$nativeHit', content: { text: 'Announcement match' } }])
  expect(fixture.search.mock.calls).toMatchObject([
    [{ body: { search_categories: { room_events: { search_term: 'announcement', filter: { rooms: [room], types: ['m.room.message'], limit: 10 } } } } }],
    [{ next_batch: 'next-search' }],
  ])
  expect(fixture.createMessagesRequest).not.toHaveBeenCalled()
  fixture.search.mockResolvedValueOnce(results([{ ...hit, room_id: other }]))
  await expect(read()).rejects.toThrow('mismatched room search result')
  fixture.search.mockClear()
  fixture.state.membership = [other]
  await expect(read()).rejects.toThrow('not joined')
  expect(fixture.search).not.toHaveBeenCalled()
})

it('stops public history pagination before a new page when room visibility changes', async () => {
  const fixture = element({ user, device, active: true, membership: [], tokenOwner: user, worldReadable: true })
  fixture.createMessagesRequest.mockImplementation(async () => {
    fixture.state.worldReadable = false
    return { chunk: [], end: 'next-page' }
  })
  await expect(preview.read({ page: fixture.page, args: { room }, fetch: noFetch })).rejects.toThrow('does not allow public history')
  expect(fixture.createMessagesRequest).toHaveBeenCalledOnce()
})

it('retains only successful decryption in Element’s existing timeline and fails visibly when clear content is unavailable', async () => {
  const fixture = element()
  fixture.createMessagesRequest.mockResolvedValue({ chunk: [
    { type: 'm.room.encrypted', room_id: room, event_id: '$visible', sender: user, origin_server_ts: date,
      content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'ciphertext' } },
  ] })
  const decoded = { isRedacted: () => false, isEncrypted: () => true, isDecryptionFailure: () => false, getType: () => 'm.room.message',
    getId: () => '$visible', getRoomId: () => room, getSender: () => user, getDecryptionPromise: vi.fn().mockResolvedValue(undefined),
    getClearContent: () => ({ msgtype: 'm.notice', body: 'Locally decrypted announcement' }) }
  fixture.findEventById.mockReturnValue(decoded)
  await expect(command.read({ page: fixture.page, args: { room }, fetch: noFetch })).resolves.toMatchObject([
    { id: '$visible', content: { text: 'Locally decrypted announcement' } },
  ])
  expect(fixture.findEventById).toHaveBeenCalledWith('$visible')
  expect(decoded.getDecryptionPromise).toHaveBeenCalledOnce()
  const plain = { type: 'm.room.message', room_id: room, event_id: '$plain', sender: user, origin_server_ts: date + 1,
    content: { msgtype: 'm.notice', body: 'Plain announcement' } }
  const encrypted = { type: 'm.room.encrypted', room_id: room, event_id: '$visible', sender: user, origin_server_ts: date,
    content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'ciphertext' } }
  fixture.createMessagesRequest.mockResolvedValue({ chunk: [plain, encrypted] })
  for (const value of [undefined, { ...decoded, isDecryptionFailure: () => true }, { ...decoded, getRoomId: () => other }]) {
    fixture.findEventById.mockReturnValue(value)
    await expect(command.read({ page: fixture.page, args: { room: 'joined' }, fetch: noFetch })).rejects.toBeInstanceOf(FeedUnavailableError)
  }
})

it('loads an exact historical event into Element’s own timeline and waits for the SDK’s decryption', async () => {
  const fixture = element()
  const id = '$notCached'
  const body = 'Decrypted historical announcement'
  const encrypted = { type: 'm.room.encrypted', room_id: room, event_id: id, sender: user, origin_server_ts: date,
    content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'ciphertext' } }
  fixture.createMessagesRequest.mockResolvedValue({ chunk: [encrypted] })
  const accountKey = await feedPageActorKey(source.id, command.authPage!, fixture.page)
  if (!accountKey) throw new Error('Missing Matrix fixture actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
  let awaitingClear!: () => void
  let waitForClear!: () => void
  const decryptionObserved = new Promise<void>((resolve) => { awaitingClear = resolve })
  const decryption = new Promise<void>((resolve) => { waitForClear = resolve })
  let clear = false
  const sdkEvent = {
    getId: () => id, getRoomId: () => room, getSender: () => user, isRedacted: () => false, isEncrypted: () => true,
    isDecryptionFailure: () => false, getType: () => clear ? 'm.room.message' : 'm.room.encrypted',
    getClearContent: () => clear ? { msgtype: 'm.notice', body } : undefined,
    getDecryptionPromise: vi.fn(() => { awaitingClear(); return decryption }),
  }
  fixture.getEventTimeline.mockImplementation(async () => {
    fixture.findEventById.mockReturnValue(sdkEvent)
    return {}
  })
  const read = () => runFeedCommand(source, command, fixture.page, 20, 16_384, alias, timing)
  const promise = read()
  await decryptionObserved
  expect(fixture.getEventTimeline).toHaveBeenCalledExactlyOnceWith(fixture.timelineSet, id)
  expect(sdkEvent.getClearContent()).toBeUndefined()
  clear = true
  waitForClear()
  await expect(promise).resolves.toMatchObject([{ id, content: { text: body } }])
  expect(sdkEvent.getDecryptionPromise).toHaveBeenCalledOnce()
  expect(fixture.decryptEventIfNeeded).not.toHaveBeenCalled()

  fixture.findEventById.mockReset()
  fixture.getEventTimeline.mockResolvedValue({})
  await expect(read()).rejects.toBeInstanceOf(FeedUnavailableError)
  fixture.getEventTimeline.mockImplementation(async () => {
    fixture.findEventById.mockReturnValue({ ...sdkEvent, getSender: () => '@different:matrix.example' })
    return {}
  })
  await expect(read()).rejects.toBeInstanceOf(FeedUnavailableError)
  fixture.findEventById.mockReset()
  fixture.getEventTimeline.mockImplementation(async () => {
    fixture.state.device = 'other-device'
    fixture.findEventById.mockReturnValue(sdkEvent)
    return {}
  })
  await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)

  fixture.state.device = device
  fixture.findEventById.mockReset()
  fixture.getEventTimeline.mockClear()
  fixture.createMessagesRequest.mockResolvedValue({ chunk: [{ ...encrypted, content: { ...encrypted.content,
    'm.relates_to': { rel_type: 'm.thread', event_id: '$threadRoot' },
  } }] })
  await expect(read()).rejects.toBeInstanceOf(FeedUnavailableError)
  expect(fixture.getEventTimeline).not.toHaveBeenCalled()
  const threadTimeline = { getTimelineForEvent: vi.fn((id: string) => fixture.findEventById(id) ? {} : null) }
  fixture.getThread.mockReturnValue({ timelineSet: threadTimeline })
  fixture.getEventTimeline.mockImplementation(async () => {
    fixture.findEventById.mockReturnValue(sdkEvent)
    return {}
  })
  await expect(read()).resolves.toMatchObject([{ id, content: { text: body } }])
  expect(fixture.getEventTimeline).toHaveBeenCalledExactlyOnceWith(threadTimeline, id)
})

it('reports missing Matrix keys as unavailable through the worker without clearing the account', async () => {
  const fixture = element()
  const id = '$noKey'
  const content = { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'ciphertext' }
  fixture.createMessagesRequest.mockResolvedValue({
    chunk: [{ type: 'm.room.encrypted', room_id: room, event_id: id, sender: user, origin_server_ts: date, content }],
  })
  fixture.getEventTimeline.mockImplementation(async () => {
    fixture.findEventById.mockReturnValue({
      getId: () => id, getRoomId: () => room, getSender: () => user, isRedacted: () => false, isEncrypted: () => true,
      isDecryptionFailure: () => true, getType: () => 'm.room.encrypted', getDecryptionPromise: () => Promise.resolve(),
    })
    return {}
  })
  const accountKey = await feedPageActorKey(source.id, command.authPage!, fixture.page)
  if (!accountKey) throw new Error('Missing Matrix fixture actor')
  const postMessage = vi.fn()
  const close = vi.fn()
  const fetch = globalThis.fetch
  vi.doMock('node:worker_threads', () => ({
    parentPort: { postMessage, close },
    workerData: { source: source.id, operation: 'F2', endpoint: 'ws://127.0.0.1:9333', maxItems: 20, maxBytes: 16_384,
      timeoutMs: 1000, input: alias, accountKey },
  }))
  vi.doMock('@jackwener/opencli/browser/cdp', () => ({
    CDPBridge: class {
      async connect() { return { goto: fixture.page.goto.bind(fixture.page), evaluate: fixture.page.evaluate.bind(fixture.page) } }
      async close() {}
    },
  }))
  try {
    await import('../../src/feed-worker.ts')
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({ status: 'unavailable' })
    expect(close).toHaveBeenCalledOnce()
    expect(fixture.getEventTimeline).toHaveBeenCalledExactlyOnceWith(fixture.timelineSet, id)
    expect(await feedPageActorKey(source.id, command.authPage!, fixture.page)).toBe(accountKey)
  } finally {
    globalThis.fetch = fetch
    vi.doUnmock('node:worker_threads')
    vi.doUnmock('@jackwener/opencli/browser/cdp')
  }
})
