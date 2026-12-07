/** Shared test harness mounting `storageDomain`, `evidence`, `verify`, and `deep-research` over fake ports. */

import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import * as evidencePlugin from '@moonweaveai/cantilune-experimental-evidence'
import { EvidenceActorId, type EvidenceActor } from '@moonweaveai/cantilune-experimental-evidence'
import type { ScholarPaper, ScholarSource } from '@moonweaveai/cantilune-experimental-scholar'
import * as verifyPlugin from '@moonweaveai/cantilune-experimental-verify'
import { SessionId } from '@moonweaveai/cantilune-session'
import {
  Config,
  DeepResearchError,
  ResearchRunId,
  createDeepResearchPlugin,
  type BrowserReadPort,
  type BrowserReadResult,
  type ConfigInput,
  type DeepResearchErrorCode,
  type DeepResearchPorts,
  type DeepResearchRequest,
  type DeepResearchService,
  type DocumentParseResult,
  type DocumentParserPort,
  type ScholarPort,
  type WebFetchPort,
  type WebFetchReadResult,
  type WebSearchHit,
  type WebSearchPort,
} from '../../src/index.ts'

/** Fixed test actor. */
export const TEST_ACTOR: EvidenceActor = {
  kind: 'resident',
  id: EvidenceActorId('researcher-test'),
}

/** Deterministic web search fake recording every query. */
export class FakeWebSearch implements WebSearchPort {
  readonly queries: string[] = []

  constructor(
    private readonly responder: (
      query: string,
      maxResults: number,
    ) => readonly WebSearchHit[] | Promise<readonly WebSearchHit[]>,
  ) {}

  async search(request: { readonly query: string; readonly maxResults: number }, signal: AbortSignal): Promise<readonly WebSearchHit[]> {
    signal.throwIfAborted()
    this.queries.push(request.query)
    return await this.responder(request.query, request.maxResults)
  }
}

interface FakeScholarRequest {
  readonly source: ScholarSource
  readonly query: string
  readonly limit: number
  readonly publishedBefore?: string | undefined
}

/** Deterministic scholar search fake recording every `(source, query, publishedBefore)` call. */
export class FakeScholar implements ScholarPort {
  readonly calls: { readonly source: ScholarSource; readonly query: string; readonly publishedBefore?: string | undefined }[] = []

  constructor(
    private readonly responder: (
      request: FakeScholarRequest,
      signal: AbortSignal,
    ) => readonly ScholarPaper[] | Promise<readonly ScholarPaper[]>,
  ) {}

  async search(
    request: FakeScholarRequest,
    signal: AbortSignal,
  ): Promise<readonly ScholarPaper[]> {
    signal.throwIfAborted()
    this.calls.push({ source: request.source, query: request.query, publishedBefore: request.publishedBefore })
    return await this.responder(request, signal)
  }
}

/** Deterministic `web_fetch` fake over a URL-to-response map. */
export class FakeWebFetch implements WebFetchPort {
  readonly urls: string[] = []

  constructor(private readonly pages: Readonly<Record<string, WebFetchReadResult | Error>>) {}

  fetch(url: string, _maxChars: number, signal: AbortSignal): Promise<WebFetchReadResult> {
    signal.throwIfAborted()
    this.urls.push(url)
    const entry = this.pages[url]
    if (entry instanceof Error) return Promise.reject(entry)
    if (entry === undefined) return Promise.resolve({ url, statusCode: 404, text: '' })
    return Promise.resolve(entry)
  }
}

/** Deterministic browser reader fake for JS-rendered pages. */
export class FakeBrowser implements BrowserReadPort {
  readonly urls: string[] = []

  constructor(private readonly pages: Readonly<Record<string, BrowserReadResult>>) {}

  readPage(url: string, _maxChars: number, signal: AbortSignal): Promise<BrowserReadResult> {
    signal.throwIfAborted()
    this.urls.push(url)
    const entry = this.pages[url]
    if (entry === undefined) return Promise.reject(new Error(`browser could not load ${url}`))
    return Promise.resolve(entry)
  }
}

/** Deterministic S2-10 document parser fake for PDFs and workspace files. */
export class FakeDocumentParser implements DocumentParserPort {
  readonly locators: string[] = []

  constructor(private readonly docs: Readonly<Record<string, DocumentParseResult>>) {}

  parseDocument(
    request: { readonly locator: string; readonly fetchUrl?: string | undefined; readonly maxChars: number },
    signal: AbortSignal,
  ): Promise<DocumentParseResult> {
    signal.throwIfAborted()
    this.locators.push(request.locator)
    const entry = this.docs[request.locator] ?? (request.fetchUrl === undefined ? undefined : this.docs[request.fetchUrl])
    if (entry === undefined) return Promise.reject(new Error(`parser could not read ${request.locator}`))
    return Promise.resolve(entry)
  }
}

/** Booted test context with mounted `evidence`, optional `verify`, and `deepResearch`. */
export interface BootedDeepResearch {
  readonly ctx: Context
  readonly deepResearch: DeepResearchService
  dispose(): Promise<void>
}

/** Options of {@link bootDeepResearch}. */
export interface BootDeepResearchOptions {
  readonly config?: ConfigInput
  readonly ports?: DeepResearchPorts
  readonly mountVerifiers?: boolean
  readonly runId?: string
}

/**
 * Boot `storageDomain`, `evidence`, optional `verify`, and `deep-research` on a fresh Cordis context.
 * @param options - plugin config, fake ports, verifier toggle, and deterministic run id.
 * @returns booted context and service handles.
 */
export async function bootDeepResearch(options: BootDeepResearchOptions = {}): Promise<BootedDeepResearch> {
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  await ctx.plugin(evidencePlugin, evidencePlugin.Config({}))
  if (options.mountVerifiers !== false) {
    await ctx.plugin(verifyPlugin, verifyPlugin.Config({}))
  }
  let counter = 0
  await ctx.plugin(
    createDeepResearchPlugin({
      ports: options.ports,
      newRunId: () => {
        counter += 1
        return ResearchRunId(options.runId ?? `research-test-${counter}`)
      },
    }),
    Config(options.config ?? {}),
  )
  return {
    ctx,
    deepResearch: ctx.deepResearch,
    dispose: () => ctx.fiber.dispose(),
  }
}

/**
 * Build a baseline {@link DeepResearchRequest} with valid attribution fields.
 * @param overrides - fields to replace.
 * @returns complete research request.
 */
export function researchRequest(overrides: Partial<DeepResearchRequest> = {}): DeepResearchRequest {
  return {
    query: 'What is the thermal efficiency of perovskite-silicon tandem solar cells?',
    createdBy: TEST_ACTOR,
    session: SessionId('session-dr-1'),
    seq: 1,
    cwd: '/workspace',
    ...overrides,
  }
}

/**
 * Await a promise expected to reject with {@link DeepResearchError} and return its stable code.
 * @param promise - operation expected to fail.
 * @returns the error code.
 */
export async function rejectedDeepResearchCode(promise: Promise<unknown>): Promise<DeepResearchErrorCode> {
  const failure: unknown = await promise.then(() => undefined, (reason: unknown) => reason)
  if (!(failure instanceof DeepResearchError)) {
    throw new Error(`expected DeepResearchError, got ${String(failure)}`)
  }
  return failure.code
}
