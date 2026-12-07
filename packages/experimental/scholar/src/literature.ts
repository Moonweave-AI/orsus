/**
 * Literature funnel (`ctx.literature`): per-resident watches over arXiv, OpenReview, Semantic Scholar, Hugging Face daily
 * papers, and feed-collector subscriptions; relevance scoring; notification or digest; full-text extraction that prefers the
 * arXiv source archive; one Space database row per paper; located claims in the evidence ledger.
 * @module @moonweaveai/cantilune-experimental-scholar/literature
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/cantilune-experimental-evidence'
import type {} from '@moonweaveai/cantilune-experimental-heartbeat'
import type {} from '@moonweaveai/cantilune-experimental-intervention'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import type {} from '@moonweaveai/cantilune-experimental-user-model'
import type {} from '@moonweaveai/cantilune-experimental-workspace-domain'
import type {} from '@moonweaveai/cantilune-storage-domain'
import type {} from '@moonweaveai/cantilune-tools'
import type {} from '@moonweaveai/cantilune-web'
import { systemClock, type Clock } from '@moonweaveai/cantilune-util-time'
import type {} from './index.ts'
import { literatureCheckAgenda, literatureLearnAgenda } from './literature/agenda.ts'
import { createHeuristicAnalyzer } from './literature/analyze.ts'
import { Config, resolveLiteratureSpec } from './literature/config.ts'
import { createLiteratureDatabase } from './literature/database.ts'
import {
  createDocparseMcpPdfExtractor,
  createToolsDocparseMcpClients,
  type DocparseMcpPdfExtractorOptions,
  type ToolsDocparseClientOptions,
} from './literature/docparse-pdf.ts'
import { rowKey } from './literature/ids.ts'
import { openLiteratureDomain } from './literature/schema.ts'
import { LiteratureServiceImpl } from './literature/service.ts'
import type { LiteratureService, PaperAnalyzer, PdfExtractor, ClaimOriginSource } from './literature/types.ts'
import type { FeedReader } from '@moonweaveai/cantilune-experimental-duty'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'

export { Config, EXTRACTION_ROUTES, WATCH_KINDS, normalizeWatchSpec, resolveLiteratureSpec, resolveWatchSpec, type ConfigInput, type LiteratureSpec, type WatchConfig } from './literature/config.ts'
export { createHeuristicAnalyzer, type AnalyzerLimits } from './literature/analyze.ts'
export { digestItems, failureItems, literatureCheckAgenda, literatureLearnAgenda } from './literature/agenda.ts'
export { createLiteratureDatabase, LITERATURE_COLUMNS, type DatabaseOptions, type DatabaseStore, type LiteratureDatabase, type RowMeta } from './literature/database.ts'
export {
  DOCPARSE_DEFAULT_ENGINE_ORDER,
  DOCPARSE_ENGINES,
  DOCPARSE_MANIFEST_KIND,
  DOCPARSE_MANIFEST_VERSION,
  DOCPARSE_TOOL_NAME,
  DocparseMcpPdfExtractor,
  createDocparseMcpPdfExtractor,
  createLocalDocparseWorkspace,
  createToolsDocparseMcpClients,
  fetchPdfBytes,
  isDocparseEngine,
  parseDocparseMarkdown,
  type DocparseEngine,
  type DocparseMcpClient,
  type DocparseMcpPdfExtractorOptions,
  type DocparseMcpToolResult,
  type DocparsePdfLimits,
  type DocparseToolDescriptor,
  type DocparseWorkspace,
  type LocalDocparseWorkspaceOptions,
  type StagedPdf,
  type ToolsDocparseClientOptions,
} from './literature/docparse-pdf.ts'
export * from './literature/errors.ts'
export { extractPaper, type Extraction, type ExtractionPorts } from './literature/extract.ts'
export * from './literature/ids.ts'
export { parseJats } from './literature/jats.ts'
export { candidateFromFeed, candidateFromScholar, pollWatch, type PollPorts } from './literature/poll.ts'
export { literatureDomainSpec, openLiteratureDomain, type LiteratureDomain } from './literature/schema.ts'
export { scoreCandidate, takeawayOf, words, type Scored, type ScoringTerm } from './literature/score.ts'
export { LiteratureServiceImpl, type LiteratureServiceOptions } from './literature/service.ts'
export { extractArchive, mainSource, parseTex, plainTex, readArchive, type ArchiveLimits } from './literature/tex.ts'
export type * from './literature/types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Literature funnel: watches, scoring, digest, extraction, and indexing. */
    literature: LiteratureService
  }
}

/** Cordis plugin name. */
export const name = 'scholar-literature'

/** Services required before `ctx.literature` mounts; `zotero` is used when present. */
export const inject = ['storageDomain', 'scholar', 'evidence', 'intervention', 'userModel', 'workspaceDomain', 'heartbeat', 'web', 'residents']

/** Same-process dependencies accepted by {@link createLiteraturePlugin}. */
export interface LiteraturePluginOptions {
  /** Time source; defaults to `systemClock`. */
  readonly clock?: Clock | undefined
  /** The feed collector's subscriptions; without it `feed` watches fail with `LITERATURE_SOURCE_FAILED`. */
  readonly feeds?: FeedReader | undefined
  /** PDF reader; without it (and without `docparse` / `docparseFromTools`) the PDF routes fail with `LITERATURE_EXTRACTOR_UNAVAILABLE`. */
  readonly pdf?: PdfExtractor | undefined
  /** Explicit S2-10 docparse MCP extractor wiring; used when `pdf` is omitted. */
  readonly docparse?: DocparseMcpPdfExtractorOptions | undefined
  /**
   * Automatic S2-10 docparse wiring over `ctx.tools` (`parse_document` / `*__parse_document`); used when `pdf`
   * and `docparse` are omitted and at least one docparse MCP tool is registered on `ctx.tools`.
   */
  readonly docparseFromTools?: (Omit<DocparseMcpPdfExtractorOptions, 'clients'> & ToolsDocparseClientOptions) | undefined
  /** Field and claim derivation; defaults to the heuristic analyzer. */
  readonly analyzer?: PaperAnalyzer | undefined
  /** Session that claims cite; defaults to the resident's most recently active open thread at event sequence 0. */
  readonly claimOrigin?: ClaimOriginSource | undefined
}

/** Cordis plugin object providing `ctx.literature`. */
export interface LiteraturePlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Open the `literature_watch` domain, add the configured watches, register the agenda providers, and mount `ctx.literature`.
   * @param ctx - Host Cordis context with the injected services.
   * @param config - validated plugin configuration.
   * @returns resolution once `ctx.literature` is provided.
   * @throws Error when the configuration is unusable, before anything registers.
   */
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build the plugin over explicit same-process dependencies; the module itself is the plugin over the production defaults.
 * @param options - clock, feed reader, PDF reader, analyzer, and claim origin source.
 * @returns Cordis plugin object.
 */
export function createLiteraturePlugin(options: LiteraturePluginOptions): LiteraturePlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Open the `literature_watch` domain, add the configured watches, register the agenda providers, and mount `ctx.literature`.
 * @param ctx - Host Cordis context with the injected services.
 * @param config - validated plugin configuration.
 * @returns resolution once `ctx.literature` is provided.
 * @throws Error when the configuration is unusable, before anything registers.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, {})
}
/* jscpd:ignore-end */

function residentClaimOrigin(ctx: Context): ClaimOriginSource {
  return {
    origin: (resident: ResidentId) => {
      const threads = ctx.residents.threads(resident)
      const thread = [...threads].filter(entry => entry.state === 'open').sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0]
      return thread === undefined ? undefined : { session: thread.sessionId, seq: 0 }
    },
  }
}

async function start(ctx: Context, config: Config, options: LiteraturePluginOptions): Promise<void> {
  const spec = resolveLiteratureSpec(config)
  const staticPdf = options.pdf
    ?? (options.docparse === undefined ? undefined : createDocparseMcpPdfExtractor(options.docparse))
  const docparseTools = staticPdf === undefined ? options.docparseFromTools : undefined
  if (docparseTools !== undefined) {
    // Validate limits and engineOrder at load before opening storage.
    createDocparseMcpPdfExtractor({ ...docparseTools, clients: [] })
  }
  const domain = await openLiteratureDomain(ctx.storageDomain)
  const databases = domain.table('databases')
  const service = new LiteratureServiceImpl({
    spec,
    clock: options.clock ?? systemClock,
    domain,
    scholar: ctx.scholar,
    web: ctx.web,
    get zotero() { return ctx.get('zotero') },
    feeds: options.feeds,
    get pdf() {
      if (staticPdf !== undefined) return staticPdf
      if (docparseTools === undefined) return undefined
      const tools = ctx.get('tools')
      if (tools === undefined) return undefined
      const clients = createToolsDocparseMcpClients(tools, { toolNames: docparseTools.toolNames })
      return clients.length === 0 ? undefined : createDocparseMcpPdfExtractor({ ...docparseTools, clients })
    },
    evidence: ctx.evidence,
    intervention: ctx.intervention,
    userModel: ctx.userModel,
    database: createLiteratureDatabase({
      workspace: ctx.workspaceDomain,
      spaceId: spec.spaceId,
      title: spec.databaseTitle,
      store: {
        get: spaceId => databases.get(rowKey(spaceId, 'database'))?.docId,
        set: (spaceId, docId) => databases.put(rowKey(spaceId, 'database'), { docId }),
      },
    }),
    analyzer: options.analyzer ?? createHeuristicAnalyzer({
      maxFieldChars: spec.maxFieldChars, maxClaims: spec.maxClaimsPerPaper, maxEquations: spec.maxEquations,
    }),
    claimOrigin: options.claimOrigin ?? residentClaimOrigin(ctx),
  })
  try {
    for (const watch of spec.watches) await service.addWatch(watch)
  } catch (error: unknown) {
    await service.dispose()
    await domain.close()
    throw error
  }
  // Cordis runs yielded disposers in reverse: withdraw the agenda providers and `ctx.literature`,
  // then stop work and close the domain.
  ctx.effect(function* () {
    yield async () => {
      await service.dispose()
      await domain.close()
    }
    yield ctx.provide('literature', service)
    yield ctx.heartbeat.registerAgenda('check', literatureCheckAgenda(service))
    yield ctx.heartbeat.registerAgenda('learn', literatureLearnAgenda(service))
  }, 'scholar-literature.service')
}
