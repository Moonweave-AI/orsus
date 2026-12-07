/**
 * Validated configuration schema and explicit request-to-spec resolution for the science pack.
 * Every deployment-varying parameter (base URLs, polite rate limits, timeouts, byte caps, cache root,
 * and docparse server references) lives here rather than in hardcoded constants.
 * @module @moonweaveai/cantilune-experimental-pack-science/config
 */

import z from '@moonweaveai/schemastery'
import { PackScienceError } from './errors.ts'
import { isScienceConnectorId, SCIENCE_CONNECTORS, type ScienceConnectorId } from './types.ts'

/** Longest delay any configured interval or backoff may name (1 hour in ms). */
const MAX_WAIT_MS = 3_600_000

/** Longest timer value accepted by Node's `AbortSignal.timeout`. */
const MAX_TIMER_MS = 2 ** 31 - 1

const EMAIL_PATTERN = /^[^\s@<>"',;:()[\]\\]+@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]+$/
const NCBI_TOOL_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/
const POSIX_ABS_PATH_PATTERN = /^\/[^\s\\]*$/

/** Configurable base URLs for each scientific connector and RCSB coordinate downloads. */
export interface ScienceBaseUrls {
  /** NCBI E-utilities base URL. */
  ncbiEntrez: string
  /** UniProt REST API base URL. */
  uniprot: string
  /** RCSB PDB Data API base URL. */
  rcsbPdb: string
  /** RCSB PDB coordinate file download base URL. */
  rcsbPdbFiles: string
  /** AlphaFold DB REST API base URL. */
  alphafoldDb: string
  /** ChEMBL REST API base URL. */
  chembl: string
  /** Reactome Content Service base URL. */
  reactome: string
  /** ClinicalTrials.gov API v2 base URL. */
  clinicaltrials: string
  /** Galaxy server base URL. */
  galaxy: string
}

/** References to the three document parsing servers used for scientific PDF extraction. */
export interface DocparseServerRefs {
  /** MinerU image or server reference. */
  mineru: string
  /** Docling image or server reference. */
  docling: string
  /** GROBID image or server reference. */
  grobid: string
}

/** Deployment configuration of `@moonweaveai/cantilune-experimental-pack-science`. */
export interface Config {
  /** Contact email sent to NCBI Entrez (`email`) and included in the polite `User-Agent` header. */
  contact: string
  /** Product token prefix sent in `User-Agent` headers. */
  userAgent: string
  /** Tool identifier passed to NCBI Entrez `tool` query parameter. */
  ncbiTool: string
  /** Connectors enabled for queries; disabled connectors fail with `PACK_SCIENCE_CONNECTOR_DISABLED`. */
  enabledConnectors: string[]
  /** Per-connector base URLs. */
  baseUrls: ScienceBaseUrls
  /** Minimum milliseconds between consecutive requests to the same connector. */
  minIntervalMs: Record<string, number>
  /** Per-request timeout in milliseconds. */
  requestTimeoutMs: number
  /** Largest accepted response body in bytes. */
  maxResponseBytes: number
  /** Retry attempts after HTTP 429 or 503 responses. */
  maxRetries: number
  /** Initial backoff delay in milliseconds when `Retry-After` is absent. */
  baseBackoffMs: number
  /** Maximum accepted retry wait in milliseconds (from backoff or `Retry-After`). */
  maxBackoffMs: number
  /** Default item limit when a search omits `limit`. */
  defaultLimit: number
  /** Maximum item limit accepted by any search method. */
  maxLimit: number
  /** Optional Galaxy API key passed exclusively via the `x-api-key` header and never recorded in evidence locators. */
  galaxyApiKey: string
  /** Shared cache root directory mounted inside science environments. */
  cacheRoot: string
  /** Document parsing server references (MinerU, Docling, GROBID). */
  docparseServers: DocparseServerRefs
}

/** Input accepted from `cordis.yml` or `DSH_SCIENCE_MCP_CONFIG`; omitted fields take schema defaults. */
export interface ConfigInput {
  /** Contact email forwarded to NCBI Entrez and polite-pool endpoints. */
  contact?: string
  /** User-Agent header sent on all read-only connector requests. */
  userAgent?: string
  /** Tool identifier passed to NCBI E-utilities requests. */
  ncbiTool?: string
  /** Subset of science connectors enabled for this deployment. */
  enabledConnectors?: string[]
  /** Override base URLs for one or more scientific API endpoints. */
  baseUrls?: Partial<ScienceBaseUrls>
  /** Minimum delay between sequential requests per connector, in milliseconds. */
  minIntervalMs?: Record<string, number>
  /** Per-request timeout in milliseconds. */
  requestTimeoutMs?: number
  /** Maximum response body size in bytes before aborting the download. */
  maxResponseBytes?: number
  /** Maximum bounded retries on HTTP 429/503 responses. */
  maxRetries?: number
  /** Initial retry backoff delay in milliseconds. */
  baseBackoffMs?: number
  /** Maximum retry backoff delay in milliseconds. */
  maxBackoffMs?: number
  /** Default item limit used when a search omits `limit`. */
  defaultLimit?: number
  /** Maximum item limit accepted by any search method. */
  maxLimit?: number
  /** Optional Galaxy API key sent exclusively via the `x-api-key` header. */
  galaxyApiKey?: string
  /** Shared cache root directory mounted inside science environments. */
  cacheRoot?: string
  /** Document parsing server references (MinerU, Docling, GROBID). */
  docparseServers?: Partial<DocparseServerRefs>
}

/** Validated configuration schema for Cordis loader and MCP startup. */
export const Config: z<ConfigInput, Config> = z.object({
  contact: z.string().default('science-pack@cantilune.invalid'),
  userAgent: z.string().min(1).default('cantilune-pack-science/0.2.1-rc.2'),
  ncbiTool: z.string().min(1).default('cantilune_pack_science'),
  enabledConnectors: z.array(z.string()).default([...SCIENCE_CONNECTORS]),
  baseUrls: z.object({
    ncbiEntrez: z.string().min(1).default('https://eutils.ncbi.nlm.nih.gov/entrez/eutils'),
    uniprot: z.string().min(1).default('https://rest.uniprot.org'),
    rcsbPdb: z.string().min(1).default('https://data.rcsb.org/rest/v1/core'),
    rcsbPdbFiles: z.string().min(1).default('https://files.rcsb.org/download'),
    alphafoldDb: z.string().min(1).default('https://alphafold.ebi.ac.uk/api'),
    chembl: z.string().min(1).default('https://www.ebi.ac.uk/chembl/api/data'),
    reactome: z.string().min(1).default('https://reactome.org/ContentService'),
    clinicaltrials: z.string().min(1).default('https://clinicaltrials.gov/api/v2'),
    galaxy: z.string().min(1).default('https://usegalaxy.org'),
  }).default({}),
  minIntervalMs: z.dict(z.number().step(1).min(0).max(MAX_WAIT_MS)).default({
    'ncbi-entrez': 340,
    uniprot: 100,
    'rcsb-pdb': 100,
    'alphafold-db': 100,
    chembl: 200,
    reactome: 200,
    clinicaltrials: 200,
    galaxy: 250,
  }),
  requestTimeoutMs: z.number().step(1).min(1).max(MAX_TIMER_MS).default(30_000),
  maxResponseBytes: z.number().step(1).min(1).default(10 * 1024 * 1024),
  maxRetries: z.number().step(1).min(0).default(3),
  baseBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(1000),
  maxBackoffMs: z.number().step(1).min(1).max(MAX_WAIT_MS).default(60_000),
  defaultLimit: z.number().step(1).min(1).default(10),
  maxLimit: z.number().step(1).min(1).default(50),
  galaxyApiKey: z.string().default(''),
  cacheRoot: z.string().min(1).default('/cache'),
  docparseServers: z.object({
    mineru: z.string().min(1).default('cantilune/env-docparse-mineru'),
    docling: z.string().min(1).default('cantilune/env-docparse-docling'),
    grobid: z.string().min(1).default('cantilune/env-docparse-grobid'),
  }).default({}),
})

/** Every top-level key accepted by {@link Config}. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'contact',
  'userAgent',
  'ncbiTool',
  'enabledConnectors',
  'baseUrls',
  'minIntervalMs',
  'requestTimeoutMs',
  'maxResponseBytes',
  'maxRetries',
  'baseBackoffMs',
  'maxBackoffMs',
  'defaultLimit',
  'maxLimit',
  'galaxyApiKey',
  'cacheRoot',
  'docparseServers',
]

const KNOWN_BASE_URL_KEYS: readonly (keyof ScienceBaseUrls)[] = [
  'ncbiEntrez',
  'uniprot',
  'rcsbPdb',
  'rcsbPdbFiles',
  'alphafoldDb',
  'chembl',
  'reactome',
  'clinicaltrials',
  'galaxy',
]

const KNOWN_DOCPARSE_KEYS: readonly (keyof DocparseServerRefs)[] = ['mineru', 'docling', 'grobid']

/** Resolved, immutable runtime specification produced by {@link resolveScienceConfig}. */
export interface ScienceSpec {
  /** Validated contact email address. */
  readonly contact: string
  /** Complete User-Agent string including contact email. */
  readonly userAgent: string
  /** Validated NCBI tool parameter. */
  readonly ncbiTool: string
  /** Enabled connectors in canonical order. */
  readonly enabledConnectors: readonly ScienceConnectorId[]
  /** Fast lookup set of enabled connectors. */
  readonly enabledSet: ReadonlySet<ScienceConnectorId>
  /** Normalized base URLs with trailing slashes stripped. */
  readonly baseUrls: Readonly<ScienceBaseUrls>
  /** Polite minimum request spacing in milliseconds for every connector. */
  readonly minIntervalMs: Readonly<Record<ScienceConnectorId, number>>
  /** Per-request timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Largest response payload accepted in bytes. */
  readonly maxResponseBytes: number
  /** Maximum retry attempts on 429 or 503. */
  readonly maxRetries: number
  /** Initial retry delay in milliseconds. */
  readonly baseBackoffMs: number
  /** Upper bound on any single retry wait in milliseconds. */
  readonly maxBackoffMs: number
  /** Default search result limit. */
  readonly defaultLimit: number
  /** Maximum search result limit. */
  readonly maxLimit: number
  /** Optional Galaxy API key (empty string when anonymous). */
  readonly galaxyApiKey: string
  /** Normalized shared cache root path. */
  readonly cacheRoot: string
  /** Configured document parsing server references. */
  readonly docparseServers: Readonly<DocparseServerRefs>
}

function rejectConfig(message: string): never {
  throw new PackScienceError(`pack-science config: ${message}`, 'PACK_SCIENCE_CONFIG')
}

function normalizeHttpBaseUrl(label: string, raw: string): string {
  const trimmed = raw.trim()
  if (!URL.canParse(trimmed)) rejectConfig(`baseUrls.${label} must be a valid http or https URL`)
  const parsed = new URL(trimmed)
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username !== '' || parsed.password !== '') {
    rejectConfig(`baseUrls.${label} must be an http or https URL without embedded credentials`)
  }
  return parsed.href.replace(/\/+$/, '')
}

function assertKnownKeys(value: unknown, allowed: readonly string[], prefix: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) rejectConfig(`unknown config key "${prefix}${key}"`)
  }
}

/**
 * Validate and resolve raw configuration into an immutable {@link ScienceSpec}.
 * Fails loudly on unknown keys, malformed contact emails, invalid base URLs, unknown connectors,
 * unsafe cache paths, or inverted bounds.
 * @param input - raw or schema-defaulted configuration object.
 * @returns validated runtime specification.
 * @throws PackScienceError `PACK_SCIENCE_CONFIG` when any field is invalid.
 */
export function resolveScienceConfig(input: ConfigInput = {}): ScienceSpec {
  assertKnownKeys(input, KNOWN_CONFIG_KEYS, '')
  if (input.baseUrls !== undefined) assertKnownKeys(input.baseUrls, KNOWN_BASE_URL_KEYS, 'baseUrls.')
  if (input.docparseServers !== undefined) assertKnownKeys(input.docparseServers, KNOWN_DOCPARSE_KEYS, 'docparseServers.')

  let resolved: Config
  try {
    resolved = Config(input)
  } catch (error: unknown) {
    throw new PackScienceError('pack-science config: configuration failed schema validation', 'PACK_SCIENCE_CONFIG', { cause: error })
  }

  const contact = resolved.contact.trim()
  if (!EMAIL_PATTERN.test(contact)) {
    rejectConfig('contact must be a valid email address for NCBI Entrez and polite-pool headers')
  }
  const userAgentPrefix = resolved.userAgent.trim()
  if (userAgentPrefix === '' || /[\r\n]/.test(userAgentPrefix)) {
    rejectConfig('userAgent must be a single-line non-empty token')
  }
  const ncbiTool = resolved.ncbiTool.trim()
  if (!NCBI_TOOL_PATTERN.test(ncbiTool)) {
    rejectConfig('ncbiTool must match [A-Za-z0-9_.-]{1,64}')
  }
  if (resolved.defaultLimit > resolved.maxLimit) {
    rejectConfig('defaultLimit must not exceed maxLimit')
  }
  if (resolved.baseBackoffMs > resolved.maxBackoffMs) {
    rejectConfig('baseBackoffMs must not exceed maxBackoffMs')
  }

  const enabledSet = new Set<ScienceConnectorId>()
  for (const connector of resolved.enabledConnectors) {
    if (!isScienceConnectorId(connector)) {
      rejectConfig(`unknown connector "${connector}" in enabledConnectors`)
    }
    enabledSet.add(connector)
  }
  const enabledConnectors = SCIENCE_CONNECTORS.filter(id => enabledSet.has(id))

  for (const key of Object.keys(resolved.minIntervalMs)) {
    if (!isScienceConnectorId(key)) {
      rejectConfig(`unknown connector "${key}" in minIntervalMs`)
    }
  }
  const defaults = Config({}).minIntervalMs
  const minIntervalEntries = SCIENCE_CONNECTORS.map((id) => {
    const value = resolved.minIntervalMs[id] ?? defaults[id] ?? 100
    if (!Number.isInteger(value) || value < 0 || value > MAX_WAIT_MS) {
      rejectConfig(`minIntervalMs.${id} must be an integer between 0 and ${String(MAX_WAIT_MS)}`)
    }
    return [id, value] as const
  })
  const minIntervalMs = Object.fromEntries(minIntervalEntries) as Readonly<Record<ScienceConnectorId, number>>

  const baseUrls: ScienceBaseUrls = {
    ncbiEntrez: normalizeHttpBaseUrl('ncbiEntrez', resolved.baseUrls.ncbiEntrez),
    uniprot: normalizeHttpBaseUrl('uniprot', resolved.baseUrls.uniprot),
    rcsbPdb: normalizeHttpBaseUrl('rcsbPdb', resolved.baseUrls.rcsbPdb),
    rcsbPdbFiles: normalizeHttpBaseUrl('rcsbPdbFiles', resolved.baseUrls.rcsbPdbFiles),
    alphafoldDb: normalizeHttpBaseUrl('alphafoldDb', resolved.baseUrls.alphafoldDb),
    chembl: normalizeHttpBaseUrl('chembl', resolved.baseUrls.chembl),
    reactome: normalizeHttpBaseUrl('reactome', resolved.baseUrls.reactome),
    clinicaltrials: normalizeHttpBaseUrl('clinicaltrials', resolved.baseUrls.clinicaltrials),
    galaxy: normalizeHttpBaseUrl('galaxy', resolved.baseUrls.galaxy),
  }

  const cacheRoot = resolved.cacheRoot.trim().replace(/\/+$/, '') || '/'
  if (!POSIX_ABS_PATH_PATTERN.test(cacheRoot) || cacheRoot.split('/').includes('..')) {
    rejectConfig('cacheRoot must be an absolute POSIX path without ".." segments')
  }

  const galaxyApiKey = resolved.galaxyApiKey.trim()
  if (/[\r\n]/.test(galaxyApiKey)) {
    rejectConfig('galaxyApiKey must not contain newline characters')
  }

  const docparseServers: DocparseServerRefs = {
    mineru: resolved.docparseServers.mineru.trim(),
    docling: resolved.docparseServers.docling.trim(),
    grobid: resolved.docparseServers.grobid.trim(),
  }
  if (docparseServers.mineru === '' || docparseServers.docling === '' || docparseServers.grobid === '') {
    rejectConfig('docparseServers entries must be non-empty')
  }

  const userAgent = userAgentPrefix.includes(contact) ? userAgentPrefix : `${userAgentPrefix} (mailto:${contact})`

  return Object.freeze({
    contact,
    userAgent,
    ncbiTool,
    enabledConnectors,
    enabledSet,
    baseUrls: Object.freeze(baseUrls),
    minIntervalMs: Object.freeze(minIntervalMs),
    requestTimeoutMs: resolved.requestTimeoutMs,
    maxResponseBytes: resolved.maxResponseBytes,
    maxRetries: resolved.maxRetries,
    baseBackoffMs: resolved.baseBackoffMs,
    maxBackoffMs: resolved.maxBackoffMs,
    defaultLimit: resolved.defaultLimit,
    maxLimit: resolved.maxLimit,
    galaxyApiKey,
    cacheRoot,
    docparseServers: Object.freeze(docparseServers),
  })
}
