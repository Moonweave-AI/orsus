/** Shared fixtures and typed fakes for the literature funnel tests. */

import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { DutyFeedItem, FeedReader } from '@moonweaveai/orsus-experimental-duty'
import { Config as EvidenceConfig, createEvidencePlugin, type EvidenceService } from '@moonweaveai/orsus-experimental-evidence'
import { NotificationId, type NotifyRequest, type NotifyResult } from '@moonweaveai/orsus-experimental-intervention'
import { FactId } from '@moonweaveai/orsus-experimental-memory'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import type { PreferenceItem } from '@moonweaveai/orsus-experimental-user-model'
import { SessionId } from '@moonweaveai/orsus-session'
import type { WebFetchResult } from '@moonweaveai/orsus-web'
import type { ScholarPaper, ScholarSearchRequest, ScholarSearchResult, ScholarService } from '../../src/types.ts'
import type { ScholarError as ScholarErrorType } from '../../src/errors.ts'
import type { ConfigInput } from '../../src/literature/config.ts'
import type { LiteratureDatabase } from '../../src/literature/database.ts'
import type { ExtractionPorts } from '../../src/literature/extract.ts'
import type { LiteratureServiceImpl as LiteratureServiceImplType, LiteratureServiceOptions } from '../../src/literature/service.ts'
import type { Candidate, CampaignInterest, PdfExtractor, WatchRequest } from '../../src/literature/types.ts'

const isLib = process.env.ORSUS_EXAMPLE_MODE === 'lib'
const { ScholarError } = await import(
  isLib ? '../../lib/types/errors.js' : '../../src/errors.ts',
) as typeof import('../../src/errors.ts')
const { Config, resolveLiteratureSpec } = await import(
  isLib ? '../../lib/types/literature/config.js' : '../../src/literature/config.ts',
) as typeof import('../../src/literature/config.ts')
const { createHeuristicAnalyzer } = await import(
  isLib ? '../../lib/types/literature/analyze.js' : '../../src/literature/analyze.ts',
) as typeof import('../../src/literature/analyze.ts')
const { openLiteratureDomain } = await import(
  isLib ? '../../lib/types/literature/schema.js' : '../../src/literature/schema.ts',
) as typeof import('../../src/literature/schema.ts')
const { LiteratureServiceImpl } = await import(
  isLib ? '../../lib/types/literature/service.js' : '../../src/literature/service.ts',
) as typeof import('../../src/literature/service.ts')
const { campaignRef, paperKeyOf } = await import(
  isLib ? '../../lib/types/literature/ids.js' : '../../src/literature/ids.ts',
) as typeof import('../../src/literature/ids.ts')

/** Resident every funnel test acts for. */
export const ADA = ResidentId('ada')

/** Session that claims cite. */
export const ORIGIN_SESSION = SessionId('literature-session-1')

/** Base configuration every test starts from. */
export const BASE_CONFIG: ConfigInput = { spaceId: 'research', owner: 'owner-1' }

/** Read a repository-authored fixture. */
export function fixtureText(name: string): string {
  return readFileSync(new URL(`../fixtures/literature/${name}`, import.meta.url), 'utf8')
}

/** Read a JSON fixture of scholar papers by source. */
export function scholarPapers(): Readonly<Record<string, readonly ScholarPaper[]>> {
  return JSON.parse(fixtureText('scholar-papers.json')) as Record<string, ScholarPaper[]>
}

/** Read the recorded feed items. */
export function feedItems(): readonly DutyFeedItem[] {
  return JSON.parse(fixtureText('feed-items.json')) as DutyFeedItem[]
}

function tarEntry(name: string, content: string): Uint8Array {
  const body = new TextEncoder().encode(content)
  const header = new Uint8Array(512)
  header.set(new TextEncoder().encode(name), 0)
  header.set(new TextEncoder().encode(`${body.length.toString(8).padStart(11, '0')}\0`), 124)
  header.set(new TextEncoder().encode('0'), 156)
  header.set(new TextEncoder().encode('ustar\0'), 257)
  const padded = new Uint8Array(Math.ceil(body.length / 512) * 512)
  padded.set(body)
  return Uint8Array.from([...header, ...padded])
}

/**
 * Build a gzip-compressed ustar archive.
 * @param files - file contents by path.
 * @returns archive bytes.
 */
export function archiveOf(files: Readonly<Record<string, string>>): Uint8Array {
  const entries = Object.entries(files).flatMap(([name, content]) => [...tarEntry(name, content)])
  return gzipSync(Uint8Array.from([...entries, ...new Uint8Array(1024)]))
}

/** The archive arXiv serves for the RSA fixture paper. */
export function rsaArchive(): Uint8Array {
  return archiveOf({ 'paper.tex': fixtureText('rsa-source.tex'), 'macros.tex': fixtureText('macros.tex') })
}

/** Scholar failure with a stable code. */
export function scholarFailure(code: 'SCHOLAR_NOT_FOUND' | 'SCHOLAR_HTTP_ERROR' | 'SCHOLAR_RATE_LIMITED' = 'SCHOLAR_HTTP_ERROR'): ScholarErrorType {
  return new ScholarError('the source failed', code, { source: 'arxiv' })
}

/** Typed scholar fake: answers from tables and records every call. */
export class ScholarFake {
  readonly calls: string[] = []
  /** Papers by `search` source. */
  search$: Record<string, readonly ScholarPaper[]> = {}
  venue$: readonly ScholarPaper[] = []
  author$: readonly ScholarPaper[] = []
  citations$: readonly ScholarPaper[] = []
  daily$: readonly ScholarPaper[] = []
  archive$: Uint8Array | Error = new Error('no archive')
  openAccess$: { pdfUrl?: string } | Error = {}
  failWith: Error | undefined

  private result(source: ScholarPaper['source'], papers: readonly ScholarPaper[]): ScholarSearchResult {
    if (this.failWith !== undefined) throw this.failWith
    return { source, papers, excluded: 0, cached: false, retrievedAt: '2026-12-05T00:00:00.000Z' }
  }

  readonly service: Pick<ScholarService, 'search' | 'venuePapers' | 'authorPapers' | 'citations' | 'dailyPapers' | 'arxivSource' | 'openAccess'> = {
    search: (request: ScholarSearchRequest) => {
      this.calls.push(`search:${request.source}:${request.query}:${(request.categories ?? []).join(',')}`)
      return Promise.resolve(this.result(request.source, this.search$[request.source] ?? []))
    },
    venuePapers: (request) => {
      this.calls.push(`venue:${request.venueId}`)
      return Promise.resolve(this.result('openreview', this.venue$))
    },
    authorPapers: (request) => {
      this.calls.push(`author:${request.authorId}`)
      return Promise.resolve(this.result('semantic-scholar', this.author$))
    },
    citations: (request) => {
      this.calls.push(`citations:${request.paperId}`)
      return Promise.resolve(this.result('semantic-scholar', this.citations$))
    },
    dailyPapers: () => {
      this.calls.push('daily')
      return Promise.resolve(this.result('huggingface', this.daily$))
    },
    arxivSource: (request) => {
      this.calls.push(`archive:${request.id}`)
      if (this.archive$ instanceof Error) return Promise.reject(this.archive$)
      return Promise.resolve({ id: request.id, bytes: this.archive$, sha256: 'a'.repeat(64), retrievedAt: '2026-12-05T00:00:00.000Z' })
    },
    openAccess: (request) => {
      this.calls.push(`open-access:${request.doi}`)
      if (this.openAccess$ instanceof Error) return Promise.reject(this.openAccess$)
      const location = this.openAccess$.pdfUrl === undefined ? undefined : { url: 'https://repo.example.invalid/landing', pdfUrl: this.openAccess$.pdfUrl }
      return Promise.resolve({
        openAccess: {
          doi: request.doi, isOpenAccess: location !== undefined, best: location, locations: location === undefined ? [] : [location],
        },
        cached: false,
        retrievedAt: '2026-12-05T00:00:00.000Z',
      })
    },
  }
}

/** Web fetch fake: answers per URL and records every request. */
export class WebFake {
  readonly urls: string[] = []
  answers = new Map<string, WebFetchResult | Error>()

  readonly service: ExtractionPorts['web'] = {
    fetch: (request) => {
      this.urls.push(request.url)
      const answer = this.answers.get(request.url)
      if (answer === undefined) return Promise.reject(new Error('unexpected fetch'))
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    },
  }

  /** Answer one URL with text. */
  text(url: string, content: string, statusCode = 200, truncated = false): void {
    this.answers.set(url, { url, statusCode, body: { kind: 'text', content }, truncated })
  }
}

/** Feed reader fake over the recorded items. */
export function feedReader(items: readonly DutyFeedItem[] = feedItems(), owned = true): FeedReader & { readonly reads: string[] } {
  const reads: string[] = []
  return {
    reads,
    owns: () => owned,
    read: (ref) => {
      reads.push(`${ref.source}/${ref.flow}/${ref.resource ?? ''}`)
      return Promise.resolve(items)
    },
  }
}

/** PDF extractor fake that returns one fixed paper per URL. */
export function pdfExtractor(result: Awaited<ReturnType<PdfExtractor['extract']>> | Error): PdfExtractor & { readonly urls: string[] } {
  const urls: string[] = []
  return {
    urls,
    extract: (request) => {
      urls.push(`${request.route}:${request.url}`)
      return result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
    },
  }
}

/** Intervention fake: records requests and answers with a fixed outcome. */
export function interventionFake(outcome: NotifyResult['outcome'] = 'delivered') {
  const requests: NotifyRequest[] = []
  let failure: Error | undefined
  return {
    requests,
    failNext(error: Error) { failure = error },
    notify: (request: NotifyRequest): Promise<NotifyResult> => {
      requests.push(request)
      if (failure !== undefined) {
        const error = failure
        failure = undefined
        return Promise.reject(error)
      }
      return Promise.resolve({
        id: NotificationId(`n-${requests.length}`), outcome, reason: 'positive-score', score: request.value, threshold: 0.1, routes: ['inbox'],
      })
    },
  }
}

/** User-model fake holding preferences. */
export function userModelFake(preferences: Readonly<Record<string, string>>) {
  const items = Object.entries(preferences).map(([key, value], index): PreferenceItem => ({
    kind: 'preference', id: FactId(`fact-${index}`), key, value, trust: 'verified',
    source: { session: ORIGIN_SESSION, seq: 1 }, validFrom: new Date('2026-01-01T00:00:00Z'),
  }))
  return { list: () => Promise.resolve(items) }
}

/** Database fake: one row per paper key. */
export function databaseFake(): LiteratureDatabase & {
  readonly rows: Map<string, { candidate: Candidate; fields: unknown }>
  failWith: Error | undefined
} {
  const rows = new Map<string, { candidate: Candidate; fields: unknown }>()
  const fake = {
    rows,
    failWith: undefined as Error | undefined,
    upsert: (_resident: string, candidate: Candidate, analysis: unknown, meta: unknown) => {
      if (fake.failWith !== undefined) return Promise.reject(fake.failWith)
      rows.set(candidate.key, { candidate, fields: { analysis, meta } })
      return Promise.resolve(`row-${rows.size}`)
    },
  }
  return fake
}

/** A campaign the funnel scores against. */
export const SPARSE_CAMPAIGN: CampaignInterest = {
  id: campaignRef('campaign-sparse'), title: 'Sparse attention', keywords: ['long context', 'routing'],
}

/** Booted funnel over a real storage domain and evidence ledger. */
export interface BootedFunnel {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly evidence: EvidenceService
  readonly service: LiteratureServiceImplType
  readonly scholar: ScholarFake
  readonly web: WebFake
  readonly intervention: ReturnType<typeof interventionFake>
  readonly database: ReturnType<typeof databaseFake>
  readonly options: LiteratureServiceOptions
  dispose(): Promise<void>
}

/** Overrides of {@link bootFunnel}. */
export interface BootFunnelOptions {
  readonly config?: ConfigInput
  readonly preferences?: Readonly<Record<string, string>>
  readonly campaigns?: readonly CampaignInterest[]
  readonly feeds?: FeedReader | undefined
  readonly pdf?: PdfExtractor | undefined
  readonly media?: MemoryStorageMedia
  readonly claimOrigin?: boolean
}

/**
 * Boot the service over an in-memory storage domain, a real evidence ledger, and typed fakes.
 * @param options - overrides.
 * @returns the service and the handles tests observe.
 */
export async function bootFunnel(options: BootFunnelOptions = {}): Promise<BootedFunnel> {
  const ctx = new Context()
  const clock = createFakeClock(new Date('2026-12-05T08:00:00Z'))
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(createEvidencePlugin({ clock }), EvidenceConfig({}))
  const spec = resolveLiteratureSpec(Config({ ...BASE_CONFIG, ...options.config }))
  const domain = await openLiteratureDomain(ctx.storageDomain)
  const scholar = new ScholarFake()
  const web = new WebFake()
  const intervention = interventionFake()
  const database = databaseFake()
  const serviceOptions: LiteratureServiceOptions = {
    spec, clock, domain, scholar: scholar.service, web: web.service, feeds: options.feeds, pdf: options.pdf,
    evidence: ctx.evidence, intervention, userModel: userModelFake(options.preferences ?? {}), database,
    analyzer: createHeuristicAnalyzer({
      maxFieldChars: spec.maxFieldChars, maxClaims: spec.maxClaimsPerPaper, maxEquations: spec.maxEquations,
    }),
    claimOrigin: { origin: () => options.claimOrigin === false ? undefined : { session: ORIGIN_SESSION, seq: 0 } },
  }
  const service = new LiteratureServiceImpl(serviceOptions)
  const campaigns = options.campaigns ?? [SPARSE_CAMPAIGN]
  service.registerCampaigns({ name: 'fixture-campaigns', active: () => campaigns })
  return {
    ctx, clock, media, evidence: ctx.evidence, service, scholar, web, intervention, database, options: serviceOptions,
    dispose: async () => {
      await service.dispose()
      await domain.close()
      await ctx.fiber.dispose()
    },
  }
}

/** A watch of every kind over the fixtures. */
export function watchOf(spec: WatchRequest['spec'], campaign?: string): WatchRequest {
  return { resident: ADA, spec, ...campaign === undefined ? {} : { campaign: campaignRef(campaign) } }
}

/** Candidate for the RSA fixture paper. */
export function rsaCandidate(extra: Partial<Candidate> = {}): Candidate {
  const base = { origin: 'arxiv', id: '2412.00001', arxivId: '2412.00001' }
  return {
    key: paperKeyOf(base), ...base, title: 'Routed Sparse Attention for Long Context', authors: ['A. Author'],
    abstract: 'Long context language models need cheaper attention. We propose block routing for sparse attention.',
    url: 'https://arxiv.org/abs/2412.00001', ...extra,
  }
}
