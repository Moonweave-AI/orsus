/**
 * Host-side S2-10 docparse MCP PDF extractor tests: engine fallback order (Docling -> MinerU -> GROBID),
 * structured error handling, size/timeout bounds, workspace containment, Markdown parsing, arXiv TeX
 * preference preservation, and Cordis plugin / `ctx.tools` wiring.
 */

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config as EvidenceConfig, createEvidencePlugin } from '@moonweaveai/cantilune-experimental-evidence'
import { SessionId } from '@moonweaveai/cantilune-session'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime, { defineTool } from '@moonweaveai/cantilune-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Config,
  DOCPARSE_DEFAULT_ENGINE_ORDER,
  DOCPARSE_MANIFEST_KIND,
  DOCPARSE_MANIFEST_VERSION,
  DOCPARSE_TOOL_NAME,
  DocparseMcpPdfExtractor,
  LiteratureError,
  createDocparseMcpPdfExtractor,
  createLiteraturePlugin,
  createLocalDocparseWorkspace,
  createToolsDocparseMcpClients,
  extractPaper,
  fetchPdfBytes,
  isDocparseEngine,
  paperKey,
  parseDocparseMarkdown,
  resolveLiteratureSpec,
  type DocparseEngine,
  type DocparseMcpClient,
  type DocparseMcpToolResult,
  type DocparsePdfLimits,
  type DocparseWorkspace,
} from '../src/literature.ts'
import {
  ADA,
  BASE_CONFIG,
  ScholarFake,
  WebFake,
  interventionFake,
  rsaArchive,
  rsaCandidate,
  userModelFake,
} from './support/literature-harness.ts'

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj <<>> endobj\n%%EOF\n')
const PDF_SHA256 = createHash('sha256').update(PDF_BYTES).digest('hex')

const DEFAULT_LIMITS: DocparsePdfLimits = {
  maxPdfBytes: 1_000_000,
  maxMarkdownChars: 200_000,
  fetchTimeoutMs: 5_000,
  parseTimeoutMs: 5_000,
}

const SAMPLE_MARKDOWN = [
  '# Routed Sparse Attention',
  '',
  'Alice Researcher, Bob Scientist',
  '',
  '<!-- page 1 -->',
  '## Abstract',
  '',
  'We propose **Routed Sparse Attention**, improving accuracy by 12.5% on the LongBench benchmark.',
  '',
  '<!-- page 2 -->',
  '## 1 Introduction',
  '',
  'Standard attention scales quadratically with sequence length $n$.',
  '',
  '$$ \\text{Attn}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d}}\\right)V $$',
  '',
  '```python',
  '# Not a heading inside code fence',
  '$$ not_an_equation $$',
  '```',
  '',
  '~~~text',
  '## Not a heading in tilde fence',
  '~~~',
  '',
  '<!-- page 3 -->',
  '## 2 Results',
  '',
  '$$',
  'L = \\sum_{i=1}^{N} \\ell_i',
  '$$',
  '',
  'Our method outperforms [FlashAttention](https://example.invalid/fa) by 4.2% with *lower memory*.',
  '',
  '![Figure 1: Throughput scaling across context lengths.](figures/figure-0001.png)',
  '',
  '![Latency comparison without explicit label](figures/figure-0002.png)',
  '',
  '**Table 1: Accuracy on LongBench reaches 89.4%.** (tables/table-0001.csv)',
  '',
  '*Figure 3: Ablation curve with 4x speedup.*',
].join('\n')

const tempDirs: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function docparseSuccess(engine: DocparseEngine, sha256: string, markdownPath: string, structured = true): DocparseMcpToolResult {
  const payload = {
    kind: DOCPARSE_MANIFEST_KIND,
    version: DOCPARSE_MANIFEST_VERSION,
    engine,
    engineVersion: '1.0.0',
    input: { path: '/workspace/.staging/input.pdf', name: 'input.pdf', sha256, bytes: PDF_BYTES.byteLength },
    output: {
      dir: '/workspace/parsed/run',
      markdown: markdownPath,
      manifest: '/workspace/parsed/run/manifest.json',
      figures: 1,
      tables: 1,
      references: null,
      citations: null,
    },
  }
  return {
    ...(structured ? { structuredContent: payload } : {}),
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  }
}

function docparseError(code: string, message: string): DocparseMcpToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}: ${message}` }],
  }
}

function memoryWorkspace(markdownByPath: ReadonlyMap<string, string>) {
  let stagedCount = 0
  let cleanedCount = 0
  const workspace: DocparseWorkspace = {
    stagePdf: (_bytes, sha256, signal) => {
      signal.throwIfAborted()
      stagedCount += 1
      return Promise.resolve({
        path: `/workspace/.staging/${sha256.slice(0, 12)}.pdf`,
        cleanup: () => {
          cleanedCount += 1
          return Promise.resolve()
        },
      })
    },
    readMarkdown: (path, maxChars, signal) => {
      signal.throwIfAborted()
      const content = markdownByPath.get(path)
      if (content === undefined) return Promise.reject(new LiteratureError('missing markdown', 'LITERATURE_FETCH_FAILED'))
      if (content.length > maxChars) return Promise.reject(new LiteratureError('too large', 'LITERATURE_FETCH_FAILED'))
      return Promise.resolve(content)
    },
  }
  return { workspace, get stagedCount() { return stagedCount }, get cleanedCount() { return cleanedCount } }
}

describe('parseDocparseMarkdown', () => {
  it('parses abstract, page-annotated sections, single- and multi-line display equations, and floats while ignoring code fences', () => {
    const paper = parseDocparseMarkdown(SAMPLE_MARKDOWN, PDF_SHA256)
    expect(paper.format).toBe('pdf')
    expect(paper.contentHash).toBe(PDF_SHA256)
    expect(paper.abstract).toBe('We propose Routed Sparse Attention, improving accuracy by 12.5% on the LongBench benchmark.')
    expect(paper.sections.map(section => [section.title, section.page])).toEqual([
      ['Routed Sparse Attention', undefined],
      ['1 Introduction', 2],
      ['2 Results', 3],
    ])
    expect(paper.sections[1]?.text).toContain('sequence length $n$')
    expect(paper.sections[2]?.text).toContain('FlashAttention')
    expect(paper.equations).toEqual([
      '\\text{Attn}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^\\top}{\\sqrt{d}}\\right)V',
      'L = \\sum_{i=1}^{N} \\ell_i',
    ])
    expect(paper.floats).toEqual([
      { label: 'Figure 1', caption: 'Throughput scaling across context lengths.', page: 3 },
      { label: 'Figure 2', caption: 'Latency comparison without explicit label', page: 3 },
      { label: 'Table 1', caption: 'Accuracy on LongBench reaches 89.4%.', page: 3 },
      { label: 'Figure 3', caption: 'Ablation curve with 4x speedup.', page: 3 },
    ])
  })

  it('handles front matter before headings, repeated abstract paragraphs, nested fences, empty math blocks, unpaged floats, and rejects empty or comment-only Markdown', () => {
    const frontOnly = parseDocparseMarkdown([
      'Lead paragraph before any heading.',
      '',
      '![Figure 1: Unpaged figure](figures/f1.png)',
      '**Table 1: Unpaged table**',
      '*Figure 2: Unpaged italic*',
      '',
      '```md',
      '~~~',
      '```',
      '',
      '$$   $$',
      '$$',
      '$$',
      '',
      '## Abstract',
      '',
      'First part.',
      '',
      '## 1. Abstract',
      '',
      'Second part.',
      '',
      '$$',
      'x=1',
      '$$',
    ].join('\n'), PDF_SHA256)
    expect(frontOnly.sections[0]?.title).toBe('Front matter')
    expect(frontOnly.abstract).toBe('First part. Second part.')
    expect(frontOnly.equations).toEqual(['x=1'])
    expect(frontOnly.floats).toEqual([
      { label: 'Figure 1', caption: 'Unpaged figure' },
      { label: 'Table 1', caption: 'Unpaged table' },
      { label: 'Figure 2', caption: 'Unpaged italic' },
    ])

    const multiOpen = parseDocparseMarkdown('$$ a + b\n+ c $$', PDF_SHA256)
    expect(multiOpen.equations).toEqual(['a + b\n+ c'])

    expect(() => parseDocparseMarkdown('   \n\t  ', PDF_SHA256)).toThrow(LiteratureError)
    expect(() => parseDocparseMarkdown('<!-- page 1 -->\n![](figures/empty.png)\n**Table 1**\n*Figure 1*', PDF_SHA256)).toThrow(LiteratureError)
  })
})

describe('fetchPdfBytes', () => {
  it('downloads valid HTTPS PDF bytes in chunks and rejects invalid URLs, non-HTTPS, bad status, oversized payloads, and non-PDFs', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PDF_BYTES.subarray(0, 6))
        controller.enqueue(PDF_BYTES.subarray(6))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(stream, {
      status: 200,
      headers: { 'content-length': String(PDF_BYTES.byteLength) },
    }))))
    const downloaded = await fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, new AbortController().signal)
    expect(downloaded).toEqual(PDF_BYTES)

    await expect(fetchPdfBytes('not-a-url', 1024, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(fetchPdfBytes('http://papers.example.invalid/a.pdf', 1024, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('not found', { status: 404 }))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(PDF_BYTES, { status: 200, headers: { 'content-length': '999999' } }))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 10, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(new Uint8Array(20), { status: 200 }))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 10, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('<html>not pdf</html>', { status: 200 }))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    const nullBodyResponse = new Response(null, { status: 200 })
    vi.spyOn(nullBodyResponse, 'arrayBuffer').mockResolvedValue(new Uint8Array(20).buffer)
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(nullBodyResponse)))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 10, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    const validNullBody = new Response(null, { status: 200 })
    vi.spyOn(validNullBody, 'arrayBuffer').mockResolvedValue(PDF_BYTES.buffer.slice(PDF_BYTES.byteOffset, PDF_BYTES.byteOffset + PDF_BYTES.byteLength))
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(validNullBody)))
    expect(await fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, new AbortController().signal)).toEqual(PDF_BYTES)

    // Content-length header on a null-body response exercises settleQuietly(undefined).
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 200, headers: { 'content-length': '9999' } }))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 10, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('network down'))))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, new AbortController().signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(() => {
      controller.abort(new Error('cancelled by caller'))
      return Promise.reject(new Error('aborted'))
    }))
    await expect(fetchPdfBytes('https://papers.example.invalid/a.pdf', 1024, controller.signal)).rejects.toThrow('aborted')
  })
})

describe('createLocalDocparseWorkspace', () => {
  it('stages PDFs with cleanup, maps container paths, and blocks path traversal, symlinks, non-files, and oversized Markdown', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scholar-docparse-ws-'))
    const outside = await mkdtemp(join(tmpdir(), 'scholar-docparse-out-'))
    tempDirs.push(dir, outside)

    expect(() => createLocalDocparseWorkspace(dir, { containerWorkspaceDir: 'relative/path' })).toThrow('containerWorkspaceDir')
    expect(() => createLocalDocparseWorkspace(dir, { stagingSubdir: '../escape' })).toThrow('stagingSubdir')

    const ws = createLocalDocparseWorkspace(dir, { containerWorkspaceDir: '/workspace' })
    const signal = new AbortController().signal
    const staged = await ws.stagePdf(PDF_BYTES, PDF_SHA256, signal)
    expect(staged.path).toMatch(/^\/workspace\/\.scholar-pdf-staging\/.+\.pdf$/u)
    await staged.cleanup()

    const parsedDir = join(dir, 'parsed', 'run-1')
    await mkdir(parsedDir, { recursive: true })
    const mdFile = join(parsedDir, 'document.md')
    await writeFile(mdFile, '# Paper\n\nBody text.')
    expect(await ws.readMarkdown('/workspace/parsed/run-1/document.md', 1000, signal)).toBe('# Paper\n\nBody text.')

    // Size bounds (UTF-8 pre-check and UTF-16 length check).
    await expect(ws.readMarkdown('/workspace/parsed/run-1/document.md', 2, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(ws.readMarkdown('/workspace/parsed/run-1/document.md', 10, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    // Traversal, relative path, missing file, directory, and escaping symlink are all refused.
    await expect(ws.readMarkdown('relative.md', 1000, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(ws.readMarkdown('/etc/passwd', 1000, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(ws.readMarkdown('/workspace/parsed/missing.md', 1000, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(ws.readMarkdown('/workspace/parsed/run-1', 1000, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    // Default containerWorkspaceDir (host path) works directly.
    const sameRootWs = createLocalDocparseWorkspace(dir)
    expect(await sameRootWs.readMarkdown(mdFile, 1000, signal)).toBe('# Paper\n\nBody text.')

    const secret = join(outside, 'secret.md')
    await writeFile(secret, 'top secret')
    await symlink(secret, join(parsedDir, 'escape.md'))
    await expect(ws.readMarkdown('/workspace/parsed/run-1/escape.md', 1000, signal)).rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
  })
})

describe('DocparseMcpPdfExtractor', () => {
  it('validates engineOrder and limits up front and recognizes known engines', () => {
    const ws = memoryWorkspace(new Map()).workspace
    expect(isDocparseEngine('docling')).toBe(true)
    expect(isDocparseEngine('unknown')).toBe(false)
    expect(DOCPARSE_DEFAULT_ENGINE_ORDER).toEqual(['docling', 'mineru', 'grobid'])

    expect(() => createDocparseMcpPdfExtractor({ clients: [], workspace: ws, engineOrder: [], limits: DEFAULT_LIMITS })).toThrow('at least one engine')
    expect(() => createDocparseMcpPdfExtractor({ clients: [], workspace: ws, engineOrder: ['docling', 'docling'], limits: DEFAULT_LIMITS })).toThrow('twice')
    expect(() => createDocparseMcpPdfExtractor({ clients: [], workspace: ws, engineOrder: ['bogus' as DocparseEngine], limits: DEFAULT_LIMITS })).toThrow('unknown engine')
    expect(() => createDocparseMcpPdfExtractor({ clients: [], workspace: ws, limits: { ...DEFAULT_LIMITS, maxPdfBytes: 0 } })).toThrow('maxPdfBytes')
    expect(() => createDocparseMcpPdfExtractor({ clients: [], workspace: ws, limits: { ...DEFAULT_LIMITS, parseTimeoutMs: 0 } })).toThrow('parseTimeoutMs')
  })

  it('follows Docling -> MinerU -> GROBID fallback order, validates manifest sha256, and cleans up staged PDFs', async () => {
    const mdPath = '/workspace/parsed/grobid/document.md'
    const ws = memoryWorkspace(new Map([[mdPath, SAMPLE_MARKDOWN]]))
    const tried: DocparseEngine[] = []

    const doclingClient: DocparseMcpClient = {
      engines: ['docling'],
      callTool: (req) => {
        tried.push(req.arguments.engine!)
        return Promise.resolve(docparseError('NO_TEXT_FOUND', 'Docling found no text'))
      },
    }
    const mineruClient: DocparseMcpClient = {
      listTools: () => Promise.resolve([{
        name: DOCPARSE_TOOL_NAME,
        inputSchema: { properties: { engine: { enum: ['mineru'] } } },
      }]),
      callTool: (req) => {
        tried.push(req.arguments.engine!)
        return Promise.resolve(docparseError('ENGINE_TIMEOUT', 'MinerU timed out'))
      },
    }
    const grobidClient: DocparseMcpClient = {
      listTools: () => Promise.resolve([{
        name: DOCPARSE_TOOL_NAME,
        inputSchema: { properties: { engine: { enum: ['grobid'] } } },
      }]),
      callTool: (req) => {
        tried.push(req.arguments.engine!)
        // Exercise text-JSON fallback path (structuredContent omitted).
        return Promise.resolve(docparseSuccess('grobid', PDF_SHA256, mdPath, false))
      },
    }

    const extractor = new DocparseMcpPdfExtractor({
      clients: [
        doclingClient,
        // Duplicate/extra engine declarations are ignored once an earlier client owns the engine.
        { engines: ['docling', 'olmocr'], callTool: () => Promise.reject(new Error('unused duplicate')) },
        mineruClient,
        grobidClient,
        // Wildcard client after all configured engines are claimed is also skipped cleanly.
        { callTool: () => Promise.reject(new Error('unused wildcard')) },
      ],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })

    const paper = await extractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal)
    expect(tried).toEqual(['docling', 'mineru', 'grobid'])
    expect(paper.format).toBe('pdf')
    expect(paper.contentHash).toBe(PDF_SHA256)
    expect(paper.abstract).toContain('Routed Sparse Attention')
    expect(ws.stagedCount).toBe(1)
    expect(ws.cleanedCount).toBe(1)

    // Second call reuses cached `listTools` discovery without re-probing.
    await extractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal)
    expect(ws.cleanedCount).toBe(2)
  })

  it('fails closed with LITERATURE_EXTRACTOR_UNAVAILABLE when no client serves any configured engine', async () => {
    const ws = memoryWorkspace(new Map()).workspace
    const empty = createDocparseMcpPdfExtractor({
      clients: [], workspace: ws, limits: DEFAULT_LIMITS, fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(empty.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_EXTRACTOR_UNAVAILABLE' })

    const mismatchClient: DocparseMcpClient = {
      listTools: () => Promise.resolve([{ name: 'other_tool' }]),
      callTool: () => Promise.reject(new Error('unreachable')),
    }
    const failingProbe: DocparseMcpClient = {
      listTools: () => Promise.reject(new Error('probe failed')),
      callTool: () => Promise.reject(new Error('unreachable')),
    }
    const noMatch = createDocparseMcpPdfExtractor({
      clients: [mismatchClient, failingProbe],
      workspace: ws,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(noMatch.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_EXTRACTOR_UNAVAILABLE' })
  })

  it('short-circuits on fatal input errors and reports structured per-engine failures without leaking URLs', async () => {
    const ws = memoryWorkspace(new Map([['/workspace/parsed/empty.md', '   ']]))
    const calls: DocparseEngine[] = []
    const fatalClient: DocparseMcpClient = {
      callTool: (req) => {
        calls.push(req.arguments.engine!)
        return Promise.resolve(docparseError('INPUT_TOO_LARGE', 'too large'))
      },
    }
    const fatalExtractor = createDocparseMcpPdfExtractor({
      clients: [fatalClient],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    const fatalErr = await fatalExtractor.extract({ url: 'https://secret.example.invalid/token=abc.pdf', route: 'unpaywall' }, new AbortController().signal)
      .then(() => undefined, (error: unknown) => error)
    expect(fatalErr).toBeInstanceOf(LiteratureError)
    expect((fatalErr as LiteratureError).code).toBe('LITERATURE_FETCH_FAILED')
    expect((fatalErr as LiteratureError).message).toContain('docling:INPUT_TOO_LARGE')
    expect((fatalErr as LiteratureError).message).not.toContain('secret.example.invalid')
    expect(calls).toEqual(['docling'])

    // Exercise malformed replies, sha256 mismatch, unreadable markdown, empty markdown, and generic/empty error content.
    const responses: DocparseMcpToolResult[] = [
      { isError: true },
      { isError: true, content: [{ type: 'text', text: 'untagged failure' }] },
      { content: [] },
      { content: [{ type: 'text', text: '{bad json' }] },
      { structuredContent: { kind: 'wrong' } },
      docparseSuccess('docling', '0'.repeat(64), '/workspace/parsed/missing.md'),
      docparseSuccess('mineru', PDF_SHA256, '/workspace/parsed/missing.md'),
      docparseSuccess('grobid', PDF_SHA256, '/workspace/parsed/empty.md'),
    ]
    let index = 0
    const badClient: DocparseMcpClient = {
      listTools: () => Promise.resolve([{
        name: DOCPARSE_TOOL_NAME,
        inputSchema: { properties: { engine: { enum: ['not-an-engine'] } } },
      }]),
      callTool: () => Promise.resolve(responses[index++]!),
    }
    const noEnumClient: DocparseMcpClient = {
      listTools: () => Promise.resolve([{ name: DOCPARSE_TOOL_NAME }]),
      callTool: () => Promise.resolve(docparseError('ENGINE_FAILED', 'no enum client failed')),
    }
    const badExtractor = createDocparseMcpPdfExtractor({
      clients: [badClient, noEnumClient],
      workspace: ws.workspace,
      engineOrder: ['docling', 'mineru', 'grobid', 'olmocr'],
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(badExtractor.extract({ url: 'https://repo.example.invalid/a.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
    await expect(badExtractor.extract({ url: 'https://repo.example.invalid/b.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    // Default fetchPdf option uses fetchPdfBytes.
    const defaultFetcherExtractor = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['docling'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
    })
    await expect(defaultFetcherExtractor.extract({ url: 'http://insecure.example.invalid/a.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })
  })

  it('handles download/staging/parse timeouts and caller aborts cleanly', async () => {
    const ws = memoryWorkspace(new Map())
    const timeoutExtractor = createDocparseMcpPdfExtractor({
      clients: [{
        engines: ['docling'],
        callTool: (_req, sig) => new Promise((_res, rej) => {
          sig.addEventListener('abort', () => { rej(new Error('timed out')) }, { once: true })
        }),
      }],
      workspace: ws.workspace,
      engineOrder: ['docling'],
      limits: { ...DEFAULT_LIMITS, parseTimeoutMs: 10 },
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(timeoutExtractor.extract({ url: 'https://repo.example.invalid/slow.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toThrow('docling:ENGINE_TIMEOUT')

    const downloadTimeout = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['docling'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: ws.workspace,
      engineOrder: ['docling'],
      limits: { ...DEFAULT_LIMITS, fetchTimeoutMs: 10 },
      fetchPdf: (_url, _max, sig) => new Promise((_res, rej) => {
        sig.addEventListener('abort', () => { rej(new Error('slow download')) }, { once: true })
      }),
    })
    await expect(downloadTimeout.extract({ url: 'https://repo.example.invalid/slow.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toThrow('FETCH_TIMEOUT')

    const stageFail = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['docling'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: {
        stagePdf: () => Promise.reject(new Error('disk full')),
        readMarkdown: () => Promise.reject(new Error('unused')),
      },
      engineOrder: ['docling'],
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(stageFail.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    // Caller abort during listTools, download, staging, callTool, and readMarkdown propagates directly;
    // failing cleanup is contained without masking the primary result.
    const probeAbort = new AbortController()
    const probeAbortExtractor = createDocparseMcpPdfExtractor({
      clients: [{
        listTools: () => {
          probeAbort.abort(new Error('probe stopped'))
          return Promise.reject(new Error('probe stopped'))
        },
        callTool: () => Promise.reject(new Error('unused')),
      }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(probeAbortExtractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, probeAbort.signal))
      .rejects.toThrow('probe stopped')

    // Non-timeout download error, LiteratureError download error, and caller abort during download.
    const dlGeneric = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.reject(new Error('plain dl error')),
    })
    await expect(dlGeneric.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'LITERATURE_FETCH_FAILED' })

    const dlLit = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.reject(new LiteratureError('already typed', 'LITERATURE_FETCH_FAILED')),
    })
    await expect(dlLit.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toThrow('already typed')

    const dlAbort = new AbortController()
    const dlAbortExtractor = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => {
        dlAbort.abort(new Error('dl aborted'))
        return Promise.reject(new Error('dl aborted'))
      },
    })
    await expect(dlAbortExtractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, dlAbort.signal))
      .rejects.toThrow('dl aborted')

    // LiteratureError and caller abort during staging.
    const stageLit = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: {
        stagePdf: () => Promise.reject(new LiteratureError('stage typed', 'LITERATURE_FETCH_FAILED')),
        readMarkdown: () => Promise.reject(new Error('unused')),
      },
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(stageLit.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toThrow('stage typed')

    const stageAbort = new AbortController()
    const stageAbortExtractor = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('unused')) }],
      workspace: {
        stagePdf: () => {
          stageAbort.abort(new Error('stage aborted'))
          return Promise.reject(new Error('stage aborted'))
        },
        readMarkdown: () => Promise.reject(new Error('unused')),
      },
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(stageAbortExtractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, stageAbort.signal))
      .rejects.toThrow('stage aborted')

    // Non-timeout callTool error (skips missing engines in engineOrder too) and caller abort during readMarkdown.
    const callThrow = createDocparseMcpPdfExtractor({
      clients: [{ engines: ['grobid'], callTool: () => Promise.reject(new Error('rpc closed')) }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(callThrow.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, new AbortController().signal))
      .rejects.toThrow('grobid:UNKNOWN')

    const readAbort = new AbortController()
    const readAbortExtractor = createDocparseMcpPdfExtractor({
      clients: [{
        engines: ['docling'],
        callTool: () => Promise.resolve(docparseSuccess('docling', PDF_SHA256, '/workspace/parsed/a.md')),
      }],
      workspace: {
        stagePdf: () => Promise.resolve({
          path: '/workspace/.staging/a.pdf',
          cleanup: () => Promise.reject(new Error('cleanup failed')),
        }),
        readMarkdown: () => {
          readAbort.abort(new Error('read aborted'))
          return Promise.reject(new Error('read aborted'))
        },
      },
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(readAbortExtractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, readAbort.signal))
      .rejects.toThrow('read aborted')

    // Caller abort during callTool propagates directly and still cleans up staged PDF.
    const controller = new AbortController()
    const abortExtractor = createDocparseMcpPdfExtractor({
      clients: [{
        engines: ['docling'],
        callTool: () => {
          controller.abort(new Error('stop now'))
          return Promise.reject(new Error('stop now'))
        },
      }],
      workspace: ws.workspace,
      engineOrder: ['docling', 'grobid'],
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    await expect(abortExtractor.extract({ url: 'https://repo.example.invalid/p.pdf', route: 'unpaywall' }, controller.signal))
      .rejects.toThrow('stop now')
    expect(ws.cleanedCount).toBe(ws.stagedCount)
  })

  it('preserves arXiv TeX source preference in extractPaper and falls back to docparse for PDF-only papers', async () => {
    const mdPath = '/workspace/parsed/docling/document.md'
    const ws = memoryWorkspace(new Map([[mdPath, SAMPLE_MARKDOWN]]))
    const parseCalls: string[] = []
    const pdf = createDocparseMcpPdfExtractor({
      clients: [{
        engines: ['docling'],
        callTool: (req) => {
          parseCalls.push(req.arguments.path)
          return Promise.resolve(docparseSuccess('docling', PDF_SHA256, mdPath))
        },
      }],
      workspace: ws.workspace,
      limits: DEFAULT_LIMITS,
      fetchPdf: () => Promise.resolve(PDF_BYTES),
    })
    const spec = resolveLiteratureSpec(Config(BASE_CONFIG))
    const scholar = new ScholarFake()
    const web = new WebFake()
    scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/paper.pdf' }

    // When arXiv TeX source is available, it wins and docparse is never called.
    scholar.archive$ = rsaArchive()
    const texResult = await extractPaper({ scholar: scholar.service, web: web.service, pdf }, spec, rsaCandidate({ doi: '10.1234/rsa' }), new AbortController().signal)
    expect(texResult.route).toBe('arxiv-source')
    expect(texResult.paper.format).toBe('tex')
    expect(parseCalls).toEqual([])

    // When arXiv archive is PDF-only (no TeX), unpaywall invokes docparse MCP extractor.
    scholar.archive$ = gzipSync('%PDF-1.7 no tex here')
    const pdfResult = await extractPaper({ scholar: scholar.service, web: web.service, pdf }, spec, rsaCandidate({ doi: '10.1234/rsa' }), new AbortController().signal)
    expect(pdfResult.route).toBe('unpaywall')
    expect(pdfResult.paper.format).toBe('pdf')
    expect(pdfResult.paper.contentHash).toBe(PDF_SHA256)
    expect(parseCalls).toHaveLength(1)
  })

  it('wires ctx.tools MCP parse_document tools into createLiteraturePlugin via docparse and docparseFromTools', async () => {
    const mdPath = '/workspace/parsed/docling/document.md'
    const ws = memoryWorkspace(new Map([[mdPath, SAMPLE_MARKDOWN]]))

    const ctx = new Context()
    contexts.push(ctx)
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    const clock = createFakeClock(new Date('2026-12-05T08:00:00Z'))
    await ctx.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))

    const scholar = new ScholarFake()
    scholar.search$ = {
      arxiv: [
        { source: 'arxiv', id: '2602.00001', arxivId: '2602.00001', doi: '10.1234/docparse', title: 'Sparse attention pdf paper', authors: [] },
        { source: 'arxiv', id: '2602.00002', arxivId: '2602.00002', doi: '10.1234/docparse2', title: 'Sparse attention second paper', authors: [] },
      ],
    }
    scholar.archive$ = gzipSync('%PDF-1.7 pdf only')
    scholar.openAccess$ = { pdfUrl: 'https://repo.example.invalid/docparse.pdf' }
    ctx.provide('scholar', scholar.service as never)
    ctx.provide('intervention', interventionFake() as never)
    ctx.provide('userModel', userModelFake({ 'interest.attention': 'sparse attention' }) as never)
    ctx.provide('workspaceDomain', {
      act: () => Promise.resolve({ ok: true, value: { id: 'doc-1' }, id: 'activity-1', patches: [] }),
      get: () => undefined,
    } as never)
    ctx.provide('web', new WebFake().service as never)
    ctx.provide('residents', { threads: () => [{ state: 'open', lastActivityAt: 10, sessionId: SessionId('docparse-sess') }] } as never)
    ctx.provide('heartbeat', { registerAgenda: () => () => {} } as never)

    // Register a docparse MCP tool on ctx.tools matching S2-10's schema, plus a tool without enum and non-text block.
    const disposeDocling = ctx.tools.register(defineTool({
      name: 'env_docparse_docling__parse_document',
      description: 'Parse a document with Docling.',
      parameters: {
        path: { type: 'string', required: true },
        engine: { type: 'string', enum: ['docling'] },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }, { type: 'reasoning', text: 'trace' }],
      },
      execute: () => Promise.resolve(JSON.stringify({
        kind: DOCPARSE_MANIFEST_KIND,
        version: DOCPARSE_MANIFEST_VERSION,
        engine: 'docling',
        engineVersion: '2.156.0',
        input: { path: '/workspace/in.pdf', name: 'in.pdf', sha256: PDF_SHA256, bytes: PDF_BYTES.byteLength },
        output: {
          dir: '/workspace/parsed/docling',
          markdown: mdPath,
          manifest: '/workspace/parsed/docling/manifest.json',
          figures: 2,
          tables: 1,
          references: null,
          citations: null,
        },
      })),
    }))
    const disposePlain = ctx.tools.register(defineTool({
      name: DOCPARSE_TOOL_NAME,
      description: 'Generic parse_document without enum constraint.',
      parameters: {
        path: { type: 'string', required: true },
        engine: { type: 'string' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: () => Promise.resolve('ENGINE_FAILED: fallback'),
    }))

    expect(createToolsDocparseMcpClients(ctx.tools)).toHaveLength(2)
    expect(createToolsDocparseMcpClients(ctx.tools, { toolNames: ['env_docparse_docling__parse_document'] })).toHaveLength(1)
    expect(createToolsDocparseMcpClients({
      schemas: () => [{ name: DOCPARSE_TOOL_NAME, description: 'no props', parameters: {} }],
      execute: () => Promise.reject(new Error('unused')),
    })[0]?.engines).toBeUndefined()

    const plugin = createLiteraturePlugin({
      docparseFromTools: {
        workspace: ws.workspace,
        limits: DEFAULT_LIMITS,
        fetchPdf: () => Promise.resolve(PDF_BYTES),
      },
    })
    await ctx.plugin(plugin, plugin.Config({
      ...BASE_CONFIG,
      indexNotified: false,
      watches: [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }],
    }))
    await ctx.literature.poll(ADA)
    const indexed = await ctx.literature.index(ADA, paperKey('arxiv:2602.00001'))
    expect(indexed).toMatchObject({ state: 'indexed', route: 'unpaywall' })

    // When docparse tools are unregistered from ctx.tools, PDF routes fail closed with LITERATURE_EXTRACTOR_UNAVAILABLE.
    disposeDocling()
    disposePlain()
    await expect(ctx.literature.index(ADA, paperKey('arxiv:2602.00002'))).rejects.toThrow(/LITERATURE_EXTRACTOR_UNAVAILABLE/u)

    // Also verify direct `docparse` option and `docparseFromTools` without `ctx.tools` mounted.
    const ctxDirect = new Context()
    contexts.push(ctxDirect)
    await mountMemoryStorageDomain(ctxDirect, { media: new MemoryStorageMedia() })
    await ctxDirect.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))
    scholar.search$ = {
      arxiv: [
        { source: 'arxiv', id: '2602.00002', arxivId: '2602.00002', doi: '10.1234/docparse2', title: 'Sparse attention second paper', authors: [] },
        { source: 'arxiv', id: '2602.00003', arxivId: '2602.00003', doi: '10.1234/docparse3', title: 'Sparse attention third paper', authors: [] },
      ],
    }
    ctxDirect.provide('scholar', scholar.service as never)
    ctxDirect.provide('intervention', interventionFake() as never)
    ctxDirect.provide('userModel', userModelFake({ 'interest.attention': 'sparse attention' }) as never)
    ctxDirect.provide('workspaceDomain', {
      act: () => Promise.resolve({ ok: true, value: { id: 'doc-1' }, id: 'activity-1', patches: [] }),
      get: () => undefined,
    } as never)
    ctxDirect.provide('web', new WebFake().service as never)
    ctxDirect.provide('residents', { threads: () => [{ state: 'open', lastActivityAt: 10, sessionId: SessionId('docparse-sess-2') }] } as never)
    ctxDirect.provide('heartbeat', { registerAgenda: () => () => {} } as never)
    const directPlugin = createLiteraturePlugin({
      clock,
      docparse: {
        clients: [{
          engines: ['docling'],
          callTool: () => Promise.resolve(docparseSuccess('docling', PDF_SHA256, mdPath)),
        }],
        workspace: ws.workspace,
        limits: DEFAULT_LIMITS,
        fetchPdf: () => Promise.resolve(PDF_BYTES),
      },
    })
    const directFiber = await ctxDirect.plugin(directPlugin, directPlugin.Config({
      ...BASE_CONFIG,
      indexNotified: false,
      watches: [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }],
    }))
    await ctxDirect.literature.poll(ADA)
    expect(await ctxDirect.literature.index(ADA, paperKey('arxiv:2602.00002'))).toMatchObject({ state: 'indexed', route: 'unpaywall' })
    await directFiber.dispose()

    const noToolsPlugin = createLiteraturePlugin({
      clock,
      docparseFromTools: {
        workspace: ws.workspace,
        limits: DEFAULT_LIMITS,
        fetchPdf: () => Promise.resolve(PDF_BYTES),
      },
    })
    const noToolsFiber = await ctxDirect.plugin(noToolsPlugin, noToolsPlugin.Config({
      ...BASE_CONFIG,
      indexNotified: false,
      watches: [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }],
    }))
    await expect(ctxDirect.literature.index(ADA, paperKey('arxiv:2602.00003'))).rejects.toThrow(/LITERATURE_EXTRACTOR_UNAVAILABLE/u)
    await noToolsFiber.dispose()

    // Without pdf, docparse, or docparseFromTools, `pdf` getter returns undefined.
    const barePlugin = createLiteraturePlugin({ clock })
    await ctxDirect.plugin(barePlugin, barePlugin.Config({
      ...BASE_CONFIG,
      indexNotified: false,
      watches: [{ resident: ADA, kind: 'arxiv', categories: ['cs.LG'] }],
    }))
    await expect(ctxDirect.literature.index(ADA, paperKey('arxiv:2602.00003'))).rejects.toThrow(/LITERATURE_EXTRACTOR_UNAVAILABLE/u)
  })
})
