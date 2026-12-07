/**
 * Deployment configuration schema and explicit resolution to runtime settings.
 * @module @moonweaveai/cantilune-experimental-deep-research/settings
 */

import type { ScholarSource } from '@moonweaveai/cantilune-experimental-scholar'
import z from '@moonweaveai/schemastery'
import { DeepResearchError } from './errors.ts'

/** Scholarly backends that expose search (excludes `unpaywall`, which is DOI-only lookup). */
export const SEARCHABLE_SCHOLAR_SOURCES = [
  'openalex',
  'semantic-scholar',
  'crossref',
  'arxiv',
  'europe-pmc',
  'pubmed',
  'openreview',
  'dblp',
  'huggingface',
] as const

/** Subset of {@link ScholarSource} that supports `search()`. */
export type SearchableScholarSource = (typeof SEARCHABLE_SCHOLAR_SOURCES)[number]

const SEARCHABLE_SET: ReadonlySet<string> = new Set(SEARCHABLE_SCHOLAR_SOURCES)

/** Deployment configuration of `@moonweaveai/cantilune-experimental-deep-research`. */
export interface Config {
  /** Maximum planned sub-questions per research run across all BFS depths. */
  maxSubQuestions: number
  /** Maximum breadth-first expansion depth (1 runs initial sub-questions only; 2 adds one follow-up frontier). */
  maxDepth: number
  /** Maximum search hits inspected per sub-question per search backend. */
  maxBreadth: number
  /** Overall cap on deduplicated sources read in one research run. */
  maxSourcesPerRun: number
  /** Minimum distinct independent source origins required to mark a claim `supported`. */
  minIndependentSources: number
  /** Maximum claims extracted from one read source. */
  maxClaimsPerSource: number
  /** Maximum UTF-16 code units stored per source excerpt. */
  maxExcerptChars: number
  /** Maximum UTF-16 code units retained from one read page or parsed document. */
  maxDocumentChars: number
  /** Cooperative time budget for one research run, in milliseconds. */
  timeoutMs: number
  /** Scholarly backends queried during breadth-first search when `ctx.scholar` is mounted. */
  scholarSources: SearchableScholarSource[]
  /** Minimum deterministic support score in `(0, 1]` required for an excerpt to support a citing sentence. */
  citationSupportThreshold: number
  /** Minimum character length of content keywords evaluated by the citation verifier. */
  citationMinKeywordLength: number
  /** Minimum weighted score in `(0, 1]` required for a report to pass the cited-report rubric. */
  rubricPassScore: number
  /** Agent ceiling declared in the generated workflow template. */
  workflowMaxTotalAgents: number
  /** Subagent provider name declared in the generated workflow template. */
  subagentProvider: string
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  maxSubQuestions: z.number().step(1).min(1).default(6),
  maxDepth: z.number().step(1).min(1).default(2),
  maxBreadth: z.number().step(1).min(1).default(4),
  maxSourcesPerRun: z.number().step(1).min(1).default(24),
  minIndependentSources: z.number().step(1).min(1).default(2),
  maxClaimsPerSource: z.number().step(1).min(1).default(8),
  maxExcerptChars: z.number().step(1).min(20).default(1000),
  maxDocumentChars: z.number().step(1).min(100).default(200_000),
  timeoutMs: z.number().step(1).min(1).default(300_000),
  scholarSources: z.array(z.union(SEARCHABLE_SCHOLAR_SOURCES.map(source => z.const(source)))).default([
    'openalex',
    'semantic-scholar',
    'arxiv',
  ]),
  citationSupportThreshold: z.number().min(0.01).max(1).default(0.45),
  citationMinKeywordLength: z.number().step(1).min(1).default(3),
  rubricPassScore: z.number().min(0.01).max(1).default(0.75),
  workflowMaxTotalAgents: z.number().step(1).min(1).default(12),
  subagentProvider: z.string().min(1).default('spawn'),
})

/** Accepted top-level keys of {@link Config}; unknown keys fail loud at plugin load. */
export const KNOWN_CONFIG_KEYS: readonly string[] = [
  'maxSubQuestions',
  'maxDepth',
  'maxBreadth',
  'maxSourcesPerRun',
  'minIndependentSources',
  'maxClaimsPerSource',
  'maxExcerptChars',
  'maxDocumentChars',
  'timeoutMs',
  'scholarSources',
  'citationSupportThreshold',
  'citationMinKeywordLength',
  'rubricPassScore',
  'workflowMaxTotalAgents',
  'subagentProvider',
]

/** Resolved, immutable deployment settings used across the deep-research service and verifiers. */
export interface DeepResearchSettings {
  readonly maxSubQuestions: number
  readonly maxDepth: number
  readonly maxBreadth: number
  readonly maxSourcesPerRun: number
  readonly minIndependentSources: number
  readonly maxClaimsPerSource: number
  readonly maxExcerptChars: number
  readonly maxDocumentChars: number
  readonly timeoutMs: number
  readonly scholarSources: readonly ScholarSource[]
  readonly citationSupportThreshold: number
  readonly citationMinKeywordLength: number
  readonly rubricPassScore: number
  readonly workflowMaxTotalAgents: number
  readonly subagentProvider: string
}

function assertPositiveInt(name: string, value: number, min = 1): void {
  if (!Number.isInteger(value) || value < min) {
    throw new DeepResearchError(`deep-research: ${name} must be an integer >= ${min}`, 'DEEP_RESEARCH_CONFIG_INVALID')
  }
}

function assertUnitScore(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0 || value > 1) {
    throw new DeepResearchError(`deep-research: ${name} must be a finite number in (0, 1]`, 'DEEP_RESEARCH_CONFIG_INVALID')
  }
}

/**
 * Validate and resolve a {@link Config} into immutable {@link DeepResearchSettings}.
 * Rejects unknown keys, invalid bounds, duplicate or unsearchable scholar sources, and
 * inconsistent source ceilings before anything mounts.
 * @param config - validated plugin configuration object.
 * @returns resolved immutable settings.
 * @throws DeepResearchError `DEEP_RESEARCH_CONFIG_INVALID` when any invariant fails.
 */
export function resolveSettings(config: Config): DeepResearchSettings {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) {
    throw new DeepResearchError(`deep-research: unknown config key "${unknownKey}"`, 'DEEP_RESEARCH_CONFIG_INVALID')
  }
  assertPositiveInt('maxSubQuestions', config.maxSubQuestions)
  assertPositiveInt('maxDepth', config.maxDepth)
  assertPositiveInt('maxBreadth', config.maxBreadth)
  assertPositiveInt('maxSourcesPerRun', config.maxSourcesPerRun)
  assertPositiveInt('minIndependentSources', config.minIndependentSources)
  assertPositiveInt('maxClaimsPerSource', config.maxClaimsPerSource)
  assertPositiveInt('maxExcerptChars', config.maxExcerptChars, 20)
  assertPositiveInt('maxDocumentChars', config.maxDocumentChars, 100)
  assertPositiveInt('timeoutMs', config.timeoutMs)
  assertUnitScore('citationSupportThreshold', config.citationSupportThreshold)
  assertPositiveInt('citationMinKeywordLength', config.citationMinKeywordLength)
  assertUnitScore('rubricPassScore', config.rubricPassScore)
  assertPositiveInt('workflowMaxTotalAgents', config.workflowMaxTotalAgents)
  if (config.subagentProvider.trim().length === 0) {
    throw new DeepResearchError('deep-research: subagentProvider must be non-empty', 'DEEP_RESEARCH_CONFIG_INVALID')
  }
  if (config.minIndependentSources > config.maxSourcesPerRun) {
    throw new DeepResearchError(
      'deep-research: minIndependentSources must not exceed maxSourcesPerRun',
      'DEEP_RESEARCH_CONFIG_INVALID',
    )
  }
  const seenSources = new Set<string>()
  const scholarSources: ScholarSource[] = []
  for (const source of config.scholarSources) {
    if (!SEARCHABLE_SET.has(source)) {
      throw new DeepResearchError(
        `deep-research: scholarSources entry "${source}" does not support search`,
        'DEEP_RESEARCH_CONFIG_INVALID',
      )
    }
    if (seenSources.has(source)) {
      throw new DeepResearchError(
        `deep-research: duplicate scholarSources entry "${source}"`,
        'DEEP_RESEARCH_CONFIG_INVALID',
      )
    }
    seenSources.add(source)
    scholarSources.push(source)
  }
  return {
    maxSubQuestions: config.maxSubQuestions,
    maxDepth: config.maxDepth,
    maxBreadth: config.maxBreadth,
    maxSourcesPerRun: config.maxSourcesPerRun,
    minIndependentSources: config.minIndependentSources,
    maxClaimsPerSource: config.maxClaimsPerSource,
    maxExcerptChars: config.maxExcerptChars,
    maxDocumentChars: config.maxDocumentChars,
    timeoutMs: config.timeoutMs,
    scholarSources,
    citationSupportThreshold: config.citationSupportThreshold,
    citationMinKeywordLength: config.citationMinKeywordLength,
    rubricPassScore: config.rubricPassScore,
    workflowMaxTotalAgents: config.workflowMaxTotalAgents,
    subagentProvider: config.subagentProvider.trim(),
  }
}
