import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { authenticate, createRequestHandler, verifyAgentCard, type AgentCard, type JsonRpcResponse } from '../src/index.ts'
import { CALLERS, rpc, setup, TOKENS, userMessage, writeKeyFile, type A2aHarness } from './harness.ts'
import { createPublicKey } from 'node:crypto'

function base(h: A2aHarness): string {
  return `http://127.0.0.1:${h.runtime!.address!.port}`
}

function post(
  h: A2aHarness,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  token: string | null = TOKENS.alice,
): Promise<Response> {
  return fetch(`${base(h)}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...token === null ? {} : { authorization: `Bearer ${token}` }, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

describe('authenticate', () => {
  it('matches exactly one configured token and nothing else', () => {
    expect(authenticate(`Bearer ${TOKENS.alice}`, CALLERS)).toEqual({ id: 'alice' })
    expect(authenticate(`Bearer ${TOKENS.bob}`, CALLERS)).toEqual({ id: 'bob' })
    expect(authenticate(`Bearer ${TOKENS.alice}x`, CALLERS)).toBeUndefined()
    expect(authenticate(TOKENS.alice, CALLERS)).toBeUndefined()
    expect(authenticate('bearer ' + TOKENS.alice, CALLERS)).toBeUndefined()
    expect(authenticate(`Bearer ${TOKENS.alice} extra`, CALLERS)).toBeUndefined()
    expect(authenticate(undefined, CALLERS)).toBeUndefined()
    expect(authenticate(`Bearer ${TOKENS.alice}`, [])).toBeUndefined()
    expect(authenticate(`Bearer ${TOKENS.alice}`, [{ id: 'dup', tokenSha256: CALLERS[0]!.tokenSha256 }, CALLERS[0]!])).toEqual({ id: 'dup' })
  })
})

describe('HTTP endpoint', () => {
  it('serves JSON-RPC over POST with the caller from the bearer token', async () => {
    const h = await setup()
    const response = await post(h, '/a2a/ada', rpc('SendMessage', { message: userMessage('m1', 'hi') }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as JsonRpcResponse
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 1, result: { task: { status: { state: 'TASK_STATE_WORKING' } } } })
    const mine = await post(h, '/a2a/ada?x=1', rpc('ListTasks', {}), {}, TOKENS.bob)
    expect(await mine.json()).toMatchObject({ result: { totalSize: 0 } })
  })

  it('requires a valid bearer token before revealing anything', async () => {
    const h = await setup()
    for (const token of [null, 'wrong']) {
      const response = await post(h, '/a2a/ada', rpc('ListTasks', {}), {}, token)
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toBe('Bearer')
    }
    const unknownUnauthenticated = await post(h, '/a2a/nobody', rpc('ListTasks', {}), {}, 'wrong')
    expect(unknownUnauthenticated.status).toBe(401)
    expect((await post(h, '/a2a/nobody', rpc('ListTasks', {}))).status).toBe(404)
    expect((await post(h, '/a2a/dormant', rpc('ListTasks', {}))).status).toBe(404)
    expect((await fetch(`${base(h)}/a2a/ada/.well-known/agent-card.json`)).status).toBe(401)
  })

  it('serves the Agent Card to authenticated callers, or to anyone when publicCard is set', async () => {
    const h = await setup()
    const card = await fetch(`${base(h)}/a2a/ada/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKENS.alice}` } })
    expect(card.status).toBe(200)
    expect(await card.json()).toMatchObject({ name: 'Resident ada', supportedInterfaces: [{ url: 'https://agents.example.com/a2a/ada' }] })
    expect((await fetch(`${base(h)}/a2a/eve/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKENS.alice}` } })).status).toBe(404)
    const open = await setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com', publicCard: true } } })
    expect((await fetch(`${base(open)}/a2a/ada/.well-known/agent-card.json`)).status).toBe(200)
    expect((await fetch(`${base(open)}/a2a/nobody/.well-known/agent-card.json`)).status).toBe(404)
  })

  it('signs the served card when a key is configured and the signature verifies', async () => {
    const key = writeKeyFile()
    const h = await setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' }, cardSigning: { keyId: 'k1', privateKeyFile: key.path } } })
    const card = await (await fetch(`${base(h)}/a2a/ada/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKENS.alice}` } })).json() as AgentCard
    expect(verifyAgentCard(card, createPublicKey(key.publicPem))).toBe(true)
    expect(verifyAgentCard({ ...card, description: 'tampered' }, createPublicKey(key.publicPem))).toBe(false)
  })

  it('refuses the wrong method, content type, version, size, and body', async () => {
    const h = await setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com', maxBodyBytes: 200 } } })
    const wrongMethod = await fetch(`${base(h)}/a2a/ada`, { headers: { authorization: `Bearer ${TOKENS.alice}` } })
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('allow')).toBe('POST')
    const cardPost = await fetch(`${base(h)}/a2a/ada/.well-known/agent-card.json`, { method: 'POST', headers: { authorization: `Bearer ${TOKENS.alice}` } })
    expect(cardPost.status).toBe(405)
    expect(cardPost.headers.get('allow')).toBe('GET')
    expect((await post(h, '/a2a/ada', '{}', { 'content-type': 'text/plain' })).status).toBe(415)
    const old = await post(h, '/a2a/ada', rpc('ListTasks', {}), { 'a2a-version': '0.3' })
    expect(await old.json()).toMatchObject({ error: { code: -32009 } })
    const same = await post(h, '/a2a/ada', rpc('ListTasks', {}), { 'a2a-version': '1.0' })
    expect(await same.json()).toMatchObject({ result: { totalSize: 0 } })
    const big = await post(h, '/a2a/ada', JSON.stringify(rpc('SendMessage', { message: userMessage('m', 'x'.repeat(500)) })))
    expect(big.status).toBe(413)
    const bad = await post(h, '/a2a/ada', '{not json')
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: { code: -32700 } })
    const array = await post(h, '/a2a/ada', '[]')
    expect(array.status).toBe(200)
    expect(await array.json()).toMatchObject({ error: { code: -32600 } })
  })

  it('answers 404 outside the base path and for malformed resident segments', async () => {
    const h = await setup()
    for (const path of ['/', '/other/ada', '/a2a', '/a2a/', '/a2a/%E0%A4%A', '/a2a/ada%2Fx', '/a2a//.well-known/agent-card.json']) {
      const response = await fetch(`${base(h)}${path}`, { method: 'POST', headers: { authorization: `Bearer ${TOKENS.alice}` }, body: '{}' })
      expect(response.status).toBe(404)
    }
  })

  it('answers 500 without detail when the gateway throws', async () => {
    const h = await setup()
    h.runtime!.gateway!.dispatch = () => Promise.reject(new Error('secret detail'))
    const response = await post(h, '/a2a/ada', rpc('ListTasks', {}))
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('secret')
  })

  it('destroys the connection when the failure happens after headers were sent', async () => {
    const reported: unknown[] = []
    let destroyed = false
    const handler = createRequestHandler({
      gateway: { isServed: () => { throw new Error('late failure') } } as never,
      server: { basePath: '/a2a' } as never,
      callers: CALLERS,
      report: (error) => { reported.push(error) },
    })
    handler(
      { url: '/a2a/ada', method: 'POST', headers: { authorization: `Bearer ${TOKENS.alice}` } } as never,
      { headersSent: true, destroy: () => { destroyed = true } } as never,
    )
    await new Promise(resolve => setImmediate(resolve))
    expect(destroyed).toBe(true)
    expect(reported).toEqual([new Error('late failure')])
  })
})

describe('plugin lifecycle', () => {
  it('stops listening and refuses calls after the context is disposed', async () => {
    const h = await setup()
    const url = `${base(h)}/a2a/ada`
    const gateway = h.runtime!.gateway!
    await h.ctx.fiber.dispose()
    await expect(fetch(url, { method: 'POST', body: '{}' })).rejects.toThrow()
    expect(await gateway.dispatch({ id: 'alice' }, 'ada', rpc('ListTasks', {}))).toMatchObject({ error: { code: -32603 } })
  })

  it('fails at load when the port is taken and releases the task domain', async () => {
    const blocker = createServer()
    await new Promise<void>(resolve => blocker.listen(0, '127.0.0.1', resolve))
    const port = (blocker.address() as { port: number }).port
    await expect(setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port, publicUrl: 'https://agents.example.com' } } })).rejects.toThrow(/EADDRINUSE/)
    await new Promise<void>(resolve => blocker.close(() => { resolve() }))
  })

  it('fails at load for an exposed resident that is not active or does not exist', async () => {
    await expect(setup({ a2a: { residents: [{ id: 'dormant' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' } } })).rejects.toThrow(/not an active resident/)
    await expect(setup({ a2a: { residents: [{ id: 'ghost' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' } } })).rejects.toThrow(/ghost/)
  })

  it('refuses configuration and requests for a resident Workforce does not allow outside work', async () => {
    const refusal = { reason: 'Resident workforce state is probation.' as string | undefined, reconciling: false }
    const provide = (h: A2aHarness) => {
      h.ctx.provide('workforceAdmission', {
        refusal: () => refusal.reason, reconciling: () => refusal.reconciling,
      } as Partial<Context['workforceAdmission']> as Context['workforceAdmission'])
    }
    await expect(setup({ before: provide })).rejects.toThrow(/not an active resident/)
    refusal.reconciling = true
    const h = await setup({ before: provide })
    const gateway = h.runtime!.gateway!
    const send = () => gateway.dispatch({ id: 'alice' }, 'ada', rpc('SendMessage', { message: userMessage('m1', 'hello') }))
    expect(gateway.agentCard('ada')).toBeUndefined()
    expect(await send()).toHaveProperty('error')
    expect(h.followups).toEqual([])
    refusal.reason = undefined
    expect(gateway.agentCard('ada')).toBeDefined()
    expect(await send()).toHaveProperty('result')
  })

  it('refuses every exposed resident while required Workforce admission is not mounted', async () => {
    const h = await setup({ a2a: { requireWorkforceAdmission: true } })
    const gateway = h.runtime!.gateway!
    const send = () => gateway.dispatch({ id: 'alice' }, 'ada', rpc('SendMessage', { message: userMessage('m1', 'hello') }))
    expect(gateway.agentCard('ada')).toBeUndefined()
    expect(await send()).toHaveProperty('error')
    expect(h.followups).toEqual([])
    let refusal: string | undefined = 'Resident workforce state is probation.'
    h.ctx.provide('workforceAdmission', {
      refusal: () => refusal, reconciling: () => false,
    } as Partial<Context['workforceAdmission']> as Context['workforceAdmission'])
    expect(gateway.agentCard('ada')).toBeUndefined()
    refusal = undefined
    expect(await send()).toHaveProperty('result')
  })

  it('requires Workforce admission unless the deployment turns the requirement off', async () => {
    const { Config } = await import('../src/index.ts')
    expect(Config({}).requireWorkforceAdmission).toBe(true)
  })

  it('refuses a resident that budget does not admit', async () => {
    let refusal: string | undefined = 'Resident has no budget account.'
    const h = await setup({ before: (harness) => {
      harness.ctx.provide('budget', { admissionRefusal: () => refusal } as Partial<Context['budget']> as Context['budget'])
    }, a2a: { server: { port: 0, publicUrl: 'https://agents.example.com' } } })
    const gateway = h.runtime!.gateway!
    expect(gateway.agentCard('ada')).toBeUndefined()
    refusal = undefined
    expect(gateway.agentCard('ada')).toBeDefined()
  })

  it('fails at load for an unusable signing key', async () => {
    await expect(setup({ a2a: { residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' }, cardSigning: { keyId: 'k', privateKeyFile: '/no/such/key.pem' } } })).rejects.toThrow(/cannot be read/)
  })

  it('runs without a server when only peers are configured', async () => {
    const h = await setup({ a2a: { residents: [], callers: [], server: undefined, peers: [{ name: 'p', url: 'https://peer.example.com/rpc' }] } })
    expect(h.runtime).toMatchObject({ gateway: undefined, address: undefined })
    expect(typeof h.ctx.a2aPeers.sendMessage).toBe('function')
  })

  it('rejects a conflicting config at load', async () => {
    await expect(setup({ a2a: { residents: [{ id: 'ada' }], callers: [], server: undefined } })).rejects.toThrow(/need a server/)
  })
})

describe('module entry', () => {
  it('starts a peers-only adapter on the system clock through the default export', async () => {
    const { Context } = await import('@moonweaveai/cordis')
    const module = await import('../src/index.ts')
    const h = await setup({ a2a: false })
    await h.ctx.plugin({ name: module.name, inject: module.inject, Config: module.Config, apply: module.apply }, module.Config({ peers: [{ name: 'p', url: 'https://peer.example.com/rpc' }] }))
    expect(typeof h.ctx.a2aPeers.getTask).toBe('function')
    expect(Context).toBeDefined()
    const served = await setup({ a2a: false })
    await served.ctx.plugin({ name: module.name, inject: module.inject, Config: module.Config, apply: module.apply }, module.Config({
      requireWorkforceAdmission: false, residents: [{ id: 'ada' }], callers: CALLERS, server: { port: 0, publicUrl: 'https://agents.example.com' },
    }))
    expect(typeof served.ctx.a2aPeers.getTask).toBe('function')
    await served.ctx.fiber.dispose()
  })
})

describe('injected transport', () => {
  it('calls peers through the supplied fetch and environment', async () => {
    const seen: string[] = []
    const h = await setup({
      a2a: { residents: [], callers: [], server: undefined, peers: [{ name: 'p', url: 'https://peer.example.com/rpc', bearerTokenEnv: 'TOK' }] },
      plugin: {
        env: { TOK: 'abc' },
        fetch: ((_url: string, init: RequestInit) => {
          seen.push((init.headers as Record<string, string>)['authorization']!)
          return Promise.resolve(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { id: 'r', contextId: 'c', status: { state: 'TASK_STATE_WORKING' } } })))
        }) as typeof fetch,
      },
    })
    await h.ctx.a2aPeers.getTask('p', 'r')
    expect(seen).toEqual(['Bearer abc'])
  })
})
