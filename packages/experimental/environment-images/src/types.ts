/**
 * Types of the environment image recipes, catalog, SBOM manifest, and cache plan.
 * @module @moonweaveai/orsus-experimental-environment-images/types
 */

import type { ImageRef } from '@moonweaveai/orsus-experimental-environment'
import type { EnvironmentLazyService, EnvironmentVolumeSpec } from '@moonweaveai/orsus-experimental-environment/types'

/** Platforms every image is built for. */
export const IMAGE_PLATFORMS = ['linux/amd64', 'linux/arm64'] as const

/** OCI platform an image variant runs on. */
export type ImagePlatform = (typeof IMAGE_PLATFORMS)[number]

/**
 * Names of the images this package publishes: the three base images and the document-parsing layers. A layer is declared by
 * a recipe; it is in the catalog only after a build report exists, so `env-docparse-olmocr` (GPU) stays declared.
 */
export const IMAGE_NAMES = [
  'env-core',
  'env-gui',
  'env-gpu',
  'env-docparse-grobid',
  'env-docparse-docling',
  'env-docparse-mineru',
  'env-docparse-olmocr',
] as const

/** Short name of a published image. */
export type ImageName = (typeof IMAGE_NAMES)[number]

/** One command the smoke test runs inside the image; exit status 0 means the tool works. */
export interface ImageTool {
  /** Tool name reported by the smoke test. */
  readonly name: string
  /** Command and arguments executed directly, without a shell unless `argv[0]` is one. */
  readonly argv: readonly string[]
}

/** Build input resolved to a digest-pinned image reference and passed as a Dockerfile `ARG`. */
export interface RecipeInput {
  /** Dockerfile `ARG` that receives the reference. */
  readonly arg: string
  /** A third-party base listed in the base pins file, or another image of this catalog that must be built first. */
  readonly source:
    | { readonly kind: 'pin'; readonly key: string }
    | { readonly kind: 'catalog'; readonly name: ImageName }
}

/** Declarative build recipe of one image; the Dockerfile lives beside it. */
export interface ImageRecipe {
  /** Short image name. */
  readonly name: ImageName
  /** Repository path without registry, for example `orsus/env-core`. */
  readonly repository: string
  /** Release label stored in the catalog; never used to select an image. */
  readonly version: string
  /** Dockerfile path relative to the recipe directory. */
  readonly dockerfile: string
  /** Platforms the image supports; a build may cover a non-empty subset of them. */
  readonly platforms: readonly ImagePlatform[]
  /** Seconds since the epoch exported as `SOURCE_DATE_EPOCH`; also fixes the catalog build date. */
  readonly sourceDateEpoch: number
  /** Digest-pinned build inputs. */
  readonly inputs: readonly RecipeInput[]
  /** Files of the build context, relative to the recipe directory, whose content the Dockerfile copies into the image. */
  readonly contextFiles: readonly string[]
  /** Where the remote helper is installed and where its SHA-256 file lives inside the image. */
  readonly helper: { readonly path: string; readonly integrityPath: string }
  /** Tools the smoke test runs. */
  readonly tools: readonly ImageTool[]
  /** Processes installed but not started: the environment service starts them on first use and stops them when idle, in this order. */
  readonly lazyServices: readonly EnvironmentLazyService[]
}

/** One third-party base image pin; a `null` digest means the Lead has not pinned it yet. */
export interface BasePin {
  /** Image name with its human-readable tag, for example `docker.io/library/debian:bookworm-slim`. */
  readonly image: string
  /** Multi-architecture index digest, or `null` while pending. */
  readonly digest: string | null
}

/** Base pins keyed by the names that recipe inputs use. */
export type BasePins = Readonly<Record<string, BasePin>>

/** SBOM file recorded for one platform variant. */
export interface SbomRecord {
  /** Path relative to the catalog directory. */
  readonly path: string
  /** SHA-256 of the SBOM file bytes, lowercase hex. */
  readonly sha256: string
}

/** Digest and SBOM of one platform variant. */
export interface PlatformBuild {
  /** Manifest digest of the platform image, `sha256:<hex>`. */
  readonly digest: string
  /** Syft SBOM for this variant. */
  readonly sbom: SbomRecord
}

/** Result of one multi-architecture build, as written by the build procedure. */
export interface BuildReport {
  /** Digest of the multi-architecture index, `sha256:<hex>`. */
  readonly index: string
  /** Variants by platform; a non-empty subset of the recipe platforms. */
  readonly platforms: Readonly<Partial<Record<ImagePlatform, PlatformBuild>>>
  /**
   * SHA-256 (lowercase hex) of the helper sources under the key `helper` (blob ids of every committed file outside the
   * images directory) and of each recipe context file under its path.
   */
  readonly contextFiles: Readonly<Record<string, string>>
}

/** Catalog entry of one built image. */
export interface CatalogEntry {
  /** Short image name. */
  readonly name: ImageName
  /** Digest-pinned reference of the multi-architecture index, `<repository>@sha256:<hex>`. */
  readonly ref: string
  /** Release label. */
  readonly version: string
  /** Variants by platform. */
  readonly platforms: Readonly<Partial<Record<ImagePlatform, PlatformBuild>>>
  /** SHA-256 over the recipe, Dockerfile, resolved inputs, and context file hashes that produced this image. */
  readonly recipeDigest: string
  /** UTC build date derived from the recipe's `sourceDateEpoch`. */
  readonly buildDate: string
  /** On-demand services the image declares, copied from its recipe. */
  readonly lazyServices: readonly EnvironmentLazyService[]
}

/** Contents of `images.json`. */
export interface ImageCatalog {
  /** Catalog format version. */
  readonly version: 1
  /** Built images, ordered by name. */
  readonly images: readonly CatalogEntry[]
}

/** One row of the SBOM manifest. */
export interface SbomManifestRow {
  /** Short image name. */
  readonly image: ImageName
  /** Platform of the SBOM. */
  readonly platform: ImagePlatform
  /** SBOM path relative to the catalog directory. */
  readonly path: string
  /** SBOM SHA-256. */
  readonly sha256: string
}

/** Cache location settings. */
export interface CacheConfig {
  /** Logical name of the per-owner cache volume; the environment service appends the owner suffix at provision. */
  readonly volumeName: string
  /** Absolute mount path inside the environment. */
  readonly mountPath: string
  /** Subdirectory of the mount used by `uv`. */
  readonly uvDir: string
  /** Subdirectory of the mount used by `pixi`. */
  readonly pixiDir: string
}

/** Volume and environment variables that give an environment the shared cache. */
export interface CachePlan {
  /** Volume to add to the environment request; its scope is `owner`, so all environments of one owner mount one volume. */
  readonly volume: EnvironmentVolumeSpec
  /** Variables the provider sets in the environment so `uv` and `pixi` use the volume. */
  readonly env: Readonly<Record<string, string>>
}

/** Image chosen for one platform. */
export interface ResolvedImage {
  /** Short image name. */
  readonly name: ImageName
  /** Platform the reference was resolved for. */
  readonly platform: ImagePlatform
  /** Digest-pinned reference selected for this platform, including release and configured overrides. */
  readonly ref: ImageRef
  /** Digest-pinned reference of the platform variant itself. */
  readonly platformRef: ImageRef
  /** Base catalog entry. Its SBOM covers the catalog digest only, even when the selected reference differs. */
  readonly entry: CatalogEntry
}

/**
 * Map a Node.js CPU architecture string to the corresponding OCI image platform.
 * @param arch - CPU architecture (defaults to `process.arch`).
 * @returns `'linux/arm64'` on ARM64 hosts and `'linux/amd64'` elsewhere.
 */
export function hostImagePlatform(arch: string = process.arch): ImagePlatform {
  return arch === 'arm64' ? 'linux/arm64' : 'linux/amd64'
}

/** Optional per-image digest-pinned reference overrides applied ahead of `images.json`. */
export type ImageOverrides = Readonly<Partial<Record<ImageName, string>>>

/** Read API over the validated catalog that environment providers consume. */
export interface EnvironmentImageService {
  /**
   * Resolve an image to digest-pinned references.
   * @param name - short image name.
   * @param platform - requested platform; defaults to the first configured platform.
   * @returns the pinned references and catalog entry.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` for an unknown image, an unconfigured platform, or a platform the entry lacks.
   */
  resolve(name: ImageName, platform?: ImagePlatform): ResolvedImage
  /**
   * Return the default digest-pinned image reference for a logical profile (`'gui'` resolves `'env-gui'`, `'core'` resolves `'env-core'`).
   * Honors configured `imageOverrides` when present and selects the matching host platform variant when available.
   * @param profile - requested image profile; defaults to `'gui'`.
   * @param platform - optional target platform override.
   * @returns the digest-pinned reference, or `undefined` when the requested image is absent from the catalog.
   */
  defaultImageRef(profile?: 'gui' | 'core', platform?: ImagePlatform): ImageRef | undefined
  /**
   * List the on-demand services of an image, matched by its multi-architecture, platform, or overridden reference.
   * @param image - digest-pinned image reference of an environment.
   * @returns the services in start order; empty for an image outside the catalog or one that declares none.
   */
  lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[]
  /**
   * List built images.
   * @returns catalog entries ordered by name.
   */
  list(): readonly CatalogEntry[]
  /**
   * Describe the cache shared by the environments of one owner.
   * @returns the owner-scoped volume to put in the environment request and the variables to apply.
   */
  cachePlan(): CachePlan
  /**
   * List every SBOM of the catalog.
   * @returns rows ordered by image then platform.
   */
  sbomManifest(): readonly SbomManifestRow[]
}
