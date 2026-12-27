/**
 * Catalog service: digest-pinned image resolution and the shared cache plan.
 * @module @moonweaveai/orsus-experimental-environment-images/service
 */

import { ImageRef, isDigestPinnedImageRef, type EnvironmentLazyServiceSource } from '@moonweaveai/orsus-experimental-environment'
import { managedGui } from './managed-gui.ts'
import { sbomManifest } from './catalog.ts'
import { invalid, notPinned } from './errors.ts'
import { assertNonPlaceholderDigest } from './recipe.ts'
import type { EnvironmentLazyService } from '@moonweaveai/orsus-experimental-environment/types'
import {
  hostImagePlatform,
  type CacheConfig,
  type CachePlan,
  type CatalogEntry,
  type EnvironmentImageService,
  type ImageCatalog,
  type ImageName,
  type ImageOverrides,
  type ImagePlatform,
  type ResolvedImage,
  type SbomManifestRow,
} from './types.ts'

/** Validated settings of {@link ImageCatalogService}. */
export interface ImageServiceSettings {
  /** Registry prefix joined to catalog references; empty for local or Docker Hub style names. */
  readonly registry: string
  /** Platforms every catalog image must provide; the first is the default. */
  readonly platforms: readonly ImagePlatform[]
  /** Cache location. */
  readonly cache: CacheConfig
  /** Optional per-image digest-pinned reference overrides (for local or custom builds). */
  readonly imageOverrides?: ImageOverrides | undefined
}

/** Read-only {@link EnvironmentImageService} over a validated catalog. */
export class ImageCatalogService implements EnvironmentImageService, EnvironmentLazyServiceSource {
  readonly #catalog: ImageCatalog
  readonly #settings: ImageServiceSettings
  readonly #overrides: ReadonlyMap<ImageName, ImageRef>

  /**
   * @param catalog - validated catalog.
   * @param settings - validated settings.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when a catalog image lacks a configured platform,
   *   or `IMAGE_NOT_PINNED` for an unpinned override.
   */
  constructor(catalog: ImageCatalog, settings: ImageServiceSettings) {
    for (const entry of catalog.images) {
      const missing = settings.platforms.filter(platform => entry.platforms[platform] === undefined)
      if (missing.length > 0) throw invalid(`image ${entry.name} has no ${missing.join(', ')} variant but the configuration requires it`)
    }
    const overrides = new Map<ImageName, ImageRef>()
    for (const [imageName, rawRef] of Object.entries(settings.imageOverrides ?? {})) {
      if (!isDigestPinnedImageRef(rawRef)) {
        throw notPinned(`image override for ${imageName} "${rawRef}" is not digest-pinned (<repository>@sha256:<hex>)`)
      }
      assertNonPlaceholderDigest(rawRef.slice(rawRef.indexOf('@') + 1), `image override for ${imageName}`)
      overrides.set(imageName as ImageName, ImageRef(rawRef))
    }
    this.#catalog = catalog
    this.#settings = settings
    this.#overrides = overrides
  }

  resolve(name: ImageName, platform: ImagePlatform = this.#settings.platforms[0] as ImagePlatform): ResolvedImage {
    const entry = this.#catalog.images.find(candidate => candidate.name === name)
    if (entry === undefined) throw invalid(`image ${name} is not in the catalog; build it and record it in images.json`)
    const overridden = this.#overrides.get(name)
    if (overridden !== undefined) {
      return { name, platform, ref: overridden, platformRef: overridden, entry }
    }
    const build = entry.platforms[platform]
    if (build === undefined || !this.#settings.platforms.includes(platform)) {
      throw invalid(`platform ${platform} is not available for ${name}; configured: ${this.#settings.platforms.join(', ')}`)
    }
    if (platform === managedGui.platform && this.#settings.registry === '' && entry.ref === managedGui.catalogRef) {
      const ref = ImageRef(managedGui.ref)
      return { name, platform, ref, platformRef: ImageRef(managedGui.platformRef), entry }
    }
    const repository = entry.ref.slice(0, entry.ref.indexOf('@'))
    const prefix = this.#settings.registry === '' ? '' : `${this.#settings.registry}/`
    return {
      name,
      platform,
      ref: ImageRef(`${prefix}${entry.ref}`),
      platformRef: ImageRef(`${prefix}${repository}@${build.digest}`),
      entry,
    }
  }

  defaultImageRef(profile: 'gui' | 'core' = 'gui', platform?: ImagePlatform): ImageRef | undefined {
    const targetName: ImageName = profile === 'core' ? 'env-core' : 'env-gui'
    const overridden = this.#overrides.get(targetName)
    if (overridden !== undefined) return overridden
    const entry = this.#catalog.images.find(candidate => candidate.name === targetName)
    if (entry === undefined) return undefined
    const preferred = platform ?? hostImagePlatform()
    const chosen = this.#settings.platforms.includes(preferred) && entry.platforms[preferred] !== undefined
      ? preferred
      : this.#settings.platforms[0]
    if (chosen === undefined || entry.platforms[chosen] === undefined) return undefined
    return this.resolve(targetName, chosen).ref
  }

  lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[] {
    for (const entry of this.#catalog.images) {
      if (entry.ref === managedGui.catalogRef) {
        if (image === managedGui.ref || image === managedGui.platformRef) {
          const desktop = entry.lazyServices.find(service => service.name === 'desktop')
          if (desktop === undefined || desktop.argv.at(-1) !== 'xfce4-session') throw invalid('managed GUI requires the Xfce desktop')
          return [...entry.lazyServices, {
            name: 'desktop-web',
            argv: [...desktop.argv.slice(0, -1), '/usr/local/bin/orsus-web', '--first-run'],
            settleMs: desktop.settleMs,
          }]
        }
        if (managedGui.previousRefs.some(ref => ref === image)) return entry.lazyServices
      }
      const overridden = this.#overrides.get(entry.name)
      if (overridden === image) return entry.lazyServices
      const refs = [entry.ref, ...Object.values(entry.platforms).map(build => `${entry.ref.slice(0, entry.ref.indexOf('@'))}@${build.digest}`)]
      if (refs.some(ref => this.#prefixed(ref) === image)) return entry.lazyServices
    }
    return []
  }

  #prefixed(ref: string): string {
    return this.#settings.registry === '' ? ref : `${this.#settings.registry}/${ref}`
  }

  list(): readonly CatalogEntry[] {
    return this.#catalog.images
  }

  cachePlan(): CachePlan {
    const { volumeName, mountPath, uvDir, pixiDir } = this.#settings.cache
    return {
      volume: { name: volumeName, mountPath, readOnly: false, scope: 'owner' },
      env: {
        UV_CACHE_DIR: `${mountPath}/${uvDir}`,
        PIXI_CACHE_DIR: `${mountPath}/${pixiDir}`,
      },
    }
  }

  sbomManifest(): readonly SbomManifestRow[] {
    return sbomManifest(this.#catalog)
  }
}
