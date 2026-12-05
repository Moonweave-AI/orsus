/** Validated adapter options; launch options are absent when `grobidUrl` is set. */
export interface AdapterOptions {
  readonly input: string
  readonly output: string
  readonly requestTimeoutMs: number
  readonly maxAssetBytes: number
  readonly grobidUrl?: string
  readonly home?: string
  readonly javaHome?: string
  readonly heapMiB?: number
  readonly port?: number
  readonly adminPort?: number
  readonly tempDir?: string
  readonly startupTimeoutMs?: number
}

/** XML element node produced by `parseXml`. */
export interface XmlNode {
  readonly name: string
  readonly attrs: Readonly<Record<string, string>>
  readonly children: readonly (XmlNode | string)[]
}

/** Reference list entry written to references.json. */
export interface Reference {
  readonly id: string | null
  readonly title: string | null
  readonly authors: readonly string[]
  readonly venue: string | null
  readonly year: number | null
  readonly volume: string | null
  readonly issue: string | null
  readonly pages: string | null
  readonly doi: string | null
  readonly raw: string | null
}

/** Files produced by `convertTei`. */
export interface Converted {
  readonly markdown: string
  readonly tables: readonly { readonly name: string, readonly csv: string }[]
  readonly figures: readonly { readonly name: string, readonly bytes: Buffer }[]
  readonly references: {
    readonly references: readonly Reference[]
    readonly citations: readonly { readonly refId: string, readonly marker: string, readonly context: string, readonly section: string | null }[]
  }
}

/** Failure with a code that the entry point writes to error.json. */
export class AdapterError extends Error {
  readonly code: string
  constructor(code: string, message: string)
}

export function parseAdapterArgs(argv: readonly string[]): AdapterOptions
export function parseXml(xml: string): XmlNode
export function convertTei(tei: string, assets: ReadonlyMap<string, Buffer>): Converted
export function readZip(zip: Buffer, maxBytes: number): Map<string, Buffer>
export function startGrobid(options: AdapterOptions): Promise<{ url: string, stop: () => Promise<void> }>
export function run(options: AdapterOptions): Promise<void>
export function main(argv: readonly string[]): Promise<number>
