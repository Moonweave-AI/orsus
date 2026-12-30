/**
 * Local filesystem skill provider.
 *
 * This package is one implementation of the `ctx.skills` provider registry. It
 * discovers directory-bundle and flat Markdown skills from project, custom, and
 * user roots, parses YAML frontmatter, and loads bodies through `ctx.fs` when a
 * filesystem service is present.
 *
 * @module @moonweaveai/orsus-skill-filesystem
 */

import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { registerReviewCommand } from './review-command.ts'
import { TrustedFolders } from './trust.ts'
import { DigestCache, ReviewLedger, snapshotSkillDirectory, type ApprovedDigests, type DigestLimits, type SkillDirectorySnapshot } from './third-party.ts'
import { lstatSync, realpathSync, unwatchFile, watchFile, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import chokidar from 'chokidar'
import z from '@moonweaveai/schemastery'
import type Schema from '@moonweaveai/schemastery'
import { parse as parseYaml } from 'yaml'
import type { FileSystem, FsDirEntry, FsTarget } from '@moonweaveai/orsus-fs'
import { canonicalizeWatchPath, resolveAgentsHome, resolveOrsusHome } from '@moonweaveai/orsus-home-paths'
import {
  BUNDLED_SKILL_RANK,
  assertResourcePath,
  parseSkillSpec,
  type SkillDiagnostic,
  type SkillPendingReview,
  type SkillPublication,
  type SkillReviewDecision,
  type SkillReviewRecord,
  type SkillReviewer,
  type SkillSpecFields,
  type SkillCandidate,
  type SkillDefinition,
  type SkillInvocationPolicy,
  type SkillLookupOptions,
  type SkillProvider,
  type SkillProviderControl,
  type SkillProviderObservation,
  type SkillSource,
} from '@moonweaveai/orsus-skill'

const PROJECT_ORSUS_RANK = 50
const PROJECT_LEGACY_DSH_RANK = 100
const PROJECT_AGENTS_RANK = 200
const CUSTOM_RANK = 300
const THIRD_PARTY_RANK = 700
const USER_ORSUS_RANK = 400
const USER_AGENTS_RANK = 500

export { TrustedFolders, TRUSTED_FOLDERS_FILE } from './trust.ts'

/** Project skill directories, relative to the project root, highest precedence first. */
const PROJECT_SKILL_DIRS = [
  { path: '.orsus/skills', source: 'project-orsus', rank: PROJECT_ORSUS_RANK },
  { path: '.dsh/skills', source: 'project-dsh', rank: PROJECT_LEGACY_DSH_RANK },
  { path: '.agents/skills', source: 'project-agents', rank: PROJECT_AGENTS_RANK },
] as const

/** A folder on this computer that holds project skills. */
export interface ProjectSkillFolder {
  /** Real path of the project root, the unit of trust. */
  readonly folder: string
  /** Names of the skill directories and files found, without reading them. */
  readonly skills: readonly string[]
}

/**
 * Find the project skills that loading a folder depends on, without reading any skill.
 * @param directory - a working folder; its project root is the nearest ancestor containing `.git`, else itself.
 * @param userSkillDirs - user skill roots, which load without trust and are not counted again.
 * @returns the project root and its skill names, or undefined when the folder is gone or holds no project skills.
 */
export async function projectSkillFolder(
  directory: string, userSkillDirs: readonly string[] = [],
): Promise<ProjectSkillFolder | undefined> {
  const root = await findProjectRoot(resolve(directory), undefined)
  const folder = await realpath(root).catch(() => undefined)
  if (folder === undefined) return undefined
  const userRoots = await Promise.all(userSkillDirs.map(path => realpath(path).catch(() => resolve(path))))
  const names = new Set<string>()
  for (const { path } of PROJECT_SKILL_DIRS) {
    const skillsDir = await realpath(join(folder, path)).catch(() => undefined)
    if (skillsDir === undefined || userRoots.includes(skillsDir)) continue
    const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        if (await pathExistsInNode(join(skillsDir, entry.name, 'SKILL.md'))) names.add(entry.name)
      } else if (entry.name.endsWith('.md')) {
        names.add(entry.name.slice(0, -3))
      }
    }
  }
  return names.size === 0 ? undefined : { folder, skills: [...names].sort() }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Request local filesystem skill providers to invalidate cached catalogs immediately
     * after a normalized skill is installed, edited, or removed outside the model's `fs` tools.
     * @mode emit
     * @param changedPath - optional absolute path of the changed skill file or directory; omitted invalidates unconditionally.
     */
    'skill-filesystem/reload'(changedPath?: string): void
  }
}
const DEFAULT_WATCH_STABILITY_THRESHOLD_MS = 200
const DEFAULT_WATCH_POLL_INTERVAL_MS = 100
const DEFAULT_WATCH_MAX_PROJECTS = 128
const DEFAULT_THIRD_PARTY_MAX_FILES = 256
const DEFAULT_THIRD_PARTY_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_MAX_BODY_BYTES = 128 * 1024
const MAX_STATIC_REF_FILES = 64
const DISABLED_DIR_NAME = '.disabled'
const DISABLED_OVERRIDES_FILE = '.disabled.json'
const EMPTY_DISABLED_SET: ReadonlySet<string> = new Set()
const REF_PATH_RE = /(?:\]\(([^)\s#]+)(?:#[^)\s]*)?\)|`((?:references|scripts|assets)\/[^`\s]+)`)/gu

export const name = 'skill-filesystem'
export const inject = ['skills']

/** Local filesystem skill provider configuration. */
export interface Config {
  /** Unique provider name. Defaults to `filesystem`. */
  providerName?: string
  /** Whether project and user roots are included around custom roots. */
  includeDefaultRoots?: boolean
  /** Orsus config root. Defaults to `$ORSUS_HOME` or `~/.orsus`. */
  orsusHome?: string
  /** Shared agent config root. Defaults to `$ORSUS_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Additional skill roots scanned after project roots and before user roots. */
  customSkillDirs?: string[]
  /** Whether host-local skill roots are watched for catalog changes. */
  watch?: boolean
  /** Whether Chokidar uses polling instead of native filesystem events. */
  watchUsePolling?: boolean
  /** Milliseconds a changed skill entry must remain stable before it is observed. */
  watchStabilityThresholdMs?: number
  /** Milliseconds between Chokidar stability or polling probes. */
  watchPollIntervalMs?: number
  /** Maximum distinct project roots whose skill directories remain watched. */
  watchMaxProjects?: number
  /** Whether watched symbolic links follow their target files. */
  watchFollowSymlinks?: boolean
  /**
   * Roots of third-party skills. Each skill needs `metadata.publisher` and `metadata.version`, is parsed strictly,
   * and stays invisible until a human approves its digest. Third-party skills rank below every other root.
   */
  thirdPartySkillDirs?: string[]
  /** Append-only review ledger inside the Harness home. Defaults to `skill-reviews.jsonl` there. */
  reviewLedgerPath?: string
  /**
   * Secret inside the Harness home that authenticates review ledger lines. Defaults to `skill-review.key` there.
   */
  reviewKeyPath?: string
  /** Most files a third-party skill directory may hold. */
  thirdPartyMaxFiles?: number
  /** Most bytes a third-party skill directory may hold in total. */
  thirdPartyMaxBytes?: number
  /** Maximum UTF-8 bytes allowed for a loaded `SKILL.md` instruction body (defaults to 128 KiB). */
  maxBodyBytes?: number
  /**
   * Project roots whose `.orsus/skills`, `.dsh/skills`, and `.agents/skills` may load, in addition to the folders a
   * person trusted ({@link TrustedFolders}).
   */
  trustedProjectRoots?: string[]
  /** Opt-in override trusting all discovered project roots when the host manages workspace trust externally. */
  trustProjectRoots?: boolean
  /** Bundled skill root; defaults to `$ORSUS_BUNDLED_SKILL_DIR` when default roots are included, otherwise mounts none. */
  bundledSkillDir?: string
}

export const Config: Schema<Config> = z.object({
  providerName: z.string().min(1).default('filesystem'),
  includeDefaultRoots: z.boolean().default(true),
  orsusHome: z.string(),
  agentsHome: z.string(),
  customSkillDirs: z.array(z.string()).default([]),
  thirdPartySkillDirs: z.array(z.string()).default([]),
  reviewLedgerPath: z.string(),
  reviewKeyPath: z.string(),
  thirdPartyMaxFiles: z.number().default(DEFAULT_THIRD_PARTY_MAX_FILES),
  thirdPartyMaxBytes: z.number().default(DEFAULT_THIRD_PARTY_MAX_BYTES),
  maxBodyBytes: z.number().default(DEFAULT_MAX_BODY_BYTES),
  trustedProjectRoots: z.array(z.string()).default([]),
  trustProjectRoots: z.boolean().default(false),
  watch: z.boolean().default(true),
  watchUsePolling: z.boolean().default(false),
  watchStabilityThresholdMs: z.number().default(DEFAULT_WATCH_STABILITY_THRESHOLD_MS),
  watchPollIntervalMs: z.number().default(DEFAULT_WATCH_POLL_INTERVAL_MS),
  watchMaxProjects: z.number().default(DEFAULT_WATCH_MAX_PROJECTS),
  watchFollowSymlinks: z.boolean().default(true),
  bundledSkillDir: z.string(),
})

type DisabledOverridesState =
  | { readonly ok: true; readonly disabled: ReadonlySet<string> }
  | { readonly ok: false; readonly filePath: string; readonly reason: string }

interface SkillRoot {
  path: string
  source: SkillSource
  rank: number
  skipSystem?: boolean
  projectRoot?: string
  trustedHost?: boolean
  thirdParty?: boolean
}

interface SkillRootEntry {
  name: string
  type: 'directory' | 'file' | 'other'
  path: string
}

interface SkillText {
  path: string
  content: string
}

interface ParsedSkill extends SkillText {
  spec: SkillSpecFields
  name: string
  description: string
  whenToUse?: string
  invocation: SkillInvocationPolicy
  metadata?: Record<string, unknown>
}

interface LocalLocator {
  path: string
  directory: string
  /** Whether `directory` is a skill bundle of its own; a flat Markdown file shares its root directory. */
  bundle: boolean
}

interface ResolvedWatchConfig {
  enabled: boolean
  usePolling: boolean
  stabilityThresholdMs: number
  pollIntervalMs: number
  maxProjects: number
  followSymlinks: boolean
}

/**
 * Register the local filesystem skill provider on `ctx.skills`.
 * @param ctx - the plugin context.
 * @param config - provider settings, including review files inside the Harness home.
 * @throws when a review file path cannot be resolved inside the Harness home.
 */
export function apply(ctx: Context, config: Config = {}): void {
  if ((config.thirdPartySkillDirs ?? []).length > 0) registerReviewCommand(ctx)
  let provider!: FileSystemSkillProvider
  ctx.skills.registerProvider((control) => {
    provider = new FileSystemSkillProvider(ctx, control, config)
    return provider
  })
  ctx.effect(function* () {
    yield async () => { await provider.dispose() }
  }, 'skill-filesystem watcher')
  ctx.on('fs/observed', (target, _observation, actor) => {
    if (mutationToolName(actor) === undefined) return
    provider.observeHostMutation(target.displayPath)
  })
  ctx.on('skill-filesystem/reload', (changedPath) => {
    provider.invalidate(changedPath)
  }, { global: true })
}

/** Provider that maps local project/user skill roots into `ctx.skills`. */
export class FileSystemSkillProvider implements SkillProvider {
  readonly name: string
  private readonly includeDefaultRoots: boolean
  private readonly orsusHome: string
  private readonly agentsHome: string
  private readonly customSkillDirs: string[]
  private readonly watchManager: SkillWatchManager
  private readonly bundledSkillDir: string | undefined
  private readonly thirdPartySkillDirs: string[]
  private readonly ledger: ReviewLedger
  private readonly digests = new DigestCache()
  private readonly digestLimits: DigestLimits
  private readonly maxBodyBytes: number
  private readonly trustProjectRoots: boolean
  private readonly trustedProjectRoots: ReadonlySet<string>
  private readonly trustedFolders: TrustedFolders
  private lastDiagnostics: SkillDiagnostic[] = []
  private pendingDisabledNotify: Promise<void> | undefined
  private disposal: Promise<void> | undefined

  constructor(
    private readonly ctx: Context,
    control: SkillProviderControl,
    config: Config = {},
  ) {
    this.name = config.providerName ?? 'filesystem'
    this.includeDefaultRoots = config.includeDefaultRoots ?? true
    this.orsusHome = resolveOrsusHome(config.orsusHome)
    this.agentsHome = resolveAgentsHome(config.agentsHome)
    this.customSkillDirs = (config.customSkillDirs ?? []).map(root => resolve(root))
    this.thirdPartySkillDirs = (config.thirdPartySkillDirs ?? []).map(root => resolve(root))
    this.maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
    assertPositiveInteger('maxBodyBytes', this.maxBodyBytes)
    this.trustProjectRoots = config.trustProjectRoots === true
    this.trustedProjectRoots = new Set((config.trustedProjectRoots ?? []).map(root => resolve(root)))
    this.trustedFolders = new TrustedFolders(this.orsusHome)
    const reviewHome = canonicalReviewPath(this.orsusHome)
    this.ledger = new ReviewLedger(
      resolveReviewFile(reviewHome, 'reviewLedgerPath', config.reviewLedgerPath ?? join(this.orsusHome, 'skill-reviews.jsonl')),
      resolveReviewFile(reviewHome, 'reviewKeyPath', config.reviewKeyPath ?? join(this.orsusHome, 'skill-review.key')),
    )
    this.digestLimits = {
      maxFiles: config.thirdPartyMaxFiles ?? DEFAULT_THIRD_PARTY_MAX_FILES,
      maxBytes: config.thirdPartyMaxBytes ?? DEFAULT_THIRD_PARTY_MAX_BYTES,
    }
    assertPositiveInteger('thirdPartyMaxFiles', this.digestLimits.maxFiles)
    assertPositiveInteger('thirdPartyMaxBytes', this.digestLimits.maxBytes)
    this.watchManager = new SkillWatchManager(ctx, control.invalidate, resolveWatchConfig(config))
    control.signal.addEventListener('abort', () => { void this.dispose() }, { once: true })
    // The environment bundled root is a default root: an isolated provider
    // must see only its explicit roots, or every such provider would
    // re-discover the app's bundled skills under its own provider name.
    const bundledSkillDir = config.bundledSkillDir
      ?? (this.includeDefaultRoots ? process.env.ORSUS_BUNDLED_SKILL_DIR : undefined)
    this.bundledSkillDir = bundledSkillDir === undefined ? undefined : resolve(bundledSkillDir)
  }

  /**
   * Return structured diagnostics from the most recent discovery and load pass.
   * @returns snapshot copy of captured diagnostics.
   */
  diagnostics(): readonly SkillDiagnostic[] {
    return [...this.lastDiagnostics]
  }

  /**
   * Discover local skill summaries for a cwd-sensitive workspace.
   * @param options - lookup options; `cwd` selects the project roots to scan.
   * @returns local provider candidates with stable root ranks; watcher startup
   *   failure returns readable candidates as an incomplete observation.
   */
  async list(options: SkillLookupOptions): Promise<SkillCandidate[] | SkillProviderObservation> {
    const diagnostics: SkillDiagnostic[] = []
    const rootScan = await this.roots(options.cwd, diagnostics)
    let complete = rootScan.complete
    try {
      await this.watchManager.observeRoots(rootScan.watchRoots)
    } catch (error) {
      if (this.disposal !== undefined) throw error
      complete = false
    }
    const disabledState = await this.readDisabledOverrides(options.signal)
    if (!disabledState.ok) {
      diagnostics.push({
        code: 'disabled-store-corrupt',
        provider: this.name,
        severity: 'error',
        path: disabledState.filePath,
        message: `Disabled overrides unreadable (${disabledState.reason}); failing closed and withholding local skills.`,
      })
      this.lastDiagnostics = diagnostics
      return { candidates: [], complete: false }
    }
    const disabled = disabledState.disabled
    const candidates: SkillCandidate[] = []
    const winners = new Map<string, SkillCandidate>()
    const approved = rootScan.scanRoots.some(root => root.thirdParty === true)
      ? await this.approvedDigests()
      : new Map<string, string>()
    const scanState = { incomplete: false }
    for (const root of rootScan.scanRoots) {
      const third = root.thirdParty === true ? this.discovery(approved) : undefined
      for (const skill of await discoverRoot(root, this.ctx, this.name, third, this.maxBodyBytes, diagnostics, scanState)) {
        if (skill.state !== 'admitted' || disabled.has(skill.candidate.name)) continue
        const prior = winners.get(skill.candidate.name)
        if (prior !== undefined) {
          diagnostics.push({
            code: 'shadowed',
            provider: this.name,
            severity: 'warning',
            skillName: skill.candidate.name,
            ...(skill.candidate.path === undefined ? {} : { path: skill.candidate.path }),
            message: `Skill "${skill.candidate.name}" from ${skill.candidate.source} is shadowed by higher-precedence ${prior.source}.`,
          })
        } else {
          winners.set(skill.candidate.name, skill.candidate)
        }
        candidates.push(skill.candidate)
      }
    }
    if (scanState.incomplete) complete = false
    this.lastDiagnostics = diagnostics
    return complete ? candidates : { candidates, complete }
  }

  /**
   * Load a complete local skill body from the candidate's file locator.
   * @param candidate - the winning candidate returned by this provider.
   * @param options - lookup options whose signal cancels filesystem reads.
   * @returns the full local skill, or `undefined` if the file disappeared, is disabled, or `.disabled.json` is corrupt.
   */
  async get(candidate: SkillCandidate, options: SkillLookupOptions): Promise<SkillDefinition | undefined> {
    const disabledState = await this.readDisabledOverrides(options.signal)
    if (!disabledState.ok) {
      this.recordDiagnostic({
        code: 'disabled-store-corrupt',
        provider: this.name,
        severity: 'error',
        path: disabledState.filePath,
        skillName: candidate.name,
        message: `Disabled overrides unreadable (${disabledState.reason}); refusing to load "${candidate.name}".`,
      })
      return undefined
    }
    if (disabledState.disabled.has(candidate.name)) return undefined
    const locator = candidate.locator as LocalLocator
    if (
      await screenStagedOrUnverifiablePath(locator.directory) !== 'clean'
      || await screenStagedOrUnverifiablePath(locator.path) !== 'clean'
    ) {
      // SkillRegistry.get() invalidates once on undefined so concurrent revision bumps cannot skip cleanup.
      return undefined
    }
    const snapshot = await this.approvedSnapshot(candidate, locator, options.signal, false)
    if (snapshot === 'withheld') return undefined
    const strict = specOptions(candidate.source === 'third-party', locator)
    const loadDiagnostics: SkillDiagnostic[] = []
    const parsed = snapshot === undefined
      ? await parseSkillFile(
        locator.path, this.ctx, options.signal, candidate.source === 'bundled', strict,
        this.maxBodyBytes, this.name, loadDiagnostics, locator.bundle ? locator.directory : undefined,
      )
      : parseSkillSource(
        this.ctx, snapshotSkillText(snapshot, candidate.path as string), strict,
        this.maxBodyBytes, this.name, loadDiagnostics,
      )
    if (parsed !== undefined && locator.bundle && snapshot === undefined) {
      await checkSkillReferences(locator.directory, parsed.content, parsed.name, this.name, loadDiagnostics)
    }
    for (const item of loadDiagnostics) this.recordDiagnostic(item)
    if (parsed === undefined) return undefined
    if (await screenStagedOrUnverifiablePath(parsed.path) !== 'clean') {
      this.invalidate()
      return undefined
    }
    return {
      ...specExtras(parsed.spec),
      ...candidate.publication !== undefined ? { publication: candidate.publication } : {},
      name: parsed.name,
      description: parsed.description,
      ...parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {},
      invocation: parsed.invocation,
      source: candidate.source,
      provider: this.name,
      resourceBase: { kind: 'directory', path: locator.directory },
      path: parsed.path,
      ...parsed.metadata !== undefined ? { metadata: parsed.metadata } : {},
      content: parsed.content,
    }
  }

  /**
   * Read one bundled file of a listed skill, confined to its directory.
   * @param candidate - the winning candidate returned by this provider.
   * @param relativePath - forward-slash path below the skill directory.
   * @param options - lookup options whose signal cancels the read.
   * @returns the file text; `undefined` for a flat Markdown skill, a missing file, or a third-party skill whose bytes changed.
   * @throws when the path is absolute or leaves the directory, including through a symbolic link.
   */
  async readResource(candidate: SkillCandidate, relativePath: string, options: SkillLookupOptions): Promise<string | undefined> {
    assertResourcePath(relativePath)
    const locator = candidate.locator as LocalLocator
    if (!locator.bundle) return undefined
    if (
      await screenStagedOrUnverifiablePath(locator.directory) !== 'clean'
      || await screenStagedOrUnverifiablePath(locator.path) !== 'clean'
    ) {
      this.invalidate()
      return undefined
    }
    const snapshot = await this.approvedSnapshot(candidate, locator, options.signal, true)
    if (snapshot === 'withheld') return undefined
    // The approved bytes are the bytes served: a file replaced after the digest check cannot reach the caller.
    if (snapshot !== undefined) return snapshot.files.get(relativePath)?.toString('utf8')
    const base = await realpath(locator.directory)
    if (await screenStagedOrUnverifiablePath(base) !== 'clean') {
      this.invalidate()
      return undefined
    }
    let target: string
    try {
      target = await realpath(join(base, ...relativePath.split('/')))
    } catch (error) {
      if (isAbsentPathError(error)) return undefined
      throw error
    }
    if (await screenStagedOrUnverifiablePath(target) !== 'clean') {
      this.invalidate()
      return undefined
    }
    if (!target.startsWith(base + sep)) {
      throw new Error(`skill resource path "${relativePath}" leaves the skill directory through a link`)
    }
    return await readFile(target, { encoding: 'utf8', signal: options.signal })
  }

  /**
   * List third-party skills that are unreviewed or changed since approval.
   * @param options - lookup options; `cwd` selects workspace-sensitive roots.
   * @returns pending reviews, each naming the digest a reviewer must approve.
   */
  async pendingReviews(options: SkillLookupOptions): Promise<SkillPendingReview[]> {
    const approved = await this.approvedDigests()
    const pending: SkillPendingReview[] = []
    for (const root of this.thirdPartyRoots()) {
      for (const skill of await discoverRoot(root, this.ctx, this.name, this.discovery(approved))) {
        if (skill.state === 'admitted' || skill.candidate.publication === undefined) continue
        pending.push({ name: skill.candidate.name, state: skill.state, publication: skill.candidate.publication, provider: this.name })
      }
    }
    options.signal?.throwIfAborted()
    return pending
  }

  /**
   * Append one review decision after checking the reviewed digest against the current bytes.
   * @param decision - approve or revoke with the reviewed digest.
   * @param reviewer - the human the registry's review authority confirmed.
   * @param options - lookup options.
   * @returns the appended record, or `undefined` when no third-party root holds that skill.
   * @throws when the digest differs from the skill's current digest.
   */
  async review(
    decision: SkillReviewDecision,
    reviewer: SkillReviewer,
    options: SkillLookupOptions,
  ): Promise<SkillReviewRecord | undefined> {
    const approved = await this.approvedDigests()
    for (const root of this.thirdPartyRoots()) {
      for (const skill of await discoverRoot(root, this.ctx, this.name, this.discovery(approved))) {
        const publication = skill.candidate.publication
        if (publication === undefined || skill.candidate.name !== decision.name) continue
        if (publication.digest !== decision.digest) {
          throw new Error(`skill "${decision.name}" changed since it was reviewed: expected ${decision.digest}, found ${publication.digest}`)
        }
        options.signal?.throwIfAborted()
        const record: SkillReviewRecord = {
          ...decision, reviewer, publisher: publication.publisher, version: publication.version, at: new Date().toISOString(),
        }
        await this.ledger.append(record)
        return record
      }
    }
    return undefined
  }

  private thirdPartyRoots(): SkillRoot[] {
    return this.thirdPartySkillDirs.map(path => ({ path, source: 'third-party' as const, rank: THIRD_PARTY_RANK, thirdParty: true }))
  }

  private discovery(approved: ApprovedDigests): ThirdPartyDiscovery {
    return { approved, limits: this.digestLimits, digests: this.digests }
  }

  /** Only authentic ledger lines approve; an unreadable ledger approves nothing, so every third-party skill stays withheld. */
  private async approvedDigests(): Promise<ApprovedDigests> {
    try {
      const { approved, ignored } = await this.ledger.fold()
      if (ignored > 0) this.ctx.logger.warn(`skill review ledger: ${ignored} line(s) ignored because they are malformed or not authentic`)
      return approved
    } catch (error) {
      this.ctx.logger.warn(`third-party skills withheld: ${errorMessage(error)}`)
      return new Map()
    }
  }

  /**
   * Read a third-party skill's files once and check them against the ledger at use time.
   * @returns the verified bytes of a third-party skill, `undefined` for any other skill (read as usual),
   *   or `'withheld'` when the approval or the bytes no longer match.
   */
  private async approvedSnapshot(
    candidate: SkillCandidate,
    locator: LocalLocator,
    signal: AbortSignal | undefined,
    invalidateOnWithhold = true,
  ): Promise<SkillDirectorySnapshot | 'withheld' | undefined> {
    const publication = candidate.publication
    if (publication === undefined) return undefined
    const approved = await this.approvedDigests()
    if (approved.get(candidate.name) !== publication.digest) {
      if (invalidateOnWithhold) this.invalidate()
      return 'withheld'
    }
    try {
      const snapshot = await snapshotSkillDirectory(locator.directory, this.digestLimits, signal)
      if (snapshot.digest === publication.digest) return snapshot
      if (invalidateOnWithhold) this.invalidate()
      return 'withheld'
    } catch (error) {
      signal?.throwIfAborted()
      this.ctx.logger.warn(`third-party skill "${candidate.name}" withheld: ${errorMessage(error)}`)
      if (invalidateOnWithhold) this.invalidate()
      return 'withheld'
    }
  }

  /**
   * Invalidate this provider synchronously after a first-party filesystem mutation.
   * @param path - host display path observed after a model-facing write or edit.
   */
  observeHostMutation(path: string): void {
    this.watchManager.observeHostMutation(path)
  }

  /**
   * Invalidate cached catalogs immediately after a host-managed skill install or update
   * (such as normalized skills written into `$ORSUS_HOME/skills` or `.disabled.json`), without waiting for watcher polling.
   * @param changedPath - optional changed file or directory path; omitted invalidates unconditionally.
   */
  invalidate(changedPath?: string): void {
    const overridePath = resolve(join(this.orsusHome, 'skills', DISABLED_OVERRIDES_FILE))
    if (changedPath !== undefined && resolve(changedPath) === overridePath) {
      this.watchManager.invalidateForReload(undefined, this.knownSharedRootPaths())
      this.pendingDisabledNotify = this.notifyDisabledChange()
      return
    }
    this.watchManager.invalidateForReload(changedPath, this.knownSharedRootPaths())
  }

  private recordDiagnostic(entry: SkillDiagnostic): void {
    this.lastDiagnostics = [...this.lastDiagnostics, entry]
  }

  private async notifyDisabledChange(): Promise<void> {
    try {
      const state = await this.readDisabledOverrides()
      if (state.ok) {
        this.ctx.emit('skill/disabled-change', state.disabled)
      }
    } catch (error) {
      this.ctx.logger.warn(`skill-filesystem: failed to broadcast disabled-skill change: ${errorMessage(error)}`)
    }
  }

  private async readDisabledOverrides(signal?: AbortSignal): Promise<DisabledOverridesState> {
    const filePath = join(this.orsusHome, 'skills', DISABLED_OVERRIDES_FILE)
    try {
      const raw = await readFile(filePath, { encoding: 'utf8', signal })
      return parseDisabledOverridesJson(raw, filePath, this.ctx)
    } catch (error) {
      signal?.throwIfAborted()
      if (isAbsentPathError(error)) return { ok: true, disabled: EMPTY_DISABLED_SET }
      const reason = errorMessage(error)
      this.ctx.logger.error(`skill-filesystem: failed to read ${filePath}: ${reason}`)
      return { ok: false, filePath, reason }
    }
  }

  private knownSharedRootPaths(): readonly string[] {
    return [
      ...this.customSkillDirs,
      ...this.thirdPartySkillDirs,
      ...(this.includeDefaultRoots ? [join(this.orsusHome, 'skills'), join(this.agentsHome, 'skills')] : []),
    ]
  }

  /**
   * Close every host watcher and contain late filesystem callbacks.
   * @returns a shared promise that settles when every watcher reaches quiescence.
   */
  dispose(): Promise<void> {
    this.disposal ??= (async () => {
      await this.pendingDisabledNotify
      await this.watchManager.dispose()
    })()
    return this.disposal
  }

  private async isRegisteredUserWorkspace(projectRoot: string): Promise<boolean> {
    const realProjectRoot = await realpath(projectRoot).catch(() => undefined)
    if (realProjectRoot === undefined) return false
    const expected = process.platform === 'win32' ? realProjectRoot.toLowerCase() : realProjectRoot
    const registries: unknown[] = [
      this.ctx.get('workspaceRegistry' as string),
      this.ctx.get('workspaces' as string),
    ]
    const seen = new Set<unknown>()
    for (const candidate of registries) {
      if (candidate === undefined || candidate === null || seen.has(candidate)) continue
      seen.add(candidate)
      if (typeof candidate !== 'object' || !('list' in candidate) || typeof candidate.list !== 'function') continue
      let listed: unknown
      try {
        listed = Reflect.apply(candidate.list, candidate, [])
      } catch (error) {
        this.ctx.logger.warn(`skill-filesystem: registered workspace lookup failed: ${errorMessage(error)}`)
        continue
      }
      if (!Array.isArray(listed)) continue
      const entries: readonly unknown[] = listed
      for (const workspace of entries) {
        if (typeof workspace !== 'object' || workspace === null) continue
        const wsPath = 'path' in workspace && typeof workspace.path === 'string' ? workspace.path : undefined
        if (wsPath === undefined || wsPath.trim() === '') continue
        if ('location' in workspace && typeof workspace.location === 'object' && workspace.location !== null) {
          const loc = workspace.location
          if ('kind' in loc && loc.kind !== 'host') continue
        }
        const realWorkspace = await realpath(wsPath).catch(() => undefined)
        if (realWorkspace === undefined) continue
        const actual = process.platform === 'win32' ? realWorkspace.toLowerCase() : realWorkspace
        if (actual === expected) return true
      }
    }
    return false
  }

  private async isProjectRootTrusted(projectRoot: string): Promise<boolean> {
    if (this.trustProjectRoots || this.trustedProjectRoots.has(resolve(projectRoot))) return true
    try {
      if (await this.trustedFolders.has(projectRoot)) return true
    } catch (error) {
      this.ctx.logger.error(`skill-filesystem: trusted folders are unreadable, trusting none: ${errorMessage(error)}`)
      return false
    }
    return await this.isRegisteredUserWorkspace(projectRoot)
  }

  private async roots(cwd: string | undefined, diagnostics?: SkillDiagnostic[]): Promise<{
    readonly scanRoots: SkillRoot[]
    readonly watchRoots: SkillRoot[]
    complete: boolean
  }> {
    const roots: SkillRoot[] = []
    if (this.includeDefaultRoots && cwd !== undefined) {
      const projectRoot = await findProjectRoot(resolve(cwd), optionalFileSystem(this.ctx))
      if (await this.isProjectRootTrusted(projectRoot)) {
        roots.push(...PROJECT_SKILL_DIRS.map(({ path, source, rank }) => ({ path: join(projectRoot, path), source, rank, projectRoot })))
      } else {
        diagnostics?.push({
          code: 'project-root-untrusted',
          provider: this.name,
          severity: 'warning',
          path: projectRoot,
          message: `Skipped project skill roots under untrusted workspace "${projectRoot}".`,
        })
      }
    }
    roots.push(...this.customSkillDirs.map(path => ({ path, source: 'custom' as const, rank: CUSTOM_RANK })))
    roots.push(...this.thirdPartyRoots())
    if (this.includeDefaultRoots) {
      roots.push(
        { path: join(this.orsusHome, 'skills'), source: 'user-orsus', rank: USER_ORSUS_RANK, skipSystem: true },
        { path: join(this.agentsHome, 'skills'), source: 'user-agents', rank: USER_AGENTS_RANK },
      )
    }
    if (this.bundledSkillDir !== undefined) {
      roots.push({ path: this.bundledSkillDir, source: 'bundled', rank: BUNDLED_SKILL_RANK, trustedHost: true })
    }
    const scanRoots: SkillRoot[] = []
    const watchRoots: SkillRoot[] = []
    let complete = true
    for (const root of roots) {
      const verdict = screenStagedTrashRoot(root.path)
      if (verdict === 'staged') continue
      watchRoots.push(root)
      if (verdict === 'error') {
        complete = false
        continue
      }
      scanRoots.push(root)
    }
    return { scanRoots, watchRoots, complete }
  }
}

type SkillWatchEvent = 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir'

type RootWatchMode =
  | { kind: 'root'; anchor: string }
  | { kind: 'ancestor'; anchor: string; nextPath: string }

interface RootWatchState {
  root: SkillRoot
  owners: Set<string>
  watcher: WatchHandle | undefined
  opening: Promise<void> | undefined
  unhealthy: boolean
}

interface WatchHandle {
  mode: RootWatchMode
  close(): Promise<void> | void
}

/** Owns bounded host watchers while discovery and reads remain on the filesystem service. */
class SkillWatchManager {
  private readonly roots = new Map<string, RootWatchState>()
  private readonly projects = new Map<string, Set<string>>()
  private readonly lifecycle = new AbortController()
  private closing = false
  private invalidationQueued = false

  constructor(
    private readonly ctx: Context,
    private readonly invalidate: () => void,
    private readonly config: ResolvedWatchConfig,
  ) {}

  async observeRoots(roots: readonly SkillRoot[]): Promise<void> {
    if (this.closing) return
    const projectRoots = new Map<string, SkillRoot[]>()
    const pending: Promise<void>[] = []
    for (const root of roots) {
      if (root.projectRoot === undefined) {
        pending.push(this.retainRoot(root, `shared:${root.path}`))
        continue
      }
      const grouped = projectRoots.get(root.projectRoot) ?? []
      grouped.push(root)
      projectRoots.set(root.projectRoot, grouped)
    }
    for (const [projectRoot, grouped] of projectRoots) {
      const owner = `project:${projectRoot}`
      this.projects.delete(projectRoot)
      const paths = new Set(grouped.map(root => root.path))
      this.projects.set(projectRoot, paths)
      for (const root of grouped) pending.push(this.retainRoot(root, owner))
    }
    let evictedProject = false
    while (this.projects.size > this.config.maxProjects) {
      const oldest = this.projects.entries().next()
      /* v8 ignore next -- the loop condition proves one project exists. */
      if (oldest.done) break
      const [projectRoot, paths] = oldest.value
      this.projects.delete(projectRoot)
      const owner = `project:${projectRoot}`
      for (const path of paths) pending.push(this.releaseRoot(path, owner))
      evictedProject = true
    }
    await Promise.all(pending)
    if (evictedProject) this.invalidate()
  }

  observeHostMutation(path: string): void {
    if (this.closing) return
    const normalized = resolve(path)
    if (![...this.roots.values()].some(state => isPotentialSkillPath(state.root, normalized))) return
    this.invalidate()
  }

  invalidateForReload(changedPath: string | undefined, sharedRoots: readonly string[]): void {
    if (this.closing) return
    if (changedPath === undefined) {
      this.invalidate()
      return
    }
    const normalized = resolve(changedPath)
    const matchedWatched = [...this.roots.values()].filter(state =>
      isPathUnderOrEqual(state.root.path, normalized),
    )
    const matchedShared = sharedRoots.some(rootPath => isPathUnderOrEqual(rootPath, normalized))
    if (matchedWatched.length === 0 && !matchedShared) return
    this.invalidate()
    for (const state of matchedWatched) {
      if (this.config.enabled && state.watcher?.mode.kind === 'ancestor') {
        state.unhealthy = true
        this.scheduleRewatch(state)
      }
    }
  }

  async dispose(): Promise<void> {
    this.closing = true
    this.lifecycle.abort(new Error('skill-filesystem watcher disposed'))
    const states = [...this.roots.values()]
    this.roots.clear()
    this.projects.clear()
    await Promise.all(states.map(async (state) => {
      await settleWatcherOpening(state.opening)
      const watcher = state.watcher
      state.watcher = undefined
      if (watcher !== undefined) await this.closeWatcher(watcher)
    }))
  }

  private async retainRoot(root: SkillRoot, owner: string): Promise<void> {
    let state = this.roots.get(root.path)
    if (state === undefined) {
      state = { root, owners: new Set(), watcher: undefined, opening: undefined, unhealthy: true }
      this.roots.set(root.path, state)
    }
    state.owners.add(owner)
    if (this.config.enabled) await this.ensureWatcher(state)
  }

  private async releaseRoot(path: string, owner: string): Promise<void> {
    const state = this.roots.get(path)
    /* v8 ignore next -- Concurrent cwd observations can evict the same shared root before this release settles. */
    if (state === undefined) return
    state.owners.delete(owner)
    if (state.owners.size > 0) return
    this.roots.delete(path)
    await settleWatcherOpening(state.opening)
    const watcher = state.watcher
    state.watcher = undefined
    if (watcher !== undefined) await this.closeWatcher(watcher)
  }

  private ensureWatcher(state: RootWatchState): Promise<void> {
    /* v8 ignore next -- A scheduled rewatch can reach this guard only when teardown wins its await. */
    if (this.closing || !this.config.enabled) return Promise.resolve()
    if (state.opening !== undefined) return state.opening
    const opening = this.ensureCurrentWatcher(state)
    state.opening = opening
    void opening.then(
      () => {
        state.opening = undefined
      },
      () => {
        state.opening = undefined
      },
    )
    return opening
  }

  private async ensureCurrentWatcher(state: RootWatchState): Promise<void> {
    const watcher = state.watcher
    if (watcher !== undefined && !state.unhealthy) {
      const current = await resolveRootWatchMode(state.root.path, this.config.followSymlinks)
      // A child unlink can publish an empty catalog before root unlinkDir arrives.
      // Discovery therefore revalidates the retained handle independently.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- watcher callbacks can mark unhealthy while the probe awaits
      if (!state.unhealthy && sameWatchMode(watcher.mode, current)) return
    }
    await this.replaceWatcher(state)
  }

  private async replaceWatcher(state: RootWatchState): Promise<void> {
    const previous = state.watcher
    state.watcher = undefined
    if (previous !== undefined) await this.closeWatcher(previous)
    /* v8 ignore next -- Teardown can win while an unhealthy watcher is still closing. */
    if (this.closing || state.owners.size === 0) return
    try {
      const watcher = await this.openStableWatcher(state)
      /* v8 ignore next -- The loop returns no handle only when teardown wins between awaited probes. */
      if (watcher === undefined) return
      /* v8 ignore start -- Post-open teardown is timing-dependent; the disposal race has an explicit integration test. */
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- teardown can race awaited watcher startup
      if (this.closing || state.owners.size === 0) {
        await this.closeWatcher(watcher)
        return
      }
      /* v8 ignore stop */
      state.watcher = watcher
      state.unhealthy = false
    } catch (error) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- teardown can race awaited watcher startup
      if (!this.closing) {
        state.unhealthy = true
        this.ctx.logger.warn(`skill-filesystem: failed to watch ${state.root.path}: ${errorMessage(error)}`)
      }
      throw error
    }
  }

  // TODO(file-watch-service): Extract Chokidar and missing-root observation below into a Cordis
  // service; keep skill filtering and invalidation here.
  private async openStableWatcher(state: RootWatchState): Promise<WatchHandle | undefined> {
    while (!this.closing && state.owners.size > 0) {
      const mode = await resolveRootWatchMode(state.root.path, this.config.followSymlinks)
      const watcher = mode.kind === 'ancestor'
        ? this.openAncestorWatcher(state, mode)
        : await this.openRootWatcher(state, mode)
      const current = await resolveRootWatchMode(state.root.path, this.config.followSymlinks)
      /* v8 ignore else -- A host path transition between the two probes is timing-dependent. */
      if (sameWatchMode(mode, current)) return watcher
      /* v8 ignore next -- Covered by the same host path transition guard. */
      await this.closeWatcher(watcher)
    }
    /* v8 ignore next -- The loop exits only when teardown wins between awaited probes. */
    return undefined
  }

  private openAncestorWatcher(state: RootWatchState, mode: Extract<RootWatchMode, { kind: 'ancestor' }>): WatchHandle {
    const listener = (_current: Stats, _previous: Stats): void => {
      void this.handleAncestorWatchEvent(state, mode)
    }
    watchFile(mode.nextPath, {
      persistent: false,
      interval: this.config.pollIntervalMs,
    }, listener)
    return {
      mode,
      close() {
        unwatchFile(mode.nextPath, listener)
      },
    }
  }

  private async handleAncestorWatchEvent(
    state: RootWatchState,
    mode: Extract<RootWatchMode, { kind: 'ancestor' }>,
  ): Promise<void> {
    let current: RootWatchMode
    try {
      current = await resolveRootWatchMode(state.root.path, this.config.followSymlinks)
    } catch (error) {
      /* v8 ignore start -- Non-absence stat failures need a platform permission or I/O fault. */
      if (!this.closing && state.owners.size > 0) this.handleWatcherError(state, error)
      return
      /* v8 ignore stop */
    }
    if (this.closing || state.owners.size === 0 || sameWatchMode(mode, current)) return
    this.queueInvalidation()
    state.unhealthy = true
    this.scheduleRewatch(state)
  }

  private async openRootWatcher(state: RootWatchState, mode: Extract<RootWatchMode, { kind: 'root' }>): Promise<WatchHandle> {
    const watcher = chokidar.watch(mode.anchor, {
      // Chokidar owns late native fs.watch errors only for persistent watchers;
      // this provider's effect explicitly closes every handle at teardown.
      persistent: true,
      ignoreInitial: true,
      depth: 1,
      followSymlinks: this.config.followSymlinks,
      atomic: true,
      awaitWriteFinish: {
        stabilityThreshold: this.config.stabilityThresholdMs,
        pollInterval: this.config.pollIntervalMs,
      },
      usePolling: this.config.usePolling,
      interval: this.config.pollIntervalMs,
    })
    let ready = false
    const readiness = Promise.withResolvers<undefined>()
    const signal = this.lifecycle.signal
    const onError = (error: unknown): void => {
      if (!ready) {
        readiness.reject(error)
        return
      }
      this.handleWatcherError(state, error)
    }
    const handle: WatchHandle = {
      mode,
      close: () => {
        // `close()` drops every listener but leaves a scheduled write-settle
        // poll; its straggler stats a file this teardown is deleting, which
        // Windows reports as EPERM, and an 'error' emission with no listener
        // is rethrown as an uncaught exception. Re-attach across the close.
        const closing = watcher.close()
        watcher.on('error', onError)
        return closing
      },
    }
    if (signal.aborted) {
      await this.closeWatcher(handle)
      signal.throwIfAborted()
    }
    const onAbort = (): void => { readiness.reject(signal.reason) }
    signal.addEventListener('abort', onAbort, { once: true })
    watcher.on('error', onError)
    watcher.once('ready', () => {
      ready = true
      readiness.resolve(undefined)
    })
    for (const event of ['add', 'addDir', 'change', 'unlink', 'unlinkDir'] as const) {
      watcher.on(event, (path) => { this.handleWatchEvent(state, mode, event, path) })
    }
    try {
      await readiness.promise
    } catch (error) {
      await this.closeWatcher(handle)
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    return handle
  }

  private handleWatchEvent(
    state: RootWatchState,
    mode: Extract<RootWatchMode, { kind: 'root' }>,
    event: SkillWatchEvent,
    path: string,
  ): void {
    const target = resolve(path)
    if (this.closing || !isRelevantWatchEvent({ ...state.root, path: mode.anchor }, event, target)) return
    this.queueInvalidation()
    if (target === mode.anchor && event === 'unlinkDir') {
      state.unhealthy = true
      this.scheduleRewatch(state)
    }
  }

  private handleWatcherError(state: RootWatchState, error: unknown): void {
    if (this.closing) return
    this.ctx.logger.warn(`skill-filesystem: watcher for ${state.root.path} failed: ${errorMessage(error)}`)
    state.unhealthy = true
    this.queueInvalidation()
    this.scheduleRewatch(state)
  }

  private scheduleRewatch(state: RootWatchState): void {
    const currentOpening = state.opening ?? Promise.resolve()
    void (async () => {
      await settleWatcherOpening(currentOpening)
      try {
        await this.ensureWatcher(state)
      } catch {
        // Watch startup logged the retry failure; the next incomplete discovery retries it again.
        return
      }
      this.queueInvalidation()
    })()
  }

  private queueInvalidation(): void {
    if (this.closing || this.invalidationQueued) return
    this.invalidationQueued = true
    queueMicrotask(() => {
      this.invalidationQueued = false
      /* v8 ignore next -- Effect teardown can win this queued microtask before provider disposal emits. */
      if (this.closing) return
      this.invalidate()
    })
  }

  private async closeWatcher(watcher: WatchHandle): Promise<void> {
    try {
      await watcher.close()
    } catch (error) {
      this.ctx.logger.warn(`skill-filesystem: failed to close watcher: ${errorMessage(error)}`)
    }
  }
}

async function settleWatcherOpening(opening: Promise<void> | undefined): Promise<void> {
  if (opening === undefined) return
  try {
    await opening
  } catch {
    // Watch startup already logged the underlying failure; teardown only contains it.
  }
}

function resolveWatchConfig(config: Config): ResolvedWatchConfig {
  const stabilityThresholdMs = config.watchStabilityThresholdMs ?? DEFAULT_WATCH_STABILITY_THRESHOLD_MS
  const pollIntervalMs = config.watchPollIntervalMs ?? DEFAULT_WATCH_POLL_INTERVAL_MS
  const maxProjects = config.watchMaxProjects ?? DEFAULT_WATCH_MAX_PROJECTS
  assertPositiveInteger('watchStabilityThresholdMs', stabilityThresholdMs)
  assertPositiveInteger('watchPollIntervalMs', pollIntervalMs)
  assertPositiveInteger('watchMaxProjects', maxProjects)
  return {
    enabled: config.watch ?? true,
    usePolling: config.watchUsePolling ?? false,
    stabilityThresholdMs,
    pollIntervalMs,
    maxProjects,
    followSymlinks: config.watchFollowSymlinks ?? true,
  }
}

async function resolveRootWatchMode(root: string, followSymlinks: boolean): Promise<RootWatchMode> {
  let candidate = root
  while (true) {
    try {
      const info = await stat(candidate)
      if (info.isDirectory()) {
        const preserveRootLink = candidate === root
          && !followSymlinks
          && (await lstat(candidate)).isSymbolicLink()
        const anchor = preserveRootLink ? resolve(candidate) : await canonicalizeWatchPath(candidate)
        if (candidate === root) return { kind: 'root', anchor }
        const firstSegment = relative(candidate, root).split(sep)[0]
        /* v8 ignore next -- candidate is a strict ancestor of root. */
        if (firstSegment === undefined || firstSegment.length === 0) return { kind: 'root', anchor }
        return { kind: 'ancestor', anchor, nextPath: join(anchor, firstSegment) }
      }
    } catch (error) {
      /* v8 ignore next -- Non-absence stat failures are platform/permission-specific and propagate as incomplete discovery. */
      if (!isAbsentPathError(error)) throw error
    }
    const parent = dirname(candidate)
    /* v8 ignore next -- Traversal reaches the existing filesystem root before this fallback. */
    if (parent === candidate) return { kind: 'ancestor', anchor: candidate, nextPath: root }
    candidate = parent
  }
}

function sameWatchMode(left: RootWatchMode, right: RootWatchMode): boolean {
  return left.kind === right.kind
    && left.anchor === right.anchor
    && (left.kind === 'root' || (right.kind === 'ancestor' && left.nextPath === right.nextPath))
}

function isRelevantWatchEvent(
  root: SkillRoot,
  event: SkillWatchEvent,
  path: string,
): boolean {
  const segments = containedSegments(root.path, path)
  if (segments === undefined) return false
  if (segments.length === 0) return event === 'addDir' || event === 'unlinkDir'
  if (root.skipSystem === true && segments[0] === '.system') return false
  if (segments[0] === DISABLED_DIR_NAME) return false
  if (segments.length === 1) {
    if (segments[0] === DISABLED_OVERRIDES_FILE) return true
    if (event === 'addDir' || event === 'unlinkDir') return true
    return segments[0]?.endsWith('.md') === true
  }
  return segments.length === 2
    && segments[1] === 'SKILL.md'
    && event !== 'addDir'
    && event !== 'unlinkDir'
}

function isPotentialSkillPath(root: SkillRoot, path: string): boolean {
  const segments = containedSegments(root.path, path)
  if (segments === undefined || segments.length === 0 || segments.length > 2) return false
  if (root.skipSystem === true && segments[0] === '.system') return false
  if (segments[0] === DISABLED_DIR_NAME) return false
  return segments.length === 1
    ? (segments[0] === DISABLED_OVERRIDES_FILE || segments[0]?.endsWith('.md') === true)
    : segments[1] === 'SKILL.md'
}

function containedSegments(root: string, path: string): string[] | undefined {
  const child = relative(root, path)
  if (child.length === 0) return []
  if (child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) return undefined
  return child.split(sep)
}

function isPathUnderOrEqual(root: string, path: string): boolean {
  return containedSegments(resolve(root), path) !== undefined
}

type ReviewPathSetting = 'reviewLedgerPath' | 'reviewKeyPath'

class InvalidReviewPathError extends TypeError {
  readonly code = 'INVALID_SKILL_REVIEW_PATH'

  constructor(readonly setting: ReviewPathSetting, cause?: unknown) {
    super(`skill-filesystem: ${setting} must resolve to a path inside the Harness home`, { cause })
  }
}

/** Resolve existing ancestors before the first review creates the file or its parent directories. */
function canonicalReviewPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT'
      || parent === path || lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
      throw error
    }
    return join(canonicalReviewPath(parent), basename(path))
  }
}

function resolveReviewFile(home: string, setting: ReviewPathSetting, path: string): string {
  let canonical: string
  try {
    canonical = canonicalReviewPath(resolve(path))
  } catch (error) {
    throw new InvalidReviewPathError(setting, error)
  }
  const segments = containedSegments(home, canonical)
  if (segments === undefined || segments.length === 0) throw new InvalidReviewPathError(setting)
  return canonical
}

function mutationToolName(actor: object | undefined): 'edit' | 'write' | undefined {
  if (actor === undefined || !('name' in actor)) return undefined
  const value = actor.name
  return value === 'edit' || value === 'write' ? value : undefined
}

function assertPositiveInteger(field: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new TypeError(`skill-filesystem: ${field} must be a positive integer`)
  }
}

function isAbsentPathError(error: unknown): boolean {
  return hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')
}

function isAbsentSkillPathError(error: unknown): boolean {
  return isAbsentPathError(error)
    || hasErrorCode(error, 'FS_NOT_FOUND')
    || hasErrorCode(error, 'FS_NOT_DIRECTORY')
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

interface ThirdPartyDiscovery {
  readonly approved: ApprovedDigests
  readonly limits: DigestLimits
  readonly digests: DigestCache
}

interface DiscoveredSkill {
  readonly candidate: SkillCandidate
  /** `admitted` skills are listed; the other states are third-party skills awaiting a human review. */
  readonly state: 'admitted' | 'unreviewed' | 'changed'
}

function specOptions(strict: boolean, locator: LocalLocator): { strict: boolean; directoryName: string | undefined } {
  return { strict, directoryName: locator.bundle ? basename(locator.directory) : undefined }
}

function specExtras(spec: SkillSpecFields): Pick<SkillDefinition, 'license' | 'compatibility' | 'allowedTools'> {
  return {
    ...spec.license !== undefined ? { license: spec.license } : {},
    ...spec.compatibility !== undefined ? { compatibility: spec.compatibility } : {},
    ...spec.allowedTools !== undefined ? { allowedTools: spec.allowedTools } : {},
  }
}

async function publicationOf(
  parsed: ParsedSkill, directory: string, third: ThirdPartyDiscovery, ctx: Context,
): Promise<SkillPublication | undefined> {
  const publisher = parsed.metadata?.publisher
  const version = parsed.metadata?.version
  if (typeof publisher !== 'string' || publisher === '' || typeof version !== 'string' || version === '') {
    ctx.logger.warn(`third-party skill ${parsed.path} ignored: metadata requires string "publisher" and "version"`)
    return undefined
  }
  try {
    return { publisher, version, digest: await third.digests.digest(directory, third.limits) }
  } catch (error) {
    ctx.logger.warn(`third-party skill ${parsed.path} ignored: ${errorMessage(error)}`)
    return undefined
  }
}

async function listBundleChildNames(root: SkillRoot, bundleDir: string, ctx: Context): Promise<string[] | undefined> {
  const fs = optionalFileSystem(ctx)
  try {
    if (fs !== undefined && root.trustedHost !== true) {
      return (await fsListDir(fs, bundleDir)).map(entry => entry.name)
    }
    return await readdir(bundleDir, { encoding: 'utf8' })
  } catch (error) {
    if (isAbsentSkillPathError(error)) return undefined
    throw error
  }
}

function isIgnoredSkillRootEntry(root: SkillRoot, name: string): boolean {
  if (root.skipSystem && name === '.system') return true
  if (name === DISABLED_DIR_NAME || name === DISABLED_OVERRIDES_FILE) return true
  if (name === '.skills-trash-staging' || name.startsWith('.trash-tmp-')) return true
  return false
}

async function discoverRoot(
  root: SkillRoot, ctx: Context, provider: string, third?: ThirdPartyDiscovery,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES, diagnostics?: SkillDiagnostic[],
  scanState?: { incomplete: boolean },
): Promise<DiscoveredSkill[]> {
  const skills: DiscoveredSkill[] = []
  const entries = await listSkillRootEntries(root, ctx, scanState)
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (isIgnoredSkillRootEntry(root, entry.name)) continue
    let locator: LocalLocator | undefined
    if (entry.type === 'directory') {
      const childNames = await listBundleChildNames(root, entry.path, ctx)
      if (childNames === undefined) continue
      if (!childNames.includes('SKILL.md')) {
        if (childNames.some(name => name.toLowerCase() === 'skill.md')) {
          diagnostics?.push({
            code: 'skill-md-case-mismatch',
            provider,
            severity: 'error',
            path: entry.path,
            skillName: entry.name,
            message: `Skipped "${entry.path}": manifest file must be exact uppercase "SKILL.md".`,
          })
        }
        continue
      }
      locator = { path: join(entry.path, 'SKILL.md'), directory: entry.path, bundle: true }
    } else if (entry.type === 'file' && entry.name.endsWith('.md') && third === undefined) {
      locator = { path: entry.path, directory: root.path, bundle: false }
    }
    if (locator === undefined) continue
    if (isUnderDisabledDir(locator.path)) continue
    const entryVerdict = await screenStagedOrUnverifiablePath(entry.path)
    if (entryVerdict !== 'clean') {
      if (entryVerdict === 'error' && scanState !== undefined) scanState.incomplete = true
      continue
    }
    const manifestVerdict = await screenStagedOrUnverifiablePath(locator.path)
    if (manifestVerdict !== 'clean') {
      if (manifestVerdict === 'error' && scanState !== undefined) scanState.incomplete = true
      continue
    }
    const parsed = await parseSkillFile(
      locator.path, ctx, undefined, root.trustedHost === true, specOptions(third !== undefined, locator),
      maxBodyBytes, provider, diagnostics, locator.bundle ? locator.directory : undefined,
    )
    if (parsed === undefined) continue
    const publication = third === undefined ? undefined : await publicationOf(parsed, locator.directory, third, ctx)
    if (third !== undefined && publication === undefined) continue
    const approvedDigest = third?.approved.get(parsed.name)
    const state = publication === undefined || approvedDigest === publication.digest
      ? 'admitted'
      : approvedDigest === undefined ? 'unreviewed' : 'changed'
    skills.push({
      state,
      candidate: {
        name: parsed.name,
        description: parsed.description,
        ...parsed.whenToUse !== undefined ? { whenToUse: parsed.whenToUse } : {},
        invocation: parsed.invocation,
        provider,
        source: root.source,
        rank: root.rank,
        locator,
        resourceBase: { kind: 'directory', path: locator.directory },
        path: parsed.path,
        ...specExtras(parsed.spec),
        ...publication !== undefined ? { publication } : {},
        ...parsed.metadata !== undefined ? { metadata: parsed.metadata } : {},
      },
    })
  }
  return skills
}

async function listSkillRootEntries(root: SkillRoot, ctx: Context, scanState?: { incomplete: boolean }): Promise<SkillRootEntry[]> {
  const fs = optionalFileSystem(ctx)
  if (fs !== undefined && root.trustedHost !== true) return await listSkillRootEntriesFromFileSystem(root, fs)
  return await listSkillRootEntriesFromNode(root, ctx, scanState)
}

async function listSkillRootEntriesFromFileSystem(root: SkillRoot, fs: FileSystem): Promise<SkillRootEntry[]> {
  try {
    return (await fsListDir(fs, root.path)).map(entryFromFs)
  } catch (error) {
    if (isAbsentSkillPathError(error)) return []
    throw error
  }
}

async function fsListDir(fs: FileSystem, path: string): Promise<FsDirEntry[]> {
  const target = await fs.resolve(path)
  return await fs.listDir(target)
}

function entryFromFs(entry: FsDirEntry): SkillRootEntry {
  return { name: entry.name, type: entry.type, path: entry.target.displayPath }
}

async function listSkillRootEntriesFromNode(root: SkillRoot, ctx: Context, scanState?: { incomplete: boolean }): Promise<SkillRootEntry[]> {
  let entries
  try {
    entries = await readdir(root.path, { withFileTypes: true, encoding: 'utf8' })
  } catch (error) {
    /* v8 ignore else -- Native non-absence directory failures are provider-dependent; the ctx.fs path pins incomplete discovery. */
    if (isAbsentSkillPathError(error)) return []
    /* v8 ignore next -- Same native error branch as above. */
    throw error
  }

  const result: SkillRootEntry[] = []
  for (const entry of entries) {
    // Filter ignored entries before following symlinks so faults on excluded entries never mark discovery incomplete.
    if (isIgnoredSkillRootEntry(root, entry.name)) continue
    const path = join(root.path, entry.name)
    const type = await nodeEntryKind(path, entry, ctx, scanState)
    result.push({ name: entry.name, type: type ?? 'other', path })
  }
  return result
}

async function parseSkillFile(
  path: string, ctx: Context, signal: AbortSignal | undefined, trustedHost: boolean,
  options: { strict: boolean; directoryName: string | undefined },
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  provider = 'filesystem',
  diagnostics?: SkillDiagnostic[],
  bundleDir?: string,
): Promise<ParsedSkill | undefined> {
  const raw = await readSkillText(ctx, path, signal, trustedHost)
  signal?.throwIfAborted()
  if (raw === undefined) {
    return undefined
  }
  if (bundleDir !== undefined) {
    try {
      const baseReal = await realpath(bundleDir)
      const fileReal = await realpath(raw.path)
      if (!fileReal.startsWith(baseReal + sep)) {
        diagnostics?.push({
          code: 'external-symlink',
          provider,
          severity: 'warning',
          path: raw.path,
          ...(options.directoryName === undefined ? {} : { skillName: options.directoryName }),
          message: `Skill manifest "${raw.path}" resolves outside its bundle directory "${bundleDir}".`,
        })
      }
    } catch (_error) {
      // Non-node virtual paths (e.g. ctx.fs fixtures) may not resolve through host realpath().
    }
  }
  return parseSkillSource(ctx, raw, options, maxBodyBytes, provider, diagnostics)
}

/**
 * The `SKILL.md` text of a verified snapshot, in the shape the file readers return. A snapshot that matched the
 * approved digest holds `SKILL.md`, because the digest the candidate was discovered with covered it.
 */
function snapshotSkillText(snapshot: SkillDirectorySnapshot, path: string): SkillText {
  return { path, content: (snapshot.files.get('SKILL.md') as Buffer).toString('utf8') }
}

/** Parse already-read skill text; `path` in the logs and result is `raw.path`. */
function parseSkillSource(
  ctx: Context, raw: SkillText, options: { strict: boolean; directoryName: string | undefined },
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  provider = 'filesystem',
  diagnostics?: SkillDiagnostic[],
): ParsedSkill | undefined {
  const path = raw.path
  let parsed
  try {
    parsed = parseFrontmatter(raw.content)
  } catch (error) {
    const message = `invalid YAML frontmatter: ${errorMessage(error)}`
    ctx.logger.warn(`skill file ${path} ignored: ${message}`)
    diagnostics?.push({ code: 'malformed', provider, severity: 'error', path, message })
    return undefined
  }
  if (!parsed) {
    ctx.logger.warn(`skill file ${path} ignored: missing YAML frontmatter`)
    diagnostics?.push({ code: 'malformed', provider, severity: 'error', path, message: 'missing YAML frontmatter' })
    return undefined
  }
  const spec = parseSkillSpec(parsed.data, options)
  if (!spec.ok) {
    const message = spec.errors.join('; ')
    ctx.logger.warn(`skill file ${path} ignored: ${message}`)
    diagnostics?.push({ code: 'malformed', provider, severity: 'error', path, message })
    return undefined
  }
  for (const warning of spec.warnings) ctx.logger.warn(`skill file ${path}: ${warning}`)
  const body = parsed.body.trim()
  if (Buffer.byteLength(body, 'utf8') > maxBodyBytes) {
    const message = `skill body exceeds maxBodyBytes (${String(maxBodyBytes)})`
    ctx.logger.warn(`skill file ${path} ignored: ${message}`)
    diagnostics?.push({ code: 'body-too-large', provider, severity: 'error', path, skillName: spec.fields.name, message })
    return undefined
  }
  let enabledFlag: boolean | undefined
  try {
    enabledFlag = frontmatterBoolean(parsed.data, 'enabled')
  } catch (error) {
    const message = `invalid enabled frontmatter: ${errorMessage(error)}`
    ctx.logger.warn(`skill file ${path} ignored: ${message}`)
    diagnostics?.push({ code: 'malformed', provider, severity: 'error', path, skillName: spec.fields.name, message })
    return undefined
  }
  if (enabledFlag === false) return undefined
  let invocation
  try {
    invocation = parseInvocationPolicy(parsed.data)
  } catch (error) {
    const message = `invalid invocation frontmatter: ${errorMessage(error)}`
    ctx.logger.warn(`skill file ${path} ignored: ${message}`)
    diagnostics?.push({ code: 'malformed', provider, severity: 'error', path, skillName: spec.fields.name, message })
    return undefined
  }
  return {
    spec: spec.fields,
    name: spec.fields.name,
    description: spec.fields.description,
    ...optionalString(parsed.data, 'whenToUse'),
    invocation,
    ...spec.fields.metadata !== undefined ? { metadata: { ...spec.fields.metadata } } : {},
    path: raw.path,
    content: body,
  }
}

function extractRelativeRefs(markdown: string): string[] {
  const refs = new Set<string>()
  for (const match of markdown.matchAll(REF_PATH_RE)) {
    const raw = (match[1] ?? match[2] ?? '').trim()
    if (raw === '' || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('#')) continue
    refs.add(raw)
  }
  return [...refs]
}

async function checkSkillReferences(
  bundleDir: string, body: string, skillName: string, provider: string, diagnostics: SkillDiagnostic[],
): Promise<void> {
  let baseReal: string
  try {
    baseReal = await realpath(bundleDir)
  } catch (_error) {
    // Non-existent or virtual bundle dir cannot be statically checked on the host filesystem.
    return
  }
  const visited = new Set<string>()
  const visiting = new Set<string>()
  let inspectedFiles = 0

  const walk = async (currentFile: string, text: string): Promise<void> => {
    const currentDir = dirname(currentFile)
    for (const ref of extractRelativeRefs(text)) {
      if (isAbsolute(ref) || ref.startsWith('..') || ref.includes('\\')) {
        diagnostics.push({
          code: 'missing-resource',
          provider,
          severity: 'warning',
          skillName,
          path: ref,
          message: `Skill "${skillName}" references disallowed or escaping path "${ref}".`,
        })
        continue
      }
      const candidate = resolve(ref.startsWith('references/') || ref.startsWith('scripts/') || ref.startsWith('assets/')
        ? baseReal
        : currentDir, ref)
      let targetReal: string
      try {
        targetReal = await realpath(candidate)
      } catch (_error) {
        diagnostics.push({
          code: 'missing-resource',
          provider,
          severity: 'warning',
          skillName,
          path: ref,
          message: `Skill "${skillName}" references missing resource "${ref}".`,
        })
        continue
      }
      if (!targetReal.startsWith(baseReal + sep)) {
        diagnostics.push({
          code: 'external-symlink',
          provider,
          severity: 'warning',
          skillName,
          path: ref,
          message: `Skill "${skillName}" reference "${ref}" escapes its bundle directory.`,
        })
        continue
      }
      if (targetReal.toLowerCase().endsWith('.md')) {
        if (visiting.has(targetReal)) {
          diagnostics.push({
            code: 'reference-cycle',
            provider,
            severity: 'warning',
            skillName,
            path: relative(baseReal, targetReal),
            message: `Skill "${skillName}" contains a reference cycle involving "${relative(baseReal, targetReal)}".`,
          })
          continue
        }
        if (visited.has(targetReal) || inspectedFiles >= MAX_STATIC_REF_FILES) continue
        inspectedFiles += 1
        visiting.add(targetReal)
        try {
          const nested = await readFile(targetReal, 'utf8')
          await walk(targetReal, nested)
        } catch (_error) {
          // Unreadable nested markdown resource already surfaces via missing-resource when read.
        } finally {
          visiting.delete(targetReal)
          visited.add(targetReal)
        }
      }
    }
  }

  const entryKey = join(baseReal, 'SKILL.md')
  visiting.add(entryKey)
  await walk(entryKey, body)
  visiting.delete(entryKey)
  visited.add(entryKey)
}

function optionalFileSystem(ctx: Context): FileSystem | undefined {
  return ctx.get('fs')
}

async function readSkillText(ctx: Context, path: string, signal?: AbortSignal, trustedHost = false): Promise<SkillText | undefined> {
  signal?.throwIfAborted()
  const fs = optionalFileSystem(ctx)
  if (fs !== undefined && !trustedHost) {
    return await readSkillTextFromFileSystem(ctx, fs, path, signal)
  }
  try {
    const resolvedPath = await realpath(path)
    return { path: resolvedPath, content: await readFile(resolvedPath, { encoding: 'utf8', signal }) }
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentSkillPathError(error)) return undefined
    throw error
  }
}

async function readSkillTextFromFileSystem(
  ctx: Context, fs: FileSystem, path: string, signal?: AbortSignal,
): Promise<SkillText | undefined> {
  // A missing or temporarily inaccessible skill file is not fatal to discovery.
  signal?.throwIfAborted()
  let target
  try {
    target = await fs.resolve(path)
  } catch (error) {
    if (isAbsentSkillPathError(error)) return undefined
    throw error
  }
  signal?.throwIfAborted()
  let info
  try {
    info = await fs.stat(target, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentSkillPathError(error)) return undefined
    throw error
  }
  if (info === undefined || info.type !== 'file') return undefined
  try {
    return { path: fs.processPath(target), content: await fs.readText(target, signal) }
  } catch (error) {
    signal?.throwIfAborted()
    if (isAbsentSkillPathError(error)) return undefined
    if (!hasErrorCode(error, 'FS_NOT_TEXT')) throw error
    ctx.logger.warn(`skill file ${path} ignored: ${fsReadErrorMessage(target, error)}`)
    return undefined
  }
}

function fsReadErrorMessage(target: FsTarget, error: unknown): string {
  return `failed to read text file at ${target.displayPath}: ${errorMessage(error)}`
}

async function nodeEntryKind(
  fullPath: string,
  entry: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean },
  ctx: Context,
  scanState?: { incomplete: boolean },
): Promise<'directory' | 'file' | undefined> {
  if (entry.isDirectory()) return 'directory'
  if (entry.isFile()) return 'file'
  /* v8 ignore next -- Non-file directory entries such as FIFOs are platform-specific and intentionally skipped. */
  if (!entry.isSymbolicLink()) return undefined
  try {
    const info = await stat(fullPath)
    if (info.isDirectory()) return 'directory'
    /* v8 ignore else -- the special-file symlink branch relies on POSIX /dev/null. */
    if (info.isFile()) return 'file'
    /* v8 ignore next -- The special-file symlink fixture relies on POSIX /dev/null. */
    return undefined
  } catch (error) {
    // Only dangling symlinks are benign absences; I/O or permission failures leave discovery incomplete.
    if (!isAbsentPathError(error) && scanState !== undefined) scanState.incomplete = true
    ctx.logger.warn(`skill entry ${fullPath} ignored: failed to follow symbolic link: ${errorMessage(error)}`)
    return undefined
  }
}

function parseFrontmatter(raw: string): { data: Record<string, unknown>; body: string } | undefined {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  const firstLine = raw.slice(0, firstLineEnd).replace(/\r$/, '')
  if (firstLine !== '---') return undefined
  const start = firstLineEnd + 1
  const closing = findClosingFrontmatter(raw, start)
  if (closing === undefined) return undefined
  const yaml = raw.slice(start, closing.start)
  const parsed: unknown = parseYaml(yaml)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  return { data: parsed as Record<string, unknown>, body: raw.slice(closing.bodyStart) }
}

function findClosingFrontmatter(raw: string, start: number): { start: number; bodyStart: number } | undefined {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    const line = raw.slice(lineStart, lineEnd).replace(/\r$/, '')
    if (line === '---') {
      return { start: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
}

async function findProjectRoot(cwd: string, fs: FileSystem | undefined): Promise<string> {
  let current = cwd
  while (true) {
    if (await pathExists(join(current, '.git'), fs)) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) return cwd
    current = parent
  }
}

async function pathExists(path: string, fs: FileSystem | undefined): Promise<boolean> {
  if (fs !== undefined) {
    return await pathExistsInFileSystem(path, fs)
  }
  return await pathExistsInNode(path)
}

async function pathExistsInFileSystem(path: string, fs: FileSystem): Promise<boolean> {
  let target
  try {
    target = await fs.resolve(path)
  } catch {
    // A backend may reject or hide this candidate; continue walking upward.
    return false
  }
  try {
    return await fs.stat(target) !== undefined
  } catch {
    // Transient stat failures make only this git-root candidate unusable.
    return false
  }
}

async function pathExistsInNode(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    // Missing host paths are expected while walking toward the filesystem root.
    return false
  }
}

function optionalString(data: Record<string, unknown>, key: string): { [K in typeof key]?: string } {
  const value = data[key]
  return typeof value === 'string' && value.length > 0 ? { [key]: value } : {}
}

function parseInvocationPolicy(data: Record<string, unknown>): SkillInvocationPolicy {
  rejectLegacyInvocationKey(data, 'disableModelInvocation', 'disable-model-invocation')
  rejectLegacyInvocationKey(data, 'modelInvocable', 'disable-model-invocation')
  rejectLegacyInvocationKey(data, 'userInvocable', 'user-invocable')
  const disableModelInvocation = frontmatterBoolean(data, 'disable-model-invocation')
  const userInvocable = frontmatterBoolean(data, 'user-invocable')
  return {
    modelInvocable: disableModelInvocation !== true,
    userInvocable: userInvocable !== false,
  }
}

function rejectLegacyInvocationKey(data: Record<string, unknown>, legacy: string, canonical: string): void {
  if (Object.hasOwn(data, legacy)) {
    throw new Error(`frontmatter field "${legacy}" is unsupported; use "${canonical}"`)
  }
}

function frontmatterBoolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
    }
  }
  throw new TypeError(`frontmatter field "${key}" must be a boolean`)
}

function isUnderDisabledDir(filePath: string): boolean {
  return filePath.split(/[\\/]/).includes(DISABLED_DIR_NAME)
}

function hasStagedTrashSegment(filePath: string): boolean {
  return filePath.split(/[\\/]/).some(segment => segment === '.skills-trash-staging' || segment.startsWith('.trash-tmp-'))
}

function screenStagedTrashRoot(rootPath: string): 'clean' | 'absent' | 'staged' | 'error' {
  if (hasStagedTrashSegment(rootPath)) return 'staged'
  try {
    return hasStagedTrashSegment(realpathSync(rootPath)) ? 'staged' : 'clean'
  } catch (error: unknown) {
    // Only confirmed ENOENT denotes an absent watchable root; ENOTDIR/EIO/EACCES fail closed and mark incomplete.
    return hasErrorCode(error, 'ENOENT') ? 'absent' : 'error'
  }
}

async function screenStagedOrUnverifiablePath(filePath: string): Promise<'clean' | 'staged' | 'error'> {
  if (hasStagedTrashSegment(filePath)) return 'staged'
  try {
    if (hasStagedTrashSegment(realpathSync(filePath))) return 'staged'
  } catch (error: unknown) {
    // Fail closed when sync target resolution cannot verify the path is outside trash staging.
    return hasErrorCode(error, 'ENOENT') ? 'staged' : 'error'
  }
  try {
    return hasStagedTrashSegment(await realpath(filePath)) ? 'staged' : 'clean'
  } catch (error: unknown) {
    // Fail closed whenever async resolution cannot verify the target is outside trash staging.
    return hasErrorCode(error, 'ENOENT') ? 'staged' : 'error'
  }
}

function parseDisabledOverridesJson(raw: string, filePath: string, ctx: Context): DisabledOverridesState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    const reason = `malformed JSON: ${errorMessage(error)}`
    ctx.logger.error(`skill-filesystem: failed to parse ${filePath}: ${reason}`)
    return { ok: false, filePath, reason }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && 'disabled' in parsed && Array.isArray(parsed.disabled)
      ? parsed.disabled
      : undefined
  if (list === undefined || !list.every((item): item is string => typeof item === 'string')) {
    const reason = 'expected string[] or { disabled: string[] }'
    ctx.logger.error(`skill-filesystem: invalid format in ${filePath}: ${reason}`)
    return { ok: false, filePath, reason }
  }
  const disabled = new Set<string>()
  for (const item of list) {
    if (item.trim() !== '') disabled.add(item.trim())
  }
  return { ok: true, disabled }
}

function errorMessage(error: unknown): string {
  return String(error)
}
