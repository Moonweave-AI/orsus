/**
 * Branded identifiers, canonical path fingerprinting, and closed enum sets for the `campaign` storage domain
 * and `ctx.researchLoop` operators.
 * @module @moonweaveai/orsus-experimental-research-loop/ids
 */

import { brandString, type Branded } from '@moonweaveai/orsus-brand'

/** Branded identifier of one research campaign. */
export type CampaignId = Branded<'CampaignId'>

/**
 * Brand a campaign identifier.
 * @param value - non-empty campaign identifier.
 * @returns the same string with its compile-time brand.
 */
export function CampaignId(value: string): CampaignId {
  return brandString<CampaignId>(value)
}

/** Branded identifier of one node in a campaign state graph. */
export type CampaignNodeId = Branded<'CampaignNodeId'>

/**
 * Brand a campaign node identifier.
 * @param value - non-empty node identifier.
 * @returns the same string with its compile-time brand.
 */
export function CampaignNodeId(value: string): CampaignNodeId {
  return brandString<CampaignNodeId>(value)
}

/** Branded identifier of one directed edge in a campaign state graph. */
export type CampaignEdgeId = Branded<'CampaignEdgeId'>

/**
 * Brand a campaign edge identifier.
 * @param value - non-empty edge identifier.
 * @returns the same string with its compile-time brand.
 */
export function CampaignEdgeId(value: string): CampaignEdgeId {
  return brandString<CampaignEdgeId>(value)
}

/** Branded identifier of one human checkpoint created by a campaign. */
export type CheckpointId = Branded<'CheckpointId'>

/**
 * Brand a checkpoint identifier.
 * @param value - non-empty checkpoint identifier.
 * @returns the same string with its compile-time brand.
 */
export function CheckpointId(value: string): CheckpointId {
  return brandString<CheckpointId>(value)
}

/** Canonical normalized key representing a search branch or experimental approach path. */
export type PathFingerprint = Branded<'PathFingerprint'>

/**
 * Brand a pre-normalized path fingerprint.
 * @param value - non-empty normalized path key.
 * @returns the same string with its compile-time brand.
 */
export function PathFingerprint(value: string): PathFingerprint {
  return brandString<PathFingerprint>(value)
}

/**
 * Normalize a free-form branch, hypothesis, or experiment path into a deterministic comparison key
 * so excluded approaches match reliably regardless of case, punctuation, or whitespace.
 * @param raw - raw branch key, hypothesis label, or experiment path description.
 * @returns canonical lowercase hyphen-delimited fingerprint.
 */
export function fingerprintPath(raw: string): PathFingerprint {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return PathFingerprint(normalized.length > 0 ? normalized : 'unnamed-path')
}

/** Campaign-level lifecycle statuses. */
export const CAMPAIGN_STATUSES = ['active', 'paused', 'completed', 'stopped'] as const

/** Lifecycle status of one campaign. */
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number]

/** Every node kind permitted in `campaign_nodes`. */
export const CAMPAIGN_NODE_KINDS = [
  'frame',
  'survey',
  'hypothesis',
  'experiment',
  'negative-result',
  'analysis',
  'manuscript-section',
  'review',
  'checkpoint',
  'release-package',
] as const

/** Kind of one node in a campaign state graph. */
export type CampaignNodeKind = (typeof CAMPAIGN_NODE_KINDS)[number]

/** Every lifecycle status permitted on a campaign node. */
export const CAMPAIGN_NODE_STATUSES = [
  'planned',
  'running',
  'blocked',
  'suspended',
  'stale',
  'completed',
  'falsified',
  'retracted',
  'excluded',
] as const

/** Lifecycle status of one campaign node. */
export type CampaignNodeStatus = (typeof CAMPAIGN_NODE_STATUSES)[number]

/** Every directed edge kind permitted in `campaign_edges`. */
export const CAMPAIGN_EDGE_KINDS = ['derived-from', 'blocks', 'supersedes', 'excludes'] as const

/** Directed relationship between two campaign nodes. */
export type CampaignEdgeKind = (typeof CAMPAIGN_EDGE_KINDS)[number]

/** Required and optional experiment roles for branch experiment suites. */
export const EXPERIMENT_ROLES = ['baseline', 'ablation', 'primary'] as const

/** Role of an `experiment` node inside an experimental suite. */
export type ExperimentRole = (typeof EXPERIMENT_ROLES)[number]

/** Human decisions accepted when settling an open campaign checkpoint. */
export const CHECKPOINT_DECISIONS = ['continue', 'redirect', 'stop'] as const

/** Human decision on a checkpoint. */
export type CheckpointDecision = (typeof CHECKPOINT_DECISIONS)[number]

/** Lifecycle states of one checkpoint record. */
export const CHECKPOINT_STATUSES = ['open', 'decided'] as const

/** Lifecycle state of a checkpoint record. */
export type CheckpointStatus = (typeof CHECKPOINT_STATUSES)[number]

/** Environment isolation modes supported for experiment branch execution. */
export const BRANCH_ENV_MODES = ['snapshot', 'worktree'] as const

/** Environment isolation mode for one experiment branch. */
export type BranchEnvMode = (typeof BRANCH_ENV_MODES)[number]

/** Top-level actions exposed by the `campaign` model tool. */
export const CAMPAIGN_TOOL_ACTIONS = ['status', 'create', 'transition', 'checkpoint', 'package'] as const

/** One action of the `campaign` model tool. */
export type CampaignToolAction = (typeof CAMPAIGN_TOOL_ACTIONS)[number]

/** Node kinds an agent adds itself; operators, checkpoints and packaging make the other kinds. */
export const CAMPAIGN_ADDED_NODE_KINDS = [
  'survey', 'hypothesis', 'experiment', 'analysis', 'manuscript-section', 'review',
] as const satisfies readonly CampaignNodeKind[]

/** Transition operators invocable through the `campaign` model tool. */
export const CAMPAIGN_TRANSITION_OPERATORS = [
  'add_node',
  'advance',
  'pivot_framing',
  'spawn_ablation_from_manuscript',
  'targeted_literature_probe',
  'retract',
] as const

/** One transition operator name accepted by `campaign` (`action: 'transition'`). */
export type CampaignTransitionOperator = (typeof CAMPAIGN_TRANSITION_OPERATORS)[number]

/** Kebab-case identifier pattern enforced for custom registered venue, reviewer-role, and upload-target names. */
export const CUSTOM_REGISTRY_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/**
 * Check whether a string is a valid lowercase kebab-case registry identifier (for example `journal-nature` or `legal-compliance`).
 * @param value - candidate identifier string.
 * @returns `true` when `value` matches {@link CUSTOM_REGISTRY_ID_PATTERN}.
 */
export function isValidRegistryId(value: string): boolean {
  return CUSTOM_REGISTRY_ID_PATTERN.test(value)
}

/** Bundled conference and journal venue template identifiers shipped with Agent Skills. */
export const MANUSCRIPT_VENUE_IDS = [
  'neurips',
  'icml',
  'iclr',
  'acl',
  'cvpr',
  'ieee',
  'acm',
] as const

/** One of the seven bundled manuscript venue identifiers. */
export type BuiltinManuscriptVenueId = (typeof MANUSCRIPT_VENUE_IDS)[number]

/**
 * Manuscript venue identifier: any of the seven bundled venues (`neurips`, `icml`, `iclr`, `acl`, `cvpr`, `ieee`, `acm`)
 * or a registered custom venue name such as `'journal-nature'`, `'patent-uspto'`, `'whitepaper'`, or `'due-diligence'`.
 */
export type ManuscriptVenueId = BuiltinManuscriptVenueId | (string & {})

/** Convenience alias for {@link ManuscriptVenueId}. */
export type VenueId = ManuscriptVenueId

/** Convenience alias for {@link ManuscriptVenueId}. */
export type ManuscriptVenue = ManuscriptVenueId

/** Four default reviewer subagent roles pre-registered for manuscript polish rounds. */
export const MANUSCRIPT_REVIEWER_ROLES = [
  'novelty-positioning',
  'methodology-statistics',
  'proofs-equations',
  'prose-clarity',
] as const

/** One of the four default manuscript reviewer subagent roles. */
export type BuiltinManuscriptReviewerRole = (typeof MANUSCRIPT_REVIEWER_ROLES)[number]

/**
 * Manuscript reviewer role identifier: any of the four built-in roles or a registered custom review role
 * (for example `'legal-compliance'` or `'system-security'`).
 */
export type ManuscriptReviewerRole = BuiltinManuscriptReviewerRole | (string & {})

/** Ordered stages executed in a manuscript polish round. */
export const MANUSCRIPT_POLISH_STAGES = [
  'compile',
  'verify',
  'visual',
  'review',
] as const

/** One selectable stage of {@link ResearchLoopService.runManuscriptPolishLoop}. */
export type ManuscriptPolishStage = (typeof MANUSCRIPT_POLISH_STAGES)[number]

/** Structured visual defect categories detected during `render('pdf-page')` + `look` inspection. */
export const VISUAL_DEFECT_KINDS = [
  'clipped-figure',
  'overlapping-labels',
  'page-overflow',
  'blank-page',
  'unreadable-label',
  'layout-defect',
] as const

/** One structured visual defect category on a rendered manuscript page. */
export type VisualDefectKind = (typeof VISUAL_DEFECT_KINDS)[number]

/** Default external publication upload targets enabled in `Config.allowedUploadTargets`. */
export const DEFAULT_RELEASE_UPLOAD_TARGETS = [
  'arxiv',
  'github',
  'huggingface',
  'openreview',
  'zenodo',
] as const

/** One of the five built-in external publication upload targets. */
export type BuiltinReleaseUploadTarget = (typeof DEFAULT_RELEASE_UPLOAD_TARGETS)[number]

/**
 * External publication upload target identifier: any of the five defaults (`arxiv`, `github`, `huggingface`,
 * `openreview`, `zenodo`) or a custom target allowlisted in `Config.allowedUploadTargets`.
 */
export type ReleaseUploadTarget = BuiltinReleaseUploadTarget | (string & {})

/** Convenience reference list of the five default release upload targets. */
export const RELEASE_UPLOAD_TARGETS: readonly BuiltinReleaseUploadTarget[] = DEFAULT_RELEASE_UPLOAD_TARGETS

/** Hygiene violation categories reported by `scanArxivPackage`. */
export const ARXIV_HYGIENE_VIOLATION_KINDS = [
  'leftover-comment',
  'hidden-metadata',
  'unreferenced-file',
  'unsafe-path',
] as const

/** One hygiene violation category detected on an assembled arXiv package. */
export type ArxivHygieneViolationKind = (typeof ARXIV_HYGIENE_VIOLATION_KINDS)[number]
