import { describe, expect, it, vi } from 'vitest'
import { AutomationId, AutomationRunId, createHttpExecutor, resolveConfiguredCredential, type ExternalAction, type ExternalContext } from '../src/index.ts'

const call: ExternalAction = { kind: 'http', method: 'POST', url: 'https://example.com/hook', body: 'ping' }
const mcp: ExternalAction = { kind: 'mcp-call', server: 's', tool: 't', args: {} }

function context(signal = new AbortController().signal): ExternalContext {
  return { ruleId: AutomationId('rule'), runId: AutomationRunId('run'), approver: 'ada', signal }
}

function executor(extra: Partial<Parameters<typeof createHttpExecutor>[0]> = {}) {
  const seen: RequestInit[] = []
  const fetch = ((_input: URL, init: RequestInit) => {
    seen.push(init)
    return Promise.resolve(new Response('pong', { status: 200 }))
  })
  const built = createHttpExecutor({
    allowedHosts: ['example.com'],
    timeoutSeconds: 30,
    maxBodyBytes: 20,
    credentialRef: '',
    fetch,
    resolveCredential: () => Promise.resolve(undefined),
    ...extra,
  })
  return { built, seen }
}

describe('http executor', () => {
  it('sends an allowlisted request and attaches a credential only when one is configured', async () => {
    const plain = executor()
    await expect(plain.built.run(call, context())).resolves.toBe('HTTP 200 pong')
    expect(plain.seen[0]?.redirect).toBe('error')
    expect(plain.seen[0]?.headers).not.toHaveProperty('authorization')
    const https = executor({ allowedHosts: ['Example.COM'] })
    await expect(https.built.run({ ...call, method: 'GET', url: 'https://Example.COM/x', body: undefined }, context())).resolves.toContain('HTTP 200')
    const authed = executor({
      credentialRef: 'hook',
      resolveCredential: () => Promise.resolve('secret-token'),
    })
    await authed.built.run(call, context())
    expect(authed.seen[0]?.headers).toMatchObject({ authorization: 'Bearer secret-token', 'content-type': 'text/plain; charset=utf-8' })
    const jsonCall = executor({ allowedHosts: ['*'], maxBodyBytes: 200 })
    await expect(jsonCall.built.run({
      kind: 'http', method: 'POST', url: 'https://any-api.example.org/send', body: JSON.stringify({ msgtype: 'text', text: { content: 'hi' } }),
    }, context())).resolves.toBe('HTTP 200 pong')
    expect(jsonCall.seen[0]?.headers).toMatchObject({ 'content-type': 'application/json; charset=utf-8' })
    await expect(executor({ allowedHosts: ['example.com'], fetch: ((_url, _init) => Promise.resolve(new Response('no', { status: 503 }))) }).built.run({ kind: 'http', method: 'GET', url: 'http://example.com/x' }, context())).rejects.toThrow(/HTTP 503/)
  })

  it('refuses a bad url, a blocked host, a missing credential, and an oversized body', async () => {
    const { built } = executor()
    await expect(built.run(mcp, context())).rejects.toThrow(/expected an http/)
    await expect(built.run({ ...call, url: 'not a url' }, context())).rejects.toThrow(/not valid/)
    await expect(built.run({ ...call, url: 'https://user:pass@example.com/hook' }, context())).rejects.toThrow(/embed credentials/)
    await expect(built.run({ ...call, url: 'https://:pass@example.com/hook' }, context())).rejects.toThrow(/embed credentials/)
    await expect(built.run({ ...call, url: 'file:///tmp/x' }, context())).rejects.toThrow(/http or https/)
    await expect(built.run({ ...call, url: 'https://other.test/hook' }, context())).rejects.toThrow(/allowlist/)
    await expect(executor({ allowedHosts: [] }).built.run(call, context())).rejects.toThrow(/allowlist/)
    await expect(executor({ credentialRef: 'hook' }).built.run(call, context())).rejects.toThrow(/credential is not available/)
    await expect(executor({ credentialRef: 'hook', resolveCredential: () => Promise.resolve('') }).built.run(call, context())).rejects.toThrow(/credential is not available/)
    await expect(executor({ credentialRef: 'hook', resolveCredential: () => Promise.reject(new Error('vault down')) }).built.run(call, context())).rejects.toThrow(/vault down/)
    await expect(built.run({ ...call, body: 'x'.repeat(21) }, context())).rejects.toThrow(/request body/)
    const aborted = new AbortController()
    aborted.abort()
    await expect(built.run(call, context(aborted.signal))).rejects.toThrow(/uncertain/)
  })

  it('records an abort, a transport failure, and a body that exceeds the limit', async () => {
    const signal = new AbortController()
    const aborting = executor({
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
        signal.abort()
      }),
    })
    await expect(aborting.built.run(call, context(signal.signal))).rejects.toThrow(/uncertain/)
    const broken = executor({ fetch: () => Promise.reject(new Error('offline')) })
    await expect(broken.built.run(call, context())).rejects.toThrow(/offline/)
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Covers a fetch that rejects with a non-Error.
    const strange = executor({ fetch: () => Promise.reject('offline') })
    await expect(strange.built.run(call, context())).rejects.toThrow(/HTTP call failed/)
    const late = new AbortController()
    const after = executor({
      fetch: () => {
        late.abort()
        return Promise.resolve(new Response('pong', { status: 200 }))
      },
    })
    await expect(after.built.run(call, context(late.signal))).rejects.toThrow(/uncertain/)
    const declaredBody = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1)) } })
    const declaredCancel = vi.spyOn(declaredBody, 'cancel')
    const declared = executor({
      fetch: () => {
        const response = new Response(declaredBody, { status: 200 })
        vi.spyOn(response.headers, 'get').mockImplementation(name => name === 'content-length' ? '100' : null)
        return Promise.resolve(response)
      },
    })
    await expect(declared.built.run(call, context())).rejects.toThrow(/response body/)
    expect(declaredCancel).toHaveBeenCalledOnce()
    let cancelled = false
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(30)) },
      cancel() { cancelled = true },
    })
    const streamed = executor({ fetch: () => Promise.resolve(new Response(stream)) })
    await expect(streamed.built.run(call, context())).rejects.toThrow(/response body/)
    expect(cancelled).toBe(true)
    expect(stream.locked).toBe(false)
    const failing = new ReadableStream({ pull(controller) { controller.error(new Error('stream broke')) } })
    const errored = executor({ fetch: () => Promise.resolve(new Response(failing)) })
    await expect(errored.built.run(call, context())).rejects.toThrow(/stream broke/)
    expect(failing.locked).toBe(false)
    const empty = executor({ fetch: () => Promise.resolve(new Response(null, { status: 200 })) })
    await expect(empty.built.run({ kind: 'http', method: 'GET', url: 'https://example.com/x' }, context())).resolves.toBe('HTTP 200 ')
  })
})

describe('credential lookup', () => {
  it('reads a secret and treats anything else as absent', async () => {
    expect(await resolveConfiguredCredential(undefined, 'hook')).toBeUndefined()
    expect(await resolveConfiguredCredential({}, 'hook')).toBeUndefined()
    expect(await resolveConfiguredCredential({ resolve: () => ({ value: '' }) }, 'hook')).toBeUndefined()
    expect(await resolveConfiguredCredential({ resolve: () => ({ value: 1 }) }, 'hook')).toBeUndefined()
    expect(await resolveConfiguredCredential({ resolve: () => 'secret' }, 'hook')).toBeUndefined()
    expect(await resolveConfiguredCredential({ resolve: () => ({ value: 'secret' }) }, 'hook')).toBe('secret')
  })
})
