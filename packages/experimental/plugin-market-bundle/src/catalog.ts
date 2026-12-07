/**
 * Synchronous Stage 2 plugin market catalog loader, validator, digest verifier, and capability-catalog source adapter.
 * @module @moonweaveai/cantilune-experimental-plugin-market-bundle/catalog
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MarketBundleError } from './errors.ts'
import {
  type ImagePlatform,
  type MarketEntryKind,
  type MarketPermissions,
  type PackEvaluatorResults,
  type PackImageReference,
  type Stage2CapabilityEntry,
  type Stage2ImageMarketEntry,
  type Stage2MarketCatalog,
  type Stage2MarketCapabilitySource,
  type Stage2MarketEntry,
  type Stage2PackMarketEntry,
} from './types.ts'

/** Strict pattern for a pinned lowercase SHA-256 content digest. */
export const SHA256_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u

/** Unpinned 64-zero placeholder digest that must never be accepted as a verified market pin. */
export const PLACEHOLDER_SHA256_DIGEST = `sha256:${'0'.repeat(64)}`

/** Source registration name emitted by {@link createStage2MarketCapabilitySource}. */
export const STAGE2_MARKET_CAPABILITY_SOURCE = 'stage2-market'

const HEX64_PATTERN = /^[0-9a-f]{64}$/u
const PACK_NAME_PATTERN = /^(?:@[a-z0-9]+(?:-[a-z0-9]+)*\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/u
const IMAGE_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const NPM_PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/u
const DEFAULT_CATALOG_URL = new URL('../market/stage2-catalog.json', import.meta.url)
const PLATFORM_SET: ReadonlySet<string> = new Set<ImagePlatform>(['linux/amd64', 'linux/arm64'])

function invalidCatalog(path: string, reason: string, cause?: unknown): never {
  throw new MarketBundleError(
    `stage2 market catalog: ${path} ${reason}`,
    'MARKET_CATALOG_INVALID',
    { ...(cause === undefined ? {} : { cause }), detail: { path } },
  )
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidCatalog(path, 'must be an object')
  }
  return value as Record<string, unknown>
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    invalidCatalog(path, 'must be a non-empty string')
  }
  return value
}

function stringArray(value: unknown, path: string, minLength = 0): readonly string[] {
  if (!Array.isArray(value) || value.length < minLength) {
    invalidCatalog(path, `must be an array with at least ${String(minLength)} item(s)`)
  }
  return value.map((item, index) => nonEmptyString(item, `${path}[${String(index)}]`))
}

function finiteNumber(value: unknown, path: string, min: number, max?: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || (max !== undefined && value > max)) {
    invalidCatalog(path, max === undefined ? `must be a number >= ${String(min)}` : `must be a number in [${String(min)}, ${String(max)}]`)
  }
  return value
}

function normalizeNewlines(text: string): string {
  return text.replaceAll('\r\n', '\n')
}

/**
 * Verify that a digest string is a pinned lowercase `sha256:<64 hex>` digest and neither floating (`latest`) nor the
 * all-zero placeholder.
 * @param digest - candidate digest string.
 * @param label - field or entry label reported in the typed error.
 * @returns the validated pinned digest.
 * @throws MarketBundleError `MARKET_DIGEST_INVALID` when the digest is missing, malformed, floating, or placeholder.
 */
export function assertPinnedDigest(digest: unknown, label: string): string {
  if (typeof digest !== 'string' || !SHA256_DIGEST_PATTERN.test(digest) || digest === PLACEHOLDER_SHA256_DIGEST) {
    throw new MarketBundleError(
      `${label} must carry a pinned non-placeholder sha256:<64 hex> digest (never floating "latest" or unpinned).`,
      'MARKET_DIGEST_INVALID',
      { detail: { label } },
    )
  }
  return digest
}

function parsePermissions(value: unknown, path: string): MarketPermissions {
  const object = asRecord(value, path)
  const routine = stringArray(object.routine, `${path}.routine`, 1)
  const sensitive = stringArray(object.sensitive, `${path}.sensitive`)
  const never = stringArray(object.never, `${path}.never`)
  const network = stringArray(object.network, `${path}.network`)
  const filesystem = stringArray(object.filesystem, `${path}.filesystem`, 1)
  const capabilityTags = stringArray(object.capabilityTags, `${path}.capabilityTags`, 1)
  const neverSet = new Set(never)
  for (const action of [...routine, ...sensitive]) {
    if (neverSet.has(action)) {
      invalidCatalog(path, `action class "${action}" cannot appear in both never and routine/sensitive permissions`)
    }
  }
  return { routine, sensitive, never, network, filesystem, capabilityTags }
}

function parseEvaluatorResults(value: unknown, path: string): PackEvaluatorResults {
  const object = asRecord(value, path)
  const suiteId = nonEmptyString(object.suiteId, `${path}.suiteId`)
  const suiteVersion = nonEmptyString(object.suiteVersion, `${path}.suiteVersion`)
  const mode = object.mode
  if (mode !== 'keyless-deterministic' && mode !== 'model') {
    invalidCatalog(`${path}.mode`, 'must be "keyless-deterministic" or "model"')
  }
  const verdict = object.verdict
  if (verdict !== 'pass' && verdict !== 'fail') {
    invalidCatalog(`${path}.verdict`, 'must be "pass" or "fail"')
  }
  if (typeof object.passed !== 'boolean') {
    invalidCatalog(`${path}.passed`, 'must be a boolean')
  }
  if (object.passed !== (verdict === 'pass')) {
    invalidCatalog(path, 'passed must agree with verdict')
  }
  const passRate = finiteNumber(object.passRate, `${path}.passRate`, 0, 1)
  const taskCount = finiteNumber(object.taskCount, `${path}.taskCount`, 1)
  const passedTasks = finiteNumber(object.passedTasks, `${path}.passedTasks`, 0, taskCount)
  const costPerTaskUsd = finiteNumber(object.costPerTaskUsd, `${path}.costPerTaskUsd`, 0)
  const thresholdsObject = asRecord(object.thresholds, `${path}.thresholds`)
  const thresholds = {
    minPassRate: finiteNumber(thresholdsObject.minPassRate, `${path}.thresholds.minPassRate`, 0, 1),
    maxCostUsd: finiteNumber(thresholdsObject.maxCostUsd, `${path}.thresholds.maxCostUsd`, 0),
  }
  return { suiteId, suiteVersion, mode, verdict, passed: object.passed, passRate, taskCount, passedTasks, costPerTaskUsd, thresholds }
}

function cleanRelativePath(value: unknown, path: string, allowDotPrefix: boolean): string {
  const raw = nonEmptyString(value, path)
  const normalized = allowDotPrefix && raw.startsWith('./') ? raw.slice(2) : raw
  const segments = normalized.split('/')
  if (
    normalized.length === 0
    || raw.startsWith('/')
    || raw.includes('\\')
    || raw.includes('\0')
    || segments.some(segment => segment === '' || segment === '.' || segment === '..')
  ) {
    invalidCatalog(path, 'must be a clean relative file path without traversal segments')
  }
  return raw
}

function parsePackImage(value: unknown, path: string, expectedDigest: string): PackImageReference {
  const object = asRecord(value, path)
  const ref = nonEmptyString(object.ref, `${path}.ref`)
  const expectedSuffix = `@${expectedDigest}`
  if (!ref.endsWith(expectedSuffix) || ref.length <= expectedSuffix.length || /\s/u.test(ref)) {
    invalidCatalog(`${path}.ref`, 'must be <repository>@<digest> matching the pack digest')
  }
  const baseImage = nonEmptyString(object.baseImage, `${path}.baseImage`)
  if (!IMAGE_NAME_PATTERN.test(baseImage)) {
    invalidCatalog(`${path}.baseImage`, `must be a valid lowercase kebab-case image name (got "${baseImage}")`)
  }
  const baseImageDigest = assertPinnedDigest(object.baseImageDigest, `${path}.baseImageDigest`)
  return { ref, baseImage, baseImageDigest }
}

function parsePackEntry(value: unknown, path: string): Stage2PackMarketEntry {
  const object = asRecord(value, path)
  const id = nonEmptyString(object.id, `${path}.id`)
  const name = nonEmptyString(object.name, `${path}.name`)
  if (!PACK_NAME_PATTERN.test(name)) {
    invalidCatalog(`${path}.name`, `must be a valid lowercase kebab-case or scoped pack name (got "${name}")`)
  }
  if (object.kind !== 'pack') {
    invalidCatalog(`${path}.kind`, 'must be "pack"')
  }
  const packageName = nonEmptyString(object.packageName, `${path}.packageName`)
  if (!NPM_PACKAGE_NAME_PATTERN.test(packageName)) {
    invalidCatalog(`${path}.packageName`, `must be a valid npm package name (got "${packageName}")`)
  }
  const publisher = nonEmptyString(object.publisher, `${path}.publisher`)
  const version = nonEmptyString(object.version, `${path}.version`)
  if (/\s|\0/u.test(version)) {
    invalidCatalog(`${path}.version`, 'must not contain whitespace')
  }
  const expectedId = `pack:${packageName}@${version}`
  if (id !== expectedId) {
    invalidCatalog(`${path}.id`, `must equal "${expectedId}"`)
  }
  const description = nonEmptyString(object.description, `${path}.description`)
  const digest = assertPinnedDigest(object.digest, `${path}.digest`)
  const image = parsePackImage(object.image, `${path}.image`, digest)
  const patchPath = cleanRelativePath(object.patchPath, `${path}.patchPath`, false)
  const cordisPatch = cleanRelativePath(object.cordisPatch, `${path}.cordisPatch`, true)
  const suiteExport = nonEmptyString(object.suiteExport, `${path}.suiteExport`)
  const skills = stringArray(object.skills, `${path}.skills`, 1)
  const permissions = parsePermissions(object.permissions, `${path}.permissions`)
  const evaluatorResults = parseEvaluatorResults(object.evaluatorResults, `${path}.evaluatorResults`)
  return {
    id,
    name,
    kind: 'pack',
    packageName,
    publisher,
    version,
    description,
    digest,
    image,
    patchPath,
    cordisPatch,
    suiteExport,
    skills,
    permissions,
    evaluatorResults,
  }
}

function parseImageEntry(value: unknown, path: string): Stage2ImageMarketEntry {
  const object = asRecord(value, path)
  const id = nonEmptyString(object.id, `${path}.id`)
  const name = nonEmptyString(object.name, `${path}.name`)
  if (!IMAGE_NAME_PATTERN.test(name)) {
    invalidCatalog(`${path}.name`, `must be a valid lowercase kebab-case image name (got "${name}")`)
  }
  if (object.kind !== 'image') {
    invalidCatalog(`${path}.kind`, 'must be "image"')
  }
  const publisher = nonEmptyString(object.publisher, `${path}.publisher`)
  const version = nonEmptyString(object.version, `${path}.version`)
  if (/\s|\0/u.test(version)) {
    invalidCatalog(`${path}.version`, 'must not contain whitespace')
  }
  const expectedId = `environment-image:${name}@${version}`
  if (id !== expectedId) {
    invalidCatalog(`${path}.id`, `must equal "${expectedId}"`)
  }
  const description = nonEmptyString(object.description, `${path}.description`)
  const digest = assertPinnedDigest(object.digest, `${path}.digest`)
  const ref = nonEmptyString(object.ref, `${path}.ref`)
  const expectedSuffix = `@${digest}`
  if (!ref.endsWith(expectedSuffix) || ref.length <= expectedSuffix.length || /\s/u.test(ref)) {
    invalidCatalog(`${path}.ref`, 'must be <repository>@<digest> matching the image digest')
  }
  const recipeDigest = nonEmptyString(object.recipeDigest, `${path}.recipeDigest`)
  if (!HEX64_PATTERN.test(recipeDigest)) {
    invalidCatalog(`${path}.recipeDigest`, 'must be a lowercase 64-hex SHA-256 string')
  }
  const buildStatus = object.buildStatus
  if (buildStatus !== 'built' && buildStatus !== 'recipe-pinned') {
    invalidCatalog(`${path}.buildStatus`, 'must be "built" or "recipe-pinned"')
  }
  const rawPlatforms = stringArray(object.platforms, `${path}.platforms`, 1)
  const platforms: ImagePlatform[] = rawPlatforms.map((platform, index) => {
    if (!PLATFORM_SET.has(platform)) {
      invalidCatalog(`${path}.platforms[${String(index)}]`, `unsupported platform "${platform}"`)
    }
    return platform as ImagePlatform
  })
  const lazyServices = stringArray(object.lazyServices, `${path}.lazyServices`)
  const permissions = parsePermissions(object.permissions, `${path}.permissions`)
  return {
    id,
    name,
    kind: 'image',
    publisher,
    version,
    description,
    ref,
    digest,
    recipeDigest,
    buildStatus,
    platforms,
    lazyServices,
    permissions,
  }
}

/**
 * Validate a parsed plugin market catalog document using structural schema rules for every pack and image entry
 * (valid identifiers, digest pinning, uniqueness, permissions, and evaluator results).
 * @param input - raw parsed JSON object.
 * @returns the validated {@link Stage2MarketCatalog}.
 * @throws MarketBundleError `MARKET_CATALOG_INVALID` or `MARKET_DIGEST_INVALID` when any invariant fails.
 */
export function validateStage2MarketCatalog(input: unknown): Stage2MarketCatalog {
  const root = asRecord(input, '$')
  if (root.schemaVersion !== 1) {
    invalidCatalog('$.schemaVersion', 'must be 1')
  }
  const publisher = nonEmptyString(root.publisher, '$.publisher')
  if (!Array.isArray(root.packs)) {
    invalidCatalog('$.packs', 'must be an array')
  }
  if (!Array.isArray(root.images)) {
    invalidCatalog('$.images', 'must be an array')
  }
  const seenIds = new Set<string>()
  const seenPackNames = new Set<string>()
  const seenPackageNames = new Set<string>()
  const packs = root.packs.map((entry, index) => {
    const parsed = parsePackEntry(entry, `$.packs[${String(index)}]`)
    if (seenIds.has(parsed.id) || seenPackNames.has(parsed.name) || seenPackageNames.has(parsed.packageName)) {
      invalidCatalog(`$.packs[${String(index)}]`, `duplicate pack entry "${parsed.name}"`)
    }
    seenIds.add(parsed.id)
    seenPackNames.add(parsed.name)
    seenPackageNames.add(parsed.packageName)
    return parsed
  })
  const seenImageNames = new Set<string>()
  const images = root.images.map((entry, index) => {
    const parsed = parseImageEntry(entry, `$.images[${String(index)}]`)
    if (seenIds.has(parsed.id) || seenImageNames.has(parsed.name)) {
      invalidCatalog(`$.images[${String(index)}]`, `duplicate image entry "${parsed.name}"`)
    }
    seenIds.add(parsed.id)
    seenImageNames.add(parsed.name)
    return parsed
  })
  return { schemaVersion: 1, publisher, packs, images }
}

/**
 * Synchronously read and validate the Stage 2 plugin market catalog from disk without module-scope await.
 * @param catalogUrl - `file:` URL of the catalog JSON file; defaults to the bundled `market/stage2-catalog.json`.
 * @returns the validated {@link Stage2MarketCatalog}.
 * @throws MarketBundleError `MARKET_CATALOG_INVALID` or `MARKET_DIGEST_INVALID` when the file is unreadable or invalid.
 */
export function loadStage2MarketCatalog(catalogUrl: URL = DEFAULT_CATALOG_URL): Stage2MarketCatalog {
  let text: string
  try {
    text = readFileSync(fileURLToPath(catalogUrl), 'utf8')
  } catch (error: unknown) {
    invalidCatalog('$', 'cannot be read', error)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error: unknown) {
    invalidCatalog('$', 'is not valid JSON', error)
  }
  return validateStage2MarketCatalog(parsed)
}

/**
 * Compute the deterministic SHA-256 content digest of one domain pack directory over its pinned base image digest,
 * `cordis.patch.yml`, `image/Dockerfile`, and `eval/manifest.json`.
 * @param packDirectory - absolute filesystem directory of `packages/experimental/pack-<name>`.
 * @param baseImageDigest - pinned `sha256:<64 hex>` digest of the pack's parent environment image.
 * @returns `sha256:<64 hex>` digest.
 * @throws MarketBundleError `MARKET_DIGEST_INVALID` when `baseImageDigest` is not a pinned digest.
 */
export function computePackContentDigest(packDirectory: string, baseImageDigest: string): string {
  const pinnedBase = assertPinnedDigest(baseImageDigest, 'baseImageDigest')
  const patch = normalizeNewlines(readFileSync(join(packDirectory, 'cordis.patch.yml'), 'utf8'))
  const dockerfile = normalizeNewlines(readFileSync(join(packDirectory, 'image', 'Dockerfile'), 'utf8'))
  const manifest = normalizeNewlines(readFileSync(join(packDirectory, 'eval', 'manifest.json'), 'utf8'))
  const hex = createHash('sha256')
    .update(JSON.stringify({ baseImageDigest: pinnedBase, patch, dockerfile, manifest }))
    .digest('hex')
  return `sha256:${hex}`
}

/**
 * Compute the deterministic SHA-256 recipe digest of an environment image directory over its `recipe.json`,
 * `Dockerfile`, and optional `docparse.json`.
 * @param imageDirectory - absolute directory under `packages/experimental/environment-images/images/<name>`.
 * @returns `sha256:<64 hex>` recipe digest.
 */
export function computeImageRecipeDigest(imageDirectory: string): string {
  const recipe = normalizeNewlines(readFileSync(join(imageDirectory, 'recipe.json'), 'utf8'))
  const dockerfile = normalizeNewlines(readFileSync(join(imageDirectory, 'Dockerfile'), 'utf8'))
  const docparsePath = join(imageDirectory, 'docparse.json')
  const docparse = existsSync(docparsePath) ? normalizeNewlines(readFileSync(docparsePath, 'utf8')) : ''
  const hex = createHash('sha256')
    .update(JSON.stringify({ recipe, dockerfile, docparse }))
    .digest('hex')
  return `sha256:${hex}`
}

/** Bundled Stage 2 plugin market catalog loaded synchronously from `market/stage2-catalog.json`. */
export const STAGE2_MARKET_CATALOG: Stage2MarketCatalog = loadStage2MarketCatalog()

/**
 * List Stage 2 market entries, optionally restricted to `'pack'` or `'image'`.
 * @param kind - optional entry kind filter.
 * @param catalog - catalog to read; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns matching entries in catalog order.
 */
export function listStage2MarketEntries(
  kind?: MarketEntryKind,
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): readonly Stage2MarketEntry[] {
  if (kind === 'pack') return catalog.packs
  if (kind === 'image') return catalog.images
  return [...catalog.packs, ...catalog.images]
}

/**
 * Look up a Stage 2 market entry by capability id, short name, or pack npm package name.
 * @param idOrName - capability id (`pack:...` or `environment-image:...`), short name, or package name.
 * @param catalog - catalog to search; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns the matching entry, or `undefined` when unlisted.
 */
export function getStage2MarketEntry(
  idOrName: string,
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): Stage2MarketEntry | undefined {
  const pack = catalog.packs.find(
    entry => entry.id === idOrName || entry.name === idOrName || entry.packageName === idOrName,
  )
  if (pack !== undefined) return pack
  return catalog.images.find(entry => entry.id === idOrName || entry.name === idOrName || entry.ref === idOrName)
}

/**
 * Resolve one Stage 2 domain pack entry or fail loud when unlisted.
 * @param idOrName - pack capability id, short name (`pack-<domain>`), or npm package name.
 * @param catalog - catalog to search; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns the matching pack entry.
 * @throws MarketBundleError `MARKET_ENTRY_NOT_FOUND` when no pack matches.
 */
export function requireStage2PackEntry(
  idOrName: string,
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): Stage2PackMarketEntry {
  const found = catalog.packs.find(
    entry => entry.id === idOrName || entry.name === idOrName || entry.packageName === idOrName,
  )
  if (found === undefined) {
    throw new MarketBundleError(
      `Stage 2 market pack "${idOrName}" is not listed in the catalog.`,
      'MARKET_ENTRY_NOT_FOUND',
      { detail: { pack: idOrName } },
    )
  }
  return found
}

/**
 * Resolve one Stage 2 environment image entry or fail loud when unlisted.
 * @param idOrName - image capability id, short name (`env-core`), or digest-pinned ref.
 * @param catalog - catalog to search; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns the matching image entry.
 * @throws MarketBundleError `MARKET_ENTRY_NOT_FOUND` when no image matches.
 */
export function requireStage2ImageEntry(
  idOrName: string,
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): Stage2ImageMarketEntry {
  const found = catalog.images.find(
    entry => entry.id === idOrName || entry.name === idOrName || entry.ref === idOrName,
  )
  if (found === undefined) {
    throw new MarketBundleError(
      `Stage 2 market image "${idOrName}" is not listed in the catalog.`,
      'MARKET_ENTRY_NOT_FOUND',
      { detail: { image: idOrName } },
    )
  }
  return found
}

function normalizePublisher(publisher: string): string {
  return publisher.startsWith('@') ? publisher.slice(1) : publisher
}

function packPermissionTags(permissions: MarketPermissions): readonly string[] {
  return [
    ...permissions.capabilityTags,
    ...permissions.sensitive.map(action => `sensitive:${action}`),
    ...permissions.never.map(action => `never:${action}`),
  ]
}

/**
 * Convert every Stage 2 domain pack and environment image in the catalog into `capability-catalog` entries.
 * @param catalog - catalog to project; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns entries ordered with packs followed by environment images.
 */
export function toStage2CapabilityEntries(
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): readonly Stage2CapabilityEntry[] {
  const packs: Stage2CapabilityEntry[] = catalog.packs.map(pack => ({
    id: pack.id,
    kind: 'pack',
    name: pack.packageName,
    description: pack.description,
    publisher: normalizePublisher(pack.publisher),
    publisherEvidence: 'catalog',
    version: pack.version,
    digest: pack.digest,
    permissions: packPermissionTags(pack.permissions),
    network: [...pack.permissions.network],
    credentials: [],
    costNotes: `Evaluation costs up to ${String(pack.evaluatorResults.costPerTaskUsd)} USD per task.`,
    evaluator: {
      suite: pack.evaluatorResults.suiteId,
      runId: `${pack.evaluatorResults.suiteId}-baseline-v${pack.evaluatorResults.suiteVersion}`,
      packVersion: pack.version,
      passed: pack.evaluatorResults.passed,
      passRate: pack.evaluatorResults.passRate,
      failures: [],
    },
  }))
  const images: Stage2CapabilityEntry[] = catalog.images.map(image => ({
    id: image.id,
    kind: 'environment-image',
    name: image.name,
    description: image.description,
    publisher: normalizePublisher(image.publisher),
    publisherEvidence: 'catalog',
    version: image.version,
    digest: image.digest,
    permissions: [...image.permissions.capabilityTags],
    network: [...image.permissions.network],
    credentials: [],
    costNotes: '',
  }))
  return [...packs, ...images]
}

/**
 * Build a `CapabilitySource` exposing all Stage 2 domain packs and environment images to `ctx.capabilities`.
 * @param catalog - catalog to expose; defaults to {@link STAGE2_MARKET_CATALOG}.
 * @returns source object accepted by `ctx.capabilities.registerSource(...)`.
 */
export function createStage2MarketCapabilitySource(
  catalog: Stage2MarketCatalog = STAGE2_MARKET_CATALOG,
): Stage2MarketCapabilitySource {
  const entries = toStage2CapabilityEntries(catalog)
  return {
    name: STAGE2_MARKET_CAPABILITY_SOURCE,
    read(signal) {
      signal.throwIfAborted()
      return Promise.resolve({ entries, rejected: [] })
    },
  }
}
