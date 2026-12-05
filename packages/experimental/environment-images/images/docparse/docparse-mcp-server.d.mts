/** Validated configuration of the document-parsing MCP server. */
export interface ServerConfig {
  readonly workspace: string
  readonly outputRoot: string
  readonly maxInputBytes: number
  readonly maxOutputFiles: number
  readonly maxConcurrent: number
  readonly killGraceMs: number
  readonly defaultEngine: string
  readonly engines: Readonly<Record<string, {
    readonly version: string
    readonly summary: string
    readonly argv: readonly string[]
    readonly extensions: readonly string[]
    readonly timeoutMs: number
  }>>
}

/** One produced file as listed in `manifest.json`. */
export interface OutputFile {
  readonly path: string
  readonly role: 'markdown' | 'figure' | 'table' | 'references'
  readonly sha256: string
  readonly bytes: number
}

/** Counts of the parsed content; `references` and `citations` are null when the engine writes no `references.json`. */
export interface OutputCounts {
  readonly figures: number
  readonly tables: number
  readonly references: number | null
  readonly citations: number | null
}

/** Result of one `parse_document` call. */
export interface ParseResult {
  readonly kind: 'cantilune.parsed-document'
  readonly version: 1
  readonly engine: string
  readonly engineVersion: string
  readonly input: { readonly path: string; readonly name: string; readonly sha256: string; readonly bytes: number }
  readonly output: { readonly dir: string; readonly markdown: string; readonly manifest: string } & OutputCounts
}

export const PROTOCOL_VERSION: string
export const MANIFEST_KIND: 'cantilune.parsed-document'
export const MANIFEST_VERSION: 1
export class DocparseError extends Error {
  readonly code: string
  constructor(code: string, message: string)
}
export function parseServerConfig(raw: unknown): ServerConfig
export function resolveRequest(config: ServerConfig, request: { path?: unknown; engine?: unknown }): { engine: string; path: string }
export function roleOf(path: string): OutputFile['role'] | undefined
export function procGroupHasLiveProcess(pgid: number, procRoot?: string): Promise<boolean | undefined>
export function inspectOutput(directory: string, limit: number): Promise<{ files: OutputFile[]; counts: OutputCounts }>
export function createParser(config: ServerConfig, now?: () => Date): { parse(request: object, signal: AbortSignal): Promise<ParseResult> }
export function toolsOf(config: ServerConfig): object[]
export function respond(config: ServerConfig, parser: { parse(request: object, signal: AbortSignal): Promise<ParseResult> }, message: object, signal: AbortSignal): Promise<object>
export function serve(config: ServerConfig, streams: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }): Promise<void>
export function loadConfig(argv: readonly string[]): Promise<ServerConfig>
