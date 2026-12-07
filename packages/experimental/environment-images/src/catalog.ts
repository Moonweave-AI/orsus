/**
 * Catalog validation, SBOM manifest, and loading `images.json` with its SBOM files.
 * @module @moonweaveai/cantilune-experimental-environment-images/catalog
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { invalid, notPinned, schemaFailure } from './errors.ts'
import { checkSbomPath, lazyServiceSchema, SHA256_DIGEST } from './recipe.ts'
import { IMAGE_NAMES, IMAGE_PLATFORMS, type ImageCatalog, type SbomManifestRow } from './types.ts'

const REF_PATTERN = /^([^\s@]+)@(sha256:[0-9a-f]{64})$/

// Digest and ref are plain strings here so `parseCatalog` can report an unpinned
// tag as IMAGE_NOT_PINNED instead of a generic schema failure.
const catalogSchema = z.strictObject({
  version: z.literal(1),
  images: z.array(z.strictObject({
    name: z.enum(IMAGE_NAMES),
    ref: z.string().min(1),
    version: z.string().min(1),
    platforms: z.partialRecord(z.enum(IMAGE_PLATFORMS), z.strictObject({
      digest: z.string(),
      sbom: z.strictObject({ path: z.string().min(1), sha256: z.string() }),
    })),
    recipeDigest: z.string().regex(/^[0-9a-f]{64}$/),
    buildDate: z.iso.datetime(),
    lazyServices: z.array(lazyServiceSchema).default([]),
  })),
})

/**
 * Validate a parsed `images.json`.
 * @param raw - parsed JSON document.
 * @returns the typed catalog with images ordered by name.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` when an entry reference or platform digest is not `sha256` pinned;
 *   `ENVIRONMENT_INPUT_INVALID` for any other schema failure, a repeated image, or an entry without platforms.
 */
export function parseCatalog(raw: unknown): ImageCatalog {
  const result = catalogSchema.safeParse(raw)
  if (!result.success) throw schemaFailure('image catalog', result.error)
  const names = new Set<string>()
  for (const entry of result.data.images) {
    if (names.has(entry.name)) throw invalid(`image catalog lists ${entry.name} twice`)
    names.add(entry.name)
    if (!REF_PATTERN.test(entry.ref)) throw notPinned(`image catalog: ${entry.name} reference "${entry.ref}" is not <repository>@sha256:<hex>`)
    const platforms = Object.entries(entry.platforms)
    if (platforms.length === 0) throw invalid(`image catalog: ${entry.name} lists no platform`)
    for (const [platform, build] of platforms) {
      if (!SHA256_DIGEST.test(build.digest)) throw notPinned(`image catalog: ${entry.name} ${platform} digest "${build.digest}" is not sha256:<hex>`)
      if (!/^[0-9a-f]{64}$/.test(build.sbom.sha256)) throw invalid(`image catalog: ${entry.name} ${platform} SBOM hash is not lowercase SHA-256`)
      checkSbomPath(build.sbom.path, `image catalog ${entry.name} ${platform}`)
    }
  }
  return { version: 1, images: [...result.data.images].sort((a, b) => (a.name < b.name ? -1 : 1)) }
}

/**
 * List every SBOM of a catalog in a stable order.
 * @param catalog - validated catalog.
 * @returns rows ordered by image name then platform.
 */
export function sbomManifest(catalog: ImageCatalog): readonly SbomManifestRow[] {
  const rows: SbomManifestRow[] = []
  for (const entry of catalog.images) {
    for (const platform of IMAGE_PLATFORMS) {
      const build = entry.platforms[platform]
      if (build !== undefined) rows.push({ image: entry.name, platform, path: build.sbom.path, sha256: build.sbom.sha256 })
    }
  }
  return rows.sort((a, b) => (a.image + a.platform < b.image + b.platform ? -1 : 1))
}

/** Reads a file for catalog loading; replaceable so tests need no disk. */
export type CatalogFileReader = (path: string) => Uint8Array

/**
 * Load `images.json` and verify every SBOM file next to it against its recorded hash.
 * @param catalogPath - absolute path of `images.json`; SBOM paths are relative to its directory.
 * @param read - file reader; defaults to the local filesystem.
 * @returns the validated catalog.
 * @throws EnvironmentError `IMAGE_NOT_PINNED` for unpinned references; `ENVIRONMENT_INPUT_INVALID` for
 *   unreadable or malformed JSON, a missing SBOM, or an SBOM whose bytes differ from the recorded hash.
 */
export function loadCatalog(catalogPath: string, read: CatalogFileReader = path => readFileSync(path)): ImageCatalog {
  let raw: unknown
  try {
    raw = JSON.parse(Buffer.from(read(catalogPath)).toString('utf8'))
  } catch (error: unknown) {
    throw invalid(`image catalog ${catalogPath} cannot be read as JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  const catalog = parseCatalog(raw)
  for (const row of sbomManifest(catalog)) {
    const sbomPath = resolve(dirname(catalogPath), row.path)
    let bytes: Uint8Array
    try {
      bytes = read(sbomPath)
    } catch (error: unknown) {
      throw invalid(`image catalog: SBOM ${row.path} of ${row.image} ${row.platform} cannot be read: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
      throw invalid(`image catalog: SBOM ${row.path} of ${row.image} ${row.platform} does not match its recorded SHA-256`)
    }
  }
  return catalog
}
