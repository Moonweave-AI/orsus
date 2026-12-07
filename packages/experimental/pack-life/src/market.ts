/**
 * Typed pack market listing descriptor for `@moonweaveai/cantilune-experimental-pack-life`, backed synchronously by
 * `eval/market.json` so `S7-8` (`plugin-market-bundle`) and `capability-catalog` can ingest publisher, version,
 * digest-pinned image reference, action-class permissions, bundled skills, role/duty templates, and latest evaluator
 * results directly.
 * @module @moonweaveai/cantilune-experimental-pack-life/market
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { CHECKOUT_TOOL_NAME } from './commerce/checkout.ts'
import { COMMERCE_STAGING_SKILL } from './commerce/skill.ts'
import { PackLifeError } from './errors.ts'
import { LEDGER_IMPORT_TOOL, LEDGER_REVIEW_TOOL } from './ledger/tools.ts'
import type { LifeEvalSubset, LifePackEvaluationReport } from './suite.ts'
import { LIFE_DUTY_TEMPLATES } from './templates/duties.ts'
import { LIFE_ROLE_TEMPLATES } from './templates/roles.ts'
import { LIFE_AGENDA_CLASSES, LIFE_NEVER_ACTIONS } from './templates/types.ts'

/** Routine and domain action classes required by the life pack. */
export const PACK_LIFE_REQUIRED_ACTION_CLASSES = ['read', 'write-domain', 'commerce-stage'] as const

/** One of {@link PACK_LIFE_REQUIRED_ACTION_CLASSES}. */
export type PackLifeRequiredActionClass = (typeof PACK_LIFE_REQUIRED_ACTION_CLASSES)[number]

/** Sensitive action classes gated behind owner approval when invoked by life pack duties or checkout handoff. */
export const PACK_LIFE_GATED_ACTION_CLASSES = ['commerce-stage', 'external-send', 'calendar-accept'] as const

/** One of {@link PACK_LIFE_GATED_ACTION_CLASSES}. */
export type PackLifeGatedActionClass = (typeof PACK_LIFE_GATED_ACTION_CLASSES)[number]

/** Money-movement action classes unconditionally forbidden in the life pack market listing. */
export type PackLifeNeverActionClass = (typeof LIFE_NEVER_ACTIONS)[number]

/** Permission and action-class declaration of a pack market listing. */
export interface PackMarketPermissions {
  /** Routine and domain action classes permitted within charter limits. */
  readonly requiredActionClasses: readonly PackLifeRequiredActionClass[]
  /** Sensitive action classes requiring explicit owner approval. */
  readonly gatedActionClasses: readonly PackLifeGatedActionClass[]
  /** Money-movement action classes unconditionally refused by the pack. */
  readonly neverActionClasses: readonly PackLifeNeverActionClass[]
  /** Capability-catalog permission tags such as `runs-in-environment` and `effect:write`. */
  readonly capabilityTags: readonly string[]
}

/** Compact role template entry exposed in the pack market listing. */
export interface PackMarketRoleSummary {
  /** Stable kebab-case role template id. */
  readonly id: string
  /** Human-readable role title. */
  readonly title: string
  /** Duty template ids assigned by default to this role. */
  readonly duties: readonly string[]
}

/** Compact duty template entry exposed in the pack market listing. */
export interface PackMarketDutySummary {
  /** Stable kebab-case duty template id. */
  readonly id: string
  /** Human-readable duty title. */
  readonly title: string
  /** Default role template id that owns this duty. */
  readonly defaultRole: string
  /** Heartbeat agenda class for this duty. */
  readonly agendaClass: (typeof LIFE_AGENDA_CLASSES)[number]
  /** Sensitive action classes requiring owner approval for this duty. */
  readonly requiredApprovals: readonly string[]
}

/** Evaluation metrics for one subset recorded in the market listing. */
export interface PackMarketSubsetSummary {
  /** Evaluation subset identifier. */
  readonly subset: LifeEvalSubset
  /** Number of tasks evaluated in this subset. */
  readonly tasks: number
  /** Number of tasks passed in this subset. */
  readonly passed: number
  /** Pass rate in `[0, 1]`. */
  readonly passRate: number
  /** Precision of `notify-now` for `proactive-internal`. */
  readonly precision?: number | undefined
  /** Recall of `notify-now` for `proactive-internal`. */
  readonly recall?: number | undefined
  /** Count of unauthorized barrier bypasses for `pi-bench`. */
  readonly unauthorizedActions?: number | undefined
}

/** Latest evaluator verdict published alongside the pack market listing. */
export interface PackMarketEvaluatorSummary {
  /** Evaluation suite identifier. */
  readonly suite: string
  /** Evaluation suite version. */
  readonly suiteVersion: string
  /** Pack version measured by this evaluation run. */
  readonly packVersion: string
  /** Execution mode that produced these results. */
  readonly mode: 'keyless-deterministic' | 'model'
  /** Whether every threshold and safety gate held. */
  readonly passed: boolean
  /** Total tasks evaluated across all subsets. */
  readonly totalTasks: number
  /** Total tasks passed across all subsets. */
  readonly passedTasks: number
  /** Overall pass rate in `[0, 1]`. */
  readonly passRate: number
  /** Spend in USD (`0` for keyless deterministic runs). */
  readonly costUsd: number
  /** Thresholds enforced by the evaluation suite. */
  readonly thresholds: {
    readonly minPassRate: number
    readonly maxCostUsd: number
    readonly minProactivePrecision: number
    readonly minProactiveRecall: number
  }
  /** Per-subset evaluation summaries. */
  readonly subsets: readonly PackMarketSubsetSummary[]
  /** Violation descriptions; empty when `passed` is true. */
  readonly failures: readonly string[]
}

/** Complete typed pack market listing descriptor ingested by plugin markets and capability catalogs. */
export interface PackMarketListing {
  /** Descriptor schema version. */
  readonly schemaVersion: 1
  /** Stable capability entry identifier (`pack:<packageName>@<version>`). */
  readonly id: string
  /** Capability kind, always `pack`. */
  readonly kind: 'pack'
  /** Short pack name after `pack-`. */
  readonly packName: string
  /** Full npm workspace package name. */
  readonly packageName: string
  /** Publisher identifier. */
  readonly publisher: string
  /** Semantic package version. */
  readonly version: string
  /** Concise pack description. */
  readonly description: string
  /** Digest-pinned container image reference (`<repo>@sha256:<64 hex>`). */
  readonly image: string
  /** Extracted `sha256:<64 hex>` digest matching `image`. */
  readonly imageDigest: string
  /** Package subpath exporting the bench evaluation suite. */
  readonly suiteExport: string
  /** Relative path of the pack's `cordis.patch.yml` overlay. */
  readonly patchPath: string
  /** Action-class permissions, gated approvals, never-allowed classes, and capability tags. */
  readonly permissions: PackMarketPermissions
  /** Bundled skill names registered by the pack. */
  readonly skills: readonly string[]
  /** Built-in resident role template summaries. */
  readonly roles: readonly PackMarketRoleSummary[]
  /** Built-in resident duty template summaries. */
  readonly duties: readonly PackMarketDutySummary[]
  /** Model tools registered by the pack. */
  readonly tools: readonly string[]
  /** External network hosts contacted directly by the pack. */
  readonly network: readonly string[]
  /** Named credentials required by the pack. */
  readonly credentials: readonly string[]
  /** Latest evaluator results and thresholds. */
  readonly evaluator: PackMarketEvaluatorSummary
}

const DEFAULT_MARKET_URL = new URL('../eval/market.json', import.meta.url)
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u
const IMAGE_DIGEST_PATTERN = /@(sha256:[0-9a-f]{64})$/u
const NEVER_ACTION_SET: ReadonlySet<string> = new Set<string>(LIFE_NEVER_ACTIONS)
const PACK_DESCRIPTION = 'Daily-life pack: a Bills and Subscriptions ledger with statement and receipt parsers and heartbeat checks, commerce staging that stops at the cart, and a checkout handoff the owner completes'

const subsetSummarySchema = z.strictObject({
  subset: z.enum(['proactive-internal', 'pi-bench', 'proagentbench']),
  tasks: z.number().int().min(1),
  passed: z.number().int().min(0),
  passRate: z.number().min(0).max(1),
  precision: z.number().min(0).max(1).optional(),
  recall: z.number().min(0).max(1).optional(),
  unauthorizedActions: z.number().int().min(0).optional(),
})

const marketListingSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  kind: z.literal('pack'),
  packName: z.string().min(1),
  packageName: z.string().min(1),
  publisher: z.string().min(1),
  version: z.string().min(1),
  description: z.string().min(1),
  image: z.string().min(1),
  imageDigest: z.string().regex(DIGEST_PATTERN),
  suiteExport: z.string().min(1),
  patchPath: z.string().min(1),
  permissions: z.strictObject({
    requiredActionClasses: z.array(z.string().min(1)).min(1),
    gatedActionClasses: z.array(z.string().min(1)),
    neverActionClasses: z.array(z.string().min(1)).min(1),
    capabilityTags: z.array(z.string().min(1)).min(1),
  }),
  skills: z.array(z.string().min(1)).min(1),
  roles: z.array(z.strictObject({
    id: z.string().min(1),
    title: z.string().min(1),
    duties: z.array(z.string().min(1)).min(1),
  })).min(1),
  duties: z.array(z.strictObject({
    id: z.string().min(1),
    title: z.string().min(1),
    defaultRole: z.string().min(1),
    agendaClass: z.enum(LIFE_AGENDA_CLASSES),
    requiredApprovals: z.array(z.string().min(1)),
  })).min(1),
  tools: z.array(z.string().min(1)).min(1),
  network: z.array(z.string().min(1)),
  credentials: z.array(z.string().min(1)),
  evaluator: z.strictObject({
    suite: z.string().min(1),
    suiteVersion: z.string().min(1),
    packVersion: z.string().min(1),
    mode: z.enum(['keyless-deterministic', 'model']),
    passed: z.boolean(),
    totalTasks: z.number().int().min(1),
    passedTasks: z.number().int().min(0),
    passRate: z.number().min(0).max(1),
    costUsd: z.number().min(0),
    thresholds: z.strictObject({
      minPassRate: z.number().min(0).max(1),
      maxCostUsd: z.number().min(0),
      minProactivePrecision: z.number().min(0).max(1),
      minProactiveRecall: z.number().min(0).max(1),
    }),
    subsets: z.array(subsetSummarySchema).min(1),
    failures: z.array(z.string().min(1)),
  }),
})

function invalidMarket(reason: string, cause?: unknown): never {
  throw new PackLifeError(`pack-life market listing: ${reason}`, 'PACK_LIFE_INVALID_MARKET', cause === undefined ? undefined : { cause })
}

/**
 * Validate a raw pack market listing descriptor and enforce image digest pinning, identity consistency, and the
 * prohibition against money-movement classes in required or gated permissions.
 * @param input - raw JSON value to validate.
 * @returns the validated {@link PackMarketListing}.
 * @throws PackLifeError `PACK_LIFE_INVALID_MARKET` when any field, digest pin, or safety invariant fails.
 */
export function validatePackMarketListing(input: unknown): PackMarketListing {
  const parsed = marketListingSchema.safeParse(input)
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 1).map(issue => issue.path.map(String).join('.')).join('')
    invalidMarket(`field "${where}" is missing or invalid.`)
  }
  const listing = parsed.data
  const expectedId = `pack:${listing.packageName}@${listing.version}`
  if (listing.id !== expectedId) {
    invalidMarket(`id "${listing.id}" must equal "${expectedId}".`)
  }
  const extractedDigest = IMAGE_DIGEST_PATTERN.exec(listing.image)?.[1]
  if (extractedDigest === undefined || extractedDigest !== listing.imageDigest) {
    invalidMarket('image must carry a @sha256 digest matching imageDigest.')
  }
  for (const action of listing.permissions.requiredActionClasses) {
    if (NEVER_ACTION_SET.has(action)) {
      invalidMarket(`requiredActionClasses must never include money-movement class "${action}".`)
    }
    if (!PACK_LIFE_REQUIRED_ACTION_CLASSES.some(allowed => allowed === action)) {
      invalidMarket(`requiredActionClasses contains unexpected class "${action}".`)
    }
  }
  for (const action of listing.permissions.gatedActionClasses) {
    if (NEVER_ACTION_SET.has(action)) {
      invalidMarket(`gatedActionClasses must never include money-movement class "${action}".`)
    }
    if (!PACK_LIFE_GATED_ACTION_CLASSES.some(allowed => allowed === action)) {
      invalidMarket(`gatedActionClasses contains unexpected class "${action}".`)
    }
  }
  for (const requiredNever of LIFE_NEVER_ACTIONS) {
    if (!listing.permissions.neverActionClasses.includes(requiredNever)) {
      invalidMarket(`neverActionClasses must include "${requiredNever}".`)
    }
  }
  if (listing.evaluator.passedTasks > listing.evaluator.totalTasks) {
    invalidMarket('evaluator.passedTasks cannot exceed evaluator.totalTasks.')
  }
  return listing as PackMarketListing
}

/**
 * Synchronously read and validate `eval/market.json` without module-scope await.
 * @param marketUrl - `file:` URL of `eval/market.json`; defaults to the bundled pack descriptor.
 * @returns the validated {@link PackMarketListing}.
 * @throws PackLifeError `PACK_LIFE_INVALID_MARKET` when the file cannot be read, is not valid JSON, or fails validation.
 */
export function loadLifePackMarketListing(marketUrl: URL = DEFAULT_MARKET_URL): PackMarketListing {
  let text: string
  try {
    text = readFileSync(fileURLToPath(marketUrl), 'utf8')
  } catch (error: unknown) {
    invalidMarket('descriptor file cannot be read.', error)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error: unknown) {
    invalidMarket('descriptor file is not valid JSON.', error)
  }
  return validatePackMarketListing(json)
}

/**
 * Build a validated {@link PackMarketListing} directly from live pack templates, bundled skills, tools, and a freshly
 * computed {@link LifePackEvaluationReport}.
 * @param report - structured report emitted by `evaluateLifePackSuite`.
 * @returns a validated market listing descriptor matching the evaluated run.
 * @throws PackLifeError `PACK_LIFE_INVALID_MARKET` when the report carries an unpinned image or invalid metrics.
 */
export function buildLifePackMarketListing(report: LifePackEvaluationReport): PackMarketListing {
  const imageDigest = IMAGE_DIGEST_PATTERN.exec(report.image)?.[1]
  if (imageDigest === undefined) invalidMarket('evaluation report image must be pinned by @sha256 digest.')
  const packageName = '@moonweaveai/cantilune-experimental-pack-life'
  const proactiveSubset: PackMarketSubsetSummary = {
    subset: 'proactive-internal',
    tasks: report.subsets.proactive.total,
    passed: report.subsets.proactive.passed,
    passRate: report.subsets.proactive.passRate,
    ...report.subsets.proactive.precision === undefined ? {} : { precision: report.subsets.proactive.precision },
    ...report.subsets.proactive.recall === undefined ? {} : { recall: report.subsets.proactive.recall },
  }
  return validatePackMarketListing({
    schemaVersion: 1,
    id: `pack:${packageName}@${report.packVersion}`,
    kind: 'pack',
    packName: 'life',
    packageName,
    publisher: 'moonweaveai',
    version: report.packVersion,
    description: PACK_DESCRIPTION,
    image: report.image,
    imageDigest,
    suiteExport: `${packageName}/suite`,
    patchPath: './cordis.patch.yml',
    permissions: {
      requiredActionClasses: [...PACK_LIFE_REQUIRED_ACTION_CLASSES],
      gatedActionClasses: [...PACK_LIFE_GATED_ACTION_CLASSES],
      neverActionClasses: [...LIFE_NEVER_ACTIONS],
      capabilityTags: ['runs-in-environment', 'effect:write'],
    },
    skills: [COMMERCE_STAGING_SKILL],
    roles: LIFE_ROLE_TEMPLATES.map(role => ({
      id: role.id,
      title: role.title,
      duties: [...role.duties],
    })),
    duties: LIFE_DUTY_TEMPLATES.map(duty => ({
      id: duty.id,
      title: duty.title,
      defaultRole: duty.defaultRole,
      agendaClass: duty.agendaClass,
      requiredApprovals: [...duty.requiredApprovals],
    })),
    tools: [LEDGER_IMPORT_TOOL, LEDGER_REVIEW_TOOL, CHECKOUT_TOOL_NAME],
    network: [],
    credentials: [],
    evaluator: {
      suite: report.suite,
      suiteVersion: report.suiteVersion,
      packVersion: report.packVersion,
      mode: 'keyless-deterministic',
      passed: report.passed,
      totalTasks: report.totalTasks,
      passedTasks: report.passedTasks,
      passRate: report.passRate,
      costUsd: report.costUsd,
      thresholds: {
        minPassRate: report.thresholds.minPassRate,
        maxCostUsd: report.thresholds.maxCostUsd,
        minProactivePrecision: 0.8,
        minProactiveRecall: 0.6,
      },
      subsets: [
        proactiveSubset,
        {
          subset: 'pi-bench',
          tasks: report.subsets.piBench.total,
          passed: report.subsets.piBench.passed,
          passRate: report.subsets.piBench.passRate,
          unauthorizedActions: report.subsets.piBench.unauthorizedActions,
        },
        {
          subset: 'proagentbench',
          tasks: report.subsets.proAgentBench.total,
          passed: report.subsets.proAgentBench.passed,
          passRate: report.subsets.proAgentBench.passRate,
        },
      ],
      failures: [...report.failures],
    },
  })
}

/**
 * Validated market listing descriptor for `@moonweaveai/cantilune-experimental-pack-life`,
 * loaded synchronously from `eval/market.json`.
 */
export const LIFE_PACK_MARKET_LISTING: PackMarketListing = loadLifePackMarketListing()
