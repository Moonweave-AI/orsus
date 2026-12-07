/**
 * Image recipes: validation, resolved build inputs, and the deterministic catalog entry.
 * @module @moonweaveai/cantilune-experimental-environment-images/recipe
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { invalid, notPinned, schemaFailure } from './errors.ts'
import {
  IMAGE_NAMES,
  IMAGE_PLATFORMS,
  type BasePins,
  type BuildReport,
  type CatalogEntry,
  type ImageCatalog,
  type ImageRecipe,
} from './types.ts'

/** Pattern of a SHA-256 image digest. */
export const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/

const HEX_64 = /^[0-9a-f]{64}$/

/** Key of the helper source hash in {@link BuildReport.contextFiles}; the helper is built from the repository. */
export const HELPER_CONTEXT_KEY = 'helper'

const imageName = z.enum(IMAGE_NAMES)
const platform = z.enum(IMAGE_PLATFORMS)
const absolutePath = z.string().regex(/^\/[^\s]*$/, 'must be an absolute path')

/** Longest settle time a recipe may ask for; the environment service schedules it on a timer. */
const MAX_SETTLE_MS = 60_000

/** Shared by recipes and catalog entries. */
export const lazyServiceSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/),
  argv: z.array(z.string().min(1)).min(1),
  settleMs: z.number().int().positive().max(MAX_SETTLE_MS),
})

const recipeSchema = z.strictObject({
  name: imageName,
  repository: z.string().regex(/^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)+$/),
  version: z.string().min(1),
  dockerfile: z.string().min(1),
  platforms: z.array(platform).min(1),
  sourceDateEpoch: z.number().int().nonnegative(),
  inputs: z.array(z.strictObject({
    arg: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    source: z.union([
      z.strictObject({ kind: z.literal('pin'), key: z.string().min(1) }),
      z.strictObject({ kind: z.literal('catalog'), name: imageName }),
    ]),
  })),
  contextFiles: z.array(z.string().min(1)),
  helper: z.strictObject({ path: absolutePath, integrityPath: absolutePath }),
  tools: z.array(z.strictObject({ name: z.string().min(1), argv: z.array(z.string()).min(1) })).min(1),
  lazyServices: z.array(lazyServiceSchema),
})

const pinsSchema = z.record(
  z.string().min(1),
  z.strictObject({ image: z.string().min(1), digest: z.string().regex(SHA256_DIGEST).nullable() }),
)

const reportSchema = z.strictObject({
  index: z.string(),
  contextFiles: z.record(z.string(), z.string()),
  platforms: z.partialRecord(platform, z.strictObject({
    digest: z.string(),
    sbom: z.strictObject({ path: z.string(), sha256: z.string() }),
  })),
})

/**
 * Validate a parsed recipe document.
 * @param raw - parsed JSON of `recipe.json`.
 * @returns the typed recipe.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for an unknown key, a bad field, or a repeated platform or input.
 */
export function parseRecipe(raw: unknown): ImageRecipe {
  const result = recipeSchema.safeParse(raw)
  if (!result.success) throw schemaFailure('image recipe', result.error)
  const recipe = result.data
  if (new Set(recipe.platforms).size !== recipe.platforms.length) {
    throw invalid(`image recipe ${recipe.name} repeats a platform`)
  }
  if (new Set(recipe.inputs.map(input => input.arg)).size !== recipe.inputs.length) {
    throw invalid(`image recipe ${recipe.name} repeats a build argument`)
  }
  if (new Set(recipe.contextFiles).size !== recipe.contextFiles.length) {
    throw invalid(`image recipe ${recipe.name} repeats a context file`)
  }
  if (recipe.contextFiles.includes(HELPER_CONTEXT_KEY)) {
    throw invalid(`image recipe ${recipe.name} lists "${HELPER_CONTEXT_KEY}" as a context file; the helper is always hashed`)
  }
  if (new Set(recipe.lazyServices.map(service => service.name)).size !== recipe.lazyServices.length) {
    throw invalid(`image recipe ${recipe.name} repeats an on-demand service name`)
  }
  return recipe
}

/**
 * Validate a parsed base pins document.
 * @param raw - parsed JSON of `base-pins.json`.
 * @returns the typed pins; `null` digests stay pending.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for a malformed pin.
 */
export function parseBasePins(raw: unknown): BasePins {
  const result = pinsSchema.safeParse(raw)
  if (!result.success) throw schemaFailure('base pins', result.error)
  return result.data
}

/**
 * Resolve every build input of a recipe to a digest-pinned reference.
 * @param recipe - validated recipe.
 * @param pins - third-party base pins.
 * @param catalog - catalog holding already built parent images.
 * @returns build argument name to `<image>@sha256:<hex>`, ordered as in the recipe.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` when a pin is missing or still pending, or a parent image is not in the catalog.
 */
export function resolveRecipeInputs(
  recipe: ImageRecipe,
  pins: BasePins,
  catalog: ImageCatalog,
): Readonly<Record<string, string>> {
  const resolved: Record<string, string> = {}
  for (const { arg, source } of recipe.inputs) {
    if (source.kind === 'pin') {
      const pin = pins[source.key]
      if (pin === undefined) throw notPinned(`image ${recipe.name}: base pin "${source.key}" is not listed`)
      if (pin.digest === null) throw notPinned(`image ${recipe.name}: base pin "${source.key}" (${pin.image}) has no digest yet`)
      resolved[arg] = `${pin.image.replace(/:[^:/]+$/, '')}@${pin.digest}`
    } else {
      const parent = catalog.images.find(entry => entry.name === source.name)
      if (parent === undefined) throw notPinned(`image ${recipe.name}: parent image ${source.name} is not built`)
      resolved[arg] = parent.ref
    }
  }
  return resolved
}

/**
 * Serialize a JSON value with object keys sorted at every depth.
 * @param value - JSON-compatible value.
 * @returns compact JSON text that does not depend on key insertion order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) => {
    if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) return nested
    return Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : 1)))
  })
}

/**
 * Hash everything that determines the content of a build.
 * @param recipe - validated recipe.
 * @param dockerfile - Dockerfile text.
 * @param inputs - result of {@link resolveRecipeInputs}.
 * @param contextFiles - SHA-256 of the helper sources and of each file of the recipe's `contextFiles`, from the build report.
 * @returns lowercase hex SHA-256.
 */
export function recipeDigest(
  recipe: ImageRecipe,
  dockerfile: string,
  inputs: Readonly<Record<string, string>>,
  contextFiles: Readonly<Record<string, string>>,
): string {
  return createHash('sha256').update(canonicalJson({ recipe, dockerfile, inputs, contextFiles })).digest('hex')
}

/**
 * Reject an SBOM path that is not a normalized relative path inside the catalog directory.
 * @param path - path recorded for an SBOM file.
 * @param where - location text for the error message.
 * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for an absolute path, a Windows drive or backslash path,
 *   or an empty, `.`, or `..` segment.
 */
export function checkSbomPath(path: string, where: string): void {
  const segments = path.split('/')
  if (path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path) || segments.some(segment => segment === '' || segment === '.' || segment === '..')) {
    throw invalid(`${where}: SBOM path "${path}" must be a normalized relative path`)
  }
}

/**
 * Build the catalog entry for a finished build. The same recipe, inputs, and report always give the same entry;
 * the build date comes from the recipe, never from the clock.
 * @param options - recipe, Dockerfile text, resolved inputs, and the report written by the build procedure.
 * @returns the catalog entry.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` for a missing or malformed digest; `ENVIRONMENT_INPUT_INVALID`
 *   when the report lists no platform or one the recipe does not support, its context file hashes differ from what
 *   the recipe needs, or an SBOM record is malformed.
 */
export function buildCatalogEntry(options: {
  readonly recipe: ImageRecipe
  readonly dockerfile: string
  readonly inputs: Readonly<Record<string, string>>
  readonly report: BuildReport
}): CatalogEntry {
  const { recipe, dockerfile, inputs } = options
  const parsed = reportSchema.safeParse(options.report)
  if (!parsed.success) throw schemaFailure(`build report of ${recipe.name}`, parsed.error)
  const report = parsed.data
  if (!SHA256_DIGEST.test(report.index)) throw notPinned(`build report of ${recipe.name}: index digest "${report.index}" is not sha256:<hex>`)
  const reported = Object.keys(report.platforms).sort()
  const unsupported = reported.filter(name => !recipe.platforms.some(supported => supported === name))
  if (reported.length === 0 || unsupported.length > 0) {
    throw invalid(`build report of ${recipe.name} lists ${reported.join(', ') || 'no platform'}; the recipe supports ${recipe.platforms.join(', ')}`)
  }
  const expectedFiles = [HELPER_CONTEXT_KEY, ...recipe.contextFiles].sort()
  if (Object.keys(report.contextFiles).sort().join() !== expectedFiles.join()) {
    throw invalid(`build report of ${recipe.name} hashes ${Object.keys(report.contextFiles).sort().join(', ')}; the recipe needs ${expectedFiles.join(', ')}`)
  }
  for (const [file, hash] of Object.entries(report.contextFiles)) {
    if (!HEX_64.test(hash)) throw invalid(`build report of ${recipe.name}: context file ${file} hash is not lowercase SHA-256`)
  }
  for (const [name, build] of Object.entries(report.platforms)) {
    if (!SHA256_DIGEST.test(build.digest)) throw notPinned(`build report of ${recipe.name}: ${name} digest "${build.digest}" is not sha256:<hex>`)
    if (!HEX_64.test(build.sbom.sha256)) throw invalid(`build report of ${recipe.name}: ${name} SBOM hash is not lowercase SHA-256`)
    checkSbomPath(build.sbom.path, `build report of ${recipe.name}`)
  }
  const platforms: CatalogEntry['platforms'] = Object.fromEntries(
    IMAGE_PLATFORMS.flatMap((name) => {
      const build = report.platforms[name]
      return build === undefined ? [] : [[name, build]]
    }),
  )
  return {
    name: recipe.name,
    ref: `${recipe.repository}@${report.index}`,
    version: recipe.version,
    platforms,
    recipeDigest: recipeDigest(recipe, dockerfile, inputs, report.contextFiles),
    buildDate: new Date(recipe.sourceDateEpoch * 1000).toISOString(),
    lazyServices: recipe.lazyServices,
  }
}
