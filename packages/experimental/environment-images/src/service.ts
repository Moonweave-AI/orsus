/**
 * Catalog service: digest-pinned image resolution and the shared cache plan.
 * @module @moonweaveai/cantilune-experimental-environment-images/service
 */

import { ImageRef, type EnvironmentLazyServiceSource } from '@moonweaveai/cantilune-experimental-environment'
import { sbomManifest } from './catalog.ts'
import { invalid } from './errors.ts'
import type { EnvironmentLazyService } from '@moonweaveai/cantilune-experimental-environment/types'
import type {
  CacheConfig,
  CachePlan,
  CatalogEntry,
  EnvironmentImageService,
  ImageCatalog,
  ImageName,
  ImagePlatform,
  ResolvedImage,
  SbomManifestRow,
} from './types.ts'

/** Validated settings of {@link ImageCatalogService}. */
export interface ImageServiceSettings {
  /** Registry prefix joined to catalog references; empty for local or Docker Hub style names. */
  readonly registry: string
  /** Platforms every catalog image must provide; the first is the default. */
  readonly platforms: readonly ImagePlatform[]
  /** Cache location. */
  readonly cache: CacheConfig
}

/** Read-only {@link EnvironmentImageService} over a validated catalog. */
export class ImageCatalogService implements EnvironmentImageService, EnvironmentLazyServiceSource {
  readonly #catalog: ImageCatalog
  readonly #settings: ImageServiceSettings

  /**
   * @param catalog - validated catalog.
   * @param settings - validated settings.
   * @throws EnvironmentError `ENVIRONMENT_INPUT_INVALID` when a catalog image lacks a configured platform.
   */
  constructor(catalog: ImageCatalog, settings: ImageServiceSettings) {
    for (const entry of catalog.images) {
      const missing = settings.platforms.filter(platform => entry.platforms[platform] === undefined)
      if (missing.length > 0) throw invalid(`image ${entry.name} has no ${missing.join(', ')} variant but the configuration requires it`)
    }
    this.#catalog = catalog
    this.#settings = settings
  }

  resolve(name: ImageName, platform: ImagePlatform = this.#settings.platforms[0] as ImagePlatform): ResolvedImage {
    const entry = this.#catalog.images.find(candidate => candidate.name === name)
    if (entry === undefined) throw invalid(`image ${name} is not in the catalog; build it and record it in images.json`)
    const build = entry.platforms[platform]
    if (build === undefined || !this.#settings.platforms.includes(platform)) {
      throw invalid(`platform ${platform} is not available for ${name}; configured: ${this.#settings.platforms.join(', ')}`)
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

  lazyServicesOf(image: ImageRef): readonly EnvironmentLazyService[] {
    for (const entry of this.#catalog.images) {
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
