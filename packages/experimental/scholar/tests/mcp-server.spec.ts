/** MCP stdio server: tool list, tool calls over JSON-RPC streams, error reporting, and start-up validation. */

import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { MCP_CONFIG_ENV, startScholarMcpServer } from '../src/mcp-server.ts'
import type { ScholarTransport } from '../src/index.ts'
import { AutoClock, CONTACT, recorded, reply, scripted } from './support/harness.ts'

const replySchema = z.object({
  id: z.number().optional(),
  result: z.object({
    tools: z.array(z.object({ name: z.string(), annotations: z.object({ readOnlyHint: z.boolean().optional() }).optional() })).optional(),
    content: z.array(z.object({ text: z.string() })).optional(),
    isError: z.boolean().optional(),
  }).optional(),
  error: z.object({ message: z.string() }).optional(),
})
type JsonRpcReply = z.infer<typeof replySchema>

const bodySchema = z.object({
  source: z.string().optional(),
  cached: z.boolean().optional(),
  excluded: z.number().optional(),
  papers: z.array(z.object({ title: z.string() })).optional(),
  paper: z.object({ title: z.string() }).optional(),
  openAccess: z.object({ isOpenAccess: z.boolean() }).optional(),
})

/** Parse the JSON text a successful tool call returns. */
function bodyOf(message: JsonRpcReply): z.infer<typeof bodySchema> {
  return bodySchema.parse(JSON.parse(message.result?.content?.[0]?.text ?? '{}'))
}

class Session {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  private nextId = 1
  private readonly lines: AsyncIterator<string>
  private handle: { close(): Promise<void> } | undefined

  private constructor() {
    this.lines = createInterface({ input: this.stdout })[Symbol.asyncIterator]()
  }

  /** Start a server over fresh streams; the clock defaults to a deterministic one and `null` selects the production clock. */
  static async start(
    transport: ScholarTransport | undefined,
    env: Record<string, string | undefined>,
    clock: AutoClock | null = new AutoClock(),
  ): Promise<Session> {
    const session = new Session()
    const { stdin, stdout } = session
    session.handle = await startScholarMcpServer({ env, stdin, stdout, transport, clock: clock ?? undefined })
    return session
  }

  async request(method: string, params: unknown): Promise<JsonRpcReply> {
    const id = this.nextId++
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    for (;;) {
      const next = await this.lines.next()
      if (next.done === true) throw new Error('server closed stdout')
      const message = replySchema.parse(JSON.parse(next.value))
      if (message.id === id) return message
    }
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    this.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  }

  async call(name: string, args: Record<string, unknown>): Promise<JsonRpcReply> {
    return await this.request('tools/call', { name, arguments: args })
  }

  async close(): Promise<void> {
    await this.handle?.close()
  }
}

const CONFIG = JSON.stringify({ contact: CONTACT })
let session: Session | undefined

afterEach(async () => {
  await session?.close()
  session = undefined
})

async function open(transport: ScholarTransport | undefined, clock: AutoClock | null = new AutoClock()): Promise<Session> {
  session = await Session.start(transport, { [MCP_CONFIG_ENV]: CONFIG }, clock)
  await session.initialize()
  return session
}

describe('tools', () => {
  it('lists seven read-only tools', async () => {
    const mcp = await open(scripted(() => reply(500)).transport)

    const listed = await mcp.request('tools/list', {})

    expect(listed.result?.tools?.map(tool => tool.name)).toEqual(['scholar_search', 'scholar_lookup', 'scholar_open_access', 'scholar_daily_papers', 'scholar_venue_papers', 'scholar_author_papers', 'scholar_citations'])
    expect(listed.result?.tools?.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true)
  })

  it('searches and answers a repeated search from the in-memory cache', async () => {
    const script = scripted(() => recorded('openalex-search.json'))
    const mcp = await open(script.transport)

    const first = bodyOf(await mcp.call('scholar_search', { source: 'openalex', query: 'attention', limit: 2 }))
    const second = bodyOf(await mcp.call('scholar_search', { source: 'openalex', query: 'attention', limit: 2 }))

    expect(first).toMatchObject({ source: 'openalex', cached: false, excluded: 0 })
    expect(first.papers?.[0]?.title).toBe('Attention Is All You Need')
    expect(second.cached).toBe(true)
    expect(script.seen).toHaveLength(1)
    expect(script.seen[0]!.request.headers['user-agent']).toContain(CONTACT)
  })

  it('looks up, finds open access, and lists daily papers', async () => {
    const script = scripted((_request, url) => {
      if (url.hostname === 'api.unpaywall.org') return recorded('unpaywall.json')
      return url.pathname.includes('daily') ? recorded('huggingface-daily.json') : recorded('crossref-work.json')
    })
    const mcp = await open(script.transport)

    const lookup = bodyOf(await mcp.call('scholar_lookup', { source: 'crossref', id: '10.1038/nature14539' }))
    const access = bodyOf(await mcp.call('scholar_open_access', { doi: '10.1038/nature14539' }))
    const daily = bodyOf(await mcp.call('scholar_daily_papers', { date: '2024-12-02', limit: 1 }))

    expect(lookup.paper?.title).toBe('Deep learning')
    expect(access.openAccess?.isOpenAccess).toBe(true)
    expect(daily.papers).toHaveLength(1)
  })

  it('lists venue, author, and citation papers', async () => {
    const script = scripted((_request, url) => {
      if (url.hostname.includes('openreview')) return recorded('openreview-search.json')
      if (url.pathname.includes('/author/')) return recorded('semantic-scholar-search.json')
      return recorded(url.pathname.endsWith('/references') ? 'semantic-scholar-references.json' : 'semantic-scholar-citations.json')
    })
    const mcp = await open(script.transport)

    const venue = bodyOf(await mcp.call('scholar_venue_papers', { venueId: 'ICLR.cc/2025/Conference', limit: 2 }))
    const author = bodyOf(await mcp.call('scholar_author_papers', { authorId: '1741101', limit: 2 }))
    const cited = bodyOf(await mcp.call('scholar_citations', { paperId: 'ARXIV:1706.03762', direction: 'references', limit: 2 }))

    expect(venue.papers).toBeDefined()
    expect(author.papers).toBeDefined()
    expect(cited.papers).toBeDefined()
    expect(script.seen.map(entry => entry.url.hostname)).toContain(script.seen[0]!.url.hostname)
  })

  it('reports a service failure as a tool error that carries its code but no URL or contact', async () => {
    const mcp = await open(scripted(() => reply(404)).transport)

    const missing = await mcp.call('scholar_lookup', { source: 'openalex', id: 'W1' })

    expect(missing.result?.isError).toBe(true)
    const text = missing.result?.content?.[0]?.text ?? ''
    expect(text).toBe('SCHOLAR_NOT_FOUND: openalex has no such record')
    expect(text).not.toContain(CONTACT)
  })

  it('does not hide an unexpected failure as a service error', async () => {
    const mcp = await open(() => Promise.reject(new Error('disk on fire')))

    const failed = await mcp.call('scholar_search', { source: 'openalex', query: 'x' })

    expect(failed.result?.isError === true || failed.error !== undefined).toBe(true)
    expect(failed.result?.content?.[0]?.text ?? '').not.toMatch(/^SCHOLAR_/)
  })
})

describe('start-up', () => {
  it('starts with the production transport and clock when none is injected', async () => {
    const mcp = await open(undefined, null)
    expect((await mcp.request('tools/list', {})).result?.tools).toHaveLength(7)
  })

  it('refuses to start without configuration', async () => {
    await expect(Session.start(undefined, {})).rejects.toThrow(`${MCP_CONFIG_ENV} must hold the configuration as JSON`)
  })

  it('does not echo configuration text when it is not JSON or does not match the schema', async () => {
    const secretish = `{"contact": "${CONTACT}"`
    await expect(Session.start(undefined, { [MCP_CONFIG_ENV]: secretish })).rejects.toThrow(`${MCP_CONFIG_ENV} is not valid JSON`)
    const mismatch = await Session.start(undefined, { [MCP_CONFIG_ENV]: JSON.stringify({ contact: CONTACT, maxLimit: CONTACT }) }).then(() => '', (error: unknown) => String(error))
    expect(mismatch).toContain(`${MCP_CONFIG_ENV} does not match the scholar plugin configuration`)
    expect(mismatch).not.toContain(CONTACT)
    await expect(Session.start(undefined, { [MCP_CONFIG_ENV]: JSON.stringify({ contact: 'nobody' }) })).rejects.toThrow('"contact" must be an email address')
  })
})
