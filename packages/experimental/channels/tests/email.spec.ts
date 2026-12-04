import { afterEach, describe, expect, it } from 'vitest'
import {
  ChannelError,
  channelThreadIdOf,
  createEmailAdapter,
  EMAIL_ADAPTER_ID,
  resolveChannelsConfig,
  type EmailAdapter,
  type EmailCursorStore,
  type InboundMail,
  type MailFetchRequest,
  type MailSendRequest,
  type MailTransport,
  type ResolvedEmailConfig,
} from '../src/index.ts'
import { fakeAgent, fakeCredentials, harness, recordingLogger, type ServiceHarness } from './support.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function configOf(overrides: Record<string, unknown> = {}): ResolvedEmailConfig {
  const server = { host: 'mail.example.test', port: 993, user: 'bot', passwordCredential: 'IMAP_PASSWORD' }
  const resolved = resolveChannelsConfig({
    adapters: {
      email: {
        enabled: true,
        address: 'bot@example.test',
        imap: server,
        smtp: { ...server, port: 465, passwordCredential: 'SMTP_PASSWORD' },
        principals: [{ externalId: 'boss@example.test', role: 'owner' }, { externalId: 'colleague@example.test', role: 'member' }],
        pollSeconds: 30,
        ...overrides,
      },
    },
  })
  if (resolved.email === undefined) throw new Error('email config did not resolve')
  return resolved.email
}

function mail(overrides: Partial<InboundMail> = {}): InboundMail {
  return {
    messageId: '<m1@example.test>',
    from: 'colleague@example.test',
    fromName: 'Colleague',
    threadKey: 'thread-1',
    subject: 'Quarterly numbers',
    text: 'Can you send them over?',
    sentAt: Date.parse('2026-12-03T09:00:00Z'),
    dkim: 'pass',
    cursor: 'uid-1',
    ...overrides,
  }
}

class FakeMailTransport implements MailTransport {
  fetches: MailFetchRequest[] = []
  sends: MailSendRequest[] = []
  batches: Array<readonly InboundMail[] | Error> = []
  sendError: Error | undefined
  hold: Promise<void> | undefined
  signals: AbortSignal[] = []

  async fetchNew(request: MailFetchRequest, signal: AbortSignal): Promise<readonly InboundMail[]> {
    this.fetches.push(request)
    this.signals.push(signal)
    if (this.hold !== undefined) {
      await Promise.race([this.hold, new Promise<void>((_, reject) => { signal.addEventListener('abort', () => { reject(new Error('aborted')) }) })])
    }
    const next = this.batches.shift() ?? []
    if (next instanceof Error) throw next
    return next
  }

  async send(request: MailSendRequest): Promise<{ messageId: string }> {
    if (this.sendError !== undefined) throw this.sendError
    this.sends.push(request)
    return { messageId: `<sent-${this.sends.length}@example.test>` }
  }
}

function memoryCursors(): EmailCursorStore & { value: string | undefined; writes: string[] } {
  const store = {
    value: undefined as string | undefined,
    writes: [] as string[],
    read: () => store.value,
    write: async (cursor: string) => { store.value = cursor; store.writes.push(cursor) },
  }
  return store
}

interface Fixture {
  h: ServiceHarness
  transport: FakeMailTransport
  adapter: EmailAdapter
  credentials: ReturnType<typeof fakeCredentials>
  cursors: ReturnType<typeof memoryCursors>
  logger: ReturnType<typeof recordingLogger>
  config: ResolvedEmailConfig
}

async function fixture(overrides: Record<string, unknown> = {}): Promise<Fixture> {
  const h = await harness()
  cleanups.push(async () => { await h.service.dispose(); await h.ctx.fiber.dispose() })
  const config = configOf(overrides)
  const transport = new FakeMailTransport()
  const credentials = fakeCredentials({ IMAP_PASSWORD: 'imap-secret', SMTP_PASSWORD: 'smtp-secret' })
  const cursors = memoryCursors()
  const logger = recordingLogger()
  const adapter = createEmailAdapter({
    config,
    maxTextLength: 200,
    credentials,
    transport,
    clock: h.clock,
    cursors,
    ingest: (name, message) => h.service.ingest(name, message),
    logger,
  })
  h.service.registerAdapter(adapter)
  await h.service.syncPrincipals(EMAIL_ADAPTER_ID, config.principals)
  return { h, transport, adapter, credentials, cursors, logger, config }
}

async function startPolling(f: Fixture): Promise<() => Promise<void>> {
  const stop = f.adapter.start()
  cleanups.push(stop)
  return stop
}

describe('email polling', () => {
  it('admits a mail from a mapped sender as an untrusted event and advances the cursor', async () => {
    const f = await fixture()
    f.transport.batches.push([mail(), mail({ messageId: '<m2@example.test>', from: 'boss@example.test', cursor: 'uid-2', subject: '' })])
    await startPolling(f)

    await f.h.clock.advance(1)

    expect(f.transport.fetches).toEqual([{
      account: f.config.account, imapPassword: 'imap-secret', cursor: undefined, limit: 20,
    }])
    expect(f.h.delivered.map(event => event.trust)).toEqual(['untrusted', 'untrusted'])
    expect(f.h.delivered.map(event => event.origin)).toEqual([
      { source: 'email', ref: '<m1@example.test>' },
      { source: 'email', ref: '<m2@example.test>' },
    ])
    const data = f.h.delivered.map((event) => {
      const [block] = event.payload
      return (JSON.parse(block?.type === 'text' ? block.text : '{}') as { data: Record<string, unknown> }).data
    })
    expect(data.map(entry => entry['principal'])).toEqual(['member', 'owner'])
    expect(data[0]).toMatchObject({ topic: 'Quarterly numbers', text: 'Can you send them over?' })
    expect(data[1]).not.toHaveProperty('topic')
    expect(f.cursors.writes).toEqual(['uid-1', 'uid-2'])
  })

  it('polls again after the interval from the stored cursor', async () => {
    const f = await fixture()
    f.transport.batches.push([mail()], [])
    await startPolling(f)
    await f.h.clock.advance(1)
    await f.h.clock.advance(30_000)
    expect(f.transport.fetches.map(request => request.cursor)).toEqual([undefined, 'uid-1'])
  })

  it('refuses mail without a passing DKIM result but still moves past it', async () => {
    const f = await fixture()
    f.transport.batches.push([mail({ dkim: 'fail', cursor: 'uid-1' }), mail({ dkim: 'none', cursor: 'uid-2', messageId: '<m2@example.test>' })])
    await startPolling(f)
    await f.h.clock.advance(1)
    expect(f.h.delivered).toEqual([])
    expect(f.cursors.value).toBe('uid-2')
    expect(f.logger.warnings).toEqual(["channels: email refused, DKIM result 'fail'", "channels: email refused, DKIM result 'none'"])
  })

  it('admits unsigned mail only when the configuration allows it', async () => {
    const f = await fixture({ requireDkim: false })
    f.transport.batches.push([mail({ dkim: 'none', from: 'stranger@example.test' })])
    await startPolling(f)
    await f.h.clock.advance(1)
    expect(f.h.delivered).toHaveLength(1)
    expect(f.h.service.identities('email').find(record => record.externalId === 'stranger@example.test')?.role).toBe('unknown')
  })

  it('skips a mail that admission refuses and keeps going', async () => {
    const f = await fixture()
    f.transport.batches.push([mail({ text: '   ' }), mail({ messageId: '<m2@example.test>', cursor: 'uid-2', text: 'x'.repeat(5000) }), mail({ messageId: '<m3@example.test>', cursor: 'uid-3' })])
    await startPolling(f)
    await f.h.clock.advance(1)
    expect(f.h.delivered).toHaveLength(1)
    expect(f.cursors.value).toBe('uid-3')
    expect(f.logger.warnings).toEqual([
      'channels: email message was not admitted (CHANNEL_MESSAGE_INVALID)',
      'channels: email message was not admitted (CHANNEL_MESSAGE_REJECTED)',
    ])
  })

  it('stops the batch and retries when admission fails for another reason', async () => {
    const f = await fixture()
    f.transport.batches.push([mail(), mail({ messageId: '<m2@example.test>', cursor: 'uid-2' })])
    const original = f.h.service.ingest.bind(f.h.service)
    let calls = 0
    const failing = createEmailAdapter({
      config: f.config, maxTextLength: 200, credentials: f.credentials, transport: f.transport, clock: f.h.clock, cursors: f.cursors,
      ingest: async (name, message) => {
        calls++
        if (calls === 2) throw new Error('storage unavailable')
        return original(name, message)
      },
      logger: f.logger,
    })
    cleanups.push(failing.start())
    await f.h.clock.advance(1)
    expect(f.cursors.writes).toEqual(['uid-1'])
    expect(f.logger.warnings).toEqual(['channels: email poll failed (transport error)'])
  })

  it('reports a poll failure by code and schedules the next poll', async () => {
    const f = await fixture()
    f.transport.batches.push(new ChannelError('x', 'CHANNEL_CLOSED'), new Error('imap down'))
    await startPolling(f)
    await f.h.clock.advance(1)
    await f.h.clock.advance(30_000)
    expect(f.logger.warnings).toEqual(['channels: email poll failed (CHANNEL_CLOSED)', 'channels: email poll failed (transport error)'])
    await f.h.clock.advance(30_000)
    expect(f.transport.fetches).toHaveLength(3)
  })

  it('skips a poll while the IMAP credential is unavailable and never reaches the transport', async () => {
    const f = await fixture()
    f.credentials.values.delete('IMAP_PASSWORD')
    await startPolling(f)
    await f.h.clock.advance(1)
    expect(f.transport.fetches).toEqual([])
    expect(f.logger.warnings).toEqual(["channels: email poll skipped, credential 'IMAP_PASSWORD' is unavailable"])
    f.credentials.values.set('IMAP_PASSWORD', 'back')
    await f.h.clock.advance(30_000)
    expect(f.transport.fetches).toHaveLength(1)
  })

  it('stops the timer and aborts a poll in progress on disposal', async () => {
    const f = await fixture()
    f.transport.hold = new Promise<void>(() => undefined)
    const stop = await startPolling(f)
    const advancing = f.h.clock.advance(1)
    for (let attempt = 0; attempt < 100 && f.transport.fetches.length === 0; attempt++) await new Promise(resolve => setTimeout(resolve, 2))
    expect(f.transport.signals[0]?.aborted).toBe(false)
    await stop()
    expect(f.transport.signals[0]?.aborted).toBe(true)
    await advancing
    await f.h.clock.advance(120_000)
    expect(f.transport.fetches).toHaveLength(1)
    expect(f.logger.warnings).toEqual([])
  })

  it('stops before the first poll without polling', async () => {
    const f = await fixture()
    const stop = f.adapter.start()
    await stop()
    await f.h.clock.advance(60_000)
    expect(f.transport.fetches).toEqual([])
  })
})

describe('email outbound', () => {
  it('sends without a reply reference when the delivery names none', async () => {
    const f = await fixture()
    await f.adapter.send({ conversationId: 'c', recipient: { externalId: 'boss@example.test' }, text: 'hi' }, new AbortController().signal)
    expect(f.transport.sends[0]).not.toHaveProperty('inReplyTo')
    expect(f.transport.sends[0]?.subject).toBe('Re: (no subject)')
  })

  async function threadFor(f: Fixture, from: string) {
    f.transport.batches.push([mail({ from, threadKey: `t-${from}` })])
    await startPolling(f)
    await f.h.clock.advance(1)
    return channelThreadIdOf('email', `t-${from}`)
  }

  it('answers the owner by mail without approval, in the same thread', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 'boss@example.test')

    const result = await f.h.service.send({ threadId, text: 'Numbers attached.' })

    expect(result).toEqual({ status: 'sent', route: 'routine', messageId: '<sent-1@example.test>' })
    expect(f.transport.sends).toEqual([{
      account: f.config.account,
      smtpPassword: 'smtp-secret',
      to: 'boss@example.test',
      subject: 'Re: Quarterly numbers',
      text: 'Numbers attached.',
      inReplyTo: '<m1@example.test>',
    }])
    expect(f.h.approvals).toEqual([])
  })

  it('sends to a colleague only after approval and keeps an existing Re: prefix', async () => {
    const f = await fixture()
    f.transport.batches.push([mail({ subject: 'Re: Quarterly numbers' })])
    await startPolling(f)
    await f.h.clock.advance(1)
    const threadId = channelThreadIdOf('email', 'thread-1')

    f.h.approve.outcome = 'rejected'
    expect(await f.h.service.send({ threadId, text: 'Sure.', agent: fakeAgent() })).toEqual({ status: 'denied', outcome: 'rejected' })
    expect(f.transport.sends).toEqual([])

    f.h.approve.outcome = 'allowed-once'
    expect(await f.h.service.send({ threadId, text: 'Sure.', agent: fakeAgent() })).toMatchObject({ status: 'sent', route: 'approved' })
    expect(f.transport.sends[0]).toMatchObject({ to: 'colleague@example.test', subject: 'Re: Quarterly numbers' })
    expect(f.h.approvals[0]?.reason).toContain('email bot@example.test')
    expect(f.h.approvals[0]?.reason).not.toContain('smtp-secret')
  })

  it('replies under a placeholder subject when the thread has none', async () => {
    const f = await fixture()
    f.transport.batches.push([mail({ subject: '', from: 'boss@example.test' })])
    await startPolling(f)
    await f.h.clock.advance(1)
    await f.h.service.send({ threadId: channelThreadIdOf('email', 'thread-1'), text: 'ok' })
    expect(f.transport.sends[0]?.subject).toBe('Re: (no subject)')
  })

  it('fails without the SMTP credential and hides transport failures', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 'boss@example.test')
    f.credentials.values.delete('SMTP_PASSWORD')
    await expect(f.h.service.send({ threadId, text: 'hi' })).rejects.toMatchObject({
      code: 'CHANNEL_CREDENTIAL_UNAVAILABLE', message: "credential 'SMTP_PASSWORD' is unavailable",
    })
    f.credentials.values.set('SMTP_PASSWORD', 'smtp-secret')
    f.transport.sendError = new Error('535 auth failed for bot@example.test with smtp-secret')
    const error = await f.h.service.send({ threadId, text: 'hi' }).catch((caught: unknown) => caught as ChannelError)
    expect(error).toMatchObject({ code: 'CHANNEL_SEND_FAILED', message: 'the mail transport did not accept the message' })
    expect(JSON.stringify([(error as ChannelError).message, (error as ChannelError).cause])).not.toContain('smtp-secret')
  })

  it('limits a reply to the configured message size', async () => {
    const f = await fixture()
    const threadId = await threadFor(f, 'boss@example.test')
    await expect(f.h.service.send({ threadId, text: 'x'.repeat(201) })).rejects.toMatchObject({ code: 'CHANNEL_MESSAGE_INVALID' })
  })
})
