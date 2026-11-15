import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { A2aError, A2aPeers, type Config, type PeerAuthorizer } from '../src/index.ts'

const config: Pick<Config, 'peers' | 'peerTimeoutMs' | 'peerMaxResponseBytes'> = {
  peers: [
    { name: 'open', url: 'https://open.example.com/rpc' },
    { name: 'secured', url: 'https://secured.example.com/rpc', bearerTokenEnv: 'PEER_TOKEN' },
  ],
  peerTimeoutMs: 1_000,
  peerMaxResponseBytes: 2_000,
}

const task = {
  id: 'remote-1',
  contextId: 'ctx-1',
  status: { state: 'TASK_STATE_COMPLETED', timestamp: '2026-11-13T10:00:00Z', message: { parts: [{ text: 'done' }, { url: 'https://x.test/f' }] } },
  artifacts: [{ artifactId: 'a1', parts: [{ text: 'answer' }, { data: { n: 1 } }] }],
  history: [
    { messageId: 'h1', role: 'ROLE_USER', parts: [{ text: 'question' }] },
    { messageId: 'h2', role: 'ROLE_AGENT', parts: [{ text: 'reply' }] },
  ],
}

interface Seen { url: string; init: RequestInit }

function fakeFetch(respond: (seen: Seen) => Response | Promise<Response>, seen: Seen[] = []): typeof fetch {
  return ((url: string, init: RequestInit) => {
    seen.push({ url, init })
    return Promise.resolve(respond({ url, init }))
  }) as typeof fetch
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function client(fetchImpl: typeof fetch, env: Record<string, string | undefined> = { PEER_TOKEN: 'secret-token' }): A2aPeers {
  return new A2aPeers(config, { fetch: fetchImpl, env, createId: () => 'msg-1' })
}

describe('A2aPeers', () => {
  it('sends a message with the A2A version and bearer token, and marks the result untrusted', async () => {
    const seen: Seen[] = []
    const peers = client(fakeFetch(() => json({ jsonrpc: '2.0', id: 1, result: { task } }), seen))
    const result = await peers.sendMessage('secured', { text: 'hello', taskId: 't', contextId: 'c' })
    expect(result.trust).toBe('untrusted')
    expect(result.task).toMatchObject({
      id: 'remote-1',
      contextId: 'ctx-1',
      status: { state: 'TASK_STATE_COMPLETED', message: { parts: [{ text: 'done' }] } },
      artifacts: [{ artifactId: 'a1', parts: [{ text: 'answer' }] }],
      history: [{ role: 'ROLE_USER' }, { role: 'ROLE_AGENT' }],
    })
    const request = seen[0]!
    expect(request.url).toBe('https://secured.example.com/rpc')
    expect(request.init.redirect).toBe('error')
    expect(request.init.signal).toBeInstanceOf(AbortSignal)
    expect(request.init.headers).toMatchObject({ authorization: 'Bearer secret-token', 'a2a-version': '1.0' })
    expect(JSON.parse(request.init.body as string)).toEqual({
      jsonrpc: '2.0', id: 1, method: 'SendMessage',
      params: {
        message: { messageId: 'msg-1', role: 'ROLE_USER', parts: [{ text: 'hello', mediaType: 'text/plain' }], taskId: 't', contextId: 'c' },
        configuration: { returnImmediately: true },
      },
    })
  })

  it('reads and cancels tasks, accepting a bare task result and no token for an open peer', async () => {
    const seen: Seen[] = []
    const peers = client(fakeFetch(() => json({ jsonrpc: '2.0', id: 1, result: { id: 'r', contextId: 'c', status: { state: 'TASK_STATE_WORKING' } } }), seen))
    expect((await peers.getTask('open', 'r')).task).toMatchObject({ id: 'r', status: { state: 'TASK_STATE_WORKING', timestamp: '' } })
    expect((await peers.cancelTask('open', 'r')).task.status.message).toBeUndefined()
    expect(JSON.parse(seen[0]!.init.body as string)).toMatchObject({ method: 'GetTask', params: { id: 'r' } })
    expect(JSON.parse(seen[1]!.init.body as string)).toMatchObject({ method: 'CancelTask' })
    expect(seen[0]!.init.headers).not.toHaveProperty('authorization')
    const caller = AbortSignal.abort()
    const aborted = client(fakeFetch((request) => {
      expect(request.init.signal?.aborted).toBe(true)
      return json({ jsonrpc: '2.0', id: 1, result: { task } })
    }, seen))
    await aborted.sendMessage('open', { text: 'x' }, { signal: caller })
    const defaults = new A2aPeers(config, { fetch: fakeFetch(() => json({ jsonrpc: '2.0', id: 1, result: { task } })), env: {} })
    expect((await defaults.sendMessage('open', { text: 'x' })).task.id).toBe('remote-1')
  })

  it.each<[string, () => Response | Promise<Response>, string, string]>([
    ['a non-2xx status', () => json({}, 503), 'peer-rejected', 'HTTP 503'],
    ['a JSON-RPC error', () => json({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'no such task '.repeat(40) } }), 'peer-rejected', '-32001'],
    ['non-JSON text', () => new Response('<html>'), 'peer-response-invalid', 'did not return JSON'],
    ['an empty body', () => new Response(null, { status: 200 }), 'peer-response-invalid', 'did not return JSON'],
    ['a malformed task', () => json({ jsonrpc: '2.0', id: 1, result: { task: { id: 'x' } } }), 'peer-response-invalid', 'malformed'],
    ['an unknown task state', () => json({ jsonrpc: '2.0', id: 1, result: { task: { ...task, status: { state: 'TASK_STATE_UNSPECIFIED' } } } }), 'peer-response-invalid', 'malformed'],
    ['neither result nor error', () => json({ jsonrpc: '2.0', id: 1 }), 'peer-response-invalid', 'neither'],
    ['an oversize body', () => new Response('x'.repeat(5_000)), 'peer-response-invalid', 'over 2000 bytes'],
  ])('refuses %s', async (_label, respond, code, message) => {
    const peers = client(fakeFetch(respond))
    const failure = await peers.getTask('open', 'r').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(A2aError)
    expect(failure).toMatchObject({ code })
    expect((failure as Error).message).toContain(message)
  })

  it('refuses an unknown peer, a missing token, and an unreachable peer without leaking the token', async () => {
    const unreachable = client(fakeFetch(() => { throw new TypeError('connect ECONNREFUSED') }))
    await expect(unreachable.getTask('nobody', 'r')).rejects.toMatchObject({ code: 'peer-unknown' })
    await expect(client(fakeFetch(() => json({})), {}).getTask('secured', 'r')).rejects.toMatchObject({ code: 'peer-credential-missing' })
    await expect(client(fakeFetch(() => json({})), { PEER_TOKEN: '' }).getTask('secured', 'r')).rejects.toMatchObject({ code: 'peer-credential-missing' })
    const failure = await unreachable.getTask('secured', 'r').then(() => undefined, (error: unknown) => error instanceof Error ? error : undefined)
    expect(failure).toMatchObject({ code: 'peer-unreachable' })
    expect(failure?.message).not.toContain('secret-token')
    const odd = client(fakeFetch(() => { throw 'string failure' }))
    expect(await odd.getTask('open', 'r').catch((error: unknown) => (error as Error).message)).toContain('(failure)')
  })

  it('times out a peer that does not answer', async () => {
    const slow = ((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => { reject(new Error('aborted')) })
    })) as typeof fetch
    const peers = new A2aPeers({ ...config, peerTimeoutMs: 20 }, { fetch: slow, env: {} })
    await expect(peers.getTask('open', 'r')).rejects.toMatchObject({ code: 'peer-unreachable' })
  })

  it('reports a response body that fails while it is read as peer-unreachable', async () => {
    const broken = new ReadableStream<Uint8Array>({ pull: () => { throw new Error('secret stream detail') } })
    const failure = await client(fakeFetch(() => new Response(broken))).getTask('open', 'r').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(A2aError)
    expect(failure).toMatchObject({ code: 'peer-unreachable' })
    expect((failure as Error).message).not.toContain('secret')
  })

  it('sends no request when the authorizer denies the call', async () => {
    const seen: Seen[] = []
    const asked: unknown[] = []
    const authorize: PeerAuthorizer = (request) => {
      asked.push(request)
      return request.operation === 'GetTask' ? undefined : 'capped'
    }
    const peers = new A2aPeers(config, {
      fetch: fakeFetch(() => json({ jsonrpc: '2.0', id: 1, result: { task } }), seen), env: {}, authorize,
    })
    const actor = ResidentId('ada')
    await expect(peers.sendMessage('open', { text: 'x' }, { actor })).rejects.toMatchObject({ code: 'peer-denied' })
    await expect(peers.cancelTask('open', 'r', { actor })).rejects.toMatchObject({ code: 'peer-denied' })
    expect(seen).toHaveLength(0)
    await peers.getTask('open', 'r', { actor })
    expect(seen).toHaveLength(1)
    expect(asked[0]).toEqual({ peer: 'open', operation: 'SendMessage', actor })
  })
})
