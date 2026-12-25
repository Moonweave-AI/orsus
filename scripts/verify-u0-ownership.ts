/**
 * Enforce U0 single-owner invariants across the repository with a shrinking
 * typed legacy allowlist. Every temporary allowlist entry names the exact
 * downstream task ID that removes it; stale entries fail so completed slices
 * cannot leave dead exemptions behind.
 *
 * @module scripts/verify-u0-ownership
 */

import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { U0_LEGACY_ALLOWLIST } from './u0-ownership-allowlist.ts'

/** Identifier of one U0 ownership gate rule (`U0-G01` through `U0-G10`). */
export type U0RuleId =
  | 'U0-G01'
  | 'U0-G02'
  | 'U0-G03'
  | 'U0-G04'
  | 'U0-G05'
  | 'U0-G06'
  | 'U0-G07'
  | 'U0-G08'
  | 'U0-G09'
  | 'U0-G10'

/** One ownership rule violation discovered in the scanned repository root. */
export interface U0Violation {
  readonly rule: U0RuleId
  readonly key: string
  readonly path: string
  readonly message: string
}

/** One temporary baseline exemption bound to a specific deletion task ID. */
export interface U0AllowlistEntry {
  readonly rule: U0RuleId
  readonly key: string
  readonly deleteInTask: string
  readonly reason: string
}

/** Options for {@link checkU0Ownership}. */
export interface U0CheckOptions {
  /** Override the baseline allowlist (defaults to {@link U0_LEGACY_ALLOWLIST}). */
  readonly allowlist?: readonly U0AllowlistEntry[]
  /** Override the list of repository-relative tracked paths for deterministic tests. */
  readonly files?: readonly string[]
}

/** Aggregate result returned by {@link checkU0Ownership}. */
export interface U0CheckResult {
  readonly violations: U0Violation[]
  readonly staleAllowlist: U0AllowlistEntry[]
  readonly matchedAllowlist: U0AllowlistEntry[]
  readonly checkedFiles: number
}

/** Valid task IDs allowed on temporary allowlist entries (from `PLAN.csv` / `B07`). */
const VALID_DELETE_TASKS: ReadonlySet<string> = new Set([
  'K01', 'K02', 'K03', 'P03', 'P04', 'M02', 'M05', 'X04', 'X05', 'X06', 'X07',
  'A03', 'A05', 'W02', 'W04', 'D02', 'D08', 'F03', 'F04', 'L01', 'L02', 'L03',
  'L08', 'L10', 'V02', 'Z01',
])

/** Authorized non-app build tools that declare a package `bin`. */
const AUTHORIZED_BUILD_TOOL_BINS: ReadonlySet<string> = new Set([
  'packages/experimental/webworker-packer/package.json',
  'vendor/cordis/package.json',
])

/** Non-service resolution fixtures inside `scripts/` that carry a lockfile. */
const SCRIPT_LOCKFILE_FIXTURES: ReadonlySet<string> = new Set([
  'scripts/dependency-catalog/package-lock.json',
])

/** Separate non-org profile packages documented as independent monitor layers. */
const DECLARED_SEPARATE_PROFILES: ReadonlySet<string> = new Set([
  'packages/experimental/watchdog-profile',
])

/** Known dual-realm or environment-world service pairs sharing one service key. */
const KNOWN_REALM_SERVICE_PAIRS: Readonly<Record<string, readonly string[]>> = {
  jobs: ['packages/api/job-controller', 'packages/jobs/jobs'],
  sandboxPolicy: ['packages/experimental/environment', 'packages/sandbox/sandbox-policy'],
  workingDirectory: ['packages/experimental/environment', 'packages/session/working-directory'],
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'lib', 'dist', 'out', '.desktop-build'])
const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/
const YAML_OR_JSON_EXT = /\.(?:ya?ml|json)$/
const MACHINE_ABS_PATH = /\/(?:Users|home)\/[A-Za-z0-9_.-]+\/|[A-Za-z]:\\Users\\/
const LEGACY_CSS_PREFIX = /--(?:lab|dsh|ds|dsx)-[a-z0-9-]+/
const FORBIDDEN_LAB_IMPORT = /(?:from|import\s*\()\s*['"](?:\.\.?\/)+lab(?:\/|['"])|ui-primitives\/src\/lab/
const HISTORICAL_MUTATION_IMPORT = new RegExp(
  '\\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync'
  + '|rename|renameSync|rm|rmSync|truncate|truncateSync)\\b',
)
const SCRIPT_DSH_FALLBACK = /\?\?\s*[a-zA-Z0-9_?.]*\.dsh\b|\bisRecord\([a-zA-Z0-9_?.]*\.dsh\)/
const PROFILE_SOURCE = 'packages/boot/app-boot/src/profile.ts'
const MEMORY_SQLITE_PKG = '@moonweaveai/orsus-experimental-memory-sqlite'

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/')
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
}

function escapeBlockApproves(source: string): boolean {
  const code = stripComments(source)
  const blockPattern = /if\s*\([^)]*['"]Escape['"][^)]*\)\s*\{([^}]*)\}/g
  for (const match of code.matchAll(blockPattern)) {
    const body = match[1] ?? ''
    if (/\b(?:onApprove|onAllow|approve)\s*\(|decide\s*\([^)]*'approved'/.test(body)) return true
  }
  const singleLinePattern = /if\s*\([^)]*['"]Escape['"][^)]*\)\s*(?:onApprove|onAllow|approve)\s*\(/
  return singleLinePattern.test(code)
}

function isTestPath(path: string): boolean {
  return path.includes('/tests/')
    || path.includes('/test/')
    || path.includes('/__tests__/')
    || path.startsWith('snapshots/')
    || /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(path)
}

function walkFiles(root: string, dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = resolve(dir, entry.name)
    const rel = normalizePath(relative(root, full))
    if (entry.isSymbolicLink()) {
      out.push(rel)
      continue
    }
    if (entry.isDirectory()) walkFiles(root, full, out)
    else if (entry.isFile()) out.push(rel)
  }
}

function listRepositoryFiles(root: string): string[] {
  if (existsSync(resolve(root, '.git'))) {
    const raw = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return raw.split('\0').filter(Boolean).map(normalizePath).sort()
  }
  const out: string[] = []
  walkFiles(root, root, out)
  return out.sort()
}

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path)
  } catch (error) {
    // Missing paths are expected for removed entries in tracked-file overrides.
    void error
    return undefined
  }
}

function safeReadText(root: string, rel: string): string | undefined {
  const full = resolve(root, rel)
  const stat = lstatOrUndefined(full)
  if (stat === undefined || !stat.isFile()) return undefined
  return readFileSync(full, 'utf8')
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch (error) {
    // Non-JSON or malformed manifests cannot be inspected for manifest keys.
    void error
    return undefined
  }
}

function packageDirOf(rel: string): string | undefined {
  const parts = rel.split('/')
  if (parts[0] === 'packages' && parts.length >= 3) return `${parts[0]}/${parts[1]}/${parts[2]}`
  if (parts[0] === 'apps' && parts.length >= 2) return `${parts[0]}/${parts[1]}`
  return undefined
}

function readRegisteredProfiles(root: string): Set<string> {
  const text = safeReadText(root, PROFILE_SOURCE)
  if (text === undefined) return new Set()
  const names = new Set<string>()
  const registeredSets = 'DEFAULT_PROFILE_BUNDLES|OPTIONAL_BUNDLES|WORKSPACE_BUNDLES|COVERED_BY_WORKSPACE_BUNDLES'
  const blockPattern = new RegExp(`(?:export )?const (?:${registeredSets})[^=]*=\\s*(?:new Set\\()?\\s*\\[([\\s\\S]*?)\\]`, 'g')
  for (const match of text.matchAll(blockPattern)) {
    const body = match[1] ?? ''
    for (const item of body.matchAll(/['"](@[^'"]+)['"]/g)) {
      if (item[1] !== undefined) names.add(item[1])
    }
  }
  return names
}

function isHistoricalMigrationManifest(rel: string, manifest: Record<string, unknown>): boolean {
  if (/^packages\/session\/session-format-v\d+-to-v\d+\/package\.json$/.test(rel)) return true
  const orsus = manifest.orsus
  return typeof orsus === 'object' && orsus !== null && !Array.isArray(orsus)
    && 'sessionFormatMigration' in orsus
}

function checkManifestRules(
  root: string,
  files: readonly string[],
  findings: U0Violation[],
): Map<string, string> {
  const packageNames = new Map<string, string>()
  const registeredProfiles = readRegisteredProfiles(root)
  const manifests = files.filter(rel =>
    /^(?:apps\/[^/]+|packages\/[^/]+\/[^/]+|vendor\/[^/]+|native\/system\/packages\/[^/]+|python\/sdk-runtime)\/package\.json$/.test(rel),
  )
  for (const rel of manifests) {
    const text = safeReadText(root, rel)
    if (text === undefined) continue
    const manifest = parseJsonObject(text)
    if (manifest === undefined) continue
    const dir = dirname(rel)
    const name = typeof manifest.name === 'string' ? manifest.name : undefined
    if (name !== undefined) {
      const prior = packageNames.get(name)
      if (prior !== undefined && prior !== rel) {
        findings.push({
          rule: 'U0-G01',
          key: `duplicate-package-name:${name}`,
          path: rel,
          message: `duplicate workspace package name "${name}" (also declared in ${prior})`,
        })
      } else {
        packageNames.set(name, rel)
      }
    }
    if ('dsh' in manifest) {
      findings.push({
        rule: 'U0-G08',
        key: `legacy-dsh-manifest-key:${rel}`,
        path: rel,
        message: 'manifest contains legacy top-level "dsh" key; use "orsus"',
      })
    }
    if (rel !== 'apps/cli/package.json' && manifest.bin !== undefined && !AUTHORIZED_BUILD_TOOL_BINS.has(rel)) {
      findings.push({
        rule: 'U0-G08',
        key: `unauthorized-bin:${rel}`,
        path: rel,
        message: 'only apps/cli/package.json may declare an application bin',
      })
    }
    if (dir.startsWith('packages/') && dir.endsWith('-profile') && name !== undefined) {
      if (!registeredProfiles.has(name) && !DECLARED_SEPARATE_PROFILES.has(dir)) {
        findings.push({
          rule: 'U0-G02',
          key: `unlisted-profile:${dir}`,
          path: rel,
          message: `profile bundle "${name}" is not listed in DEFAULT_PROFILE_BUNDLES, `
            + 'OPTIONAL_BUNDLES, WORKSPACE_BUNDLES or COVERED_BY_WORKSPACE_BUNDLES',
        })
      }
    }
    if (isHistoricalMigrationManifest(rel, manifest)) {
      if (manifest.bin !== undefined) {
        findings.push({
          rule: 'U0-G09',
          key: `hist-migration-bin:${rel}`,
          path: rel,
          message: 'mandatory historical migration package must not declare bin',
        })
      }
    }
    const depSections = ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'] as const
    for (const section of depSections) {
      const deps = manifest[section]
      if (typeof deps !== 'object' || deps === null || Array.isArray(deps)) continue
      if (MEMORY_SQLITE_PKG in deps && !dir.startsWith('packages/experimental/memory-sqlite')) {
        findings.push({
          rule: 'U0-G06',
          key: `retired-engine-ref:${rel}`,
          path: rel,
          message: `package manifest references retired engine ${MEMORY_SQLITE_PKG} in ${section}`,
        })
      }
    }
  }
  return packageNames
}

function checkServiceProviders(root: string, files: readonly string[], findings: U0Violation[]): void {
  const providers = new Map<string, Set<string>>()
  const sampleFile = new Map<string, string>()
  for (const rel of files) {
    if (!/^packages\/[^/]+\/[^/]+\/src\//.test(rel) || !CODE_EXT.test(rel) || isTestPath(rel)) continue
    const text = safeReadText(root, rel)
    const dir = packageDirOf(rel)
    if (text === undefined || dir === undefined) continue
    for (const match of text.matchAll(/super\s*\(\s*ctx\s*,\s*['"]([A-Za-z0-9_.-]+)['"]/g)) {
      const service = match[1]
      if (service === undefined) continue
      const owners = providers.get(service) ?? new Set<string>()
      owners.add(dir)
      providers.set(service, owners)
      if (!sampleFile.has(`${service}:${dir}`)) sampleFile.set(`${service}:${dir}`, rel)
    }
  }
  for (const [service, owners] of providers) {
    if (owners.size <= 1) continue
    const allowed = new Set(KNOWN_REALM_SERVICE_PAIRS[service] ?? [])
    const sorted = [...owners].sort()
    const allKnown = allowed.size > 0 && sorted.every(owner => allowed.has(owner))
    if (allKnown) continue
    for (const dir of sorted) {
      findings.push({
        rule: 'U0-G01',
        key: `duplicate-service:${service}:${dir}`,
        path: sampleFile.get(`${service}:${dir}`) ?? dir,
        message: `service "${service}" provided by multiple packages: ${sorted.join(', ')}`,
      })
    }
  }
}

function checkSourceAndAssetRules(root: string, files: readonly string[], findings: U0Violation[]): void {
  let sawLabDir = false
  let sawCommsInboxDir = false
  const inboxPageOwners = new Set<string>()
  const spacesNavOwners = new Set<string>()
  const histPackages = new Set<string>()

  for (const rel of files) {
    const full = resolve(root, rel)
    if (lstatOrUndefined(full)?.isSymbolicLink() === true) {
      const target = normalizePath(readlinkSync(full))
      if (target.includes('ui-v3') || target.includes('ui-showcase') || target.includes('ui-primitives/src/lab')) {
        findings.push({
          rule: 'U0-G03',
          key: `forbidden-symlink:${rel}`,
          path: rel,
          message: `symlink points to retired/prototype tree (${target})`,
        })
      }
      continue
    }

    if (/\.pyc$|\.pyo$/.test(rel)) {
      findings.push({
        rule: 'U0-G03',
        key: `tracked-pyc:${rel}`,
        path: rel,
        message: 'tracked Python bytecode file must not exist in repository',
      })
    }

    if (rel.startsWith('packages/client/ui-primitives/src/lab/')) {
      if (!sawLabDir) {
        sawLabDir = true
        findings.push({
          rule: 'U0-G03',
          key: 'lab-dir:packages/client/ui-primitives/src/lab',
          path: 'packages/client/ui-primitives/src/lab',
          message: 'retired ui-primitives/src/lab directory still exists',
        })
      }
      continue
    }

    if (rel.startsWith('packages/experimental/client-ui-comms/src/inbox/')) {
      if (!sawCommsInboxDir) {
        sawCommsInboxDir = true
        findings.push({
          rule: 'U0-G05',
          key: 'duplicate-inbox:packages/experimental/client-ui-comms/src/inbox',
          path: 'packages/experimental/client-ui-comms/src/inbox',
          message: 'duplicate Inbox UI implementation; keep client-ui-home-inbox as sole owner',
        })
      }
    }

    if (rel.endsWith('/package-lock.json') && !SCRIPT_LOCKFILE_FIXTURES.has(rel)) {
      findings.push({
        rule: 'U0-G07',
        key: `standalone-lockfile:${rel}`,
        path: rel,
        message: 'standalone package-lock.json outside root pnpm workspace lockfile',
      })
    }

    if (/^packages\/session\/session-format-v\d+-to-v\d+\/src\//.test(rel)) {
      histPackages.add(rel)
    }

    const isProductFile = rel.startsWith('apps/') || rel.startsWith('packages/')
    const isScriptFile = /^scripts\/[^/]+\.ts$/.test(rel)
    if (!isProductFile && !isScriptFile) continue

    if (isScriptFile) {
      const text = safeReadText(root, rel)
      if (text !== undefined && SCRIPT_DSH_FALLBACK.test(text)) {
        findings.push({
          rule: 'U0-G08',
          key: `script-dsh-fallback:${rel}`,
          path: rel,
          message: 'script retains legacy manifest.dsh fallback; read manifest.orsus only',
        })
      }
      continue
    }

    if (!isTestPath(rel) && YAML_OR_JSON_EXT.test(rel)) {
      const text = safeReadText(root, rel)
      if (text !== undefined && MACHINE_ABS_PATH.test(text)) {
        findings.push({
          rule: 'U0-G08',
          key: `machine-abs-path:${rel}`,
          path: rel,
          message: 'product config or manifest contains a machine-absolute user path',
        })
      }
    }

    if (rel.endsWith('.css') && !isTestPath(rel)) {
      const text = safeReadText(root, rel)
      if (text !== undefined && LEGACY_CSS_PREFIX.test(text)) {
        findings.push({
          rule: 'U0-G04',
          key: `css-legacy-prefix:${rel}`,
          path: rel,
          message: 'stylesheet uses legacy CSS custom property prefix (--lab-*, --dsh-*, --ds-*, or --dsx-*) instead of --dsw-*',
        })
      }
      continue
    }

    if (!CODE_EXT.test(rel)) continue
    const text = safeReadText(root, rel)
    if (text === undefined) continue

    if (!isTestPath(rel)) {
      if (/(?:from|import\s*\(|require\s*\()\s*['"][^'"]*(?:ui-v3|ui-showcase|memory-system\/)/.test(text)) {
        findings.push({
          rule: 'U0-G03',
          key: `forbidden-import:${rel}`,
          path: rel,
          message: 'product source imports retired prototype or offline eval directory (ui-v3, ui-showcase, or memory-system/)',
        })
      }
      if (FORBIDDEN_LAB_IMPORT.test(text)) {
        findings.push({
          rule: 'U0-G03',
          key: `lab-import:${rel}`,
          path: rel,
          message: 'product source imports retired ui-primitives/src/lab module',
        })
      }
      if (rel === 'packages/client/ui-primitives/src/index.ts' && /export\s+\*\s+as\s+lab\b/.test(text)) {
        findings.push({
          rule: 'U0-G03',
          key: `lab-export:${rel}`,
          path: rel,
          message: 'ui-primitives barrel must not restore retired `export * as lab` forwarding alias',
        })
      }
      if ((rel.includes('client-ui-comms/src/client/') || rel.includes('client-ui-comms/src/session/'))
        && /from\s*['"]\.\.\/inbox\//.test(text)) {
        findings.push({
          rule: 'U0-G05',
          key: `duplicate-inbox-import:${rel}`,
          path: rel,
          message: 'imports duplicate client-ui-comms/src/inbox surface',
        })
      }
      if (/registerPage\s*\([\s\S]{0,120}\bid\s*:\s*['"]inbox['"]/.test(text)
        || /id\s*:\s*['"]inbox['"]\s*,\s*component\s*:/.test(text)) {
        inboxPageOwners.add(rel)
      }
      if (/navId\s*:\s*['"]spaces['"]|id\s*:\s*['"]spaces['"]/.test(text)) {
        spacesNavOwners.add(rel)
      }
      if (text.includes(MEMORY_SQLITE_PKG)
        && rel !== 'apps/desktop/src/core-package-set.ts'
        && rel !== 'apps/desktop/scripts/memory-release-smoke.mjs'
        && !rel.startsWith('packages/experimental/memory-sqlite/')) {
        findings.push({
          rule: 'U0-G06',
          key: `retired-engine-ref:${rel}`,
          path: rel,
          message: `product source references retired engine ${MEMORY_SQLITE_PKG}`,
        })
      }
    }
  }

  if (inboxPageOwners.size > 1) {
    for (const rel of [...inboxPageOwners].sort()) {
      findings.push({
        rule: 'U0-G05',
        key: `duplicate-inbox-route:${rel}`,
        path: rel,
        message: 'multiple inbox page registrations detected',
      })
    }
  }
  if (spacesNavOwners.size > 1) {
    for (const rel of [...spacesNavOwners].sort()) {
      findings.push({
        rule: 'U0-G05',
        key: `duplicate-spaces-nav:${rel}`,
        path: rel,
        message: 'multiple spaces navigation ID registrations detected',
      })
    }
  }

  for (const rel of histPackages) {
    const text = safeReadText(root, rel)
    if (text === undefined) continue
    if (/export\s+(?:async\s+)?function\s+apply\b|extends\s+Service\b|ctx\.tools\.register\b|registerPage\b/.test(text)) {
      findings.push({
        rule: 'U0-G09',
        key: `hist-migration-runnable:${rel}`,
        path: rel,
        message: 'mandatory historical migration must remain pure library code (no apply(), Service, tools, or UI routes)',
      })
    }
    if (HISTORICAL_MUTATION_IMPORT.test(text)) {
      findings.push({
        rule: 'U0-G09',
        key: `hist-migration-writes:${rel}`,
        path: rel,
        message: 'mandatory historical migration must not mutate or overwrite predecessor generation files',
      })
    }
  }
}

function checkRetiredPackagesAndWriters(root: string, files: readonly string[], findings: U0Violation[]): void {
  if (files.some(rel => rel.startsWith('packages/experimental/memory-sqlite/'))) {
    findings.push({
      rule: 'U0-G06',
      key: 'retired-engine-dir:packages/experimental/memory-sqlite',
      path: 'packages/experimental/memory-sqlite',
      message: 'retired memory-sqlite package still exists; delete in M02 while retaining legacy-migration.ts',
    })
  }
  const duplicateWriters = [
    ['packages/experimental/workspace-work/src/legacy-space-reconcile.ts', 'legacy space reconcile writer'],
  ] as const
  const fileSet = new Set(files)
  const workspaceWorkAutomationsPath = 'packages/experimental/workspace-work/src/automations.ts'
  const workspaceWorkAutomationsWriteRe = new RegExp(
    [
      '\\b(?:localPlan|localDelete|localRunNow|localScheduleAdapter|localAutomationAdapter)\\b',
      '\\bnew\\s+Changes\\s*\\(',
      '\\bACCESS\\.(?:schedule|automation)\\b',
      '\\.(?:put|removing|transaction)\\s*\\(',
      '(?<!metaByRule)\\.delete\\s*\\(',
    ].join('|'),
    'u',
  )
  if (fileSet.has(workspaceWorkAutomationsPath)) {
    const text = safeReadText(root, workspaceWorkAutomationsPath)
    if (text !== undefined && workspaceWorkAutomationsWriteRe.test(stripComments(text))) {
      findings.push({
        rule: 'U0-G06',
        key: `duplicate-writer:${workspaceWorkAutomationsPath}`,
        path: workspaceWorkAutomationsPath,
        message: 'workspace-work/src/automations.ts must remain a fail-closed bridge to ctx.automations with zero local schedule/automation storage writes',
      })
    }
  }
  const automationsLegacyPath = 'packages/experimental/automations/src/legacy.ts'
  if (fileSet.has(automationsLegacyPath)) {
    const text = safeReadText(root, automationsLegacyPath)
    if (text !== undefined && /\.(?:put|set|delete|transaction)\s*\(|\bstorageDomain\b/u.test(stripComments(text))) {
      findings.push({
        rule: 'U0-G06',
        key: `duplicate-writer:${automationsLegacyPath}`,
        path: automationsLegacyPath,
        message: 'automations/src/legacy.ts must remain a read-only Space trigger view adapter with zero storage writes',
      })
    }
  }
  const swarmHistoryPath = 'packages/experimental/workspace-comms/src/swarm-history.ts'
  const sqliteWriteRe = new RegExp(
    [
      '\\b(?:node:sqlite|better-sqlite3?)\\s*[\'"]',
      '\\bnew\\s+DatabaseSync\\b',
      '\\b(?:INSERT\\s+INTO|UPDATE\\s+\\w+\\s+SET|DELETE\\s+FROM|CREATE\\s+TABLE|DROP\\s+TABLE|ALTER\\s+TABLE|REPLACE\\s+INTO)\\b',
    ].join('|'),
    'iu',
  )
  if (fileSet.has(swarmHistoryPath)) {
    const text = safeReadText(root, swarmHistoryPath)
    if (text !== undefined && sqliteWriteRe.test(text)) {
      findings.push({
        rule: 'U0-G06',
        key: `duplicate-writer:${swarmHistoryPath}`,
        path: swarmHistoryPath,
        message: 'swarm-history.ts must remain a storage-domain projection with read-only SQLite backfill only',
      })
    }
  }
  for (const [path, detail] of duplicateWriters) {
    if (fileSet.has(path)) {
      findings.push({
        rule: 'U0-G06',
        key: `duplicate-writer:${path}`,
        path,
        message: detail,
      })
    }
  }
  const duplicatePrimitives = [
    ['packages/client/ui-primitives/src/avatar/Avatar.tsx', 'duplicate Avatar implementation alongside src/ds/Avatar.tsx; consolidate in V02'],
    ['packages/client/ui-primitives/src/kit/Button.tsx', 'duplicate Button implementation alongside src/Button.tsx; consolidate in Z01'],
    ['packages/client/ui-primitives/src/kit/EmptyState.tsx', 'duplicate EmptyState implementation alongside src/ds/EmptyState.tsx; consolidate in Z01'],
    ['packages/client/ui-primitives/src/kit/PageHeader.tsx', 'duplicate PageHeader implementation alongside src/ds/PageHeader.tsx; consolidate in Z01'],
    ['packages/client/ui-primitives/src/kit/Skeleton.tsx', 'duplicate Skeleton implementation alongside src/ds/Skeleton.tsx; consolidate in Z01'],
    ['packages/client/ui-primitives/src/kit/Tabs.tsx', 'duplicate Tabs implementation alongside src/ds/Tabs.tsx; consolidate in Z01'],
  ] as const
  for (const [path, detail] of duplicatePrimitives) {
    if (fileSet.has(path)) {
      findings.push({
        rule: 'U0-G03',
        key: `dup-primitive:${path}`,
        path,
        message: detail,
      })
    }
  }
}

function checkPolicyInvariants(root: string, files: readonly string[], findings: U0Violation[]): void {
  const fileSet = new Set(files)
  const checks: readonly {
    readonly path: string
    readonly key: string
    readonly pattern: RegExp
    readonly message: string
  }[] = [
    {
      path: 'packages/experimental/capability-catalog/src/plugin-installer.ts',
      key: 'self-approve:packages/experimental/capability-catalog/src/plugin-installer.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'plugin-installer self-approves an inbox item under fabricated human identity (DEF-X01-SELF-APPROVE)',
    },
    {
      path: 'packages/experimental/workspace-comms/src/index.ts',
      key: 'self-approve:packages/experimental/workspace-comms/src/index.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'workspace-comms self-approves an inbox item under fabricated human identity (DEF-AW-SELF-APPROVE-01)',
    },
    {
      path: 'packages/experimental/workspace-people/src/charterAutonomy.ts',
      key: 'self-approve:packages/experimental/workspace-people/src/charterAutonomy.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'workspace-people charterAutonomy self-approves an inbox item under fabricated human identity (DEF-WP-SELF-APPROVE-CHARTER)',
    },
    {
      path: 'packages/experimental/workspace-people/src/plugins.ts',
      key: 'self-approve:packages/experimental/workspace-people/src/plugins.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'workspace-people plugins self-approves an inbox item under fabricated human identity (DEF-WP-SELF-APPROVE-PLUGINS)',
    },
    {
      path: 'packages/experimental/workspace-people/src/skills.ts',
      key: 'self-approve:packages/experimental/workspace-people/src/skills.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'workspace-people skills self-approves an inbox item under fabricated human identity (DEF-WP-SELF-APPROVE-SKILLS)',
    },
    {
      path: 'packages/experimental/resident-profile-controller/src/agent-lifecycle.ts',
      key: 'self-approve:packages/experimental/resident-profile-controller/src/agent-lifecycle.ts',
      pattern: /(?:humanInbox|inbox)\.decide\([^)]*'approved'\s*,\s*human\b/,
      message: 'resident-profile-controller self-approves an inbox item under fabricated human identity (DEF-RPC-SELF-APPROVE-LIFECYCLE)',
    },
    {
      path: 'packages/experimental/auto-review/src/index.ts',
      key: 'dispose-escalate:packages/experimental/auto-review/src/index.ts',
      pattern: /permissionPresets\.set\([^)]*'danger-full-access'/,
      message: 'auto-review escalates live sessions to danger-full-access on dispose',
    },
    {
      path: 'packages/interaction/user-approval/src/index.ts',
      key: 'batch-unblock:packages/interaction/user-approval/src/index.ts',
      pattern: /\bunblockForSession\b/,
      message: 'user-approval batch-approves pending requests on mode switch',
    },
    {
      path: 'packages/experimental/computer-use-guard/src/guard.ts',
      key: 'full-bypass-sensitive:packages/experimental/computer-use-guard/src/guard.ts',
      pattern: /autonomyMode\s*===\s*'full'\s*&&\s*!tainted\s*&&\s*!untrustedRecipient/,
      message: 'computer-use-guard lets full mode bypass mandatory human confirmation for sensitive actions',
    },
    {
      path: 'packages/experimental/autonomy/src/enforcement.ts',
      key: 'unclassified-override:packages/experimental/autonomy/src/enforcement.ts',
      pattern: /\bownAsk\s*!==\s*undefined\b/,
      message: 'autonomy enforcement lets ownAsk override risk-policy allow for unclassified tools',
    },
  ]
  for (const check of checks) {
    if (!fileSet.has(check.path)) continue
    const text = safeReadText(root, check.path)
    if (text !== undefined && check.pattern.test(text)) {
      findings.push({
        rule: 'U0-G10',
        key: check.key,
        path: check.path,
        message: check.message,
      })
    }
  }
  for (const rel of files) {
    if (!rel.endsWith('ReviewCard.tsx')) continue
    const text = safeReadText(root, rel)
    if (text !== undefined && escapeBlockApproves(text)) {
      findings.push({
        rule: 'U0-G10',
        key: `review-card-escape-approve:${rel}`,
        path: rel,
        message: 'ReviewCard Escape handler must never approve or dismiss an active review',
      })
    }
  }
}

/**
 * Evaluate all ten U0 ownership rules (`U0-G01` through `U0-G10`) against `root`
 * and reconcile live findings against the shrinking typed allowlist.
 * @param root - Repository root directory to inspect.
 * @param options - Optional allowlist and tracked-file overrides for isolated unit tests.
 * @returns Unexempted violations, stale allowlist entries, matched exemptions, and scanned file count.
 */
export function checkU0Ownership(root: string, options: U0CheckOptions = {}): U0CheckResult {
  const allowlist = options.allowlist ?? U0_LEGACY_ALLOWLIST
  const files = options.files !== undefined ? [...options.files].map(normalizePath).sort() : listRepositoryFiles(root)
  const findings: U0Violation[] = []

  const invalidAllowlistViolations: U0Violation[] = []
  const allowMap = new Map<string, U0AllowlistEntry>()
  for (const entry of allowlist) {
    if (!VALID_DELETE_TASKS.has(entry.deleteInTask)) {
      invalidAllowlistViolations.push({
        rule: entry.rule,
        key: `invalid-allowlist-task:${entry.key}`,
        path: 'scripts/u0-ownership-allowlist.ts',
        message: `allowlist entry "${entry.key}" names unknown deleteInTask "${entry.deleteInTask}"`,
      })
    }
    const mapKey = `${entry.rule}\u0000${entry.key}`
    if (allowMap.has(mapKey)) {
      invalidAllowlistViolations.push({
        rule: entry.rule,
        key: `duplicate-allowlist-entry:${entry.key}`,
        path: 'scripts/u0-ownership-allowlist.ts',
        message: `duplicate allowlist entry for ${entry.rule} ${entry.key}`,
      })
    } else {
      allowMap.set(mapKey, entry)
    }
  }

  checkManifestRules(root, files, findings)
  checkServiceProviders(root, files, findings)
  checkSourceAndAssetRules(root, files, findings)
  checkRetiredPackagesAndWriters(root, files, findings)
  checkPolicyInvariants(root, files, findings)

  const seenFindingKeys = new Set<string>()
  const violations: U0Violation[] = [...invalidAllowlistViolations]
  const matchedAllowlist: U0AllowlistEntry[] = []
  for (const finding of findings) {
    const mapKey = `${finding.rule}\u0000${finding.key}`
    seenFindingKeys.add(mapKey)
    const entry = allowMap.get(mapKey)
    if (entry !== undefined) {
      matchedAllowlist.push(entry)
    } else {
      violations.push(finding)
    }
  }
  const staleAllowlist = allowlist.filter(entry => !seenFindingKeys.has(`${entry.rule}\u0000${entry.key}`))

  return {
    violations,
    staleAllowlist,
    matchedAllowlist,
    checkedFiles: files.length,
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const result = checkU0Ownership(root)
  for (const violation of result.violations) {
    console.error(`[${violation.rule}] ${violation.path}: ${violation.message} (key=${violation.key})`)
  }
  for (const stale of result.staleAllowlist) {
    console.error(`[${stale.rule}] STALE allowlist entry (remove it in ${stale.deleteInTask}): ${stale.key}`)
  }
  if (result.violations.length > 0 || result.staleAllowlist.length > 0) {
    process.exitCode = 1
  } else {
    console.log(
      `U0 ownership: OK (${String(result.checkedFiles)} files checked, ${String(result.matchedAllowlist.length)} shrinking baseline entries).`,
    )
  }
}
