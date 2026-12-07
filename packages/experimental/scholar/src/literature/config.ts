/**
 * Deployment configuration of the literature funnel and its resolution into a validated spec.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/config
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import z from '@moonweaveai/schemastery'
import { watchIdOf, campaignRef } from './ids.ts'
import type { ExtractionRoute, WatchRequest, WatchSpec } from './types.ts'

/** Longest timer delay the platform accepts. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Every extraction route in the order the funnel prefers. */
export const EXTRACTION_ROUTES: readonly ExtractionRoute[] = ['arxiv-source', 'unpaywall', 'europe-pmc', 'zotero']

/** Watch kinds a seeded watch may name. */
export const WATCH_KINDS = ['arxiv', 'openreview', 'author', 'citations', 'daily-papers', 'feed'] as const

/**
 * One watch with every field present; blank text and an empty list mean absent.
 * The fields a kind needs are checked by {@link resolveLiteratureSpec}.
 */
export interface WatchConfig {
  /** Resident that owns the watch. */
  resident: string
  /** Campaign that asked for the watch. */
  campaign: string
  /** One of {@link WATCH_KINDS}. */
  kind: string
  /** `arxiv`: categories such as `cs.LG`. */
  categories: string[]
  /** `arxiv`: query added to the category filter. */
  query: string
  /** `openreview`: venue id. */
  venueId: string
  /** `author`: Semantic Scholar author id. */
  authorId: string
  /** `citations`: Semantic Scholar paper id. */
  paperId: string
  /** `feed`: catalog source id. */
  feedSource: string
  /** `feed`: flow `F1` to `F6`. */
  feedFlow: string
  /** `feed`: selected resource. */
  feedResource: string
}

/** Deployment configuration of the literature funnel plugin. */
export interface Config {
  /** Space that holds the literature database; the funnel acts there as the resident. */
  spaceId: string
  /** Principal that receives notifications about papers. */
  owner: string
  /** Title of the Space database the funnel creates on first indexing. */
  databaseTitle: string
  /** Score in `(0, 1]` at or above which a paper is sent to the intervention service. */
  notifyThreshold: number
  /** Score in `[0, notifyThreshold]` below which a paper is stored as seen and left out of every digest. */
  digestMinScore: number
  /** Weight in `(0, 1]` of a fully matched campaign. */
  campaignWeight: number
  /** Weight in `(0, 1]` of a fully matched user-model interest. */
  interestWeight: number
  /** Key prefix of the user-model preferences that state interests, such as `interest.`. */
  interestKeyPrefix: string
  /** Urgency in `[0, 1]` the funnel declares for a paper notification. */
  notifyUrgency: number
  /** Confidence in `[0, 1]` the funnel declares for a paper notification. */
  notifyConfidence: number
  /** Minutes between two polls of one watch. */
  pollIntervalMinutes: number
  /** Most new papers one poll scores. */
  maxPapersPerPoll: number
  /** Most notifications one poll sends; further papers above the threshold go to the digest. */
  maxNotifiesPerPoll: number
  /** Most watches one resident may hold. */
  maxWatchesPerResident: number
  /** Papers that must wait before `takeDigest` hands any out. */
  digestMinPapers: number
  /** Most papers one digest hands out. */
  digestMaxPapers: number
  /** Hours between two digests of one resident. */
  digestIntervalHours: number
  /** Longest takeaway, in characters. */
  takeawayChars: number
  /** Whether a poll indexes the papers it notifies. */
  indexNotified: boolean
  /** Most papers one poll indexes. */
  maxIndexPerPoll: number
  /** Extraction routes in the order they are tried; any subset of {@link EXTRACTION_ROUTES}. */
  extractionOrder: string[]
  /** Europe PMC full-text URL with a `{pmcid}` placeholder; `https:` only. */
  europePmcFullTextUrl: string
  /** Milliseconds before a web fetch is abandoned. */
  fetchTimeoutMs: number
  /** Most characters of fetched or inflated text the funnel reads. */
  maxFullTextChars: number
  /** Most entries one arXiv archive may hold. */
  maxArchiveEntries: number
  /** Longest database text field, in characters. */
  maxFieldChars: number
  /** Most claims one paper records. */
  maxClaimsPerPaper: number
  /** Most equations one row stores. */
  maxEquations: number
  /** Confidence in `[0, 1]` recorded with each literature claim. */
  claimConfidence: number
  /** Watches to add at load. */
  watches: WatchConfig[]
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}, except `spaceId` and `owner`. */
export type ConfigInput = Partial<Omit<Config, 'watches'>> & { watches?: Partial<WatchConfig>[] }

const watchSchema: z<Partial<WatchConfig>, WatchConfig> = z.object({
  resident: z.string().required(),
  campaign: z.string().default(''),
  kind: z.string().required(),
  categories: z.array(z.string()).default([]),
  query: z.string().default(''),
  venueId: z.string().default(''),
  authorId: z.string().default(''),
  paperId: z.string().default(''),
  feedSource: z.string().default(''),
  feedFlow: z.string().default(''),
  feedResource: z.string().default(''),
})

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  spaceId: z.string().required(),
  owner: z.string().required(),
  databaseTitle: z.string().default('Literature'),
  notifyThreshold: z.number().min(0.01).max(1).default(0.5),
  digestMinScore: z.number().min(0).max(1).default(0.1),
  campaignWeight: z.number().min(0.01).max(1).default(1),
  interestWeight: z.number().min(0.01).max(1).default(0.6),
  interestKeyPrefix: z.string().default('interest.'),
  notifyUrgency: z.number().min(0).max(1).default(0.4),
  notifyConfidence: z.number().min(0).max(1).default(0.7),
  pollIntervalMinutes: z.number().step(1).min(1).max(MAX_TIMER_MS / 60_000).default(60),
  maxPapersPerPoll: z.number().step(1).min(1).default(50),
  maxNotifiesPerPoll: z.number().step(1).min(0).default(5),
  maxWatchesPerResident: z.number().step(1).min(1).default(20),
  digestMinPapers: z.number().step(1).min(1).default(3),
  digestMaxPapers: z.number().step(1).min(1).default(10),
  digestIntervalHours: z.number().step(1).min(1).default(24),
  takeawayChars: z.number().step(1).min(80).default(600),
  indexNotified: z.boolean().default(true),
  maxIndexPerPoll: z.number().step(1).min(0).default(2),
  extractionOrder: z.array(z.string()).default([...EXTRACTION_ROUTES]),
  europePmcFullTextUrl: z.string().default('https://www.ebi.ac.uk/europepmc/webservices/rest/{pmcid}/fullTextXML'),
  fetchTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxFullTextChars: z.number().step(1).min(1).default(4_000_000),
  maxArchiveEntries: z.number().step(1).min(1).default(500),
  maxFieldChars: z.number().step(1).min(40).default(400),
  maxClaimsPerPaper: z.number().step(1).min(1).default(8),
  maxEquations: z.number().step(1).min(0).default(6),
  claimConfidence: z.number().min(0).max(1).default(0.5),
  watches: z.array(watchSchema).default([]),
})

/** Every key of {@link Config}; a test keeps it equal to the schema. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'spaceId', 'owner', 'databaseTitle', 'notifyThreshold', 'digestMinScore', 'campaignWeight', 'interestWeight', 'interestKeyPrefix',
  'notifyUrgency', 'notifyConfidence', 'pollIntervalMinutes', 'maxPapersPerPoll', 'maxNotifiesPerPoll',
  'maxWatchesPerResident', 'digestMinPapers', 'digestMaxPapers', 'digestIntervalHours', 'takeawayChars', 'indexNotified',
  'maxIndexPerPoll', 'extractionOrder', 'europePmcFullTextUrl', 'fetchTimeoutMs', 'maxFullTextChars', 'maxArchiveEntries',
  'maxFieldChars', 'maxClaimsPerPaper', 'maxEquations', 'claimConfidence', 'watches',
]

/** Validated, defaulted settings the funnel runs with. */
export interface LiteratureSpec extends Omit<Config, 'extractionOrder' | 'watches' | 'europePmcFullTextUrl'> {
  /** Routes in trial order. */
  readonly extractionOrder: readonly ExtractionRoute[]
  /** Europe PMC full-text URL template with a `{pmcid}` placeholder. */
  readonly europePmcFullTextUrl: string
  /** Watches to add at load, fully checked. */
  readonly watches: readonly WatchRequest[]
}

/**
 * Check a watch spec and trim its text fields.
 * @param spec - spec as requested.
 * @param label - names the watch in the failure message.
 * @returns the normalized spec.
 * @throws Error naming the label when a required field is blank or an arXiv category is blank.
 */
export function normalizeWatchSpec(spec: WatchSpec, label: string): WatchSpec {
  const text = (name: string, value: string): string => {
    if (value.trim() === '') throw new Error(`scholar-literature: ${label} of kind "${spec.kind}" needs "${name}"`)
    return value.trim()
  }
  switch (spec.kind) {
    case 'arxiv': {
      const categories = spec.categories.map(category => category.trim())
      if (categories.length === 0 || categories.some(category => category === '')) {
        throw new Error(`scholar-literature: ${label} of kind "arxiv" needs "categories" with non-blank entries`)
      }
      const query = spec.query?.trim()
      return { kind: 'arxiv', categories, ...(query === undefined || query === '' ? {} : { query }) }
    }
    case 'openreview':
      return { kind: 'openreview', venueId: text('venueId', spec.venueId) }
    case 'author':
      return { kind: 'author', authorId: text('authorId', spec.authorId) }
    case 'citations':
      return { kind: 'citations', paperId: text('paperId', spec.paperId) }
    case 'daily-papers':
      return { kind: 'daily-papers' }
    case 'feed': {
      const resource = spec.resource?.trim()
      return {
        kind: 'feed', source: text('feedSource', spec.source), flow: text('feedFlow', spec.flow),
        ...(resource === undefined || resource === '' ? {} : { resource }),
      }
    }
    /* v8 ignore next 2 -- closed union checked by the compiler. */
    default:
      return assertNever(spec)
  }
}

/**
 * Build the spec of a configured watch.
 * @param input - watch as written in `cordis.yml`.
 * @param label - names the watch in the failure message.
 * @returns the normalized spec.
 * @throws Error naming the label when the kind is unknown or a required field is blank.
 */
export function resolveWatchSpec(input: WatchConfig, label: string): WatchSpec {
  switch (input.kind) {
    case 'arxiv':
      return normalizeWatchSpec({ kind: 'arxiv', categories: input.categories, query: input.query }, label)
    case 'openreview':
      return normalizeWatchSpec({ kind: 'openreview', venueId: input.venueId }, label)
    case 'author':
      return normalizeWatchSpec({ kind: 'author', authorId: input.authorId }, label)
    case 'citations':
      return normalizeWatchSpec({ kind: 'citations', paperId: input.paperId }, label)
    case 'daily-papers':
      return { kind: 'daily-papers' }
    case 'feed':
      return normalizeWatchSpec({ kind: 'feed', source: input.feedSource, flow: input.feedFlow, resource: input.feedResource }, label)
    default:
      throw new Error(`scholar-literature: ${label} names unknown kind "${input.kind}"; use one of ${WATCH_KINDS.join(', ')}`)
  }
}

/**
 * Derive the content id of a watch.
 * @param request - the watch.
 * @returns the id, equal for equal campaign and spec.
 */
export function watchIdFor(request: Pick<WatchRequest, 'campaign' | 'spec'>) {
  return watchIdOf(JSON.stringify([request.campaign ?? null, request.spec]))
}

/**
 * Validate a configuration and resolve its seeded watches.
 * @param config - schema-validated plugin configuration.
 * @returns the settings the funnel runs with.
 * @throws Error naming the offending key when a value is blank, a route is unknown or repeated, the Europe PMC URL is not an
 *   `https:` template with `{pmcid}`, a digest bound is inconsistent, or a seeded watch is invalid.
 */
export function resolveLiteratureSpec(config: Config): LiteratureSpec {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`scholar-literature: unknown config key "${unknownKey}"`)
  for (const key of ['spaceId', 'owner', 'databaseTitle'] as const) {
    if (config[key].trim() === '') throw new Error(`scholar-literature: "${key}" must not be blank`)
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,62}\.$/u.test(config.interestKeyPrefix)) {
    throw new Error('scholar-literature: "interestKeyPrefix" must be a user-model key prefix ending in "."')
  }
  const routes: ExtractionRoute[] = []
  for (const name of config.extractionOrder) {
    const route = EXTRACTION_ROUTES.find(candidate => candidate === name)
    if (route === undefined) throw new Error(`scholar-literature: "extractionOrder" names unknown route "${name}"`)
    if (routes.includes(route)) throw new Error(`scholar-literature: "extractionOrder" names route "${name}" twice`)
    routes.push(route)
  }
  if (routes.length === 0) throw new Error('scholar-literature: "extractionOrder" must name at least one route')
  if (!config.europePmcFullTextUrl.startsWith('https://') || !config.europePmcFullTextUrl.includes('{pmcid}')) {
    throw new Error('scholar-literature: "europePmcFullTextUrl" must be an https: URL template containing "{pmcid}"')
  }
  if (config.digestMinScore > config.notifyThreshold) {
    throw new Error('scholar-literature: "digestMinScore" must not exceed "notifyThreshold"')
  }
  if (config.digestMinPapers > config.digestMaxPapers) {
    throw new Error('scholar-literature: "digestMinPapers" must not exceed "digestMaxPapers"')
  }
  const watches = config.watches.map((watch, index): WatchRequest => {
    if (watch.resident.trim() === '') throw new Error(`scholar-literature: watches[${index}] needs "resident"`)
    const campaign = watch.campaign.trim()
    return {
      resident: ResidentId(watch.resident.trim()),
      ...(campaign === '' ? {} : { campaign: campaignRef(campaign) }),
      spec: resolveWatchSpec(watch, `watches[${index}]`),
    }
  })
  return Object.assign({}, config, { extractionOrder: routes, watches })
}
