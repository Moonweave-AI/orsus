/**
 * Clean reproduction repository builder: copies only declared source/scripts/configs while strictly
 * excluding scratch checkpoints, spilled logs, and local credential files, and verifies presence of
 * a lockfile or Dockerfile, reproduction scripts, `LICENSE`, and model/dataset cards.
 * @module @moonweaveai/cantilune-experimental-research-loop/release/repro
 */

import { posix } from 'node:path'
import { ResearchLoopError } from '../errors.ts'
import {
  computeTreeSha256,
  normalizeReleasePath,
  releaseFileBytes,
  sha256Hex,
  type ReleaseFileDigest,
  type ReleaseFileEntry,
} from './arxiv.ts'

/** Always-enforced security exclusion patterns that can never be disabled by configuration. */
const MANDATORY_SECRET_EXCLUSIONS: readonly string[] = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  'credentials.json',
  '*credentials*.json',
  '.git/**',
  '.DS_Store',
]

const LOCKFILE_OR_CONTAINER_NAMES = new Set(['uv.lock', 'pixi.lock', 'Dockerfile'])
const LICENSE_NAMES = new Set(['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING'])
const MODEL_CARD_NAMES = new Set(['MODEL_CARD.md', 'model_card.md'])
const DATASET_CARD_NAMES = new Set(['DATASET_CARD.md', 'dataset_card.md'])
const SCRIPT_EXTENSIONS = new Set(['.sh', '.py', '.bash', '.zsh', '.R', '.jl'])

/** One excluded candidate file with the glob pattern that blocked it. */
export interface ExcludedReproFile {
  /** Workspace-relative path of the excluded file. */
  readonly path: string
  /** Glob pattern or reason that caused exclusion. */
  readonly reason: string
}

/** Structured manifest emitted by {@link buildReproRepository}. */
export interface ReproPackageManifest {
  /** Deterministic SHA-256 digest over all sorted included files and their SHA-256 digests. */
  readonly treeSha256: string
  /** Lockfile or container recipe detected (`uv.lock`, `pixi.lock`, or `Dockerfile`). */
  readonly lockfileOrContainer: string
  /** All detected lockfile/container recipe paths. */
  readonly environmentRecipes: readonly string[]
  /** Detected license file path (`LICENSE`, `LICENSE.md`, etc.). */
  readonly licensePath: string
  /** Detected reproduction script paths. */
  readonly reproductionScripts: readonly string[]
  /** Detected model card path (`MODEL_CARD.md`), when present. */
  readonly modelCardPath?: string | undefined
  /** Detected dataset card path (`DATASET_CARD.md`), when present. */
  readonly datasetCardPath?: string | undefined
  /** Sorted SHA-256 digests of every included file in the clean repository. */
  readonly includedFiles: readonly ReleaseFileDigest[]
  /** Candidate files excluded because they matched scratch/secret globs or were undeclared. */
  readonly excludedFiles: readonly ExcludedReproFile[]
}

/** Input to {@link buildReproRepository}. */
export interface BuildReproRepoInput {
  /** Candidate workspace files to filter and package. */
  readonly files: readonly ReleaseFileEntry[]
  /**
   * Optional explicit allowlist of declared source/script/config files or directory prefixes
   * (for example `['src/', 'scripts/', 'configs/', 'uv.lock', 'LICENSE', 'MODEL_CARD.md']`).
   * When omitted, every non-excluded file in `files` is admitted.
   */
  readonly declaredPaths?: readonly string[] | undefined
  /** Optional explicit reproduction script paths; otherwise auto-detected under `scripts/` or root script files. */
  readonly reproductionScripts?: readonly string[] | undefined
  /**
   * Whether both `MODEL_CARD.md` and `DATASET_CARD.md` are required (`'both'`) or at least one (`'any'`).
   * Defaults to `'any'`.
   */
  readonly requiredCards?: 'any' | 'both' | undefined
  /** Optional extra excluded globs merged with configured `reproExcludedGlobs`. */
  readonly excludedGlobs?: readonly string[] | undefined
}

/** Result returned by {@link buildReproRepository}. */
export interface ReproPackageResult {
  /** Clean filtered repository files ready for publication. */
  readonly files: readonly ReleaseFileEntry[]
  /** Verified reproduction manifest with SHA-256 digests and required-artifact paths. */
  readonly manifest: ReproPackageManifest
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/u.test(ch) ? `\\${ch}` : ch
}

function compileGlob(pattern: string): RegExp {
  const normalized = pattern.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
  const hasSlash = normalized.includes('/')
  let regex = hasSlash ? '^' : '(?:^|/)'
  let i = 0
  while (i < normalized.length) {
    if (normalized[i] === '*' && normalized[i + 1] === '*') {
      if (normalized[i + 2] === '/') {
        regex += '(?:.*/)?'
        i += 3
      } else {
        regex += '.*'
        i += 2
      }
      continue
    }
    if (normalized[i] === '*') {
      regex += '[^/]*'
      i += 1
      continue
    }
    if (normalized[i] === '?') {
      regex += '[^/]'
      i += 1
      continue
    }
    const ch = normalized[i]
    if (ch !== undefined) regex += escapeRegexChar(ch)
    i += 1
  }
  regex += '$'
  return new RegExp(regex, 'u')
}

function matchExcludedGlob(path: string, patterns: readonly string[]): string | undefined {
  for (const pattern of patterns) {
    if (compileGlob(pattern).test(path)) return pattern
  }
  return undefined
}

function matchesDeclaredPath(path: string, declaredPaths: readonly string[]): boolean {
  for (const raw of declaredPaths) {
    const trimmed = raw.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
    if (trimmed.length === 0) continue
    if (trimmed.endsWith('/')) {
      if (path.startsWith(trimmed)) return true
    } else if (path === trimmed || path.startsWith(`${trimmed}/`)) {
      return true
    }
  }
  return false
}

function isReproductionScript(path: string): boolean {
  const base = posix.basename(path)
  if (path.startsWith('scripts/')) return true
  if (base === 'Makefile' || base.toLowerCase().startsWith('reproduce')) return true
  const dot = base.lastIndexOf('.')
  const ext = dot <= 0 ? '' : base.slice(dot)
  return SCRIPT_EXTENSIONS.has(ext) && (base.startsWith('run') || base.startsWith('eval') || base.startsWith('train'))
}

/**
 * Assemble and verify a clean reproduction repository from candidate workspace files.
 * Strictly excludes scratch checkpoints (`*.ckpt`, `*.pt`, `*.safetensors`, `checkpoints/`, `wandb/`, `tmp/`),
 * spilled logs (`*.log`), and local credentials (`.env*`, `*.pem`, `*.key`), and fails loud with
 * `RESEARCH_LOOP_REPRO_INCOMPLETE` if a lockfile/Dockerfile, reproduction script, `LICENSE`, or model/dataset
 * card is missing.
 * @param input - candidate files, optional declared path allowlist, and card requirements.
 * @param configuredExcludedGlobs - validated exclusion globs from `settings.reproExcludedGlobs`.
 * @returns clean repository files and structured {@link ReproPackageManifest}.
 * @throws ResearchLoopError `RESEARCH_LOOP_REPRO_INCOMPLETE` when required reproduction artifacts are absent.
 */
export function buildReproRepository(
  input: BuildReproRepoInput,
  configuredExcludedGlobs: readonly string[],
): ReproPackageResult {
  const exclusionPatterns = [...new Set([
    ...MANDATORY_SECRET_EXCLUSIONS,
    ...configuredExcludedGlobs,
    ...(input.excludedGlobs ?? []),
  ])]

  const includedFiles: ReleaseFileEntry[] = []
  const excludedFiles: ExcludedReproFile[] = []
  const seen = new Set<string>()

  for (const entry of input.files) {
    const normalized = normalizeReleasePath(entry.path)
    if (seen.has(normalized)) continue
    seen.add(normalized)

    const matchedGlob = matchExcludedGlob(normalized, exclusionPatterns)
    if (matchedGlob !== undefined) {
      excludedFiles.push({ path: normalized, reason: `excluded by glob "${matchedGlob}"` })
      continue
    }

    if (input.declaredPaths !== undefined && !matchesDeclaredPath(normalized, input.declaredPaths)) {
      excludedFiles.push({ path: normalized, reason: 'not in declaredPaths allowlist' })
      continue
    }

    includedFiles.push({ path: normalized, content: entry.content })
  }

  includedFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  excludedFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  const includedPathSet = new Set<string>(includedFiles.map(entry => entry.path))
  const environmentRecipes = includedFiles
    .map(entry => entry.path)
    .filter(path => LOCKFILE_OR_CONTAINER_NAMES.has(posix.basename(path)))
  const licensePath = includedFiles
    .map(entry => entry.path)
    .find(path => LICENSE_NAMES.has(posix.basename(path)))
  const modelCardPath = includedFiles
    .map(entry => entry.path)
    .find(path => MODEL_CARD_NAMES.has(posix.basename(path)))
  const datasetCardPath = includedFiles
    .map(entry => entry.path)
    .find(path => DATASET_CARD_NAMES.has(posix.basename(path)))

  const reproductionScripts = input.reproductionScripts !== undefined
    ? input.reproductionScripts
      .map(normalizeReleasePath)
      .filter(path => includedPathSet.has(path))
      .sort()
    : includedFiles
      .map(entry => entry.path)
      .filter(isReproductionScript)
      .sort()

  const primaryRecipe = environmentRecipes[0]
  const missing: string[] = []
  if (primaryRecipe === undefined) {
    missing.push('environment lockfile or container recipe (uv.lock, pixi.lock, or Dockerfile)')
  }
  if (reproductionScripts.length === 0) {
    missing.push('reproduction script (e.g. scripts/reproduce.sh or reproduce.py)')
  }
  if (licensePath === undefined) {
    missing.push('LICENSE')
  }
  const requiredCards = input.requiredCards ?? 'any'
  if (requiredCards === 'both') {
    if (modelCardPath === undefined) missing.push('MODEL_CARD.md')
    if (datasetCardPath === undefined) missing.push('DATASET_CARD.md')
  } else if (modelCardPath === undefined && datasetCardPath === undefined) {
    missing.push('model or dataset card (MODEL_CARD.md or DATASET_CARD.md)')
  }

  if (missing.length > 0 || primaryRecipe === undefined || licensePath === undefined) {
    throw new ResearchLoopError(
      `reproduction repository is missing required release artifact(s): ${missing.join(', ')}`,
      'RESEARCH_LOOP_REPRO_INCOMPLETE',
    )
  }

  const digests: ReleaseFileDigest[] = includedFiles.map((entry) => {
    const bytes = releaseFileBytes(entry.content)
    return {
      path: entry.path,
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
    }
  })

  const manifest: ReproPackageManifest = {
    treeSha256: computeTreeSha256(digests),
    lockfileOrContainer: primaryRecipe,
    environmentRecipes,
    licensePath,
    reproductionScripts,
    ...modelCardPath === undefined ? {} : { modelCardPath },
    ...datasetCardPath === undefined ? {} : { datasetCardPath },
    includedFiles: digests,
    excludedFiles,
  }

  return {
    files: includedFiles,
    manifest,
  }
}
