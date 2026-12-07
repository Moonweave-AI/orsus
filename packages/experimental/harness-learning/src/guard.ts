/**
 * Hard security invariant for harness learning: every proposed edit must target a skill or charter prompt file
 * inside an explicitly allowed relative prefix. Any attempt to edit the agent loop, plugins, package source,
 * configuration, or paths outside allowed skill/charter prefixes is refused loudly with
 * `HARNESS_LEARNING_FORBIDDEN_TARGET`.
 * @module @moonweaveai/cantilune-experimental-harness-learning/guard
 */

import { isSkillName } from '@moonweaveai/cantilune-skill'
import { z } from 'zod'
import { HarnessLearningError } from './errors.ts'
import { EvalCaseId } from './ids.ts'
import { PROPOSAL_TARGET_KINDS, type LearningProposalDraft, type ProposalEdit, type ProposalTargetKind } from './types.ts'

/** Default relative POSIX path prefixes permitted for skill and charter prompt edits. */
export const DEFAULT_ALLOWED_TARGET_PREFIXES: readonly string[] = ['skills/', 'charters/']

const CHARTER_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const VERSION_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/
const ALLOWED_PROMPT_EXTENSIONS: readonly string[] = ['.md', '.txt']

/** Path segments that are unconditionally forbidden even if nested beneath an allowed prefix. */
const FORBIDDEN_SEGMENTS: ReadonlySet<string> = new Set([
  'packages',
  'vendor',
  'apps',
  'scripts',
  'native',
  'python',
  'node_modules',
  '.git',
  'src',
  'lib',
  'plugins',
  'plugin',
  'agent-loop',
  'cordis',
])

/** Substrings in a segment that indicate harness code, loop logic, or plugin manifests. */
const FORBIDDEN_SEGMENT_PATTERNS: readonly RegExp[] = [
  /agent[-_]?loop/i,
  /^cordis(?:\.|$)/i,
  /^package\.json$/i,
  /^tsconfig(?:\..+)?\.json$/i,
]

function hasUnsafePathSyntax(raw: string): boolean {
  if (raw.length === 0) return true
  if (raw.includes('\0') || raw.includes('\\')) return true
  if (raw.startsWith('/') || raw.startsWith('~')) return true
  if (/^[a-zA-Z]:/.test(raw)) return true
  return false
}

function splitCleanSegments(relativePath: string): readonly string[] | undefined {
  if (hasUnsafePathSyntax(relativePath)) return undefined
  const segments = relativePath.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..')) return undefined
  return segments
}

function forbiddenSegmentIn(segments: readonly string[]): string | undefined {
  for (const segment of segments) {
    const lower = segment.toLowerCase()
    if (FORBIDDEN_SEGMENTS.has(lower)) return segment
    if (FORBIDDEN_SEGMENT_PATTERNS.some(pattern => pattern.test(segment))) return segment
  }
  return undefined
}

/**
 * Validate configured `allowedTargetPrefixes` at plugin load.
 * @param prefixes - relative POSIX directory prefixes configured by the operator.
 * @returns normalized prefixes guaranteed to end with `/` and never point at harness code or plugins.
 * @throws HarnessLearningError `HARNESS_LEARNING_INVALID_CONFIG` when empty or duplicated.
 * @throws HarnessLearningError `HARNESS_LEARNING_FORBIDDEN_TARGET` when any prefix points at forbidden harness or plugin paths.
 */
export function assertAllowedTargetPrefixes(prefixes: readonly string[]): readonly string[] {
  if (prefixes.length === 0) {
    throw new HarnessLearningError(
      'harness-learning: allowedTargetPrefixes must include at least one skill or charter prefix',
      'HARNESS_LEARNING_INVALID_CONFIG',
    )
  }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of prefixes) {
    const trimmed = raw.trim()
    const withSlash = trimmed.endsWith('/') ? trimmed : `${trimmed}/`
    const body = withSlash.slice(0, -1)
    const segments = splitCleanSegments(body)
    if (segments === undefined) {
      throw new HarnessLearningError(
        `harness-learning: allowedTargetPrefixes entry "${raw}" must be a clean relative POSIX prefix`,
        'HARNESS_LEARNING_FORBIDDEN_TARGET',
      )
    }
    const forbidden = forbiddenSegmentIn(segments)
    if (forbidden !== undefined) {
      throw new HarnessLearningError(
        `harness-learning: allowedTargetPrefixes entry "${withSlash}" targets forbidden segment "${forbidden}"`,
        'HARNESS_LEARNING_FORBIDDEN_TARGET',
      )
    }
    if (seen.has(withSlash)) {
      throw new HarnessLearningError(
        `harness-learning: allowedTargetPrefixes repeats "${withSlash}"`,
        'HARNESS_LEARNING_INVALID_CONFIG',
      )
    }
    seen.add(withSlash)
    normalized.push(withSlash)
  }
  return normalized
}

/**
 * Enforce the hard security invariant on one proposed edit: only skill or charter prompt files inside
 * `allowedTargetPrefixes` are accepted; any edit targeting the agent loop, plugins, code, config, or outside
 * paths throws `HARNESS_LEARNING_FORBIDDEN_TARGET`.
 * @param edit - candidate edit to check.
 * @param allowedPrefixes - validated relative POSIX prefixes from settings.
 * @throws HarnessLearningError `HARNESS_LEARNING_FORBIDDEN_TARGET` when the target kind, path, or extension is forbidden.
 * @throws HarnessLearningError `HARNESS_LEARNING_LEARNER_INVALID` when metadata such as name, version, or content is malformed.
 */
export function assertProposalEditAllowed(edit: ProposalEdit, allowedPrefixes: readonly string[]): void {
  const kind: string = edit.targetKind
  if (!PROPOSAL_TARGET_KINDS.includes(kind as ProposalTargetKind)) {
    throw new HarnessLearningError(
      `harness-learning refused proposal edit: targetKind "${kind}" is forbidden; only skill and charter prompt edits are allowed`,
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  }

  const segments = splitCleanSegments(edit.targetPath)
  if (segments === undefined) {
    throw new HarnessLearningError(
      `harness-learning refused proposal edit: targetPath "${edit.targetPath}" must be a clean relative POSIX path without traversal or root prefixes`,
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  }

  const forbidden = forbiddenSegmentIn(segments)
  if (forbidden !== undefined) {
    throw new HarnessLearningError(
      `harness-learning refused proposal edit: targetPath "${edit.targetPath}" targets forbidden harness or plugin path segment "${forbidden}"`,
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  }

  if (!allowedPrefixes.some(prefix => edit.targetPath.startsWith(prefix))) {
    throw new HarnessLearningError(
      `harness-learning refused proposal edit: targetPath "${edit.targetPath}" is outside allowed skill/charter prefixes (${allowedPrefixes.join(', ')})`,
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  }

  const fileName = segments[segments.length - 1] ?? ''
  const lowerFile = fileName.toLowerCase()
  if (!ALLOWED_PROMPT_EXTENSIONS.some(ext => lowerFile.endsWith(ext))) {
    throw new HarnessLearningError(
      `harness-learning refused proposal edit: targetPath "${edit.targetPath}" is not a Markdown or text prompt file`,
      'HARNESS_LEARNING_FORBIDDEN_TARGET',
    )
  }

  if (edit.targetKind === 'skill' && !isSkillName(edit.targetName)) {
    throw new HarnessLearningError(
      `harness-learning: skill targetName "${edit.targetName}" must be valid lowercase kebab-case`,
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  }
  if (edit.targetKind === 'charter' && !CHARTER_NAME.test(edit.targetName)) {
    throw new HarnessLearningError(
      `harness-learning: charter targetName "${edit.targetName}" must be valid lowercase kebab-case`,
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  }

  if (!VERSION_PATTERN.test(edit.proposedVersion)) {
    throw new HarnessLearningError(
      `harness-learning: proposedVersion "${edit.proposedVersion}" is malformed`,
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  }
  if (edit.baseVersion !== undefined && edit.baseVersion === edit.proposedVersion) {
    throw new HarnessLearningError(
      `harness-learning: proposedVersion "${edit.proposedVersion}" must differ from baseVersion "${edit.baseVersion}"`,
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  }
  if (edit.description.trim().length === 0) {
    throw new HarnessLearningError('harness-learning: proposal edit description must be non-empty', 'HARNESS_LEARNING_LEARNER_INVALID')
  }
  if (edit.content.trim().length === 0) {
    throw new HarnessLearningError('harness-learning: proposal edit content must be non-empty', 'HARNESS_LEARNING_LEARNER_INVALID')
  }
  if (edit.diff.trim().length === 0) {
    throw new HarnessLearningError('harness-learning: proposal edit diff must be non-empty', 'HARNESS_LEARNING_LEARNER_INVALID')
  }
}

const rawEditSchema = z.strictObject({
  targetKind: z.string().min(1),
  targetName: z.string().min(1),
  targetPath: z.string().min(1),
  baseVersion: z.string().min(1).optional(),
  proposedVersion: z.string().min(1),
  description: z.string().min(1),
  content: z.string().min(1),
  diff: z.string().min(1),
})

const rawDraftSchema = z.strictObject({
  title: z.string().min(1),
  rationale: z.string().min(1),
  targetEvalCaseIds: z.array(z.string().min(1)).min(1),
  edits: z.array(rawEditSchema).min(1),
})

/**
 * Validate an untrusted proposal draft returned by a learner port or subagent and enforce the hard target-path
 * security invariant on every edit before the proposal may be evaluated.
 * @param raw - untrusted proposal draft value.
 * @param allowedPrefixes - validated allowed skill/charter prefixes.
 * @returns validated {@link LearningProposalDraft}.
 * @throws HarnessLearningError `HARNESS_LEARNING_FORBIDDEN_TARGET` when any edit targets a disallowed kind, path, or extension.
 * @throws HarnessLearningError `HARNESS_LEARNING_LEARNER_INVALID` when the draft structure or metadata is invalid.
 */
export function validateProposalDraft(raw: unknown, allowedPrefixes: readonly string[]): LearningProposalDraft {
  const parsed = rawDraftSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue === undefined ? '(proposal)' : issue.path.map(String).join('.') || '(proposal)'
    throw new HarnessLearningError(
      `harness-learning: learner proposal is invalid at "${where}": ${issue?.message ?? 'invalid structure'}`,
      'HARNESS_LEARNING_LEARNER_INVALID',
    )
  }
  const draft = parsed.data
  if (draft.title.trim().length === 0 || draft.rationale.trim().length === 0) {
    throw new HarnessLearningError('harness-learning: proposal title and rationale must be non-empty', 'HARNESS_LEARNING_LEARNER_INVALID')
  }
  const edits: ProposalEdit[] = []
  for (const edit of draft.edits) {
    const typedEdit: ProposalEdit = {
      targetKind: edit.targetKind as ProposalTargetKind,
      targetName: edit.targetName,
      targetPath: edit.targetPath,
      ...(edit.baseVersion === undefined ? {} : { baseVersion: edit.baseVersion }),
      proposedVersion: edit.proposedVersion,
      description: edit.description,
      content: edit.content,
      diff: edit.diff,
    }
    assertProposalEditAllowed(typedEdit, allowedPrefixes)
    edits.push(typedEdit)
  }
  return {
    title: draft.title.trim(),
    rationale: draft.rationale.trim(),
    targetEvalCaseIds: draft.targetEvalCaseIds.map(EvalCaseId),
    edits,
  }
}
