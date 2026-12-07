/**
 * Document parsing: the result of the `parse_document` tool of the `env-docparse-*` images, and the evidence hook that
 * records each parsed document by content hash.
 * @module @moonweaveai/cantilune-experimental-environment-images/document-parsing
 */

import { ContentHash, type EvidenceService, type SourceRecord } from '@moonweaveai/cantilune-experimental-evidence'
import { z } from 'zod'
import { invalid, schemaFailure } from './errors.ts'

/** Name of the model tool the image server exposes; the MCP client prefixes it with `mcp__<serverName>__`. */
export const PARSE_DOCUMENT_TOOL = 'parse_document'

/** Value of the `kind` field of tool results and `manifest.json`. */
export const PARSED_DOCUMENT_KIND = 'cantilune.parsed-document'

/** Layout of one output directory, `<outputRoot>/<input sha256>/<engine>/<run>/`, and the role of each path. */
export const PARSED_DOCUMENT_LAYOUT = {
  markdown: 'document.md',
  manifest: 'manifest.json',
  references: 'references.json',
  figuresDir: 'figures',
  tablesDir: 'tables',
} as const

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, 'must be a lowercase SHA-256')
const posixPath = z.string().regex(/^\/[^\0]*$/, 'must be an absolute POSIX path')
const count = z.number().int().nonnegative()

const inputSchema = z.strictObject({ path: posixPath, name: z.string().min(1), sha256, bytes: count })

const parsedDocumentSchema = z.strictObject({
  kind: z.literal(PARSED_DOCUMENT_KIND),
  version: z.literal(1),
  engine: z.string().regex(/^[a-z][a-z0-9]*$/),
  engineVersion: z.string().min(1),
  input: inputSchema,
  output: z.strictObject({
    dir: posixPath,
    markdown: posixPath,
    manifest: posixPath,
    figures: count,
    tables: count,
    references: count.nullable(),
    citations: count.nullable(),
  }),
})

/** Result of one `parse_document` call: the parsed input and where its output was written. */
export type ParsedDocument = z.infer<typeof parsedDocumentSchema>

const manifestSchema = z.strictObject({
  kind: z.literal(PARSED_DOCUMENT_KIND),
  version: z.literal(1),
  engine: z.string().regex(/^[a-z][a-z0-9]*$/),
  engineVersion: z.string().min(1),
  parsedAt: z.string().min(1),
  input: inputSchema,
  counts: z.strictObject({ figures: count, tables: count, references: count.nullable(), citations: count.nullable() }),
  files: z.array(z.strictObject({
    path: z.string().min(1),
    role: z.enum(['markdown', 'figure', 'table', 'references']),
    sha256,
    bytes: count,
  })),
})

/** Content of `manifest.json`: the input hash and the hash of every produced file. */
export type ParsedManifest = z.infer<typeof manifestSchema>

/**
 * Validate the text of a `parse_document` result.
 * @param text - the text content block of the tool result.
 * @returns the parsed result.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the text is not JSON or does not match the result fields.
 */
export function parseParsedDocument(text: string): ParsedDocument {
  const result = parsedDocumentSchema.safeParse(parseJson(text, 'parsed document result'))
  if (!result.success) throw schemaFailure('parsed document result', result.error)
  return result.data
}

/**
 * Validate the text of a `manifest.json` file.
 * @param text - file content.
 * @returns the manifest.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the text is not JSON or does not match the manifest fields.
 */
export function parseParsedManifest(text: string): ParsedManifest {
  const result = manifestSchema.safeParse(parseJson(text, 'parsed document manifest'))
  if (!result.success) throw schemaFailure('parsed document manifest', result.error)
  return result.data
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    // JSON.parse throws only SyntaxError, whose message echoes the document text and so stays out of the report.
    void error
    throw invalid(`${what} is not JSON`)
  }
}

/** Settings of the evidence hook, resolved from configuration. */
export interface DocumentParsingSettings {
  /** Name of the model tool whose results the hook records. */
  readonly toolName: string
}

/**
 * Resolve the model tool name the hook listens to; the only place the MCP tool prefix is built.
 * @param serverName - name the MCP client plugin gives the document-parsing server.
 * @returns the settings.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when the name is not a valid MCP server name.
 */
export function resolveDocumentParsing(serverName: string): DocumentParsingSettings {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) {
    throw invalid('`documentParsing.serverName` must be 1 to 32 letters, digits, underscores, or hyphens')
  }
  return { toolName: `mcp__${serverName}__${PARSE_DOCUMENT_TOOL}` }
}

/**
 * Record a parsed document in the evidence ledger as a `file` source addressed by the SHA-256 of the bytes the server parsed.
 * The same document parsed by two engines, or twice, is one source because the source id covers kind, locator, and hash.
 * @param evidence - ledger; only `addSource` is used.
 * @param document - validated tool result.
 * @returns the stored source.
 * @throws EvidenceError when the ledger refuses the locator, for example a path outside `agentPathPrefixes`.
 */
export function recordParsedDocument(evidence: Pick<EvidenceService, 'addSource'>, document: ParsedDocument): Promise<SourceRecord> {
  return evidence.addSource({ kind: 'file', locator: document.input.path, contentHash: ContentHash(document.input.sha256) })
}
