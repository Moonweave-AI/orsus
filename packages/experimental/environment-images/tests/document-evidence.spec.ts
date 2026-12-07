import { createHash } from 'node:crypto'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain, provideWorkingDirectoryFixture } from '@moonweaveai/cantilune-agent-loop-testkit'
import { EnvironmentError } from '@moonweaveai/cantilune-experimental-environment'
import { ContentHash, createEvidencePlugin, sourceIdOf, type EvidenceService } from '@moonweaveai/cantilune-experimental-evidence'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { defineTool, type ToolExecutionResult } from '@moonweaveai/cantilune-tools'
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
  readonly unloadImages: () => Promise<unknown>
  readonly evidence: EvidenceService
  readonly call: (name: string, reply: () => string, source?: { readonly mcpServer?: string }) => Promise<ToolExecutionResult>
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
  const images = await ctx.plugin(Images, { catalogPath: `${IMAGES_DIR}images.json`, ...config })
  let calls = 0
  const replies = new Map<string, () => string>()
  return {
    ctx,
    unloadImages: () => images.dispose(),
    evidence: ctx.evidence,
    call: async (name, reply, source = { mcpServer: 'docparse' }) => {
      const registered = replies.has(name)
      replies.set(name, reply)
      if (!registered) ctx.tools.register({ ...defineTool({
        name,
        description: 'A document-parsing stand-in.',
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => (value === '' ? [] : [{ type: 'text', text: value }]) },
        execute: () => Promise.resolve(replies.get(name)!()),
      }), ...source })
      return ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId(`call-${++calls}`), name, arguments: {} })
    },
  }
}

describe('document evidence hook', () => {
  it('records a parsed document as a file source addressed by the hash of the parsed bytes', async () => {
    const { ctx, evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    expect((await call(TOOL, () => parsed())).isError).toBe(false)
    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith({ kind: 'file', locator: '/workspace/paper.pdf', contentHash: PAPER_SHA })
    expect(evidence.getSource(sourceIdOf({
      kind: 'file', locator: '/workspace/paper.pdf', contentHash: ContentHash(PAPER_SHA),
    }))?.contentHash).toBe(PAPER_SHA)
    expect(ctx.environmentImages).toBeDefined()
  })

  it('stores one source for the same document parsed twice or by two engines', async () => {
    const { evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    await call(TOOL, () => parsed())
    await call(TOOL, () => parsed({ engine: 'docling', engineVersion: '2.156.0' }))
    expect(add).toHaveBeenCalledTimes(2)
    const [first, second] = await Promise.all(add.mock.results.map(result => result.value as Promise<{ id: string }>))
    expect(first!.id).toBe(second!.id)
  })

  it('records nothing for other tools or error results', async () => {
    const { evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    await call('mcp__docparse__other', () => parsed())
    expect((await call(TOOL, () => { throw new Error('ENGINE_FAILED') })).isError).toBe(true)
    expect(add).not.toHaveBeenCalled()
  })

  it.each([{}, { mcpServer: 'other' }])('ignores a same-named tool with source %j', async (source) => {
    const { evidence, call } = await boot()
    const add = vi.spyOn(evidence, 'addSource')
    expect((await call(TOOL, () => parsed(), source)).isError).toBe(false)
    expect(add).not.toHaveBeenCalled()
  })

  it.each([
    ['text that is not JSON', 'not json'],
    ['a result with the wrong fields', parsed({ engine: 'Not Valid' })],
    ['a result that names a path outside the evidence prefixes', parsed({ input: { path: '/etc/passwd', name: 'passwd', sha256: PAPER_SHA, bytes: 1 } })],
    ['a result without a text block', ''],
  ])('fails visibly for %s without echoing the parse result', async (_label, text) => {
    const { call } = await boot()
    const result = await call(TOOL, () => text)
    expect(result).toMatchObject({ isError: true, error: { message: expect.stringContaining('DOCUMENT_EVIDENCE_FAILED') as string } })
    expect(JSON.stringify(result)).not.toContain('passwd')
  })

  it('awaits evidence recording and turns a ledger refusal into a tool error', async () => {
    const { evidence, call } = await boot()
    const { promise, resolve } = Promise.withResolvers<undefined>()
    const original = evidence.addSource.bind(evidence)
    const add = vi.spyOn(evidence, 'addSource').mockImplementationOnce(async (record) => {
      await promise
      return original(record)
    }).mockRejectedValueOnce(new Error('private ledger diagnostic'))
    let settled = false
    const result = call(TOOL, () => parsed()).finally(() => { settled = true })
    try {
      await vi.waitFor(() => { expect(add).toHaveBeenCalledTimes(1) })
      expect(settled).toBe(false)
    } finally {
      resolve(undefined)
      await result
    }
    expect((await result).isError).toBe(false)
    const refused = await call(TOOL, () => parsed())
    expect(refused).toMatchObject({ isError: true, error: { message: expect.stringContaining('DOCUMENT_EVIDENCE_FAILED') as string } })
    expect(JSON.stringify(refused)).not.toContain('private ledger diagnostic')
  })

  it('requires evidence even when post-execute accepts without delegating', async () => {
    const { ctx, evidence, call } = await boot()
    const report = vi.fn()
    ctx.on('tools/post-execute', (_exec, result) => {
      report()
      return Promise.resolve({
        kind: 'accept',
        content: [...result.content, { type: 'text', text: 'The inbox report could not be stored.' }],
      })
    }, { prepend: true })

    const add = vi.spyOn(evidence, 'addSource')
    const accepted = await call(TOOL, () => parsed())
    expect(accepted.isError).toBe(false)
    expect(accepted.content).toContainEqual({ type: 'text', text: 'The inbox report could not be stored.' })
    expect(report).toHaveBeenCalledOnce()
    expect(add).toHaveBeenCalledExactlyOnceWith({
      kind: 'file', locator: '/workspace/paper.pdf', contentHash: PAPER_SHA,
    })

    add.mockRejectedValueOnce(new Error('private ledger diagnostic'))
    const refused = await call(TOOL, () => parsed())
    expect(refused).toMatchObject({ isError: true, error: { info: { code: 'DOCUMENT_EVIDENCE_FAILED' } } })
    expect(report).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(refused)).not.toContain('private ledger diagnostic')
  })

  it('drains an admitted evidence write when the hook unloads', async () => {
    const { evidence, call, unloadImages } = await boot()
    const finish = Promise.withResolvers<undefined>()
    const writing = Promise.withResolvers<undefined>()
    const original = evidence.addSource.bind(evidence)
    vi.spyOn(evidence, 'addSource').mockImplementationOnce(async (record) => {
      writing.resolve(undefined)
      await finish.promise
      return original(record)
    })
    const result = call(TOOL, () => parsed())
    const unloaded = vi.fn()
    let disposal: Promise<unknown> | undefined
    try {
      await writing.promise
      disposal = unloadImages().then(unloaded)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(unloaded).not.toHaveBeenCalled()
    } finally {
      finish.resolve(undefined)
      await Promise.all([result, disposal])
    }
    expect(unloaded).toHaveBeenCalledOnce()
    expect((await result).isError).toBe(false)
  })

  it('listens to the configured server name', async () => {
    const { evidence, call } = await boot({ documentParsing: { serverName: 'papers' } })
    const add = vi.spyOn(evidence, 'addSource')
    await call(TOOL, () => parsed())
    await call('mcp__papers__parse_document', () => parsed(), { mcpServer: 'papers' })
    expect(add).toHaveBeenCalledTimes(1)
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
