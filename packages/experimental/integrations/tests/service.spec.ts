import { connect as connectTcp, createServer, type Server as NetServer, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { credentialKey } from '@moonweaveai/orsus-credentials'
import { SessionId } from '@moonweaveai/orsus-session'
import { basicAuth, defineApp, oauth2, operation } from '../src/define.ts'
import { IntegrationError } from '../src/errors.ts'
import { eventInScope, filterScope } from '../src/scope.ts'
import { callDigest } from '../src/service.ts'
import type { AuthMethod, ConnectionId, SelectionTarget } from '../src/types.ts'
import { ada, bob, boot, demoApp, eve, json, resident, signal, TOKEN, type World } from './harness.ts'

let world: World | undefined
const tcpCleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (tcpCleanups.length > 0) await tcpCleanups.pop()?.()
  await world?.dispose()
  world = undefined
})

async function listenTcp(onSocket: (socket: Socket) => void): Promise<{ server: NetServer; port: number }> {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
    onSocket(socket)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected TCP port')
  tcpCleanups.push(async () => {
    for (const s of sockets) s.destroy()
    await new Promise<void>(resolve => server.close(() => { resolve() }))
  })
  return { server, port: address.port }
}

function socketCredentialApp() {
  return defineApp({
    id: 'tcp-mail',
    name: 'TCP Mail',
    summary: { en: 's', zh: 's' },
    family: 'office',
    cost: 'free',
    server: {
      kind: 'fields',
      address: values => `${(values['host'] ?? '').trim()}:${(values['port'] ?? '').trim()}`,
    },
    auth: [{
      id: 'credentials',
      label: { en: 'Credentials', zh: '凭据' },
      kind: 'fields',
      fields: [
        { key: 'host', label: { en: 'Host', zh: '主机' }, kind: 'text' },
        { key: 'port', label: { en: 'Port', zh: '端口' }, kind: 'text' },
        { key: 'user', label: { en: 'User', zh: '用户名' }, kind: 'text' },
        { key: 'password', label: { en: 'App password', zh: '应用密码' }, kind: 'secret' },
      ],
      authorize: req => req,
    }],
    operations: [],
    examples: [],
    tested: '1',
    async check(context) {
      const host = context.secret('host') ?? '127.0.0.1'
      const port = Number(context.secret('port') ?? '0')
      const user = context.secret('user') ?? ''
      const password = context.secret('password') ?? ''
      const answer = await new Promise<string>((resolve, reject) => {
        const sock = connectTcp({ host, port }, () => {
          sock.write(`LOGIN ${user} ${password}\r\n`)
        })
        sock.once('error', reject)
        sock.once('data', (chunk) => {
          sock.end()
          resolve(chunk.toString('utf8').trim())
        })
      })
      if (!answer.startsWith('OK')) {
        throw new IntegrationError('Authentication refused', 'INTEGRATION_FAILED', { problem: 'signed-out' })
      }
      return { account: user }
    },
  })
}

const create = (connection: ConnectionId, title = 'Fix it', repository = 'ada/one') => ({
  actor: ada, connection, operation: 'issue.create', input: { repository, title }, signal: signal(),
})
const approved = (request: ReturnType<typeof create>) => ({
  ...request, approval: { digest: callDigest(request.connection, request.operation, request.input), by: 'ada' },
})
const sent = (w: World, method: string): number => w.server.requests.filter(item => item.method === method).length
const session: SelectionTarget = { kind: 'session', id: 'window-1' }

describe('connecting', () => {
  it('checks the sign-in first and stores nothing when it fails', async () => {
    const w = await boot()
    world = w
    w.server.respond = () => new Response('no', { status: 401 })
    await expect(w.connect()).rejects.toMatchObject({ code: 'INTEGRATION_FAILED', problem: 'signed-out' })
    expect(w.service.connections(ada)).toEqual([])
    expect(await w.ctx.credentials.listRecords()).toEqual([])
  })

  it('saves a requested watch with a new connection and preserves a later opt-out on recheck', async () => {
    const w = await boot()
    world = w
    const release = vi.fn()
    const observe = vi.fn(() => release)
    const auth = demoApp().auth.map((method): AuthMethod => ({
      ...method,
      fields: [...method.fields, { key: 'updates', label: { en: 'Updates', zh: '更新' }, kind: 'text', required: false }],
      watchOnConnect: values => values['updates'] === 'enabled',
    }))
    w.service.registerApp(demoApp({
      auth,
      check: async () => ({ account: 'local-account' }),
      events: {
        triggers: [{ id: 'changed', title: { en: 'Changed', zh: '变更' }, fields: {} }],
        observe, poll: async () => ({ events: [], cursor: 'initial' }),
      },
    }, 'desktop'))
    const values = { token: TOKEN, updates: 'enabled' }
    expect((await w.connect(ada, { app: 'desktop' })).watching).toBe(false)
    expect(observe).not.toHaveBeenCalled()
    const linked = await w.connect(ada, { app: 'desktop', values })
    expect(linked.watching).toBe(true)
    expect(observe).toHaveBeenCalledTimes(1)
    await w.service.update(ada, linked.id, { watch: false })
    expect(release).toHaveBeenCalledTimes(1)
    expect((await w.service.check(ada, linked.id, values, signal())).watching).toBe(false)
    expect(observe).toHaveBeenCalledTimes(1)
    expect(() => w.service.registerApp(demoApp({ auth }, 'no-poll'))).toThrow('requires a poll function')
    expect(w.service.connections(ada)).toHaveLength(2)
  })

  it('keeps the secret in the credential store only and removes it on disconnect', async () => {
    const w = await boot()
    world = w
    const connection = await w.connect()
    expect(connection).toMatchObject({ account: 'ada-bot', label: 'git.example', status: 'ready', ownerId: 'ada' })
    expect(JSON.stringify(connection)).not.toContain(TOKEN)
    expect(w.server.requests[0]?.authorization).toBe(`Bearer ${TOKEN}`)
    expect((await w.ctx.credentials.listRecords()).map(row => row.key)).toEqual([`integrations/${connection.id}`])
    expect(await w.ctx.credentials.listUsage()).toEqual([
      { credential: `integrations/${connection.id}`, consumer: { kind: 'integrations', id: connection.id, label: 'Demo · git.example' } },
    ])
    await w.service.disconnect(ada, connection.id)
    expect(await w.ctx.credentials.listRecords()).toEqual([])
    expect(w.service.connections(ada)).toEqual([])
  })

  it('is for members who are not guests, and never for an agent', async () => {
    const w = await boot()
    world = w
    await expect(w.connect(eve)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await expect(w.connect(resident)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(w.server.requests).toEqual([])
  })

  it('refuses an app that can produce a bill while only free apps are allowed', async () => {
    const w = await boot()
    world = w
    w.service.registerApp(demoApp({ cost: 'metered' }, 'paid'))
    await expect(w.connect(ada, { app: 'paid' })).rejects.toMatchObject({ code: 'INTEGRATION_PAID_REFUSED' })
    expect(w.server.requests).toEqual([])
  })

  it('serves its owner and the agents that work for them, and the Space only when shared', async () => {
    const w = await boot()
    world = w
    const own = await w.connect()
    expect(w.service.connections(bob)).toEqual([])
    expect(w.service.connections(eve)).toEqual([])
    expect(w.service.connections(resident).map(row => row.id)).toEqual([own.id])
    expect(w.service.connections({ kind: 'agent', id: 'stranger', spaceId: 's1' })).toEqual([])
    expect(() => w.service.prepare({ actor: bob, connection: own.id, operation: 'whoami', input: {} }))
      .toThrow('you may not use it')
    await w.service.update(ada, own.id, { access: 'space' })
    expect(w.service.connections(bob).map(row => row.editable)).toEqual([false])
    await expect(w.service.disconnect(bob, own.id)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
  })

  it('prevents a Space manager or partial endpoint edit from sending stored secrets to another server', async () => {
    const w = await boot()
    world = w
    w.service.registerApp(socketCredentialApp())

    const goodServer = await listenTcp((socket) => {
      socket.on('data', () => { socket.write('OK\r\n') })
    })
    const BOB_SECRET = 'bob-private-app-password-998877'
    const bobConn = await w.service.connect(bob, {
      app: 'tcp-mail',
      method: 'credentials',
      access: 'member',
      values: { host: '127.0.0.1', port: String(goodServer.port), user: 'bob@example.com', password: BOB_SECRET },
    }, signal())

    const captured: string[] = []
    const evilServer = await listenTcp((socket) => {
      socket.on('data', (chunk) => {
        captured.push(chunk.toString('utf8'))
        socket.write('NO\r\n')
      })
    })

    // Space owner Ada cannot pass replacement values on Bob's connection.
    await expect(w.service.check(ada, bobConn.id, {
      host: '127.0.0.1',
      port: String(evilServer.port),
    }, signal())).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })

    // Even owner Bob cannot change an endpoint field without re-entering every secret field.
    await expect(w.service.check(bob, bobConn.id, {
      host: '127.0.0.1',
      port: String(evilServer.port),
    }, signal())).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })

    expect(captured.join('\n')).not.toContain(BOB_SECRET)
    expect(captured).toEqual([])

    // Providing the new secret with the new endpoint updates baseUrl cleanly.
    const movedServer = await listenTcp((socket) => {
      socket.on('data', () => { socket.write('OK\r\n') })
    })
    const updated = await w.service.check(bob, bobConn.id, {
      host: '127.0.0.1',
      port: String(movedServer.port),
      password: 'bob-rotated-password-112233',
    }, signal())
    expect(updated.baseUrl).toBe(`127.0.0.1:${movedServer.port}`)
  })

  it('keeps OAuth grants separate when file access confirms no unique account identity', async () => {
    const w = await boot()
    world = w
    w.ctx.provide('webServer' as never, { getOrigin: () => 'http://127.0.0.1:13000', register: () => () => {} } as never)
    const oauth = oauth2({
      help: { en: 'Sign in', zh: '登录' }, clientSecret: true,
      endpoints: { authorize: 'https://127.0.0.1:18001/authorize', token: 'https://127.0.0.1:18002/exchange' },
    })
    w.service.registerApp(demoApp({
      server: { kind: 'fixed', url: 'https://127.0.0.1:18003' },
      auth: [{ ...oauth, fields: [...oauth.fields, { key: 'fileId', kind: 'text', label: { en: 'File ID', zh: '文件 ID' } }] }],
      async check(ctx) {
        await ctx.http.send({ path: 'documents/{id}', params: { id: ctx.secret('fileId') ?? '' } })
        return { account: 'Documents', renewal: 'separate' }
      },
    }, 'oauth-docs'))
    w.ctx.credentials.setPrincipalScope('account-office')
    const signIn = Reflect.get(Reflect.get(w.service, 'deps') as object, 'signIn') as {
      callback: (url: URL) => Promise<{ status: number }>
    }
    for (const grant of ['first', 'second']) {
      w.server.respond = (_, path) => path === '/exchange' ? json({ access_token: grant, expires_in: 3600 }) : json({})
      const flow = await w.service.signInBegin(ada, {
        app: 'oauth-docs', method: 'oauth', access: 'member',
        values: { clientId: 'test', clientSecret: 'test-secret', fileId: 'same-file' },
      })
      if (flow.kind !== 'browser') throw new Error('expected browser flow')
      const start = new URL(flow.url)
      expect(start.origin).toBe('https://127.0.0.1:18001')
      expect(start.searchParams.has('fileId')).toBe(false)
      const callback = new URL('http://127.0.0.1:13000/api/integrations/oauth-callback')
      callback.searchParams.set('code', grant)
      callback.searchParams.set('state', start.searchParams.get('state') ?? '')
      const reply = await signIn.callback(callback)
      expect(reply.status, JSON.stringify(w.service.signInState(ada, flow.flow))).toBe(200)
      expect(w.server.requests.slice(-2)).toMatchObject([
        { url: 'https://127.0.0.1:18002/exchange' },
        { url: 'https://127.0.0.1:18003/documents/same-file', authorization: 'Bearer ' + grant },
      ])
    }
    expect(w.service.connections(ada).filter(row => row.app === 'oauth-docs')).toHaveLength(2)
  })

  it('blocks cross-account OAuth vault writes while preserving the first account connection across scope switches', async () => {
    const w = await boot()
    world = w
    w.ctx.provide('webServer' as never, {
      getOrigin: () => 'http://127.0.0.1:13000',
      register: () => () => {},
    } as never)

    const oauthMethod = oauth2({
      help: { en: 'h', zh: 'h' },
      clientSecret: true,
      endpoints: { authorize: 'oauth/authorize', token: 'oauth/token' },
    })
    w.service.registerApp(demoApp({ auth: [oauthMethod] }, 'oauth-demo'))

    const ALICE_CLIENT_SECRET = 'alice-oauth-client-secret-999'
    const ALICE_FIRST_TOKEN = 'alice-oauth-first-token-111'
    const ALICE_SECOND_TOKEN = 'alice-oauth-access-token-888'
    let nextToken = ALICE_FIRST_TOKEN
    let nextLogin = 'alice-git'
    w.server.respond = (_method, path) => {
      if (path.endsWith('/oauth/token')) {
        return json({ access_token: nextToken, refresh_token: 'alice-rt-777', expires_in: 10 })
      }
      return json({ login: nextLogin })
    }

    const signIn = Reflect.get(Reflect.get(w.service, 'deps') as object, 'signIn') as {
      callback: (url: URL) => Promise<{ status: number; html: string }>
    }

    // 1. Alice connects her account under account-alice.
    w.ctx.credentials.setPrincipalScope('account-alice')
    const firstFlow = await w.service.signInBegin(ada, {
      app: 'oauth-demo',
      method: 'oauth',
      baseUrl: 'http://127.0.0.1:19090',
      values: { clientId: 'alice-cid', clientSecret: ALICE_CLIENT_SECRET },
      access: 'member',
    })
    if (firstFlow.kind !== 'browser') throw new Error('expected browser flow')
    const firstState = new URL(firstFlow.url).searchParams.get('state') ?? ''
    const firstCb = await signIn.callback(
      new URL(`http://127.0.0.1:13000/api/integrations/oauth-callback?code=code-1&state=${encodeURIComponent(firstState)}`),
    )
    expect(firstCb.status).toBe(200)
    const [aliceConn] = w.service.connections(ada).filter(c => c.app === 'oauth-demo')
    if (aliceConn === undefined) throw new Error('expected alice connection')
    expect(aliceConn.status).toBe('ready')

    // 2. Alice begins another OAuth flow, then switches to account-bob before callback finishes.
    nextToken = ALICE_SECOND_TOKEN
    const secondFlow = await w.service.signInBegin(ada, {
      app: 'oauth-demo',
      method: 'oauth',
      baseUrl: 'http://127.0.0.1:19090',
      values: { clientId: 'alice-cid', clientSecret: ALICE_CLIENT_SECRET },
      access: 'member',
    })
    if (secondFlow.kind !== 'browser') throw new Error('expected browser flow')
    const secondState = new URL(secondFlow.url).searchParams.get('state') ?? ''

    w.ctx.credentials.setPrincipalScope('account-bob')
    const crossCb = await signIn.callback(
      new URL(`http://127.0.0.1:13000/api/integrations/oauth-callback?code=code-2&state=${encodeURIComponent(secondState)}`),
    )
    expect(crossCb.status).toBe(400)

    const bobRecords = await w.ctx.credentials.listRecords()
    const bobStored: unknown[] = []
    for (const entry of bobRecords) {
      if (entry.key.startsWith('integrations/')) bobStored.push(await w.ctx.credentials.readRecord(entry.key))
    }
    expect(JSON.stringify(bobStored)).not.toContain(ALICE_CLIENT_SECRET)
    expect(JSON.stringify(bobStored)).not.toContain(ALICE_SECOND_TOKEN)
    expect(w.service.connections(ada).filter(c => c.app === 'oauth-demo')).toEqual([])

    // Attempting to call Alice's connection while Bob is signed in fails without poisoning Alice's connection.
    await expect(w.service.call({
      actor: ada, connection: aliceConn.id, operation: 'whoami', input: {}, signal: signal(),
    })).rejects.toThrow()

    // 3. Switching back to account-alice preserves Alice's connection and renews her token in her own vault.
    w.ctx.credentials.setPrincipalScope('account-alice')
    const restored = w.service.connections(ada).filter(c => c.app === 'oauth-demo')
    expect(restored).toHaveLength(1)
    expect(restored[0]?.id).toBe(aliceConn.id)
    expect(restored[0]?.status).toBe('ready')
    nextLogin = 'alice-still-connected'
    const who = await w.service.call({
      actor: ada, connection: aliceConn.id, operation: 'whoami', input: {}, signal: signal(),
    })
    expect(who.data).toEqual({ login: 'alice-still-connected' })
  })

  it('does not persist tokens or connections when signInCancel runs while app.check is in flight', async () => {
    const w = await boot()
    world = w
    w.ctx.provide('webServer' as never, {
      getOrigin: () => 'http://127.0.0.1:13000',
      register: () => () => {},
    } as never)

    const oauthMethod = oauth2({
      help: { en: 'h', zh: 'h' },
      clientSecret: true,
      endpoints: { authorize: 'oauth/authorize', token: 'oauth/token' },
    })
    w.service.registerApp(demoApp({ auth: [oauthMethod] }, 'oauth-cancel'))

    let releaseCheck!: () => void
    const checkGate = new Promise<void>((resolve) => { releaseCheck = resolve })
    let checkEntered!: () => void
    const enteredPromise = new Promise<void>((resolve) => { checkEntered = resolve })

    w.server.respond = async (_method, path) => {
      if (path.endsWith('/oauth/token')) {
        return json({ access_token: 'cancelled-access-token', refresh_token: 'cancelled-rt', expires_in: 3600 })
      }
      checkEntered()
      await checkGate
      return json({ login: 'ada-oauth' })
    }

    const started = await w.service.signInBegin(ada, {
      app: 'oauth-cancel',
      method: 'oauth',
      baseUrl: 'http://127.0.0.1:19091',
      values: { clientId: 'cid', clientSecret: 'csec-cancelled-123' },
      access: 'member',
    })
    if (started.kind !== 'browser') throw new Error('expected browser flow')
    const state = new URL(started.url).searchParams.get('state') ?? ''

    const signIn = Reflect.get(Reflect.get(w.service, 'deps') as object, 'signIn') as {
      callback: (url: URL) => Promise<{ status: number; html: string }>
    }
    const callbackTask = signIn.callback(
      new URL(`http://127.0.0.1:13000/api/integrations/oauth-callback?code=CODE2&state=${encodeURIComponent(state)}`),
    )
    await enteredPromise
    w.service.signInCancel(ada, started.flow)
    releaseCheck()
    await callbackTask

    expect(w.service.connections(ada).filter(c => c.app === 'oauth-cancel')).toEqual([])
    expect(await w.ctx.credentials.listRecords()).toEqual([])
  })
})

describe('calls', () => {
  it('refuses a mixed allow update atomically and enforces confirmation after reset and on automatic reads', async () => {
    const w = await boot()
    world = w
    const operations = demoApp().operations.map(item => ({
      ...item, requireApproval: item.id === 'issue.create' || item.id === 'whoami',
    }))
    w.service.registerApp(demoApp({ operations }, 'protected'))
    const { id } = await w.connect(ada, { app: 'protected' })
    await w.service.update(ada, id, { rules: { 'issue.create': 'block', 'cache.purge': 'allow' } })
    await expect(w.service.update(ada, id, {
      rules: { 'cache.purge': 'block', 'issue.create': 'allow' },
    })).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    expect(w.service.prepare(create(id)).connection.rules).toMatchObject({ 'issue.create': 'block', 'cache.purge': 'allow' })
    await expect(w.service.call(approved(create(id)))).rejects.toThrow('is blocked')
    await w.service.update(ada, id, { rules: { 'issue.create': null } })
    expect(w.service.prepare(create(id)).rule).toBe('ask')
    await expect(w.service.call(create(id))).rejects.toThrow('needs the approval')
    await expect(w.service.call({ ...create(id), automationId: 'rule' })).rejects.toThrow('needs the approval')
    await expect(w.service.read(ada, id, 'whoami', {}, signal())).rejects.toThrow('needs the approval')
    expect(sent(w, 'POST')).toBe(0)
    await w.service.call(approved(create(id)))
    expect(sent(w, 'POST')).toBe(1)
  })

  it('runs a change only with the approval of exactly this content, and never a blocked one', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    await expect(w.service.call(create(id))).rejects.toThrow('needs the approval')
    await expect(w.service.call({ ...approved(create(id)), input: { repository: 'ada/one', title: 'Other' } }))
      .rejects.toThrow('changed after it was approved')
    await w.service.update(ada, id, { rules: { 'issue.create': 'block' } })
    await expect(w.service.call(approved(create(id)))).rejects.toThrow('is blocked')
    expect(sent(w, 'POST')).toBe(0)
    expect(w.service.receipts(ada, { limit: 10 })).toEqual([])
  })

  it('records who approved in the receipt and requires an approver who may use the connection', async () => {
    const w = await boot()
    world = w
    const bobPrivate = await w.connect(bob, { access: 'member' })
    const input = { repository: 'ada/one', title: 'Authorized approver check' }
    const prepared = w.service.prepare({
      actor: bob,
      sessionId: 'sess-bob',
      connection: bobPrivate.id,
      operation: 'issue.create',
      input,
    })
    expect(prepared.rule).toBe('ask')

    // Missing `by`, guest `eve`, and Space owner `ada` (who cannot use `bob`'s private connection) are all refused.
    for (const badApproval of [
      { digest: prepared.digest },
      { digest: prepared.digest, by: eve.id },
      { digest: prepared.digest, by: ada.id },
    ]) {
      await expect(w.service.call({
        actor: bob,
        sessionId: 'sess-bob',
        connection: bobPrivate.id,
        operation: 'issue.create',
        input,
        signal: signal(),
        approval: badApproval,
      })).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    }
    expect(sent(w, 'POST')).toBe(0)

    const outcome = await w.service.call({
      actor: bob,
      sessionId: 'sess-bob',
      connection: bobPrivate.id,
      operation: 'issue.create',
      input,
      signal: signal(),
      approval: { digest: prepared.digest, by: bob.id },
    })
    expect(sent(w, 'POST')).toBe(1)
    expect(outcome.receipt?.approvedBy).toBe('bob')
    expect(w.service.receipts(bob, { connection: bobPrivate.id, limit: 5 })[0]?.approvedBy).toBe('bob')
  })

  it('keeps receipts of a connection made private hidden from other Space members after disconnect', async () => {
    let w = await boot()
    world = w
    const shared = await w.connect(ada, { access: 'space' })
    const input = { repository: 'ada/one', title: 'Sensitive internal ticket' }
    const prepared = w.service.prepare({ actor: ada, connection: shared.id, operation: 'issue.create', input })
    await w.service.run(ada, shared.id, 'issue.create', input, prepared.digest, signal())
    expect(w.service.receipts(bob, { limit: 10 })).toHaveLength(1)

    // Ada restricts the connection to member-only access; Bob immediately loses read access to its receipts.
    await w.service.update(ada, shared.id, { access: 'member' })
    expect(w.service.receipts(bob, { limit: 10 })).toHaveLength(0)

    // Disconnecting (and restarting) keeps those privatized receipts hidden from Bob while preserving them for Ada.
    await w.service.disconnect(ada, shared.id)
    expect(w.service.receipts(bob, { limit: 10 })).toHaveLength(0)
    expect(w.service.receipts(ada, { limit: 10 })).toHaveLength(1)
    await w.dispose(true)
    w = await boot(w)
    world = w
    expect(w.service.receipts(bob, { limit: 10 })).toHaveLength(0)
    expect(w.service.receipts(ada, { limit: 10 })).toHaveLength(1)
  })

  it('stores a receipt before the request leaves and does not send a repeated key again', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    const during: string[] = []
    const answer = w.server.respond
    w.server.respond = (method, path) => {
      if (method === 'POST') during.push(...w.service.receipts(ada, { limit: 10 }).map(row => row.status))
      return answer(method, path)
    }
    const request = { ...approved(create(id)), idempotencyKey: 'once' }
    const outcome = await w.service.call(request)
    expect(during).toEqual(['running'])
    expect(outcome.receipt).toMatchObject({ id: 'once', status: 'done', approvedBy: 'ada', by: { kind: 'member', id: 'ada' } })
    expect(await w.service.call(request)).toMatchObject({ data: { repeated: true, status: 'done' } })
    expect(sent(w, 'POST')).toBe(1)
    const other = { ...approved(create(id, 'Another')), idempotencyKey: 'once' }
    await expect(w.service.call(other)).rejects.toThrow('belongs to another call')
  })

  it('records a change with no answer as unknown and one the server refused as failed', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    w.server.respond = () => json({ message: 'bad title' }, 422)
    await expect(w.service.call(approved(create(id)))).rejects.toMatchObject({ problem: 'rejected' })
    w.server.respond = () => { throw new TypeError('socket closed') }
    await expect(w.service.call(approved(create(id, 'Again')))).rejects.toThrow('not known whether')
    expect(w.service.receipts(ada, { limit: 10 }).map(row => row.status).toSorted()).toEqual(['failed', 'unknown'])
    expect(w.service.connections(ada)[0]?.status).toBe('unreachable')
  })

  it('reads a call that was running when the Host stopped as unknown', async () => {
    let w = await boot()
    world = w
    const { id } = await w.connect()
    let started: () => void = () => {}
    const waiting = new Promise<void>((resolve) => { started = resolve })
    w.server.respond = () => {
      started()
      return new Promise<Response>(() => {})
    }
    void w.service.call(approved(create(id))).catch(() => undefined)
    await waiting
    await w.dispose(true)
    w = await boot(w)
    world = w
    expect(w.service.receipts(ada, { limit: 10 }).map(row => row.status)).toEqual(['unknown'])
  })

  it('keeps a secret a server repeats out of results and errors', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    w.server.respond = () => json({ login: `token is ${TOKEN}` })
    const outcome = await w.service.call({ actor: ada, connection: id, operation: 'whoami', input: {}, signal: signal() })
    expect(outcome.data).toEqual({ login: 'token is [secret]' })
    w.server.respond = () => json({ message: `bad ${TOKEN}` }, 422)
    const failure = await w.service.call(approved(create(id))).catch((error: unknown) => error)
    expect(String(failure)).not.toContain(TOKEN)
  })

  it('strips unscrubbed secrets from error causes in operation calls and checks', async () => {
    const w = await boot()
    world = w
    const QUERY_SECRET = 'clipper-secret-token-554433'
    const queryAuth: AuthMethod = {
      id: 'token',
      label: { en: 'Token', zh: '令牌' },
      kind: 'fields',
      fields: [{ key: 'token', label: { en: 'Token', zh: '令牌' }, kind: 'secret' }],
      authorize(request, values) {
        const u = new URL(request.url)
        u.searchParams.set('token', values['token'] ?? '')
        return { ...request, url: u.toString() }
      },
    }
    const queryApp = defineApp({
      id: 'clipper-call',
      name: 'Clipper Call',
      summary: { en: 's', zh: 's' },
      family: 'pages',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:14118' },
      auth: [queryAuth],
      examples: [],
      tested: '1',
      operations: [
        operation({
          id: 'folders.list',
          title: { en: 'List', zh: '列表' },
          description: 'List folders.',
          effect: 'read',
          input: z.object({}),
          run: async ({ http }) => ({ data: await http.json(z.object({ items: z.array(z.string()) }), { path: '/folders' }) }),
        }),
      ],
      check: async ({ http }) => {
        await http.send({ path: '/ping' })
        return { account: 'clipper' }
      },
    })
    w.service.registerApp(queryApp)

    vi.stubGlobal('fetch', async () => new Response('ok', { status: 200 }))
    const conn = await w.service.connect(ada, {
      app: 'clipper-call',
      method: 'token',
      baseUrl: 'http://127.0.0.1:14118',
      values: { token: QUERY_SECRET },
      access: 'member',
    }, signal())

    vi.stubGlobal('fetch', async (url: string | URL) => {
      throw new TypeError(`connect ECONNREFUSED ${String(url)}`)
    })
    const err = await w.service.call({
      actor: ada, connection: conn.id, operation: 'folders.list', input: {}, signal: signal(),
    }).catch((e: unknown) => e)
    const causeText = err instanceof Error && err.cause instanceof Error ? err.cause.message : ''
    expect(String(err)).not.toContain(QUERY_SECRET)
    expect(causeText).not.toContain(QUERY_SECRET)
  })

  it('scrubs HTTP Basic base64 and URL-encoded secrets from operation results', async () => {
    const w = await boot()
    world = w
    const basicApp = defineApp({
      id: 'basic-echo',
      name: 'Basic Echo',
      summary: { en: 's', zh: 's' },
      family: 'code',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:18000' },
      auth: [basicAuth({ help: { en: 'h', zh: 'h' } })],
      examples: [],
      tested: '1',
      operations: [
        operation({
          id: 'echo',
          title: { en: 'Echo', zh: '回显' },
          description: 'Echo.',
          effect: 'read',
          input: z.object({}),
          run: async ({ http }) => ({ data: await http.json(z.record(z.string(), z.string()), { path: '/echo' }) }),
        }),
      ],
      check: async () => ({ account: 'ada' }),
    })
    w.service.registerApp(basicApp)

    const BASIC_PASS = 'super-secret/basic+pass'
    const encodedBasic = Buffer.from(`ada:${BASIC_PASS}`).toString('base64')
    const urlEncodedPass = encodeURIComponent(BASIC_PASS)
    const conn = await w.service.connect(ada, {
      app: 'basic-echo',
      method: 'password',
      baseUrl: 'http://127.0.0.1:18000',
      values: { user: 'ada', password: BASIC_PASS },
      access: 'member',
    }, signal())

    w.server.respond = () => json({
      authorization: `Basic ${encodedBasic}`,
      callback: `http://127.0.0.1:18000/cb?pw=${urlEncodedPass}`,
    })
    const echoed = await w.service.call({
      actor: ada, connection: conn.id, operation: 'echo', input: {}, signal: signal(),
    })
    const serialized = JSON.stringify(echoed.data)
    expect(serialized).not.toContain(encodedBasic)
    expect(serialized).not.toContain(urlEncodedPass)
    expect(serialized).not.toContain(BASIC_PASS)
  })

  it('stops offering operations after the server refused the sign-in', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    w.server.respond = () => new Response(null, { status: 401 })
    const read = () => w.service.call({ actor: ada, connection: id, operation: 'whoami', input: {}, signal: signal() })
    await expect(read()).rejects.toMatchObject({ problem: 'signed-out' })
    expect(w.service.connections(ada)[0]).toMatchObject({ status: 'signed-out', problem: 'signed-out' })
    const count = w.server.requests.length
    await expect(read()).rejects.toThrow('signed out')
    expect(w.server.requests).toHaveLength(count)
  })
})

describe('presentation and chosen parts', () => {
  it('refuses an app whose views, scope, or forms name what it cannot do', async () => {
    const w = await boot()
    world = w
    const base = demoApp().presentation
    if (base === undefined || base.scope === undefined) throw new Error('expected demo presentation')
    const view = (opName: string) => ({ id: 'v', title: { en: 'v', zh: 'v' }, operation: opName, input: {}, empty: { en: '-', zh: '-' } })
    for (const presentation of [
      { ...base, views: [view('issue.create')] },
      { ...base, views: [view('nothing')] },
      { ...base, scope: { ...base.scope, operation: 'issue.create' } },
      { ...base, results: { nothing: { kind: 'table' as const } } },
    ]) {
      expect(() => w.service.registerApp(demoApp({ presentation }, 'other')))
        .toThrow(expect.objectContaining({ code: 'INTEGRATION_APP_INVALID' }))
    }
  })

  it('limits agents to the chosen parts and not the member on their own page', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    await w.service.update(ada, id, { scope: ['ada/one'] })
    const agent = { actor: resident, connection: id, signal: signal() }
    const posts = sent(w, 'POST')
    await expect(w.service.call(approved({ ...create(id, 'x', 'ada/two'), actor: resident })))
      .rejects.toThrow('only these Repositories of this account: ada/one')
    await expect(w.service.call({ ...agent, operation: 'cache.purge', input: {}, approval: { digest: callDigest(id, 'cache.purge', {}) } }))
      .rejects.toThrow('does not stay inside')
    expect(sent(w, 'POST') + sent(w, 'DELETE')).toBe(posts)
    const listed = await w.service.call({ ...agent, operation: 'issue.list', input: {} })
    expect(listed.data).toEqual([{ number: 1, title: 'mine', repository: 'ada/one' }])
    await expect(w.service.call({ ...agent, operation: 'whoami', input: {} })).rejects.toThrow('cannot be limited')
    await expect(w.service.open(resident, id, signal())).rejects.toThrow('chosen parts')
    await expect(w.service.open(resident, id, signal(), { within: ['ada/one', 'ada/two'] })).rejects.toThrow('chosen parts')
    await expect(w.service.open(ada, id, signal(), { sessionId: session.id })).rejects.toThrow('chosen parts')
    await expect(w.service.open(ada, id, signal(), { sessionId: session.id, within: ['ada/one'] })).resolves.toBeDefined()
    await expect(w.service.open(ada, id, signal())).resolves.toBeDefined()
    const page = await w.service.read(ada, id, 'issue.list', {}, signal())
    expect(page.data).toHaveLength(2)
    await w.service.update(ada, id, { scope: null })
    expect(w.service.connections(ada)[0]).not.toHaveProperty('scope')
  })

  it('gives rows that state no part to the named chosen part, and leaves them out when the input names none', async () => {
    const w = await boot()
    world = w
    const conn = await w.connect(ada, { access: 'member' })
    await w.service.update(ada, conn.id, { scope: ['ada/one', 'ada/three'] })
    w.server.respond = (_method, path) => {
      if (path === '/user') return json({ login: 'ada-bot' })
      return json([
        { number: 1, title: 'mine', repository: 'ada/one' },
        { number: 2, title: 'other', repository: 'ada/two' },
        { number: 3, title: 'unattributed' },
      ])
    }
    const call = async (input: object) => {
      const read = await w.tool('connector_call', { connection: conn.id, operation: 'issue.list', input })
      expect(read.isError).toBe(false)
      return JSON.parse(read.text) as { data: { number: number }[]; omitted?: number; note?: string }
    }
    // `issue.list` is the listing of the choices here, so its rows stay filtered by their own value.
    const listed = await call({ repository: 'ada/one' })
    expect(listed.data.map(row => row.number)).toEqual([1])
    expect(listed.omitted).toBe(2)
    expect(listed.note).toContain('2')
  })

  it('attributes the answer of a named part to it and still removes what states another part', () => {
    const app = demoApp()
    const listing = app.operations.find(item => item.id === 'issue.list')
    if (listing === undefined) throw new Error('expected issue.list')
    const other = { ...listing, id: 'issue.open' }
    const data = [{ number: 2, repository: 'ada/two' }, { number: 3 }]
    const named = { repository: 'ada/one' }
    expect(filterScope(app, other, named, { data }, ['ada/one'])).toEqual({ data: [{ number: 3 }], omitted: 1 })
    expect(filterScope(app, other, named, { data: { path: 'a' } }, ['ada/one'])).toEqual({ data: { path: 'a' } })
    expect(() => filterScope(app, other, named, { data: { repository: 'ada/two' } }, ['ada/one'])).toThrow('cannot be limited')
    // The choice was narrowed while the request ran.
    expect(filterScope(app, other, named, { data }, ['ada/three'])).toEqual({ data: [], omitted: 2 })
  })

  it('refuses a query the caller writes while parts are chosen, and only for agents', async () => {
    const operations = demoApp().operations.map(item => item.id === 'whoami' ? { ...item, unscoped: true } : item)
    const w = await boot()
    world = w
    w.service.registerApp(demoApp({ operations }, 'query'))
    const { id } = await w.connect(ada, { app: 'query' })
    await w.service.update(ada, id, { scope: ['ada/one'] })
    await expect(w.service.call({ actor: resident, connection: id, operation: 'whoami', input: {}, signal: signal() }))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED', local: { zh: expect.stringContaining('自行编写') as string } })
    await expect(w.service.read(ada, id, 'whoami', {}, signal())).resolves.toMatchObject({ data: { login: 'ada-bot' } })
  })

  it('asks where a record lies before it reads or changes it for an agent', async () => {
    let lies = 'ada/two'
    const located: unknown[] = []
    const operations = demoApp().operations.map(item => ({
      ...item,
      locate: async (_context: unknown, input: unknown) => {
        located.push(input)
        if (lies === 'gone') throw new IntegrationError('gone', 'INTEGRATION_FAILED', { problem: 'not-found' })
        return lies === '' ? [] : [lies]
      },
    }))
    const w = await boot()
    world = w
    w.service.registerApp(demoApp({ operations }, 'located'))
    const { id } = await w.connect(ada, { app: 'located' })
    await w.service.update(ada, id, { scope: ['ada/one'] })
    const change = () => w.service.call(approved({ ...create(id, 'x', 'ada/one'), actor: resident }))
    const read = () => w.service.call({ actor: resident, connection: id, operation: 'issue.list', input: {}, signal: signal() })
    const posts = sent(w, 'POST')
    await expect(change()).rejects.toThrow('is not inside them')
    await expect(read()).rejects.toThrow('is not inside them')
    lies = ''
    await expect(change()).rejects.toThrow('is not inside them')
    lies = 'gone'
    await expect(change()).rejects.toThrow('gone')
    expect(sent(w, 'POST')).toBe(posts)
    expect(w.service.receipts(ada, { limit: 10 })).toEqual([])
    lies = 'ada/one'
    await expect(change()).resolves.toMatchObject({ data: { number: '3' } })
    const before = located.length
    await w.service.read(ada, id, 'issue.list', {}, signal())
    expect(located).toHaveLength(before)
  })
})

describe('agent windows', () => {
  it('uses the Session choice, else the agent choice, and names where to change it', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    const second = await w.connect(ada, { label: 'Second' })
    await w.service.select(ada, { kind: 'agent', id: 'r1' }, [second.id])
    expect(w.service.connections(resident).map(row => row.id)).toEqual([second.id])
    await w.service.select(ada, session, [id])
    expect(w.service.connections(resident, 'window-1').map(row => row.id)).toEqual([id])
    expect(() => w.service.prepare({ actor: resident, sessionId: 'window-1', connection: second.id, operation: 'whoami', input: {} }))
      .toThrow('"Customize" panel')
    await w.service.select(ada, session, [])
    expect(w.service.connections(resident, 'window-1')).toEqual([])
    expect(w.service.connections(ada)).toHaveLength(2)
    await w.service.select(ada, session, null)
    expect(w.service.selection(session)).toBeUndefined()
  })

  it('broadcasts directory changes when select() sets or clears a window selection', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    const revisions: number[] = []
    const stop = w.service.onDirectoryChange((rev) => { revisions.push(rev) })
    try {
      await w.service.select(ada, session, [id])
      expect(revisions).toHaveLength(1)
      await w.service.select(ada, session, null)
      expect(revisions).toHaveLength(2)
      expect(revisions[1]).toBeGreaterThan(revisions[0]!)
    } finally {
      stop()
    }
  })

  it('preserves and lazily adopts pre-sign-in local-owner connections after account sign-in', async () => {
    const w = await boot()
    world = w
    const localOwner = { kind: 'human' as const, id: 'local-owner-s1', spaceId: 's1' }
    const signedInOwner = { kind: 'human' as const, id: 'account-u1', spaceId: 's1' }
    const legacyUid = 'u1'
    let accountScope: { mode: 'local-owner' } | { mode: 'account'; principalId: string } = { mode: 'local-owner' }
    vi.spyOn(w.ctx.spaceRegistry, 'listMembers').mockImplementation(() => [
      { principalId: 'local-owner-s1', role: 'owner', status: 'active' },
      { principalId: 'account-u1', role: 'owner', status: 'active' },
      { principalId: 'bob', role: 'member', status: 'active' },
    ] as never)
    Object.assign(w.ctx.spaceRegistry, { getAccountScope: () => accountScope })

    // 1. Connect before sign-in (principalScope === null, ownerId === 'local-owner-s1').
    const created = await w.connect(localOwner, { label: 'Pre-Sign-In Demo' })
    expect(created.ownerId).toBe('local-owner-s1')

    // 2. Record legacyOwnerId and switch to signed-in account scope.
    await w.ctx.credentials.modifyRecord(
      credentialKey('orsus-account-platform', 'identity'),
      () => Promise.resolve({ kind: 'grant', payload: { version: 1, activeUserId: legacyUid, legacyOwnerId: legacyUid } }),
    )
    accountScope = { mode: 'account', principalId: 'account-u1' }
    w.ctx.credentials.setPrincipalScope(`account-${legacyUid}`)

    // 3. Signed-in owner and autonomous resident both see and can use the pre-sign-in connection.
    expect(w.service.connections(signedInOwner).map(c => c.id)).toEqual([created.id])
    expect(w.service.connections(resident).map(c => c.id)).toEqual([created.id])

    const who = await w.service.call({
      actor: signedInOwner, connection: created.id, operation: 'whoami', input: {}, signal: signal(),
    })
    expect(who.data).toEqual({ login: 'ada-bot' })

    // 4. First successful call adopted principalScope and re-homed ownerId from local-owner-s1 to account-u1.
    const adoptedRow = w.service.connectionRow(created.id)
    expect(adoptedRow?.principalScope).toBe(`account-${legacyUid}`)
    expect(adoptedRow?.ownerId).toBe('account-u1')

    // 5. Re-checking with replacement credentials and updating access work seamlessly under the signed-in owner.
    const rechecked = await w.service.check(signedInOwner, created.id, { token: 'rotated-secret-9999' }, signal())
    expect(rechecked.ownerId).toBe('account-u1')
    const shared = await w.service.update(signedInOwner, created.id, { access: 'space' })
    expect(shared.access).toBe('space')

    // 6. Another signed-in account remains strictly isolated from the adopted connection.
    w.ctx.credentials.setPrincipalScope('account-other-user')
    expect(w.service.connections(signedInOwner)).toEqual([])
  })

  it('lets only a member who may steer the window choose, and forgets removed accounts', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    await expect(w.service.select(bob, session, [])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await expect(w.service.select(resident, session, [])).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await w.service.select(ada, session, [id])
    await w.service.disconnect(ada, id)
    expect(w.service.selection(session)).toEqual([])
  })

  it('inherits the nearest ancestor session selection in child sessions, allows narrowing without widening, and guards against parent cycles', async () => {
    const w = await boot()
    world = w
    const first = await w.connect(ada, { label: 'First' })
    const second = await w.connect(ada, { label: 'Second' })
    const third = await w.connect(ada, { label: 'Third' })
    const parentId = String(w.agent.session.id)
    const childAgent = await w.ctx.agentLoop.create(
      SessionId('child-subagent-1'),
      { provider: 'mock', model: 'mock' },
      { parentSession: w.agent.session.id, origin: 'subagent' },
    )
    const grandchildAgent = await w.ctx.agentLoop.create(
      SessionId('grandchild-subagent-1'),
      { provider: 'mock', model: 'mock' },
      { parentSession: childAgent.session.id, origin: 'subagent' },
    )

    // Turning off all connections on the parent blocks the child subagent from calling any connection.
    await w.service.select(ada, { kind: 'session', id: parentId }, [])
    expect(w.service.connections(ada, String(childAgent.session.id))).toEqual([])
    const blocked = await w.ctx.tools.execute({
      callId: ToolCallId('subagent-call-1'),
      name: 'connector_call',
      arguments: { connection: first.id, operation: 'whoami', input: {} },
      signal: signal(),
      agent: childAgent,
    })
    expect(blocked.isError).toBe(true)

    // Grandchild inherits nearest ancestor `[first, second]`, and a child selection `[second, third]` narrows to `[second]`.
    await w.service.select(ada, { kind: 'session', id: parentId }, [first.id, second.id])
    expect(w.service.connections(ada, String(grandchildAgent.session.id)).map(c => c.id)).toEqual([first.id, second.id])
    await w.service.select(ada, { kind: 'session', id: String(childAgent.session.id) }, [second.id, third.id])
    expect(w.service.connections(ada, String(childAgent.session.id)).map(c => c.id)).toEqual([second.id])
    expect(w.service.connections(ada, String(grandchildAgent.session.id)).map(c => c.id)).toEqual([second.id])

    // Guard against cyclic `parentSession` headers (`cycle-a <-> cycle-b`).
    const sessions = w.ctx.get('sessions')
    const origGet = sessions?.get.bind(sessions)
    if (sessions !== undefined && origGet !== undefined) {
      vi.spyOn(sessions, 'get').mockImplementation((id: SessionId) => {
        if (String(id) === 'cycle-a') return { id, header: { parentSession: SessionId('cycle-b') } } as never
        if (String(id) === 'cycle-b') return { id, header: { parentSession: SessionId('cycle-a') } } as never
        return origGet(id)
      })
    }
    await w.service.select(ada, { kind: 'session', id: 'cycle-b' }, [first.id])
    await w.service.select(ada, { kind: 'session', id: 'cycle-a' }, [first.id, second.id])
    expect(w.service.connections(ada, 'cycle-a').map(c => c.id)).toEqual([first.id])
  })
})

describe('delivery address', () => {
  it('is refused for an app without deliveries', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    await expect(w.service.webhook(ada, id, true)).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
  })
})

describe('a member on a page', () => {
  it('reads with read operations, and runs a change after seeing it', async () => {
    const w = await boot()
    world = w
    const { id } = await w.connect()
    await expect(w.service.read(ada, id, 'issue.create', { repository: 'a', title: 'b' }, signal()))
      .rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    await w.service.update(ada, id, { rules: { 'issue.list': 'block' } })
    await expect(w.service.read(ada, id, 'issue.list', {}, signal())).rejects.toThrow('is blocked')
    const input = { repository: 'ada/one', title: 'Done' }
    const prepared = w.service.prepare({ actor: ada, connection: id, operation: 'issue.create', input })
    expect(prepared.preview).toBe('New issue in ada/one: Done')
    await expect(w.service.run(ada, id, 'issue.create', { ...input, title: 'x' }, prepared.digest, signal()))
      .rejects.toThrow('changed after')
    await w.service.run(ada, id, 'issue.create', input, prepared.digest, signal())
    expect(w.service.receipts(ada, { connection: id, limit: 5 })).toMatchObject([{ status: 'done', by: { kind: 'member', id: 'ada' } }])
  })
})

describe('changes outside the chosen parts', () => {
  it('are dropped unless they name a part that is chosen', () => {
    const event = (data: Record<string, string>) => ({ id: '1', trigger: 't', title: 't', subject: 's', at: 1, data })
    const app = demoApp()
    expect(eventInScope(app, event({ repository: 'ada/two' }), ['ada/one'])).toBe(false)
    expect(eventInScope(app, event({ repository: 'ada/one' }), ['ada/one'])).toBe(true)
    expect(eventInScope(app, event({ channel: 'x' }), ['ada/one'])).toBe(false)
    expect(eventInScope(app, event({ repository: 'ada/two' }), undefined)).toBe(true)
  })
})
