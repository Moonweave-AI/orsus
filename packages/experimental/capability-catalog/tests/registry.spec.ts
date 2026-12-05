import { describe, expect, it } from 'vitest'
import { CapabilityError, fetchTransport, registrySource, type RegistrySourceOptions } from '../src/index.ts'
import { fixture, recordedRegistry } from './fixtures.ts'

const PAGES = { '': fixture('registry-page-1.json'), c2: fixture('registry-page-2.json') }
const ALLOW = ['io.github.acme/search', 'io.github.acme/broken', 'io.github.acme/old', 'io.github.acme/mail', 'plainname', 'io.github.acme/absent']

function options(overrides: Partial<RegistrySourceOptions> & Pick<RegistrySourceOptions, 'transport'>): RegistrySourceOptions {
  return { url: 'https://registry.example.test', allow: ALLOW, pageSize: 50, maxPages: 5, maxBytes: 1024, ...overrides }
}

async function failureCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  } catch (error: unknown) {
    return error instanceof CapabilityError ? error.code : `unexpected ${String(error)}`
  }
  return undefined
}

describe('registrySource', () => {
  it('builds entries from recorded pages, keeping only allow-listed servers and rejecting bad ones one by one', async () => {
    const { transport, requests } = recordedRegistry(PAGES)
    const reading = await registrySource(options({ transport })).read(new AbortController().signal)
    expect(reading.entries.map(entry => entry.id)).toEqual([
      'mcp-server:io.github.acme/search@1.2.0',
      'mcp-server:io.github.acme/mail@2.0.1',
      'mcp-server:plainname@1.0.0',
    ])
    expect(reading.entries[0]).toEqual({
      id: 'mcp-server:io.github.acme/search@1.2.0',
      kind: 'mcp-server',
      name: 'io.github.acme/search',
      description: 'Search the Acme knowledge base',
      publisher: 'io.github.acme',
      version: '1.2.0',
      digest: `sha256:${'a'.repeat(64)}`,
      permissions: ['runs-in-environment', 'secrets', 'transport:stdio', 'transport:streamable-http'],
      network: ['mcp.acme.example'],
      credentials: ['ACME_API_KEY'],
      costNotes: 'Remote server: its operator sets usage costs.',
    })
    expect(reading.entries[1]).toMatchObject({ digest: undefined, network: ['mail.acme.example'], permissions: ['runs-in-environment', 'transport:sse'], credentials: [] })
    expect(reading.entries[2]).toMatchObject({ publisher: 'plainname', costNotes: '', permissions: ['runs-in-environment', 'transport:stdio'] })
    expect(reading.rejected).toEqual([
      { item: 'io.github.acme/broken', reason: 'invalid server record: version: Invalid input: expected string, received undefined' },
      { item: 'io.github.acme/old', reason: 'registry status is not active' },
      { item: 'page 1 item 5', reason: 'item has no server name' },
    ])
    expect(requests.map(request => new URL(request.url).search)).toEqual(['?limit=50&version=latest', '?limit=50&version=latest&cursor=c2'])
    expect(reading.entries.map(entry => entry.name)).not.toContain('io.github.other/noise')
  })

  it('stops after the page that has every allowed name', async () => {
    const { transport, requests } = recordedRegistry(PAGES)
    const reading = await registrySource(options({ transport, allow: ['io.github.acme/search'] })).read(new AbortController().signal)
    expect(reading.entries).toHaveLength(1)
    expect(requests).toHaveLength(1)
  })

  it('rejects a malformed item shape without reading its server', async () => {
    const { transport } = recordedRegistry({ '': JSON.stringify({ servers: ['text', { server: { name: 5 } }] }) })
    const reading = await registrySource(options({ transport })).read(new AbortController().signal)
    expect(reading.rejected.map(item => item.item)).toEqual(['page 1 item 1', 'page 1 item 2'])
  })

  it('reports an incomplete listing when the page limit ends before the last page', async () => {
    const { transport } = recordedRegistry(PAGES)
    expect(await failureCode(registrySource(options({ transport, maxPages: 1 })).read(new AbortController().signal))).toBe('CAPABILITY_SOURCE_INCOMPLETE')
  })

  it('maps a non-2xx status and a transport failure to UNREACHABLE', async () => {
    const down = recordedRegistry(PAGES, 503)
    expect(await failureCode(registrySource(options({ transport: down.transport })).read(new AbortController().signal))).toBe('CAPABILITY_SOURCE_UNREACHABLE')
    const failing = registrySource(options({ transport: () => Promise.reject(new Error('ECONNRESET 10.0.0.9')) }))
    const error = await failing.read(new AbortController().signal).catch((cause: unknown) => cause)
    expect(error).toMatchObject({ code: 'CAPABILITY_SOURCE_UNREACHABLE', message: 'The MCP registry could not be reached.' })
  })

  it('keeps the size-limit failure of the transport and the abort reason of the caller', async () => {
    const tooLarge = new CapabilityError('The registry response exceeds the configured size limit.', 'CAPABILITY_SOURCE_INVALID')
    expect(await failureCode(registrySource(options({ transport: () => Promise.reject(tooLarge) })).read(new AbortController().signal))).toBe('CAPABILITY_SOURCE_INVALID')
    const controller = new AbortController()
    const timeout = new CapabilityError('slow', 'CAPABILITY_SOURCE_TIMEOUT')
    const source = registrySource(options({ transport: () => { controller.abort(timeout); return Promise.reject(new Error('aborted')) } }))
    expect(await source.read(controller.signal).catch((cause: unknown) => cause)).toBe(timeout)
  })

  it('refuses a body that is not JSON or not a server list', async () => {
    for (const body of ['<html>', '{"servers":"x"}', '[]']) {
      const { transport } = recordedRegistry({ '': body })
      expect(await failureCode(registrySource(options({ transport })).read(new AbortController().signal))).toBe('CAPABILITY_SOURCE_INVALID')
    }
  })
})

describe('fetchTransport', () => {
  const request = (maxBytes: number) => ({ url: 'https://registry.example.test/v0/servers', signal: new AbortController().signal, maxBytes })

  it('reads the status and body through fetch without following redirects', async () => {
    const calls: { url: unknown; init: RequestInit | undefined }[] = []
    const original = globalThis.fetch
    globalThis.fetch = (url, init) => {
      calls.push({ url, init })
      return Promise.resolve(new Response('{"servers":[]}', { status: 200 }))
    }
    try {
      expect(await fetchTransport(request(100))).toEqual({ status: 200, body: '{"servers":[]}' })
    } finally {
      globalThis.fetch = original
    }
    expect(calls[0]?.init?.redirect).toBe('error')
  })

  it('reads an empty body and refuses a body over the limit', async () => {
    const original = globalThis.fetch
    globalThis.fetch = () => Promise.resolve(new Response(null, { status: 204 }))
    try {
      expect(await fetchTransport(request(10))).toEqual({ status: 204, body: '' })
      globalThis.fetch = () => Promise.resolve(new Response('x'.repeat(50)))
      expect(await failureCode(fetchTransport(request(10)))).toBe('CAPABILITY_SOURCE_INVALID')
    } finally {
      globalThis.fetch = original
    }
  })
})
