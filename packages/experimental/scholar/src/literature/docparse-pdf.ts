/**
 * Host-side {@link PdfExtractor} backed by S2-10 environment-local document-parsing MCP servers
 * (`parse_document`). Downloads a PDF within configured size and time bounds, stages it into the
 * docparse workspace, invokes configured engines in fallback order (Docling -> MinerU -> GROBID by
 * default), validates the returned manifest summary, and parses `document.md` into an
 * {@link ExtractedPaper}.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/docparse-pdf
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import type { ToolRuntime } from '@moonweaveai/cantilune-tools'
import { z } from 'zod'
import { LiteratureError, failureCode } from './errors.ts'
import type { ExtractedFloat, ExtractedPaper, ExtractedSection, ExtractionRoute, PdfExtractor } from './types.ts'

/** Longest timer delay accepted by Node timers. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** MCP tool name exposed by every S2-10 `docparse-mcp-server.mjs` image. */
export const DOCPARSE_TOOL_NAME = 'parse_document'

/** Manifest `kind` field emitted by S2-10 `docparse-mcp-server.mjs`. */
export const DOCPARSE_MANIFEST_KIND = 'cantilune.parsed-document'

/** Manifest `version` field emitted by S2-10 `docparse-mcp-server.mjs`. */
export const DOCPARSE_MANIFEST_VERSION = 1

/** Known S2-10 document-parsing engine identifiers. */
export const DOCPARSE_ENGINES = ['docling', 'mineru', 'grobid', 'olmocr'] as const

/** One S2-10 document-parsing engine identifier. */
export type DocparseEngine = (typeof DOCPARSE_ENGINES)[number]

/** Default engine preference order: Docling (OCR + LaTeX), then MinerU (OCR + LaTeX), then GROBID (text-layer scholarly). */
export const DOCPARSE_DEFAULT_ENGINE_ORDER: readonly DocparseEngine[] = ['docling', 'mineru', 'grobid']

/** Docparse error codes that indicate the input PDF itself is unusable for every engine. */
const FATAL_DOCPARSE_CODES = new Set(['INPUT_TOO_LARGE', 'INPUT_UNSUPPORTED', 'INPUT_INVALID', 'INPUT_OUTSIDE_WORKSPACE'])

const DOCPARSE_RESULT_SCHEMA = z.object({
  kind: z.literal(DOCPARSE_MANIFEST_KIND),
  version: z.literal(DOCPARSE_MANIFEST_VERSION),
  engine: z.string().min(1),
  engineVersion: z.string().min(1).optional(),
  input: z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
    bytes: z.number().int().nonnegative(),
  }),
  output: z.object({
    dir: z.string().startsWith('/'),
    markdown: z.string().startsWith('/'),
    manifest: z.string().startsWith('/'),
    figures: z.number().int().nonnegative(),
    tables: z.number().int().nonnegative(),
    references: z.number().int().nonnegative().nullable(),
    citations: z.number().int().nonnegative().nullable(),
  }),
})

/** Tool descriptor inspected during `tools/list` engine discovery. */
export interface DocparseToolDescriptor {
  /** Advertised tool name (S2-10 servers advertise `parse_document`). */
  readonly name: string
  /** Tool input schema; `properties.engine.enum` lists engines hosted by the server. */
  readonly inputSchema?: {
    readonly properties?: {
      readonly engine?: { readonly enum?: readonly unknown[] | undefined } | undefined
    } | undefined
  } | undefined
}

/** Normalized MCP `tools/call` reply consumed by {@link DocparseMcpPdfExtractor}. */
export interface DocparseMcpToolResult {
  /** True when the server returned a structured docparse error. */
  readonly isError?: boolean | undefined
  /** Structured result object emitted alongside text content by `docparse-mcp-server.mjs`. */
  readonly structuredContent?: unknown
  /** Content blocks returned by the MCP tool call. */
  readonly content?: readonly { readonly type: string; readonly text?: string | undefined }[] | undefined
}

/** Minimal MCP client port for invoking an S2-10 document-parsing server. */
export interface DocparseMcpClient {
  /** Explicit engines served by this client; when omitted, `listTools` narrows engines or any engine may be attempted. */
  readonly engines?: readonly DocparseEngine[] | undefined
  /**
   * Optional `tools/list` probe used to discover supported engines from `parse_document.inputSchema.properties.engine.enum`.
   * @param signal - aborts the discovery probe.
   * @returns advertised MCP tool descriptors.
   */
  listTools?(signal: AbortSignal): Promise<readonly DocparseToolDescriptor[]>
  /**
   * Invoke the S2-10 `parse_document` MCP tool.
   * @param request - tool name (`parse_document`) and workspace path plus optional engine.
   * @param signal - aborts the invocation.
   * @returns the MCP tool reply.
   */
  callTool(
    request: { readonly name: typeof DOCPARSE_TOOL_NAME; readonly arguments: { readonly path: string; readonly engine?: DocparseEngine } },
    signal: AbortSignal,
  ): Promise<DocparseMcpToolResult>
}

/** A PDF staged inside the docparse server's workspace for one parse attempt. */
export interface StagedPdf {
  /** Absolute POSIX path inside the docparse server workspace. */
  readonly path: string
  /**
   * Delete the staged PDF copy after parsing completes or fails.
   * @returns resolution once cleanup finishes.
   */
  cleanup(): Promise<void>
}

/** Workspace transfer port bridging the Host and the docparse server's filesystem. */
export interface DocparseWorkspace {
  /**
   * Write PDF bytes into the docparse server's workspace.
   * @param bytes - validated PDF bytes.
   * @param sha256 - lowercase hexadecimal SHA-256 digest of `bytes`.
   * @param signal - aborts staging.
   * @returns the workspace path passed to `parse_document` and its cleanup hook.
   */
  stagePdf(bytes: Uint8Array, sha256: string, signal: AbortSignal): Promise<StagedPdf>
  /**
   * Read the parsed `document.md` emitted by the docparse server within the configured character limit.
   * @param path - absolute POSIX path returned in `output.markdown`.
   * @param maxChars - maximum UTF-16 code units to return.
   * @param signal - aborts reading.
   * @returns UTF-8 Markdown content.
   */
  readMarkdown(path: string, maxChars: number, signal: AbortSignal): Promise<string>
}

/** Size and timeout bounds enforced by {@link DocparseMcpPdfExtractor}. */
export interface DocparsePdfLimits {
  /** Largest downloaded PDF accepted, in bytes. */
  readonly maxPdfBytes: number
  /** Largest `document.md` read back from the parser, in UTF-16 code units. */
  readonly maxMarkdownChars: number
  /** Milliseconds before a PDF download times out. */
  readonly fetchTimeoutMs: number
  /** Milliseconds before a single engine parse call times out. */
  readonly parseTimeoutMs: number
}

/** Construction options for {@link DocparseMcpPdfExtractor}. */
export interface DocparseMcpPdfExtractorOptions {
  /** One or more S2-10 docparse MCP clients; may be empty to fail closed with `LITERATURE_EXTRACTOR_UNAVAILABLE`. */
  readonly clients: readonly DocparseMcpClient[]
  /** Workspace bridge used to stage PDFs and read parsed Markdown. */
  readonly workspace: DocparseWorkspace
  /** Engine fallback order; defaults to {@link DOCPARSE_DEFAULT_ENGINE_ORDER}. */
  readonly engineOrder?: readonly DocparseEngine[] | undefined
  /** Validated download, parse, and output bounds. */
  readonly limits: DocparsePdfLimits
  /**
   * Optional PDF downloader; defaults to {@link fetchPdfBytes} (`https:` only, streaming size cap, `%PDF-` header check).
   * @param url - PDF URL discovered by an extraction route.
   * @param maxBytes - maximum bytes allowed.
   * @param signal - aborts the download.
   * @returns raw PDF bytes.
   */
  readonly fetchPdf?: ((url: string, maxBytes: number, signal: AbortSignal) => Promise<Uint8Array>) | undefined
}

/** Options for {@link createLocalDocparseWorkspace}. */
export interface LocalDocparseWorkspaceOptions {
  /** POSIX workspace path seen inside the docparse container; defaults to `workspaceDir`. */
  readonly containerWorkspaceDir?: string | undefined
  /** Subdirectory inside the workspace where staged PDFs are written; defaults to `.scholar-pdf-staging`. */
  readonly stagingSubdir?: string | undefined
}

/** Options for {@link createToolsDocparseMcpClients}. */
export interface ToolsDocparseClientOptions {
  /** Optional explicit registered tool names to wrap; omitted discovers every `*parse_document` tool on `ctx.tools`. */
  readonly toolNames?: readonly string[] | undefined
}

/**
 * Test whether a value is one of the known S2-10 docparse engines.
 * @param value - candidate string.
 * @returns `true` when `value` is a {@link DocparseEngine}.
 */
export function isDocparseEngine(value: unknown): value is DocparseEngine {
  return typeof value === 'string' && (DOCPARSE_ENGINES as readonly string[]).includes(value)
}

function assertBoundedInt(value: number, name: string, max = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`scholar-docparse: "${name}" must be an integer between 1 and ${max}`)
  }
}

function assertNormalizedPosixPath(value: string, label: string): string {
  if (!value.startsWith('/') || (value.length > 1 && value.endsWith('/')) || value.split('/').includes('..') || value.includes('\0')) {
    throw new Error(`scholar-docparse: "${label}" must be a normalized absolute POSIX path`)
  }
  return value
}

function validateOptions(options: DocparseMcpPdfExtractorOptions): {
  readonly engineOrder: readonly DocparseEngine[]
  readonly limits: DocparsePdfLimits
} {
  const engineOrder = options.engineOrder ?? DOCPARSE_DEFAULT_ENGINE_ORDER
  if (engineOrder.length === 0) throw new Error('scholar-docparse: "engineOrder" must name at least one engine')
  const seen = new Set<DocparseEngine>()
  for (const engine of engineOrder) {
    if (!isDocparseEngine(engine)) throw new Error(`scholar-docparse: "engineOrder" names unknown engine "${String(engine)}"`)
    if (seen.has(engine)) throw new Error(`scholar-docparse: "engineOrder" names engine "${engine}" twice`)
    seen.add(engine)
  }
  assertBoundedInt(options.limits.maxPdfBytes, 'limits.maxPdfBytes')
  assertBoundedInt(options.limits.maxMarkdownChars, 'limits.maxMarkdownChars')
  assertBoundedInt(options.limits.fetchTimeoutMs, 'limits.fetchTimeoutMs', MAX_TIMER_MS)
  assertBoundedInt(options.limits.parseTimeoutMs, 'limits.parseTimeoutMs', MAX_TIMER_MS)
  return { engineOrder: [...engineOrder], limits: { ...options.limits } }
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 5
    && bytes[0] === 0x25 // %
    && bytes[1] === 0x50 // P
    && bytes[2] === 0x44 // D
    && bytes[3] === 0x46 // F
    && bytes[4] === 0x2d // -
}

async function settleQuietly(work: Promise<unknown> | undefined): Promise<void> {
  if (work === undefined) return
  try {
    await work
  } catch (error: unknown) {
    // Cleanup and stream cancellation are best-effort; callers keep the primary error or result.
    void error
  }
}

/**
 * Download a PDF over HTTPS with a strict byte bound and `%PDF-` signature check.
 * @param url - HTTPS URL of the PDF.
 * @param maxBytes - largest payload accepted, in bytes.
 * @param signal - aborts the transfer.
 * @returns raw PDF bytes.
 * @throws {LiteratureError} `LITERATURE_FETCH_FAILED` on invalid URL, non-2xx status, oversized body, or non-PDF bytes.
 */
export async function fetchPdfBytes(url: string, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch (error: unknown) {
    throw new LiteratureError('the PDF location is not a valid URL', 'LITERATURE_FETCH_FAILED', { cause: error })
  }
  if (parsed.protocol !== 'https:') {
    throw new LiteratureError('the PDF location must use https:', 'LITERATURE_FETCH_FAILED')
  }
  let response: Response
  try {
    response = await fetch(parsed, { signal, redirect: 'follow' })
  } catch (error: unknown) {
    if (signal.aborted) throw error
    throw new LiteratureError(`the PDF download failed with ${failureCode(error)}`, 'LITERATURE_FETCH_FAILED', { cause: error })
  }
  if (!response.ok) {
    throw new LiteratureError(`the PDF host answered status ${response.status}`, 'LITERATURE_FETCH_FAILED')
  }
  const declared = response.headers.get('content-length')
  if (declared !== null) {
    const length = Number.parseInt(declared, 10)
    if (Number.isFinite(length) && length > maxBytes) {
      await settleQuietly(response.body?.cancel())
      throw new LiteratureError('the PDF exceeds the configured byte limit', 'LITERATURE_FETCH_FAILED')
    }
  }
  const bytes = await readBoundedBody(response, maxBytes, signal)
  if (!hasPdfHeader(bytes)) {
    throw new LiteratureError('the fetched bytes are not a PDF document', 'LITERATURE_FETCH_FAILED')
  }
  return bytes
}

async function readBoundedBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  if (response.body === null) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) throw new LiteratureError('the PDF exceeds the configured byte limit', 'LITERATURE_FETCH_FAILED')
    return buffer
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const step = await reader.read()
      if (step.done) break
      total += step.value.byteLength
      if (total > maxBytes) {
        await settleQuietly(reader.cancel())
        throw new LiteratureError('the PDF exceeds the configured byte limit', 'LITERATURE_FETCH_FAILED')
      }
      chunks.push(step.value)
    }
  } finally {
    reader.releaseLock()
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return combined
}

function insideOrEqual(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Create a {@link DocparseWorkspace} backed by a local or bind-mounted directory shared with a docparse server.
 * Refuses any server-reported `output.markdown` path that escapes `workspaceDir` via traversal or symlinks.
 * @param workspaceDir - Host directory mounted as the docparse server's workspace.
 * @param options - optional container workspace prefix and staging subdirectory name.
 * @returns a workspace bridge implementing staging and bounded Markdown reads.
 */
export function createLocalDocparseWorkspace(
  workspaceDir: string,
  options: LocalDocparseWorkspaceOptions = {},
): DocparseWorkspace {
  const hostRoot = resolve(workspaceDir)
  const containerRoot = assertNormalizedPosixPath(
    options.containerWorkspaceDir ?? hostRoot.split(sep).join('/'),
    'containerWorkspaceDir',
  )
  const stagingSubdir = options.stagingSubdir ?? '.scholar-pdf-staging'
  if (!/^[A-Za-z0-9._-]+$/u.test(stagingSubdir) || stagingSubdir === '.' || stagingSubdir === '..') {
    throw new Error('scholar-docparse: "stagingSubdir" must be a single safe directory name')
  }

  return {
    async stagePdf(bytes: Uint8Array, sha256: string, signal: AbortSignal): Promise<StagedPdf> {
      signal.throwIfAborted()
      const stagingDir = join(hostRoot, stagingSubdir)
      await mkdir(stagingDir, { recursive: true, mode: 0o700 })
      const fileName = `${sha256.slice(0, 16)}-${randomUUID()}.pdf`
      const hostPath = join(stagingDir, fileName)
      await writeFile(hostPath, bytes, { flag: 'wx', mode: 0o600 })
      const containerPath = posix.join(containerRoot, stagingSubdir, fileName)
      return {
        path: containerPath,
        cleanup: async () => {
          await rm(hostPath, { force: true })
        },
      }
    },

    async readMarkdown(containerPath: string, maxChars: number, signal: AbortSignal): Promise<string> {
      signal.throwIfAborted()
      if (containerPath.includes('\0') || !containerPath.startsWith('/')) {
        throw new LiteratureError('the parser returned a Markdown path outside the workspace', 'LITERATURE_FETCH_FAILED')
      }
      const normalized = posix.normalize(containerPath)
      const relativePosix = posix.relative(containerRoot, normalized)
      if (relativePosix === '' || relativePosix.startsWith('..') || posix.isAbsolute(relativePosix)) {
        throw new LiteratureError('the parser returned a Markdown path outside the workspace', 'LITERATURE_FETCH_FAILED')
      }
      const candidateHostPath = join(hostRoot, ...relativePosix.split('/'))
      let realRoot: string
      let realFile: string
      try {
        realRoot = await realpath(hostRoot)
        realFile = await realpath(candidateHostPath)
      } catch (error: unknown) {
        throw new LiteratureError('the parsed Markdown file could not be read', 'LITERATURE_FETCH_FAILED', { cause: error })
      }
      if (!insideOrEqual(realRoot, realFile)) {
        throw new LiteratureError('the parsed Markdown file resolves outside the workspace', 'LITERATURE_FETCH_FAILED')
      }
      const info = await stat(realFile)
      if (!info.isFile()) {
        throw new LiteratureError('the parsed Markdown path is not a regular file', 'LITERATURE_FETCH_FAILED')
      }
      // UTF-8 bytes are at most 4x UTF-16 code units; reject absurdly huge files before reading into memory.
      if (info.size > maxChars * 4) {
        throw new LiteratureError('the parsed Markdown exceeds the configured size bound', 'LITERATURE_FETCH_FAILED')
      }
      const text = await readFile(realFile, 'utf8')
      if (text.length > maxChars) {
        throw new LiteratureError('the parsed Markdown exceeds the configured size bound', 'LITERATURE_FETCH_FAILED')
      }
      return text
    },
  }
}

function enginesFromEnum(values: readonly unknown[] | undefined): DocparseEngine[] | undefined {
  if (values === undefined) return undefined
  const matched = values.filter(isDocparseEngine)
  return matched.length > 0 ? matched : undefined
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function enginesFromParameters(parameters: Readonly<Record<string, unknown>>): DocparseEngine[] | undefined {
  const properties = parameters.properties
  if (!isRecord(properties)) return undefined
  const engine = properties.engine
  if (!isRecord(engine) || !Array.isArray(engine.enum)) return undefined
  return enginesFromEnum(engine.enum)
}

/**
 * Wrap registered S2-10 `parse_document` MCP tools on `ctx.tools` as {@link DocparseMcpClient} instances.
 * Discovers tools named `parse_document` or `<server>__parse_document` (or the explicit `toolNames` list)
 * and derives each client's engine allowlist from `parameters.properties.engine.enum` when declared.
 * @param tools - mounted tool registry (`ctx.tools`).
 * @param options - optional explicit tool-name filter.
 * @returns one {@link DocparseMcpClient} per matching registered tool.
 */
export function createToolsDocparseMcpClients(
  tools: Pick<ToolRuntime, 'schemas' | 'execute'>,
  options: ToolsDocparseClientOptions = {},
): DocparseMcpClient[] {
  const schemas = tools.schemas()
  const { toolNames } = options
  const wanted = toolNames === undefined
    ? schemas.filter(schema => schema.name === DOCPARSE_TOOL_NAME || schema.name.endsWith(`__${DOCPARSE_TOOL_NAME}`))
    : schemas.filter(schema => toolNames.includes(schema.name))

  return wanted.map((schema): DocparseMcpClient => {
    const declared = enginesFromParameters(schema.parameters)
    return {
      ...(declared === undefined ? {} : { engines: declared }),
      callTool: async (request, signal) => {
        const result = await tools.execute({
          callId: ToolCallId(`docparse-${randomUUID()}`),
          name: schema.name,
          arguments: request.arguments,
          signal,
        })
        return {
          isError: result.isError,
          content: result.content.map(block => block.type === 'text' ? { type: 'text', text: block.text } : { type: block.type }),
        }
      },
    }
  })
}

const PAGE_COMMENT = /^<!--\s*page\s+(\d+)\s*-->$/iu
const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/u
const FENCE = /^(```|~~~)/u
const FIGURE_IMAGE = /^!\[([^\]]*)\]\((figures\/[^)]+)\)$/u
const TABLE_CAPTION = /^\*\*((?:Table|Figure)\s+[^:*]+)(?::\s*([^*]+))?\*\*(?:\s*\(tables\/[^)]+\))?$/iu
const ITALIC_CAPTION = /^\*((?:Figure|Table)\s+[^:*]+)(?::\s*([^*]+))?\*$/iu
const ABSTRACT_HEADING = /^(?:\d+(?:\.\d+)*\.?\s+)?abstract$/iu

function cleanMarkdownInline(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/\*([^*]+)\*/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
}

function splitCaption(raw: string, fallbackLabel: string): { readonly label: string; readonly caption: string } {
  const trimmed = raw.trim()
  const match = /^((?:Figure|Fig\.|Table)\s+[a-z0-9.-]+)\s*[:.]\s*(.+)$/iu.exec(trimmed)
  if (match?.[1] !== undefined && match[2] !== undefined) return { label: match[1].trim(), caption: match[2].trim() }
  return { label: fallbackLabel, caption: trimmed }
}

/**
 * Parse S2-10 `document.md` Markdown output into a structured {@link ExtractedPaper}.
 * Preserves headings as sections, extracts `$$...$$` display equations outside fenced code blocks,
 * records figure and table captions as floats, and extracts an `Abstract` section when present.
 * @param markdown - UTF-8 contents of `document.md`.
 * @param contentHash - lowercase hexadecimal SHA-256 of the source PDF bytes.
 * @returns the structured paper with `format: 'pdf'`.
 * @throws {LiteratureError} `LITERATURE_FETCH_FAILED` when `markdown` holds no usable text.
 */
export function parseDocparseMarkdown(markdown: string, contentHash: string): ExtractedPaper {
  if (markdown.trim() === '') {
    throw new LiteratureError('the parsed Markdown document is empty', 'LITERATURE_FETCH_FAILED')
  }
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n')
  const equations: string[] = []
  const floats: ExtractedFloat[] = []
  const sections: ExtractedSection[] = []
  let abstractText: string | undefined
  let currentTitle: string | undefined
  let currentPage: number | undefined
  let sectionPage: number | undefined
  let buffer: string[] = []
  let inFence: string | undefined
  let inMath = false
  let mathLines: string[] = []
  let figureIndex = 0

  const flush = (): void => {
    const text = cleanMarkdownInline(buffer.join(' '))
    buffer = []
    if (text === '') return
    if (currentTitle !== undefined && ABSTRACT_HEADING.test(currentTitle)) {
      abstractText = abstractText === undefined ? text : `${abstractText} ${text}`
      return
    }
    const title = currentTitle ?? 'Front matter'
    sections.push({
      title,
      text,
      ...(sectionPage === undefined ? {} : { page: sectionPage }),
    })
  }

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (inMath) {
      const closeAt = trimmed.indexOf('$$')
      if (closeAt >= 0) {
        const before = trimmed.slice(0, closeAt).trim()
        if (before !== '') mathLines.push(before)
        const eq = mathLines.join('\n').trim()
        if (eq !== '') equations.push(eq)
        mathLines = []
        inMath = false
      } else {
        mathLines.push(rawLine)
      }
      continue
    }

    const fenceMatch = FENCE.exec(trimmed)
    if (fenceMatch !== null) {
      if (inFence === undefined) inFence = fenceMatch[1]
      else if (trimmed.startsWith(inFence)) inFence = undefined
      buffer.push(rawLine)
      continue
    }
    if (inFence !== undefined) {
      buffer.push(rawLine)
      continue
    }

    const pageMatch = PAGE_COMMENT.exec(trimmed)
    if (pageMatch?.[1] !== undefined) {
      currentPage = Number.parseInt(pageMatch[1], 10)
      continue
    }

    if (trimmed.startsWith('$$')) {
      const rest = trimmed.slice(2)
      const closeAt = rest.indexOf('$$')
      if (closeAt >= 0) {
        const eq = rest.slice(0, closeAt).trim()
        if (eq !== '') equations.push(eq)
      } else {
        inMath = true
        mathLines = rest.trim() === '' ? [] : [rest.trim()]
      }
      continue
    }

    const headingMatch = HEADING.exec(trimmed)
    if (headingMatch?.[2] !== undefined) {
      flush()
      currentTitle = cleanMarkdownInline(headingMatch[2])
      sectionPage = currentPage
      continue
    }

    const imageMatch = FIGURE_IMAGE.exec(trimmed)
    if (imageMatch?.[1] !== undefined) {
      figureIndex += 1
      const { label, caption } = splitCaption(imageMatch[1], `Figure ${figureIndex}`)
      if (caption !== '') {
        floats.push({ label, caption, ...(currentPage === undefined ? {} : { page: currentPage }) })
      }
      continue
    }

    const tableMatch = TABLE_CAPTION.exec(trimmed)
    if (tableMatch?.[1] !== undefined) {
      const label = tableMatch[1].trim()
      const caption = (tableMatch[2] ?? '').trim()
      if (caption !== '') {
        floats.push({ label, caption, ...(currentPage === undefined ? {} : { page: currentPage }) })
      }
      continue
    }

    const italicMatch = ITALIC_CAPTION.exec(trimmed)
    if (italicMatch?.[1] !== undefined) {
      const label = italicMatch[1].trim()
      const caption = (italicMatch[2] ?? '').trim()
      if (caption !== '') {
        floats.push({ label, caption, ...(currentPage === undefined ? {} : { page: currentPage }) })
      }
      continue
    }

    if (trimmed !== '') buffer.push(trimmed)
  }
  flush()

  if (abstractText === undefined && sections.length === 0 && equations.length === 0 && floats.length === 0) {
    throw new LiteratureError('the parsed Markdown document held no readable content', 'LITERATURE_FETCH_FAILED')
  }

  return {
    format: 'pdf',
    abstract: abstractText,
    sections,
    equations,
    floats,
    contentHash,
  }
}

function firstText(result: DocparseMcpToolResult): string | undefined {
  return result.content?.find(block => block.type === 'text' && typeof block.text === 'string')?.text
}

function parseErrorCode(result: DocparseMcpToolResult): string {
  const text = firstText(result) ?? ''
  const match = /^([A-Z][A-Z0-9_]+)\s*:/u.exec(text.trim())
  return match?.[1] ?? 'ENGINE_FAILED'
}

function parseToolPayload(result: DocparseMcpToolResult): z.infer<typeof DOCPARSE_RESULT_SCHEMA> {
  let raw: unknown = result.structuredContent
  if (raw === undefined) {
    const text = firstText(result)
    if (text === undefined) {
      throw new LiteratureError('the parser returned no result payload', 'LITERATURE_FETCH_FAILED')
    }
    try {
      raw = JSON.parse(text)
    } catch (error: unknown) {
      throw new LiteratureError('the parser returned invalid JSON', 'LITERATURE_FETCH_FAILED', { cause: error })
    }
  }
  const parsed = DOCPARSE_RESULT_SCHEMA.safeParse(raw)
  if (!parsed.success) {
    throw new LiteratureError('the parser returned an invalid manifest summary', 'LITERATURE_FETCH_FAILED', { cause: parsed.error })
  }
  return parsed.data
}

/**
 * Host-side {@link PdfExtractor} that drives S2-10 document-parsing MCP servers in engine fallback
 * order (`docling` -> `mineru` -> `grobid` by default), respecting download/parse size and timeout
 * bounds and cleaning up staged PDFs in `finally`.
 */
export class DocparseMcpPdfExtractor implements PdfExtractor {
  private readonly clients: readonly DocparseMcpClient[]
  private readonly workspace: DocparseWorkspace
  private readonly engineOrder: readonly DocparseEngine[]
  private readonly limits: DocparsePdfLimits
  private readonly fetchPdf: (url: string, maxBytes: number, signal: AbortSignal) => Promise<Uint8Array>
  private readonly discoveredEngines = new WeakMap<DocparseMcpClient, readonly DocparseEngine[] | null>()

  /**
   * @param options - docparse MCP clients, workspace bridge, optional engine order, limits, and optional downloader.
   * @throws Error when `engineOrder` or `limits` are invalid.
   */
  constructor(options: DocparseMcpPdfExtractorOptions) {
    const validated = validateOptions(options)
    this.clients = [...options.clients]
    this.workspace = options.workspace
    this.engineOrder = validated.engineOrder
    this.limits = validated.limits
    this.fetchPdf = options.fetchPdf ?? fetchPdfBytes
  }

  /**
   * Fetch one PDF, stage it in the docparse workspace, run configured engines in fallback order,
   * and parse the emitted `document.md` into an {@link ExtractedPaper}.
   * @param request - PDF URL and extraction route.
   * @param signal - aborts download, staging, parsing, or Markdown reading.
   * @returns structured PDF text whose `contentHash` is the SHA-256 of the downloaded PDF bytes.
   * @throws {LiteratureError} `LITERATURE_EXTRACTOR_UNAVAILABLE` when no docparse client serves any configured engine,
   *   or `LITERATURE_FETCH_FAILED` when downloading, staging, parsing, or reading fails.
   */
  async extract(request: { readonly url: string; readonly route: ExtractionRoute }, signal: AbortSignal): Promise<ExtractedPaper> {
    signal.throwIfAborted()
    if (this.clients.length === 0) {
      throw new LiteratureError('no docparse MCP client is configured', 'LITERATURE_EXTRACTOR_UNAVAILABLE')
    }
    const candidates = await this.resolveClients(signal)
    if (candidates.size === 0) {
      throw new LiteratureError('no configured docparse MCP client serves any enabled engine', 'LITERATURE_EXTRACTOR_UNAVAILABLE')
    }

    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(this.limits.fetchTimeoutMs)])
    const bytes = await this.downloadPdf(request.url, fetchSignal, signal)
    signal.throwIfAborted()
    const sha256 = createHash('sha256').update(bytes).digest('hex')

    const staged = await this.stagePdf(bytes, sha256, signal)
    try {
      const failures: string[] = []
      for (const engine of this.engineOrder) {
        const client = candidates.get(engine)
        if (client === undefined) continue
        signal.throwIfAborted()
        const attempt = await this.tryEngine(client, engine, staged.path, sha256, signal)
        if (attempt.ok) return attempt.paper
        if (attempt.fatal) {
          throw new LiteratureError(`the PDF was rejected by docparse (${engine}:${attempt.code})`, 'LITERATURE_FETCH_FAILED')
        }
        failures.push(`${engine}:${attempt.code}`)
      }
      throw new LiteratureError(
        `every docparse engine failed (${failures.join(', ')})`,
        'LITERATURE_FETCH_FAILED',
      )
    } finally {
      await settleQuietly(staged.cleanup())
    }
  }

  private async resolveClients(signal: AbortSignal): Promise<Map<DocparseEngine, DocparseMcpClient>> {
    const byEngine = new Map<DocparseEngine, DocparseMcpClient>()
    for (const client of this.clients) {
      const supported = await this.enginesOf(client, signal)
      if (supported === null) {
        for (const engine of this.engineOrder) {
          if (!byEngine.has(engine)) byEngine.set(engine, client)
        }
      } else {
        for (const engine of supported) {
          if (this.engineOrder.includes(engine) && !byEngine.has(engine)) {
            byEngine.set(engine, client)
          }
        }
      }
    }
    return byEngine
  }

  private async enginesOf(client: DocparseMcpClient, signal: AbortSignal): Promise<readonly DocparseEngine[] | null> {
    if (client.engines !== undefined) return client.engines
    const cached = this.discoveredEngines.get(client)
    if (cached !== undefined) return cached
    if (client.listTools === undefined) {
      this.discoveredEngines.set(client, null)
      return null
    }
    let listed: readonly DocparseToolDescriptor[]
    try {
      listed = await client.listTools(signal)
    } catch (error: unknown) {
      if (signal.aborted) throw error
      return []
    }
    const descriptor = listed.find(tool => tool.name === DOCPARSE_TOOL_NAME)
    if (descriptor === undefined) {
      this.discoveredEngines.set(client, [])
      return []
    }
    const discovered = enginesFromEnum(descriptor.inputSchema?.properties?.engine?.enum) ?? null
    this.discoveredEngines.set(client, discovered)
    return discovered
  }

  private async downloadPdf(url: string, fetchSignal: AbortSignal, callerSignal: AbortSignal): Promise<Uint8Array> {
    try {
      return await this.fetchPdf(url, this.limits.maxPdfBytes, fetchSignal)
    } catch (error: unknown) {
      if (callerSignal.aborted) throw error
      if (error instanceof LiteratureError) throw error
      const detail = fetchSignal.aborted ? 'FETCH_TIMEOUT' : failureCode(error)
      throw new LiteratureError(`the PDF download failed (${detail})`, 'LITERATURE_FETCH_FAILED', { cause: error })
    }
  }

  private async stagePdf(bytes: Uint8Array, sha256: string, signal: AbortSignal): Promise<StagedPdf> {
    try {
      return await this.workspace.stagePdf(bytes, sha256, signal)
    } catch (error: unknown) {
      if (signal.aborted) throw error
      if (error instanceof LiteratureError) throw error
      throw new LiteratureError(`the PDF could not be staged (${failureCode(error)})`, 'LITERATURE_FETCH_FAILED', { cause: error })
    }
  }

  private async tryEngine(
    client: DocparseMcpClient,
    engine: DocparseEngine,
    workspacePath: string,
    sha256: string,
    callerSignal: AbortSignal,
  ): Promise<
    | { readonly ok: true; readonly paper: ExtractedPaper }
    | { readonly ok: false; readonly code: string; readonly fatal: boolean }
  > {
    const parseSignal = AbortSignal.any([callerSignal, AbortSignal.timeout(this.limits.parseTimeoutMs)])
    let reply: DocparseMcpToolResult
    try {
      reply = await client.callTool(
        { name: DOCPARSE_TOOL_NAME, arguments: { path: workspacePath, engine } },
        parseSignal,
      )
    } catch (error: unknown) {
      if (callerSignal.aborted) throw error
      const code = parseSignal.aborted ? 'ENGINE_TIMEOUT' : failureCode(error)
      return { ok: false, code, fatal: false }
    }
    if (reply.isError === true) {
      const code = parseErrorCode(reply)
      return { ok: false, code, fatal: FATAL_DOCPARSE_CODES.has(code) }
    }
    let payload: z.infer<typeof DOCPARSE_RESULT_SCHEMA>
    try {
      payload = parseToolPayload(reply)
    } catch (error: unknown) {
      return { ok: false, code: failureCode(error), fatal: false }
    }
    if (payload.input.sha256 !== sha256) {
      return { ok: false, code: 'INPUT_HASH_MISMATCH', fatal: false }
    }
    let markdown: string
    try {
      markdown = await this.workspace.readMarkdown(payload.output.markdown, this.limits.maxMarkdownChars, callerSignal)
    } catch (error: unknown) {
      if (callerSignal.aborted) throw error
      return { ok: false, code: failureCode(error), fatal: false }
    }
    try {
      return { ok: true, paper: parseDocparseMarkdown(markdown, sha256) }
    } catch (error: unknown) {
      return { ok: false, code: failureCode(error), fatal: false }
    }
  }
}

/**
 * Create a {@link DocparseMcpPdfExtractor} implementing {@link PdfExtractor} over S2-10 document-parse MCP servers.
 * @param options - docparse MCP clients, workspace bridge, engine order, and size/timeout bounds.
 * @returns a {@link PdfExtractor} ready for `createLiteraturePlugin({ pdf })`.
 */
export function createDocparseMcpPdfExtractor(options: DocparseMcpPdfExtractorOptions): DocparseMcpPdfExtractor {
  return new DocparseMcpPdfExtractor(options)
}
