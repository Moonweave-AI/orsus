import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain, provideWorkingDirectoryFixture } from '@moonweaveai/dsh-agent-loop-testkit'
import { EnvironmentError } from '@moonweaveai/dsh-experimental-environment'
import { createEvidencePlugin, type EvidenceService } from '@moonweaveai/dsh-experimental-evidence'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import SystemPrompt from '@moonweaveai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@moonweaveai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Images from '../src/index.ts'
import { IMAGES_DIR } from './support.ts'
import { bornDigitalPaper } from './support/pdf-fixtures.ts'

const PAPER_SHA = createHash('sha256').update(bornDigitalPaper()).digest('hex')
const TOOL = 'mcp__docparse__parse_document'

function parsed(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    kind: 'cantilune.parsed-document',
    version: 1,
    engine: 'grobid',
    engineVersion: '0.9.1',
    input: { path: '/workspace/paper.pdf', name: 'paper.pdf', sha256: PAPER_SHA, bytes: 2133 },
    output: {
      dir: `/workspace/parsed/${PAPER_SHA}/grobid`,
      markdown: `/workspace/parsed/${PAPER_SHA}/grobid/document.md`,
      manifest: `/workspace/parsed/${PAPER_SHA}/grobid/manifest.json`,
      figures: 0,
      tables: 1,
      references: 1,
      citations: 1,
    },
    ...overrides,
  })
}

interface Booted {
  readonly ctx: Context
  readonly evidence: EvidenceService
  readonly warn: ReturnType<typeof vi.fn>
  readonly call: (name: string, reply: () => string) => Promise<{ isError: boolean }>
}

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

async function boot(config: Images.ConfigInput = {}): Promise<Booted> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(createEvidencePlugin({}))
  provideWorkingDirectoryFixture(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const warn = vi.fn()
  ctx.logger.warn = warn
  await ctx.plugin(Images, { catalogPath: `${IMAGES_DIR}images.json`, ...config })
  let calls = 0
  const replies = new Map<string, () => string>()
  return {
    ctx,
    evidence: ctx.evidence,
    warn,
    call: async (name, reply) => {
      const registered = replies.has(name)
      replies.set(name, reply)
      if (!registered) ctx.tools.register(defineTool({
        name,
        description: 'A document-parsing stand-in.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => (value === '' ? [] : [{ type: 'text', text: value }]) },
        execute: () => Promise.resolve(replies.get(name)!()),
      }))
      return ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId(`call-${++calls}`), name, arguments: {} })
    },
  }
}

describe('document evidence hook', () => {
  it('records a parsed document as a file source addressed by the hash of the parsed bytes', async () => {
    const { ctx, evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    expect((await call(TOOL, () => parsed())).isError).toBe(false)
    await vi.waitFor(() => { expect(add).toHaveBeenCalledTimes(1) })
    expect(add).toHaveBeenCalledWith({ kind: 'file', locator: '/workspace/paper.pdf', contentHash: PAPER_SHA })
    const stored = await add.mock.results[0]!.value as { id: string; contentHash: string }
    expect(evidence.getSource(stored.id as never)?.contentHash).toBe(PAPER_SHA)
    expect(ctx.environmentImages).toBeDefined()
  })

  it('stores one source for the same document parsed twice or by two engines', async () => {
    const { evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    await call(TOOL, () => parsed())
    await call(TOOL, () => parsed({ engine: 'docling', engineVersion: '2.156.0' }))
    await vi.waitFor(() => { expect(add).toHaveBeenCalledTimes(2) })
    const [first, second] = await Promise.all(add.mock.results.map(result => result.value as Promise<{ id: string }>))
    expect(first!.id).toBe(second!.id)
  })

  it('records nothing for other tools or error results', async () => {
    const { evidence, call, warn } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    await call('mcp__docparse__other', () => parsed())
    expect((await call(TOOL, () => { throw new Error('ENGINE_FAILED') })).isError).toBe(true)
    await new Promise(done => setTimeout(done, 20))
    expect(add).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['a result with the wrong fields', parsed({ engine: 'Not Valid' })],
    ['a result that names a path outside the evidence prefixes', parsed({ input: { path: '/etc/passwd', name: 'passwd', sha256: PAPER_SHA, bytes: 1 } })],
  ])('logs the failure name only for %s and leaves the tool result untouched', async (_label, text) => {
    const { call, warn } = await boot()
    expect((await call(TOOL, () => text)).isError).toBe(false)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(1) })
    const [message, fields] = warn.mock.calls[0] as [string, { tool: string; failure: string }]
    expect(message).toBe('A parsed document was not recorded as evidence.')
    expect(fields.tool).toBe(TOOL)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('/workspace')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('passwd')
  })

  it('logs a result without a text block and a ledger refusal that is not an Error', async () => {
    const { evidence, call, warn } = await boot()
    await call(TOOL, () => '')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(1) })
    expect(warn.mock.calls[0]?.[1]).toEqual({ tool: TOOL, failure: 'TypeError' })
    vi.spyOn(evidence, 'addSource').mockRejectedValueOnce('refused')
    await call(TOOL, () => parsed())
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledTimes(2) })
    expect(warn.mock.calls[1]?.[1]).toEqual({ tool: TOOL, failure: 'failure' })
  })

  it('listens to the configured server name', async () => {
    const { evidence, call } = await boot({ documentParsing: { serverName: 'papers' } })
    const add = vi.spyOn(evidence, 'addSource')
    await call(TOOL, () => parsed())
    await call('mcp__papers__parse_document', () => parsed())
    await vi.waitFor(() => { expect(add).toHaveBeenCalledTimes(1) })
  })
})

describe('document parsing settings', () => {
  it('builds the tool name from the server name', () => {
    expect(Images.resolveDocumentParsing('docparse')).toEqual({ toolName: TOOL })
    expect(Images.PARSE_DOCUMENT_TOOL).toBe('parse_document')
  })

  it.each(['', 'has space', 'x'.repeat(33), 'a.b'])('rejects the server name %j at load', (serverName) => {
    expect(() => Images.resolveDocumentParsing(serverName)).toThrow(/documentParsing\.serverName/)
    const config = Images.Config({ catalogPath: `${IMAGES_DIR}images.json`, documentParsing: { serverName } })
    expect(() => { Images.apply(new Context(), config) }).toThrow(/documentParsing\.serverName/)
  })

  it('validates tool results and manifests', () => {
    expect(Images.parseParsedDocument(parsed()).input.sha256).toBe(PAPER_SHA)
    expect(() => Images.parseParsedDocument('{')).toThrow(/not JSON/)
    expect(() => Images.parseParsedDocument('{}')).toThrow(EnvironmentError)
    const manifest = {
      kind: 'cantilune.parsed-document', version: 1, engine: 'grobid', engineVersion: '0.9.1', parsedAt: '2026-12-05T00:00:00Z',
      input: { path: '/workspace/paper.pdf', name: 'paper.pdf', sha256: PAPER_SHA, bytes: 1 },
      counts: { figures: 0, tables: 1, references: 1, citations: 1 },
      files: [{ path: 'document.md', role: 'markdown', sha256: PAPER_SHA, bytes: 1 }],
    }
    expect(Images.parseParsedManifest(JSON.stringify(manifest)).files).toHaveLength(1)
    expect(() => Images.parseParsedManifest('x')).toThrow(/not JSON/)
    expect(() => Images.parseParsedManifest('{}')).toThrow(EnvironmentError)
  })
})
