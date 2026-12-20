import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { FencingToken } from '@moonweaveai/orsus-storage-domain'
import {
  A2A_ERROR_CODES,
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  A2A_WELL_KNOWN_AGENT_CARD_PATH,
  A2aProtocolError,
  a2aPartSchema,
  a2aStreamResponseSchema,
  a2aTaskStateSchema,
  assertSupportedA2aVersion,
  assertValidPushWebhookUrl,
  canonicalizeJsonJcs,
  createA2aHttpHandler,
  createA2aPeerClient,
  createA2aTaskBridge,
  createPushWebhookVerifier,
  parseA2aSseStream,
  scrubSensitiveErrorText,
  signAgentCardJws,
  signPushWebhook,
  verifyAgentCardJws,
  type A2aAgentCard,
  type A2aAuthPrincipal,
  type A2aTask,
  type A2aTaskBridge,
  type AgentBusService,
  type BusDraft,
  type MemberRef,
  type OpenThreadRequest,
  ThreadId,
} from '../src/index.ts'

const TARGET_RESIDENT = ResidentId('res-a2a-target')
const EXT_REQUIRED_URI = 'https://example.org/ext/required/v1'

function makeKeys() {
  const ed = generateKeyPairSync('ed25519')
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return { ed, ec }
}

function makeBaseCard(baseUrl: string, extra?: Partial<A2aAgentCard>): A2aAgentCard {
  return {
    name: 'Orsus A2A Peer',
    description: 'Local interop test peer',
    supportedInterfaces: [{
      url: baseUrl,
      protocolBinding: 'HTTP+JSON',
      protocolVersion: A2A_PROTOCOL_VERSION,
    }],
    version: '1.0.0',
    capabilities: {
      streaming: true,
      pushNotifications: true,
      extendedAgentCard: true,
    },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [{
      id: 'echo',
      name: 'Echo',
      description: 'Processes untrusted A2A requests',
      tags: ['test'],
    }],
    ...extra,
  }
}

function makeFakeBus() {
  const threads = new Map<string, { id: ThreadId; request: OpenThreadRequest }>()
  const sent: Array<{ sender: MemberRef; draft: BusDraft }> = []
  let failNextSend: Error | undefined

  const bus = {
    async openThread(_sender: MemberRef, request: OpenThreadRequest) {
      const key = request.requestKey ?? randomUUID()
      const existing = threads.get(key)
      if (existing !== undefined) {
        return {
          id: existing.id,
          topic: request.topic,
          participants: [],
          starter: _sender,
          budgetRef: request.budgetRef,
          state: 'open' as const,
          tokensUsed: 0,
          createdAt: 0,
        }
      }
      const id = ThreadId(`thr-${threads.size + 1}`)
      threads.set(key, { id, request })
      return {
        id,
        topic: request.topic,
        participants: [],
        starter: _sender,
        budgetRef: request.budgetRef,
        state: 'open' as const,
        tokensUsed: 0,
        createdAt: 0,
      }
    },
    async send(sender: MemberRef, draft: BusDraft) {
      if (failNextSend !== undefined) {
        const err = failNextSend
        failNextSend = undefined
        throw err
      }
      sent.push({ sender, draft })
      return { disposition: 'delivered' as const }
    },
  } as never as AgentBusService

  return {
    bus,
    threads,
    sent,
    failNextSendOnce(error: Error) { failNextSend = error },
  }
}

interface StartedServer {
  server: Server
  baseUrl: string
  close(): Promise<void>
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<StartedServer> {
  const server = createServer((req, res) => {
    void handler(req, res)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const addr = server.address() as AddressInfo
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err !== undefined && err !== null) reject(err)
        else resolve()
      })
    }),
  }
}

async function postJson(
  url: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION,
      ...headers,
    },
    body: JSON.stringify(body),
  })
  const json = await res.json() as Record<string, unknown>
  return { status: res.status, headers: res.headers, json }
}

const activeServers: StartedServer[] = []
const activeBridges: A2aTaskBridge[] = []

afterEach(async () => {
  for (const bridge of activeBridges.splice(0)) bridge.dispose()
  for (const srv of activeServers.splice(0)) await srv.close()
})

describe('A04 A2A v1.0 AgentCard JWS, schemas, version, and security checks', () => {
  it('canonicalizes JSON keys in RFC 8785 UTF-16 order and drops undefined/negative zero', () => {
    expect(canonicalizeJsonJcs({ b: -0, a: [true, null, undefined], '\u00e9': 1, z: 2 }))
      .toBe('{"a":[true,null,null],"b":0,"z":2,"\u00e9":1}')
    expect(canonicalizeJsonJcs({ z: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"z":1}')
    expect(() => canonicalizeJsonJcs(Number.NaN)).toThrow(/non-finite/u)
  })

  it('signs and verifies AgentCards with EdDSA and ES256 and rejects tampered/expired/untrusted/unsigned cards', () => {
    const { ed, ec } = makeKeys()
    const base = makeBaseCard('https://agent.example.org')
    const nowMs = 1_700_000_000_000
    const exp = Math.floor(nowMs / 1000) + 600

    const edSigned = signAgentCardJws(base, ed.privateKey, { kid: 'ed-1', alg: 'EdDSA', exp })
    const edVerified = verifyAgentCardJws(edSigned, [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }], { nowMs })
    expect(edVerified.kid).toBe('ed-1')
    expect(edVerified.alg).toBe('EdDSA')

    const ecSigned = signAgentCardJws(base, ec.privateKey, { kid: 'ec-1', alg: 'ES256', exp })
    const ecVerified = verifyAgentCardJws(ecSigned, [{ kid: 'ec-1', alg: 'ES256', publicKey: ec.publicKey }], { nowMs })
    expect(ecVerified.kid).toBe('ec-1')
    expect(ecVerified.alg).toBe('ES256')

    // Tampered payload fails verification.
    expect(() => verifyAgentCardJws(
      { ...edSigned, description: 'tampered' },
      [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      { nowMs },
    )).toThrow(A2aProtocolError)

    // Expired signature fails verification.
    expect(() => verifyAgentCardJws(
      edSigned,
      [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      { nowMs: (exp + 1) * 1000 },
    )).toThrow(A2aProtocolError)

    // Untrusted kid fails verification.
    expect(() => verifyAgentCardJws(
      edSigned,
      [{ kid: 'other-kid', alg: 'EdDSA', publicKey: ed.publicKey }],
      { nowMs },
    )).toThrow(A2aProtocolError)

    // Unsigned card fails verification.
    expect(() => verifyAgentCardJws(
      base,
      [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      { nowMs },
    )).toThrow(A2aProtocolError)

    // Malformed signature bytes fail cleanly without throwing raw crypto errors.
    expect(() => verifyAgentCardJws(
      {
        ...edSigned,
        signatures: [{ protected: edSigned.signatures![0]!.protected, signature: 'AAAA' }],
      },
      [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      { nowMs },
    )).toThrow(A2aProtocolError)
  })

  it('rejects deprecated OAuth flows, unsupported required extensions, and unsupported versions', () => {
    const { ed } = makeKeys()
    const implicitCard = signAgentCardJws(makeBaseCard('https://agent.example.org', {
      securitySchemes: {
        legacy: { oauth2SecurityScheme: { flows: { implicit: { authorizationUrl: 'https://auth.example.org' } } } },
      },
    }), ed.privateKey, { kid: 'ed-1', alg: 'EdDSA' })
    expect(() => verifyAgentCardJws(implicitCard, [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }]))
      .toThrow(/deprecated implicit or password flow/u)

    const passwordCard = signAgentCardJws(makeBaseCard('https://agent.example.org', {
      securitySchemes: {
        legacy: { oauth2SecurityScheme: { flows: { password: { tokenUrl: 'https://auth.example.org/token' } } } },
      },
    }), ed.privateKey, { kid: 'ed-1', alg: 'EdDSA' })
    expect(() => verifyAgentCardJws(passwordCard, [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }]))
      .toThrow(/deprecated implicit or password flow/u)

    const reqExtCard = signAgentCardJws(makeBaseCard('https://agent.example.org', {
      capabilities: {
        streaming: true,
        extensions: [{ uri: EXT_REQUIRED_URI, required: true }],
      },
    }), ed.privateKey, { kid: 'ed-1', alg: 'EdDSA' })
    let caught: unknown
    try {
      verifyAgentCardJws(reqExtCard, [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }])
    } catch (error: unknown) {
      caught = error
    }
    expect(caught).toBeInstanceOf(A2aProtocolError)
    expect((caught as A2aProtocolError).code).toBe(A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED)

    expect(verifyAgentCardJws(
      reqExtCard,
      [{ kid: 'ed-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      { supportedExtensions: new Set([EXT_REQUIRED_URI]) },
    ).kid).toBe('ed-1')

    expect(() => { assertSupportedA2aVersion(undefined) }).not.toThrow()
    expect(() => { assertSupportedA2aVersion('1.0') }).not.toThrow()
    let verErr: unknown
    try {
      assertSupportedA2aVersion('0.3')
    } catch (error: unknown) {
      verErr = error
    }
    expect((verErr as A2aProtocolError).code).toBe(A2A_ERROR_CODES.VERSION_NOT_SUPPORTED)
  })

  it('rejects v0.3 legacy task states, deprecated Part.kind, and invalid oneof frames', () => {
    expect(a2aTaskStateSchema.safeParse('TASK_STATE_COMPLETED').success).toBe(true)
    expect(a2aTaskStateSchema.safeParse('completed').success).toBe(false)
    expect(a2aTaskStateSchema.safeParse('input-required').success).toBe(false)

    expect(a2aPartSchema.safeParse({ text: 'ok' }).success).toBe(true)
    expect(a2aPartSchema.safeParse({ kind: 'text', text: 'legacy' }).success).toBe(false)
    expect(a2aPartSchema.safeParse({ text: 'a', url: 'https://example.org' }).success).toBe(false)

    expect(a2aStreamResponseSchema.safeParse({}).success).toBe(false)
    expect(a2aStreamResponseSchema.safeParse({
      statusUpdate: { taskId: 't1', contextId: 'c1', status: { state: 'TASK_STATE_WORKING' } },
      artifactUpdate: { taskId: 't1', contextId: 'c1', artifact: { artifactId: 'a1', parts: [{ text: 'x' }] } },
    }).success).toBe(false)
  })

  it('scrubs secrets and home paths from outbound A2A errors', () => {
    const cleaned = scrubSensitiveErrorText('Bearer secret.jwt.tok sk-1234567890 api_key=abc /Users/alice/secret.key')
    expect(cleaned).not.toContain('secret.jwt.tok')
    expect(cleaned).not.toContain('sk-1234567890')
    expect(cleaned).not.toContain('api_key=abc')
    expect(cleaned).not.toContain('/Users/alice')
  })
})

describe('A04 local peer HTTP interop, auth/tenant isolation, bus bridge, and fencing', () => {
  it('enforces discovery, Bearer auth/revocation, tenant isolation, dedup, shared context thread, and automations compat', async () => {
    const { ed } = makeKeys()
    const fakeBus = makeFakeBus()
    const seenTrust: string[] = []
    const bridge = createA2aTaskBridge({
      bus: fakeBus.bus,
      targetResident: TARGET_RESIDENT,
      onDispatch: ({ spaceId, taskId, fencingToken, trust, bridge: b }) => {
        seenTrust.push(trust)
        b.transitionStatus(spaceId, taskId, 'TASK_STATE_WORKING', { fencingToken })
      },
    })
    activeBridges.push(bridge)

    const tokens = new Map<string, A2aAuthPrincipal>([
      ['tok-alpha', { principalId: 'user-a', spaceId: 'space-a' }],
      ['tok-beta', { principalId: 'user-b', spaceId: 'space-b' }],
      ['tok-revoked', { principalId: 'user-r', spaceId: 'space-a', revoked: true }],
    ])

    const cardRef: { current: A2aAgentCard } = { current: makeBaseCard('http://127.0.0.1') }
    const srv = await startServer(createA2aHttpHandler({
      get publicCard() { return cardRef.current },
      bridge,
      maxBodyBytes: 4096,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(srv)
    cardRef.current = signAgentCardJws(makeBaseCard(srv.baseUrl), ed.privateKey, { kid: 'peer-1', alg: 'EdDSA' })

    // Public discovery works without auth.
    const cardRes = await fetch(`${srv.baseUrl}${A2A_WELL_KNOWN_AGENT_CARD_PATH}`)
    expect(cardRes.status).toBe(200)

    // Auth failures -> 401 WWW-Authenticate before body parsing (DEF-A04-01); cross-tenant -> 403.
    const noAuth = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      message: { messageId: 'm-noauth', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    })
    expect(noAuth.status).toBe(401)
    expect(noAuth.headers.get('www-authenticate')).toContain('Bearer')

    const noAuthMalformed = await fetch(`${srv.baseUrl}/space-a/message:send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION },
      body: '{not-valid-json',
    })
    expect(noAuthMalformed.status).toBe(401)

    const revoked = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      message: { messageId: 'm-rev', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    }, { authorization: 'Bearer tok-revoked' })
    expect(revoked.status).toBe(401)

    const crossTenant = await postJson(`${srv.baseUrl}/space-b/message:send`, {
      message: { messageId: 'm-cross', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    }, { authorization: 'Bearer tok-alpha' })
    expect(crossTenant.status).toBe(403)

    const bodyCrossTenant = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      tenant: 'space-b',
      message: { messageId: 'm-body-cross', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    }, { authorization: 'Bearer tok-alpha' })
    expect(bodyCrossTenant.status).toBe(403)

    // Unsupported version -> 400 -32009.
    const badVer = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      message: { messageId: 'm-ver', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    }, { authorization: 'Bearer tok-alpha', [A2A_VERSION_HEADER]: '0.3' })
    expect(badVer.status).toBe(400)
    expect(((badVer.json['error'] as Record<string, unknown>)['details'] as Array<Record<string, unknown>>)[0]?.['reason'])
      .toBe('VERSION_NOT_SUPPORTED')

    // Invalid params -> 400 INVALID_PARAMS (not 500).
    const badParams = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      message: { messageId: 'm-bad', role: 'ROLE_USER', parts: [{ kind: 'text', text: 'legacy' }] },
    }, { authorization: 'Bearer tok-alpha' })
    expect(badParams.status).toBe(400)
    expect(((badParams.json['error'] as Record<string, unknown>)['details'] as Array<Record<string, unknown>>)[0]?.['reason'])
      .toBe('INVALID_PARAMS')

    // Malformed URI encoding -> 400, oversized body -> 400.
    const badUri = await fetch(`${srv.baseUrl}/space-a/tasks/%E0%A4%A`, {
      headers: { authorization: 'Bearer tok-alpha' },
    })
    expect(badUri.status).toBe(400)

    const tooBig = await postJson(`${srv.baseUrl}/space-a/message:send`, {
      message: { messageId: 'm-big', role: 'ROLE_USER', parts: [{ text: 'x'.repeat(5000) }] },
    }, { authorization: 'Bearer tok-alpha' })
    expect(tooBig.status).toBe(400)

    // Failed bus.send does not poison dedupeMessageToTask.
    const clientA = createA2aPeerClient({
      alpha: {
        baseUrl: srv.baseUrl,
        bearerToken: 'tok-alpha',
        tenant: 'space-a',
        trustedKeys: [{ kid: 'peer-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      },
    })
    const clientB = createA2aPeerClient({
      beta: {
        baseUrl: srv.baseUrl,
        bearerToken: 'tok-beta',
        tenant: 'space-b',
        trustedKeys: [{ kid: 'peer-1', alg: 'EdDSA', publicKey: ed.publicKey }],
      },
    })

    const signal = new AbortController().signal
    fakeBus.failNextSendOnce(new Error('transient bus outage sk-1234567890'))
    await expect(clientA.sendMessage('alpha', { text: 'retry me', contextId: 'ctx-shared' }, {
      actor: TARGET_RESIDENT,
      signal,
      messageId: 'msg-retry',
    })).rejects.toThrow(/\[REDACTED\]/u)

    // Concurrent + sequential replay of the same messageId dispatches exactly once.
    const [first, dupConcurrent] = await Promise.all([
      clientA.sendMessage('alpha', { text: 'retry me', contextId: 'ctx-shared' }, {
        actor: TARGET_RESIDENT,
        signal,
        messageId: 'msg-retry',
      }),
      clientA.sendMessage('alpha', { text: 'retry me', contextId: 'ctx-shared' }, {
        actor: TARGET_RESIDENT,
        signal,
        messageId: 'msg-retry',
      }),
    ])
    const dupSequential = await clientA.sendMessage('alpha', { text: 'retry me', contextId: 'ctx-shared' }, {
      actor: TARGET_RESIDENT,
      signal,
      messageId: 'msg-retry',
    })
    expect(first.task.id).toBe(dupConcurrent.task.id)
    expect(first.task.id).toBe(dupSequential.task.id)
    expect(fakeBus.sent).toHaveLength(1)
    expect(fakeBus.sent[0]!.draft.content).toBe('[A2A untrusted] retry me')
    expect(seenTrust).toEqual(['untrusted'])

    // Second task in the same contextId reuses the exact same agentBus thread.
    const second = await clientA.sendMessage('alpha', { text: 'second turn', contextId: 'ctx-shared' }, {
      actor: TARGET_RESIDENT,
      signal,
      messageId: 'msg-2',
    })
    expect(second.task.id).not.toBe(first.task.id)
    expect(fakeBus.threads.size).toBe(1)
    expect(fakeBus.sent).toHaveLength(2)
    expect(fakeBus.sent[1]!.draft.threadId).toBe(fakeBus.sent[0]!.draft.threadId)

    // Task continuation via taskId appends history and reuses the task.
    const continued = await clientA.sendMessage('alpha', {
      text: 'follow up',
      taskId: second.task.id,
      contextId: 'ctx-shared',
    }, { actor: TARGET_RESIDENT, signal, messageId: 'msg-2-cont' })
    expect(continued.task.id).toBe(second.task.id)
    expect(continued.task.history).toHaveLength(2)

    // Space B cannot see Space A tasks; pagination works within Space A.
    const betaTask = await clientB.sendMessage('beta', { text: 'beta only' }, {
      actor: TARGET_RESIDENT,
      signal,
      messageId: 'msg-b1',
    })
    expect(betaTask.task.id).not.toBe(first.task.id)
    const listB = await clientB.listTasks('beta', signal)
    expect(listB.totalSize).toBe(1)
    expect(listB.tasks[0]?.id).toBe(betaTask.task.id)
    await expect(clientB.getTask('beta', first.task.id, signal)).rejects.toThrow(A2aProtocolError)

    const page1 = await fetch(`${srv.baseUrl}/space-a/tasks?pageSize=1`, {
      headers: { authorization: 'Bearer tok-alpha', [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION },
    }).then(r => r.json() as Promise<{ tasks: A2aTask[]; nextPageToken: string; totalSize: number }>)
    expect(page1.totalSize).toBe(2)
    expect(page1.tasks).toHaveLength(1)
    expect(page1.nextPageToken).toBe('1')
    const page2 = await fetch(`${srv.baseUrl}/space-a/tasks?pageSize=1&pageToken=${page1.nextPageToken}`, {
      headers: { authorization: 'Bearer tok-alpha', [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION },
    }).then(r => r.json() as Promise<{ tasks: A2aTask[]; nextPageToken: string; totalSize: number }>)
    expect(page2.tasks).toHaveLength(1)
    expect(page2.nextPageToken).toBe('')

    // Structural compatibility with automations `readA2aCallClient` contract (without importing automations).
    const automationsCallResult: { readonly task: { readonly id: string } } = await clientA.sendMessage(
      'alpha',
      { text: 'compat check', contextId: 'ctx-shared' },
      { actor: TARGET_RESIDENT, signal },
    )
    expect(automationsCallResult.task.id.length).toBeGreaterThan(0)
  })

  it('enforces first-wins cancel vs completion, stale fencing rejection, and terminal SubscribeToTask -32004', async () => {
    const { ed } = makeKeys()
    const tokens = new Map<string, A2aAuthPrincipal>([
      ['tok-alpha', { principalId: 'user-a', spaceId: 'space-a' }],
    ])
    const captured = new Map<string, FencingToken>()
    const bridge = createA2aTaskBridge({
      targetResident: TARGET_RESIDENT,
      onDispatch: ({ taskId, fencingToken }) => {
        captured.set(taskId, fencingToken)
      },
    })
    activeBridges.push(bridge)
    const cardRef: { current: A2aAgentCard } = { current: makeBaseCard('http://127.0.0.1') }
    const srv = await startServer(createA2aHttpHandler({
      get publicCard() { return cardRef.current },
      bridge,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(srv)
    cardRef.current = signAgentCardJws(makeBaseCard(srv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })

    const client = createA2aPeerClient({
      peer: {
        baseUrl: srv.baseUrl,
        bearerToken: 'tok-alpha',
        tenant: 'space-a',
        trustedKeys: [{ kid: 'k1', alg: 'EdDSA', publicKey: ed.publicKey }],
      },
    })
    const signal = new AbortController().signal

    const t1 = await client.sendMessage('peer', { text: 'race me' }, { actor: TARGET_RESIDENT, signal, messageId: 'm-race' })
    const initialToken = captured.get(t1.task.id)!

    // Stale token rejected cleanly.
    expect(bridge.transitionStatus('space-a', t1.task.id, 'TASK_STATE_WORKING', { fencingToken: FencingToken(9999) })).toBe(false)
    expect(bridge.emitArtifact(
      'space-a',
      t1.task.id,
      { artifactId: 'stale', parts: [{ text: 'nope' }] },
      { fencingToken: FencingToken(9999) },
    )).toBe(false)

    // Cancel wins first; subsequent completion with old fencing token is rejected.
    const canceled = await client.cancelTask('peer', t1.task.id, signal)
    expect(canceled.status.state).toBe('TASK_STATE_CANCELED')
    expect(bridge.transitionStatus('space-a', t1.task.id, 'TASK_STATE_COMPLETED', { fencingToken: initialToken })).toBe(false)
    expect((await client.getTask('peer', t1.task.id, signal)).status.state).toBe('TASK_STATE_CANCELED')

    // Terminal SubscribeToTask fails with HTTP 400 -32004 (NOT 200 SSE) on both REST and JSON-RPC.
    const restSub = await fetch(`${srv.baseUrl}/space-a/tasks/${t1.task.id}:subscribe`, {
      headers: { authorization: 'Bearer tok-alpha', [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION },
    })
    expect(restSub.status).toBe(400)
    const restErr = await restSub.json() as { error: { details: Array<{ reason: string }> } }
    expect(restErr.error.details[0]?.reason).toBe('UNSUPPORTED_OPERATION')

    const rpcSub = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 42,
      method: 'SubscribeToTask',
      params: { id: t1.task.id },
    }, { authorization: 'Bearer tok-alpha' })
    expect(rpcSub.status).toBe(400)
    expect((rpcSub.json['error'] as { code: number }).code).toBe(A2A_ERROR_CODES.UNSUPPORTED_OPERATION)

    // Reverse race: completion wins first, subsequent cancel fails with -32002.
    const t2 = await client.sendMessage('peer', { text: 'complete me' }, { actor: TARGET_RESIDENT, signal, messageId: 'm-comp' })
    expect(bridge.transitionStatus('space-a', t2.task.id, 'TASK_STATE_COMPLETED', { fencingToken: captured.get(t2.task.id)! })).toBe(true)
    const cancelCompleted = await postJson(`${srv.baseUrl}/space-a/tasks/${t2.task.id}:cancel`, {}, {
      authorization: 'Bearer tok-alpha',
    })
    expect(cancelCompleted.status).toBe(400)
    expect(((cancelCompleted.json['error'] as Record<string, unknown>)['details'] as Array<{ reason: string }>)[0]?.reason)
      .toBe('TASK_NOT_CANCELABLE')

    // Pre-emit SendStreamingMessage / REST message:stream errors return HTTP 400 -32002 (not 200 SSE, DEF-A04-02).
    const restStreamTerminal = await postJson(`${srv.baseUrl}/space-a/message:stream`, {
      message: { messageId: 'm-stream-term-rest', taskId: t2.task.id, role: 'ROLE_USER', parts: [{ text: 'too late' }] },
    }, { authorization: 'Bearer tok-alpha' })
    expect(restStreamTerminal.status).toBe(400)
    expect(restStreamTerminal.headers.get('content-type')).toContain('application/json')
    expect(((restStreamTerminal.json['error'] as Record<string, unknown>)['details'] as Array<{ reason: string }>)[0]?.reason)
      .toBe('TASK_NOT_CANCELABLE')

    const rpcStreamTerminal = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 43,
      method: 'SendStreamingMessage',
      params: { message: { messageId: 'm-stream-term-rpc', taskId: t2.task.id, role: 'ROLE_USER', parts: [{ text: 'too late' }] } },
    }, { authorization: 'Bearer tok-alpha' })
    expect(rpcStreamTerminal.status).toBe(400)
    expect(rpcStreamTerminal.headers.get('content-type')).toContain('application/json')
    expect((rpcStreamTerminal.json['error'] as { code: number }).code).toBe(A2A_ERROR_CODES.TASK_NOT_CANCELABLE)
  })

  it('streams SendStreamingMessage & SubscribeToTask chunks and reconciles dropped SSE via GetTask without resending', async () => {
    const { ed } = makeKeys()
    const tokens = new Map<string, A2aAuthPrincipal>([
      ['tok-alpha', { principalId: 'user-a', spaceId: 'space-a' }],
    ])
    const bridge = createA2aTaskBridge({
      targetResident: TARGET_RESIDENT,
      onDispatch: ({ spaceId, taskId, fencingToken, bridge: b }) => {
        b.transitionStatus(spaceId, taskId, 'TASK_STATE_WORKING', { fencingToken })
        b.emitArtifact(spaceId, taskId, { artifactId: 'out-1', parts: [{ text: 'hello ' }] }, { fencingToken, append: false })
        b.emitArtifact(
          spaceId,
          taskId,
          { artifactId: 'out-1', parts: [{ text: 'world' }] },
          { fencingToken, append: true, lastChunk: true },
        )
        b.transitionStatus(spaceId, taskId, 'TASK_STATE_COMPLETED', { fencingToken })
      },
    })
    activeBridges.push(bridge)
    const cardRef: { current: A2aAgentCard } = { current: makeBaseCard('http://127.0.0.1') }
    const srv = await startServer(createA2aHttpHandler({
      get publicCard() { return cardRef.current },
      bridge,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(srv)
    cardRef.current = signAgentCardJws(makeBaseCard(srv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })

    const client = createA2aPeerClient({
      peer: {
        baseUrl: srv.baseUrl,
        bearerToken: 'tok-alpha',
        tenant: 'space-a',
        trustedKeys: [{ kid: 'k1', alg: 'EdDSA', publicKey: ed.publicKey }],
      },
    })
    const signal = new AbortController().signal

    // Live SendStreamingMessage emits initial task + status + chunked artifact updates + terminal status.
    const streamed = await client.streamMessage('peer', { text: 'stream it' }, { signal, messageId: 'm-stream' })
    expect(streamed.reconciledTask).toBeUndefined()
    expect(streamed.events.map(ev => Object.keys(ev)[0])).toEqual([
      'task',
      'statusUpdate',
      'artifactUpdate',
      'artifactUpdate',
      'statusUpdate',
    ])
    const taskId = streamed.events[0]!.task!.id
    const assembled = await client.getTask('peer', taskId, signal)
    expect(assembled.artifacts?.[0]?.parts).toEqual([{ text: 'hello ' }, { text: 'world' }])

    // SubscribeToTask on live task emits current task FIRST, then live updates until terminal close.
    const liveBridge = createA2aTaskBridge({ targetResident: TARGET_RESIDENT })
    activeBridges.push(liveBridge)
    const liveCardRef: { current: A2aAgentCard } = { current: makeBaseCard('http://127.0.0.1') }
    const liveSrv = await startServer(createA2aHttpHandler({
      get publicCard() { return liveCardRef.current },
      bridge: liveBridge,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(liveSrv)
    liveCardRef.current = signAgentCardJws(makeBaseCard(liveSrv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })

    const created = await liveBridge.sendMessage(
      { principalId: 'user-a', spaceId: 'space-a' },
      { message: { messageId: 'm-live', role: 'ROLE_USER', parts: [{ text: 'watch me' }] } },
    )
    const subPromise = fetch(`${liveSrv.baseUrl}/space-a/tasks/${created.id}:subscribe`, {
      headers: { authorization: 'Bearer tok-alpha', [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION },
    }).then(r => r.text())

    // Wait briefly so the subscription attaches, then transition to working -> completed.
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(liveBridge.transitionStatus('space-a', created.id, 'TASK_STATE_WORKING')).toBe(true)
    expect(liveBridge.transitionStatus('space-a', created.id, 'TASK_STATE_COMPLETED')).toBe(true)
    const subFrames = parseA2aSseStream(await subPromise)
    expect(subFrames[0]?.task?.id).toBe(created.id)
    expect(subFrames.at(-1)?.statusUpdate?.status.state).toBe('TASK_STATE_COMPLETED')

    // Dropped mid-stream TCP response reconciles via GetTask without resending message:stream.
    let streamPosts = 0
    let getCalls = 0
    const dropSrv = await startServer((req, res) => {
      if (req.url === A2A_WELL_KNOWN_AGENT_CARD_PATH) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(dropCard))
        return
      }
      if (req.url === '/space-a/message:stream' && req.method === 'POST') {
        streamPosts += 1
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ task: { id: 'drop-1', contextId: 'c1', status: { state: 'TASK_STATE_WORKING' } } })}\n\n`)
        res.end()
        return
      }
      if (req.url === '/space-a/tasks/drop-1' && req.method === 'GET') {
        getCalls += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'drop-1', contextId: 'c1', status: { state: 'TASK_STATE_COMPLETED' } }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    activeServers.push(dropSrv)
    const dropCard = signAgentCardJws(makeBaseCard(dropSrv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })
    const dropClient = createA2aPeerClient({
      drop: {
        baseUrl: dropSrv.baseUrl,
        bearerToken: 'tok-alpha',
        tenant: 'space-a',
        trustedKeys: [{ kid: 'k1', alg: 'EdDSA', publicKey: ed.publicKey }],
      },
    })
    const recovered = await dropClient.streamMessage('drop', { text: 'once' }, { signal, messageId: 'm-drop' })
    expect(streamPosts).toBe(1)
    expect(getCalls).toBe(1)
    expect(recovered.reconciledTask?.status.state).toBe('TASK_STATE_COMPLETED')
  })

  it('supports JSON-RPC 2.0 methods, extended card gating, push webhook CRUD, and HMAC replay defense', async () => {
    const { ed } = makeKeys()
    const tokens = new Map<string, A2aAuthPrincipal>([
      ['tok-alpha', { principalId: 'user-a', spaceId: 'space-a' }],
    ])

    // Push disabled rejects inline config before storing a task or dedupe entry.
    const disabledBridge = createA2aTaskBridge({ targetResident: TARGET_RESIDENT, pushNotificationsEnabled: false })
    activeBridges.push(disabledBridge)
    await expect(disabledBridge.sendMessage(
      { principalId: 'user-a', spaceId: 'space-a' },
      {
        message: { messageId: 'm-push-off', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
        configuration: { taskPushNotificationConfig: { url: 'https://hooks.example.org/a2a' } },
      },
    )).rejects.toMatchObject({ code: A2A_ERROR_CODES.PUSH_NOTIFICATION_NOT_SUPPORTED })
    expect(disabledBridge.listTasks({ principalId: 'user-a', spaceId: 'space-a' }).totalSize).toBe(0)

    // Unconfigured extended card returns -32007.
    const noExtCardRef: { current: A2aAgentCard } = { current: makeBaseCard('http://127.0.0.1') }
    const noExtSrv = await startServer(createA2aHttpHandler({
      get publicCard() { return noExtCardRef.current },
      bridge: disabledBridge,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(noExtSrv)
    noExtCardRef.current = signAgentCardJws(makeBaseCard(noExtSrv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })
    const noExtRes = await postJson(`${noExtSrv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 1,
      method: 'GetExtendedAgentCard',
      params: {},
    }, { authorization: 'Bearer tok-alpha' })
    expect(noExtRes.status).toBe(400)
    expect((noExtRes.json['error'] as { code: number }).code).toBe(A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED)

    // Push enabled with loopback opt-in + extended card configured + full JSON-RPC CRUD.
    const bridge = createA2aTaskBridge({
      targetResident: TARGET_RESIDENT,
      pushNotificationsEnabled: true,
      allowLoopbackPushHttp: true,
    })
    activeBridges.push(bridge)
    const cardRef: { publicCard: A2aAgentCard; extendedCard: A2aAgentCard } = {
      publicCard: makeBaseCard('http://127.0.0.1'),
      extendedCard: makeBaseCard('http://127.0.0.1'),
    }
    const srv = await startServer(createA2aHttpHandler({
      get publicCard() { return cardRef.publicCard },
      get extendedCard() { return cardRef.extendedCard },
      bridge,
      authenticate: token => tokens.get(token),
    }))
    activeServers.push(srv)
    cardRef.publicCard = signAgentCardJws(makeBaseCard(srv.baseUrl), ed.privateKey, { kid: 'k1', alg: 'EdDSA' })
    cardRef.extendedCard = signAgentCardJws(
      makeBaseCard(srv.baseUrl, { description: 'Extended card' }),
      ed.privateKey,
      { kid: 'k1', alg: 'EdDSA' },
    )

    const extRes = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'ext',
      method: 'GetExtendedAgentCard',
    }, { authorization: 'Bearer tok-alpha' })
    expect(extRes.status).toBe(200)
    expect((extRes.json['result'] as A2aAgentCard).description).toBe('Extended card')

    const sendRes = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'send',
      method: 'SendMessage',
      params: { message: { messageId: 'rpc-m1', role: 'ROLE_USER', parts: [{ text: 'rpc hello' }] } },
    }, { authorization: 'Bearer tok-alpha' })
    expect(sendRes.status).toBe(200)
    const taskId = ((sendRes.json['result'] as { task: A2aTask }).task).id

    const createPush = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'p1',
      method: 'CreateTaskPushNotificationConfig',
      params: { taskId, url: 'http://127.0.0.1:9999/hook' },
    }, { authorization: 'Bearer tok-alpha' })
    expect(createPush.status).toBe(200)
    const cfgId = (createPush.json['result'] as { id: string }).id

    const listPush = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'p2',
      method: 'ListTaskPushNotificationConfigs',
      params: { taskId },
    }, { authorization: 'Bearer tok-alpha' })
    expect((listPush.json['result'] as { configs: unknown[] }).configs).toHaveLength(1)

    const getPush = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'p3',
      method: 'GetTaskPushNotificationConfig',
      params: { taskId, id: cfgId },
    }, { authorization: 'Bearer tok-alpha' })
    expect((getPush.json['result'] as { id: string }).id).toBe(cfgId)

    const delPush = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'p4',
      method: 'DeleteTaskPushNotificationConfig',
      params: { taskId, id: cfgId },
    }, { authorization: 'Bearer tok-alpha' })
    expect(delPush.status).toBe(200)

    const badRpc = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '1.0',
      id: 'bad',
      method: 'SendMessage',
    }, { authorization: 'Bearer tok-alpha' })
    expect(badRpc.status).toBe(400)
    expect((badRpc.json['error'] as { code: number }).code).toBe(A2A_ERROR_CODES.INVALID_REQUEST)

    const unknownMethod = await postJson(`${srv.baseUrl}/space-a`, {
      jsonrpc: '2.0',
      id: 'u',
      method: 'NotAMethod',
    }, { authorization: 'Bearer tok-alpha' })
    expect(unknownMethod.status).toBe(404)
    expect((unknownMethod.json['error'] as { code: number }).code).toBe(A2A_ERROR_CODES.METHOD_NOT_FOUND)

    // Webhook URL policy (incl. SSRF private/link-local/metadata blocking on HTTPS, DEF-A04-03) & HMAC replay defense.
    expect(() => { assertValidPushWebhookUrl('https://hooks.example.org/cb') }).not.toThrow()
    expect(() => { assertValidPushWebhookUrl('https://fcdn.example.com/hook') }).not.toThrow()
    expect(() => { assertValidPushWebhookUrl('http://hooks.example.org/cb') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('http://127.0.0.1:8080/cb', false) }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('http://127.0.0.1:8080/cb', true) }).not.toThrow()
    expect(() => { assertValidPushWebhookUrl('https://127.0.0.1/hook', false) }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://169.254.169.254/latest/meta-data/') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://10.0.0.1/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://192.168.1.1/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://172.16.0.1/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://[fd00::1]/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://[fe80::1]/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://[::ffff:127.0.0.1]/hook', false) }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://[::ffff:169.254.169.254]/hook') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://user:pass@hooks.example.org/cb') }).toThrow(A2aProtocolError)
    expect(() => { assertValidPushWebhookUrl('https://hooks.example.org/cb#frag') }).toThrow(A2aProtocolError)

    const verifier = createPushWebhookVerifier({ maxSkewSeconds: 60, maxNonces: 4 })
    const nowMs = 1_700_000_000_000
    const ts = Math.floor(nowMs / 1000)
    const body = '{"task":"done"}'
    const sig = signPushWebhook('whsec', ts, 'nonce-1', body)
    expect(() => {
      verifier.verify({
        secret: 'whsec',
        timestampHeader: String(ts),
        nonceHeader: 'nonce-1',
        signatureHeader: sig,
        body,
        nowMs,
      })
    }).not.toThrow()
    // Replay rejected.
    expect(() => {
      verifier.verify({
        secret: 'whsec',
        timestampHeader: String(ts),
        nonceHeader: 'nonce-1',
        signatureHeader: sig,
        body,
        nowMs,
      })
    }).toThrow(/already accepted/u)
    // Skew rejected.
    expect(() => {
      verifier.verify({
        secret: 'whsec',
        timestampHeader: String(ts - 120),
        nonceHeader: 'nonce-2',
        signatureHeader: signPushWebhook('whsec', ts - 120, 'nonce-2', body),
        body,
        nowMs,
      })
    }).toThrow(/skew/u)
    // Wrong signature rejected.
    expect(() => {
      verifier.verify({
        secret: 'whsec',
        timestampHeader: String(ts),
        nonceHeader: 'nonce-3',
        signatureHeader: '0'.repeat(64),
        body,
        nowMs,
      })
    }).toThrow(/mismatch/u)

    // dispose releases listeners cleanly without throwing.
    const subSpy = vi.fn()
    bridge.subscribeToTask({ principalId: 'user-a', spaceId: 'space-a' }, taskId, subSpy)
    bridge.dispose()
    expect(bridge.transitionStatus('space-a', taskId, 'TASK_STATE_WORKING')).toBe(false)
    expect(subSpy).not.toHaveBeenCalled()
  })

  it('suppresses post-cancel continuation history, events, and onDispatch when canceled mid-await', async () => {
    const principal: A2aAuthPrincipal = { principalId: 'user-a', spaceId: 'space-a' }
    const fakeBus = makeFakeBus()
    let releaseSend!: () => void
    let enteredSend!: () => void
    const sendStarted = new Promise<void>((resolve) => { enteredSend = resolve })
    const sendGate = new Promise<void>((resolve) => { releaseSend = resolve })
    let blockNextSend = false
    const wrappedBus: typeof fakeBus.bus = {
      ...fakeBus.bus,
      send: async (...args) => {
        if (blockNextSend) {
          blockNextSend = false
          enteredSend()
          await sendGate
        }
        return await fakeBus.bus.send(...args)
      },
    }
    const onDispatch = vi.fn((event: { spaceId: string; taskId: string; fencingToken: FencingToken; bridge: A2aTaskBridge }) => {
      event.bridge.transitionStatus(event.spaceId, event.taskId, 'TASK_STATE_WORKING', { fencingToken: event.fencingToken })
    })
    const bridge = createA2aTaskBridge({
      bus: wrappedBus,
      targetResident: TARGET_RESIDENT,
      onDispatch,
    })
    activeBridges.push(bridge)

    const initial = await bridge.sendMessage(principal, {
      message: { messageId: 'm-init', role: 'ROLE_USER', parts: [{ text: 'start task' }] },
    })
    expect(initial.status.state).toBe('TASK_STATE_WORKING')
    expect(onDispatch).toHaveBeenCalledTimes(1)

    blockNextSend = true
    const onEvent = vi.fn()
    const continuation = bridge.sendMessage(principal, {
      message: {
        messageId: 'm-cont',
        taskId: initial.id,
        contextId: initial.contextId,
        role: 'ROLE_USER',
        parts: [{ text: 'continue after cancel' }],
      },
    }, { onEvent })

    await sendStarted
    const canceled = bridge.cancelTask(principal, initial.id)
    expect(canceled.status.state).toBe('TASK_STATE_CANCELED')
    releaseSend()

    await expect(continuation).rejects.toMatchObject({ code: A2A_ERROR_CODES.TASK_NOT_CANCELABLE })
    expect(onDispatch).toHaveBeenCalledTimes(1)
    expect(onEvent).not.toHaveBeenCalled()
    const after = bridge.getTask(principal, initial.id)
    expect(after.status.state).toBe('TASK_STATE_CANCELED')
    expect(after.history?.map(m => m.messageId)).toEqual(['m-init'])
  })
})
