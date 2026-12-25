import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import {
  createFetchScienceTransport,
  createSciencePackPlugin,
  resolveScienceConfig,
  ScienceConnectorsServiceImpl,
  type ScienceHttpResponse,
  type ScienceTransport,
} from '../src/index.ts'
import { abortableSleep } from '../src/http.ts'
import { loadBundledScienceSkill } from '../src/skills.ts'

const reply = (body: unknown, status = 200): ScienceHttpResponse =>
  ({ status, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)) })

const transport: ScienceTransport = {
  send: (request) => {
    if (request.url.includes('esearch.fcgi')) return Promise.resolve(reply({ esearchresult: { count: '1', idlist: ['42'] } }))
    if (request.url.includes('uniprotkb')) {
      return Promise.resolve(reply({ primaryAccession: 'P69905', sequence: { value: 'MVLSPADK', length: 8 } }))
    }
    if (request.url.includes('clinicaltrials')) return Promise.resolve(reply({ studies: [] }))
    return Promise.resolve(reply({ rcsb_id: '1CRN', struct: { title: 'Crambin' } }))
  },
}

describe('the science model tools', () => {
  it('return each connector result as JSON', async () => {
    const tools: ToolDefinition[] = []
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('tools', { register: (tool: ToolDefinition) => { tools.push(tool); return () => {} }, attestEffect: () => () => {} } as never)
    await ctx.plugin(createSciencePackPlugin({ transport }), { contact: 'tests@example.org' })
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name === name)!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    expect(await run('science_ncbi_search', { db: 'pubmed', term: 'globin', limit: 1 })).toContain('42')
    expect(await run('science_ncbi_search', { db: 'pubmed', term: 'globin' })).toContain('42')
    expect(await run('science_uniprot_entry', { accession: 'P69905' })).toContain('P69905')
    expect(await run('science_pdb_entry', { pdbId: '1CRN' })).toContain('1CRN')
    expect(await run('science_clinical_trials_search', { query: 'anemia', limit: 2 })).toContain('anemia')
    expect(await run('science_clinical_trials_search', { query: 'anemia' })).toContain('anemia')
  })
})

describe('what a caller is told when a science request fails', () => {
  const spec = resolveScienceConfig({ maxRetries: 1, baseBackoffMs: 1, minIntervalMs: { 'rcsb-pdb': 0 } })
  const entry = (answer: ScienceTransport) => new ScienceConnectorsServiceImpl({ spec, transport: answer }).pdbEntry({ pdbId: '1CRN' })

  it('names an unexpected status, and gives up on a rate limit after its retries', async () => {
    await expect(entry({ send: () => Promise.resolve(reply({}, 500)) })).rejects.toMatchObject({ code: 'PACK_SCIENCE_HTTP' })
    await expect(entry({ send: () => Promise.resolve(reply({}, 429)) })).rejects.toMatchObject({ code: 'PACK_SCIENCE_RATE_LIMITED' })
  })

  it('refuses a disabled connector without reaching the network, with the default transport', async () => {
    const service = new ScienceConnectorsServiceImpl({ spec: resolveScienceConfig({ enabledConnectors: ['uniprot'] }) })
    onTestFinished(() => service.dispose())
    await expect(service.pdbEntry({ pdbId: '1CRN' })).rejects.toMatchObject({ code: 'PACK_SCIENCE_CONNECTOR_DISABLED' })
  })

  it('reports a failed fetch, an oversized body and a cancelled wait as coded errors', async () => {
    const request = { method: 'GET', url: 'http://127.0.0.1:1/', headers: {}, signal: new AbortController().signal, maxBytes: 4 } as const
    const offline = createFetchScienceTransport(() => Promise.reject(new TypeError('offline')))
    await expect(offline.send(request)).rejects.toMatchObject({ code: 'PACK_SCIENCE_NETWORK' })
    const large = createFetchScienceTransport(() => Promise.resolve(new Response('too long for it')))
    await expect(large.send(request)).rejects.toMatchObject({ code: 'PACK_SCIENCE_RESPONSE_TOO_LARGE' })
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(abortableSleep(1_000, cancelled.signal)).rejects.toMatchObject({ code: 'PACK_SCIENCE_NETWORK' })
  })
})

describe('a bundled skill file without front matter', () => {
  it('stops the load', () => {
    expect(() => loadBundledScienceSkill(new URL(import.meta.url))).toThrow(/front matter|name, description/)
  })
})
