import { describe, expect, it } from 'vitest'
import { A2aError, assertA2aConfig, Config, httpStatusOf, isLoopbackHost, parseEndpointUrl, type Config as A2aConfig } from '../src/index.ts'

const caller = { id: 'alice', tokenSha256: 'a'.repeat(64) }
const server = { port: 0, publicUrl: 'https://agents.example.com' }

function load(input: Parameters<typeof Config>[0]): A2aConfig {
  const config = Config(input)
  assertA2aConfig(config)
  return config
}

describe('Config', () => {
  it('takes the documented defaults', () => {
    expect(load({})).toMatchObject({
      budgetRef: 'a2a', residents: [], callers: [], maxTextChars: 20_000, maxMessagesPerTask: 100, maxOpenTasksPerCaller: 20,
      defaultPageSize: 20, maxPageSize: 100, peers: [], peerTimeoutMs: 30_000, peerMaxResponseBytes: 1_048_576,
    })
    const full = load({ residents: [{ id: 'ada' }], callers: [caller], server })
    expect(full.server).toMatchObject({ host: '127.0.0.1', basePath: '/a2a', maxBodyBytes: 1_048_576, requestTimeoutMs: 30_000, publicCard: false })
  })

  it('rejects invalid field values when the loader validates', () => {
    expect(() => Config({ maxTextChars: 0 })).toThrow()
    expect(() => Config({ maxMessagesPerTask: 1 })).toThrow()
    expect(() => Config({ callers: [{ id: 'bad id', tokenSha256: caller.tokenSha256 }] })).toThrow()
    expect(() => Config({ callers: [{ id: 'alice', tokenSha256: 'ABC' }] })).toThrow()
    expect(() => Config({ server: { port: 70_000, publicUrl: 'https://x.test' } })).toThrow()
    expect(() => Config({ server: { port: 1, publicUrl: 'https://x.test', basePath: 'a2a' } })).toThrow()
    expect(() => Config({ peers: [{ name: 'p', url: 'https://x.test', bearerTokenEnv: '1BAD' }] })).toThrow()
    expect(() => Config({ budgetRef: '' })).toThrow()
  })
})

describe('assertA2aConfig', () => {
  it('rejects conflicting or unsafe settings with config-invalid', () => {
    const cases: [Parameters<typeof Config>[0], RegExp][] = [
      [{ defaultPageSize: 50, maxPageSize: 10 }, /defaultPageSize/],
      [{ residents: [{ id: 'a' }, { id: 'a' }], callers: [caller], server }, /residents must not repeat/],
      [{ residents: [{ id: 'a' }], callers: [caller, caller], server }, /callers must not repeat/],
      [{ residents: [{ id: 'a' }], callers: [caller, { id: 'bob', tokenSha256: caller.tokenSha256 }], server }, /share a token digest/],
      [{ peers: [{ name: 'p', url: 'https://x.test' }, { name: 'p', url: 'https://y.test' }] }, /peers must not repeat/],
      [{ peers: [{ name: 'p', url: 'http://remote.example.com/rpc' }] }, /https/],
      [{ residents: [{ id: 'a' }] }, /need a server/],
      [{ callers: [caller] }, /need a server/],
      [{ server, callers: [caller] }, /at least one entry in residents/],
      [{ server, residents: [{ id: 'a' }] }, /at least one entry in callers/],
      [{ server: { port: 1, publicUrl: 'https://x.test/path' }, residents: [{ id: 'a' }], callers: [caller] }, /origin/],
      [{ server: { port: 1, publicUrl: 'https://x.test/?q=1' }, residents: [{ id: 'a' }], callers: [caller] }, /origin/],
      [{ server: { port: 1, publicUrl: 'not a url' }, residents: [{ id: 'a' }], callers: [caller] }, /absolute URL/],
    ]
    for (const [input, message] of cases) {
      const attempt = (): void => { assertA2aConfig(Config(input)) }
      expect(attempt).toThrow(A2aError)
      expect(attempt).toThrow(message)
    }
  })

  it('accepts loopback http for peers and the public origin', () => {
    expect(load({ peers: [{ name: 'local', url: 'http://127.0.0.1:9000/rpc' }] }).peers).toHaveLength(1)
    expect(() => load({ server: { port: 1, publicUrl: 'http://localhost:8080' }, residents: [{ id: 'a' }], callers: [caller] })).not.toThrow()
  })
})

describe('endpoint URLs', () => {
  it('requires TLS except on loopback and refuses embedded credentials', () => {
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('[::1]')).toBe(true)
    expect(isLoopbackHost('example.com')).toBe(false)
    expect(() => parseEndpointUrl('ftp://localhost/x', 'f')).toThrow(/https/)
    expect(() => parseEndpointUrl('https://user:pw@example.com/x', 'f')).toThrow(/credentials/)
    expect(() => parseEndpointUrl('https://:pw@example.com/x', 'f')).toThrow(/credentials/)
  })
})

describe('error codes', () => {
  it('maps failures to JSON-RPC codes and HTTP statuses', () => {
    expect(new A2aError('task-not-found', 'x').rpcCode).toBe(-32001)
    expect(new A2aError('peer-rejected', 'x').rpcCode).toBe(-32603)
    expect(httpStatusOf('unauthenticated')).toBe(401)
    expect(httpStatusOf('rate-limited')).toBe(429)
    expect(httpStatusOf('stopped')).toBe(503)
    expect(httpStatusOf('task-not-found')).toBe(200)
  })
})
