/** Exercise the Host collector with two independent mailbox grants and IMAP servers. */
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type ConnectionOptions, type TLSSocket } from 'node:tls'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerConversationAuthorization } from '../../../api/space-controller/src/conversation-native.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { materializeTlsFixture } from '../../../host/webserver/tests/tls-fixture.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '../../../test-support/agent-loop-testkit/src/index.ts'
import FeedController from '../src/index.ts'
import type { FeedItemRef, MailboxProviderId } from '../src/types.ts'

const connect = vi.hoisted(() => vi.fn<(options: ConnectionOptions) => MailSocket | TLSSocket>())
vi.mock('node:tls', async original => ({ ...await original<typeof import('node:tls')>(), connect }))

type Exchange = readonly [command: RegExp | string, response?: string]

class MailSocket extends EventEmitter {
  private closed = false
  constructor(private readonly exchanges: Exchange[]) {
    super()
    queueMicrotask(() => {
      this.emit('secureConnect')
      this.emit('data', Buffer.from('* OK fixture IMAP\r\n'))
    })
  }

  write(bytes: string, callback: (error?: Error) => void): void {
    const step = this.exchanges.shift()
    const line = bytes.slice(0, -2)
    if (step === undefined || (typeof step[0] === 'string' ? step[0] !== line : !step[0].test(line))) {
      callback(new Error('Unexpected fixture IMAP command'))
      return
    }
    if (step[1] !== undefined) this.emit('data', Buffer.from(step[1]))
    callback()
  }

  destroy(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }
}

const sender = 'publisher@example.com'

function login(address: string, password: string): Exchange[] {
  return [
    [`A1 LOGIN "${address}" {${Buffer.byteLength(password)}}`, '+ ready\r\n'],
    [password, 'A1 OK authenticated\r\n'],
    ['A2 EXAMINE INBOX', 'A2 OK [READ-ONLY] selected\r\n'],
  ]
}

function read(address: string, password: string, label: string): Exchange[] {
  // Both providers use the same Message-ID and UID. The collector must still distinguish the retained items.
  const header = `Subject: Shared invoice from ${label}\r\nMessage-ID: <shared@example.com>\r\nFrom: ${sender}\r\n\r\n`
  const body = `${header}Body from ${label}\r\n`
  return [
    ...login(address, password),
    [`A3 UID SEARCH FROM "${sender}"`, '* SEARCH 1\r\nA3 OK found\r\n'],
    ['A4 UID FETCH 1 (BODY.PEEK[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)])',
      `* 1 FETCH (UID 1 BODY[HEADER.FIELDS (SUBJECT DATE MESSAGE-ID FROM)] {${Buffer.byteLength(header)}}\r\n${header})\r\nA4 OK\r\n`],
    [/^A5 UID FETCH 1 \(RFC822\.SIZE BODY\.PEEK\[\]<0\.\d+>\)$/,
      `* 1 FETCH (UID 1 RFC822.SIZE ${Buffer.byteLength(body)} BODY[]<0> {${Buffer.byteLength(body)}}\r\n${body})\r\nA5 OK\r\n`],
    ['A6 LOGOUT'],
  ]
}

async function loopbackImap(exchanges: Exchange[]) {
  const root = await mkdtemp(join(tmpdir(), 'feed-imap-search-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const fixture = await materializeTlsFixture(root)
  const sockets = new Set<TLSSocket>()
  const server = createServer({ cert: fixture.ca, key: await readFile(fixture.keyFile) }, (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const scripted = new MailSocket(exchanges)
    scripted.on('data', (data: Buffer) => socket.write(data))
    let pending = ''
    socket.setEncoding('utf8').on('data', (chunk: string) => {
      pending += chunk
      let end: number
      while ((end = pending.indexOf('\r\n')) >= 0) {
        const line = pending.slice(0, end + 2)
        pending = pending.slice(end + 2)
        scripted.write(line, (error) => { if (error) socket.destroy() })
      }
    })
  })
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Fixture listener unavailable')
  const actual = await vi.importActual<typeof import('node:tls')>('node:tls')
  connect.mockImplementationOnce(() => actual.connect({ host: '127.0.0.1', port: address.port, servername: 'localhost', ca: fixture.ca }))
}

it('collects and reads each provider’s message, then revokes only the disconnected provider’s retained items', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  onTestFinished(async () => { await owner.dispose(); await ctx.fiber.dispose() })
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(MemoryCredentials)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(ApprovalService, { policy: 'ask' })
  registerConversationAuthorization(ctx)
  await ctx.plugin(FeedController, FeedController.Config({}))
  const invocation: RemoteInvocation = {
    peer: owner, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  }
  const feeds = ctx.extend({ invocation }).feedController
  const accounts = [
    { name: 'Gmail', provider: 'gmail', address: 'fixture@gmail.com', password: 'gmail-test-app-password', host: 'imap.gmail.com' },
    { name: 'Fastmail', provider: 'fastmail', address: 'fixture@fastmail.com', password: 'fastmail-test-app-password', host: 'imap.fastmail.com' },
  ] as const satisfies readonly { name: string; provider: MailboxProviderId; address: string; password: string; host: string }[]
  const retained = new Map<MailboxProviderId, FeedItemRef>()
  const nativeRetained = new Map<MailboxProviderId, FeedItemRef>()
  for (const { name, provider, address, password, host } of accounts) {
    const source = feeds.catalog().find(entry => entry.name === name)
    if (source === undefined) throw new Error(`Missing catalog source ${name}`)
    expect(source).toMatchObject({ mailboxProvider: provider, input: 'account', inputFlows: ['F2', 'F5'],
      nativeSearchFlows: ['F2', 'F5', 'F6'], nativeSearchInputByFlow: { F2: 'account', F5: 'account' } })
    expect(await feeds.readInput(source.id, 'F2', sender)).toEqual({ status: 'unavailable' })

    const connectCommands: Exchange[] = [...login(address, password), ['A5 LOGOUT']]
    const readCommands = read(address, password, name)
    connect.mockImplementationOnce(() => new MailSocket(connectCommands))
    expect(await feeds.connectMailboxResult(address, password, provider)).toEqual({ ok: true, value: { account: address } })
    expect(connect).toHaveBeenLastCalledWith({ host, port: 993, servername: host, minVersion: 'TLSv1.2' })
    expect(connectCommands).toEqual([])
    expect(await feeds.mailboxConnection(provider)).toEqual({ account: address })

    connect.mockImplementationOnce(() => new MailSocket(readCommands))
    const result = await feeds.readInput(source.id, 'F2', sender)
    expect(connect).toHaveBeenLastCalledWith({ host, port: 993, servername: host, minVersion: 'TLSv1.2' })
    expect(readCommands).toEqual([])
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error(`Missing retained ${name} message`)
    expect(result.items[0]).toMatchObject({ title: `Shared invoice from ${name}` })
    retained.set(provider, result.items[0].ref)

    const before = connect.mock.calls.length
    const native = { source: source.id, flow: 'F2', mode: 'native' } as const
    expect(await feeds.search({ ...native, query: 'body' })).toEqual({ status: 'unavailable' })
    expect(await feeds.search({ ...native, resource: sender, query: 'body\r\nA9 LOGOUT' })).toEqual({ status: 'failed' })
    expect(await feeds.search({ ...native, resource: sender, query: '字'.repeat(172) })).toEqual({ status: 'failed' })
    expect(connect.mock.calls.length).toBe(before)

    const query = provider === 'gmail' ? '账单 “11月”' : 'body "OR" \\ raw'
    const commands = read(address, password, `native ${name}`)
    const response = commands[3]![1]
    if (provider === 'gmail') {
      commands.pop() // The client may close after sending LOGOUT without waiting for its delivery.
      commands.splice(3, 1, [`A3 UID SEARCH CHARSET UTF-8 FROM "${sender}" TEXT {${Buffer.byteLength(query)}}`, '+ send bytes\r\n'], [query, response!])
      await loopbackImap(commands)
    } else {
      commands[3] = [`A3 UID SEARCH FROM "${sender}" TEXT "body \\"OR\\" \\\\ raw"`, response!]
      connect.mockImplementationOnce(() => new MailSocket(commands))
    }
    const search = await feeds.search({ ...native, resource: sender, query })
    expect(commands).toEqual([])
    if (search.status !== 'ok' || !search.items[0]) throw new Error(`Missing native ${name} message`)
    const hit = search.items[0]
    expect(hit).toMatchObject({ source: source.id, flow: 'F2', item: { title: `Shared invoice from native ${name}` } })
    expect(hit.item).not.toHaveProperty('content')
    expect(hit.ref).not.toBe(result.items[0].ref)
    expect(await feeds.readItem(hit.ref)).toMatchObject({ status: 'ok', content: { kind: 'full', text: `Body from native ${name}` } })
    expect(connect.mock.calls.length).toBe(before + 1)
    nativeRetained.set(provider, hit.ref)
  }

  const gmailRef = retained.get('gmail')!
  const fastmailRef = retained.get('fastmail')!
  expect(gmailRef).not.toBe(fastmailRef)
  const collected = await feeds.search({ mode: 'collected', query: 'shared invoice' })
  expect(collected.status).toBe('ok')
  expect(collected.status === 'ok' && new Set(collected.items.map(item => item.ref))).toEqual(new Set([gmailRef, fastmailRef]))
  expect(await feeds.readItem(gmailRef)).toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Body from Gmail' } })
  expect(await feeds.readItem(fastmailRef)).toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Body from Fastmail' } })

  const alerts = feeds.catalog().find(value => value.name === 'Google Alerts邮件流')!
  const noOverride = await feeds.search({ source: alerts.id, flow: 'F5', mode: 'native', query: 'invoice', resource: sender })
  expect(noOverride.status).not.toBe('ok')
  expect(connect).toHaveBeenCalledTimes(6)

  const scholar = feeds.catalog().find(value => value.name === 'Google Scholar')!
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: scholar.id, flows: ['F5'], nativeSearchFlow: 'F5', nativeSearchPublic: true }],
    accountKey: async () => null,
    search: async () => ({ status: 'ok', fetchedAt: '2026-11-01T00:00:00.000Z',
      items: [{ id: 'scholar-paper', title: 'Existing Scholar search' }] }),
    read: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  })
  expect(await feeds.search({ source: scholar.id, mode: 'native', query: 'paper' }))
    .toMatchObject({ status: 'ok', items: [{ flow: 'F5', item: { title: 'Existing Scholar search' } }] })
  expect(await feeds.search({ source: scholar.id, mode: 'native', flow: 'F2', query: 'paper' }))
    .toEqual({ status: 'unavailable' })

  const ownerTools = await mountAgentLoopTestHarness(ctx)
  const toolArgs = { source: 'Gmail', flow: 'F2', mode: 'native', query: '账单 “11月”', resource: sender }
  const approval = vi.fn(async ({ callId }: { callId?: string }) => callId === 'rejected-mail-search' ? 'rejected' as const : 'allowed-once' as const)
  ctx.on('approval/request', approval)
  ctx.llm.registerAdapter(['mock'], new MockAdapter([
    toolCallResponse('rejected-mail-search', 'canti_feed_search', toolArgs), textResponse('done'),
    toolCallResponse('approved-mail-search', 'canti_feed_search', toolArgs), textResponse('done'),
    toolCallResponse('approved-mail-read', 'canti_feed_read', { source: 'Gmail', ref: nativeRetained.get('gmail')! }), textResponse('done'),
  ]))
  const agent = await ownerTools.create(SessionId('mailbox-search-owner'), { provider: 'mock', model: 'fixture' })
  const outputs: string[] = []
  ctx.on('session/event', (session, event) => {
    if (session === agent.session && event.type === 'tool/result') outputs.push(JSON.stringify(event.data.message.content))
  })
  const run = async (requestId: string) => {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search the selected newsletter.' }],
      source: { kind: 'user', rpcId: brandString<SessionRequestId>(requestId) } }))
    await agent.whenIdle()
  }
  await run('reject-mail-search')
  expect(connect).toHaveBeenCalledTimes(6)
  expect(outputs[0]).toContain('permission-required')
  const approved = read(accounts[0].address, accounts[0].password, 'native Gmail')
  approved.splice(3, 1, [`A3 UID SEARCH CHARSET UTF-8 FROM "${sender}" TEXT {${Buffer.byteLength(toolArgs.query)}}`, '+ send bytes\r\n'],
    [toolArgs.query, approved[3]![1]!])
  connect.mockImplementationOnce(() => new MailSocket(approved))
  await run('approve-mail-search')
  expect(outputs[1]).toContain(nativeRetained.get('gmail'))
  expect(outputs[1]).not.toContain('Body from native Gmail')
  expect(approved).toEqual([])
  await run('approve-mail-read')
  expect(outputs[2]).toContain('Body from native Gmail')
  expect(approval).toHaveBeenCalledTimes(3)

  expect(await feeds.disconnectMailbox('gmail')).toBe(true)
  expect(await feeds.mailboxConnection('gmail')).toBeNull()
  expect(await feeds.mailboxConnection('fastmail')).toEqual({ account: 'fixture@fastmail.com' })
  expect(await feeds.search({ mode: 'collected', query: 'shared invoice' })).toMatchObject({ status: 'ok', items: [{ ref: fastmailRef }] })
  expect(await feeds.readItem(gmailRef)).toEqual({ status: 'unavailable' })
  expect(await feeds.readItem(fastmailRef)).toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Body from Fastmail' } })
  expect(await feeds.readItem(nativeRetained.get('gmail')!)).toEqual({ status: 'unavailable' })
  expect(await feeds.readItem(nativeRetained.get('fastmail')!)).toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Body from native Fastmail' } })
  expect(connect).toHaveBeenCalledTimes(7)
})
