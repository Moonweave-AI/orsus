/**
 * Environment image catalog (`ctx.environmentImages`): recipes, digest-pinned catalog, SBOM
 * manifest, and the shared per-owner cache plan for `env-core`, `env-gui`, and `env-gpu`.
 * @module @moonweaveai/orsus-experimental-environment-images
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-experimental-evidence'
import type {} from '@moonweaveai/orsus-tools'
import z from '@moonweaveai/schemastery'
import { loadCatalog } from './catalog.ts'
import { mountDocumentEvidence } from './document-evidence.ts'
import { resolveDocumentParsing } from './document-parsing.ts'
import { ImageCatalogService } from './service.ts'
import { IMAGE_NAMES, type CacheConfig, type EnvironmentImageService, type ImageOverrides, type ImagePlatform } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './recipe.ts'
export * from './catalog.ts'
export * from './offline-bundle.ts'
export * from './service.ts'
export * from './document-parsing.ts'
export { mountDocumentEvidence } from './document-evidence.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Digest-pinned environment image catalog and shared cache plan. */
    environmentImages: EnvironmentImageService
  }
}

/** Cordis plugin name. */
export const name = 'environment-images'

/** Services required before `ctx.environmentImages` starts; the catalog is read from a file. */
export const inject: string[] = []

/** Deployment configuration of `@moonweaveai/orsus-experimental-environment-images`. */
export interface Config {
  /** Absolute path of `images.json`; SBOM files are read from its directory. */
  catalogPath: string
  /** Registry prefix joined to catalog references (for example `ghcr.io/moonweave-ai`); empty keeps local `orsus/<name>@sha256:...`. */
  registry: string
  /** Platforms every catalog image must provide; defaults to `['linux/arm64']` to match the shipped catalog. */
  platforms: ImagePlatform[]
  /** Optional per-image digest-pinned reference overrides for custom or local builds. */
  imageOverrides?: ImageOverrides | undefined
  /** Location of the shared per-owner cache volume. */
  cache: CacheConfig
  /** Evidence recording of documents parsed by the `env-docparse-*` images. */
  documentParsing: DocumentParsingConfig
}

/** Settings of the document-parsing evidence hook. */
export interface DocumentParsingConfig {
  /** Name the MCP client plugin gives the document-parsing server; its `parse_document` results are recorded as evidence sources. */
  serverName: string
}

/** Config as written in `cordis.yml`; absent fields receive the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Validated loader configuration schema. */
export const Config: z<ConfigInput, Config> = z.object({
  catalogPath: z.string().required(),
  registry: z.string().default(''),
  platforms: z.array(z.union([z.const('linux/amd64'), z.const('linux/arm64')])).default(['linux/arm64']),
  imageOverrides: z.union([z.dict(z.string().min(1)), z.const(undefined)]),
  cache: z.object({
    volumeName: z.string().default('cache'),
    mountPath: z.string().default('/cache'),
    uvDir: z.string().default('uv'),
    pixiDir: z.string().default('pixi'),
  }).default({ volumeName: 'cache', mountPath: '/cache', uvDir: 'uv', pixiDir: 'pixi' }),
  documentParsing: z.object({
    serverName: z.string().default('docparse'),
  }).default({ serverName: 'docparse' }),
})

const KNOWN_CONFIG_KEYS: readonly string[] = ['catalogPath', 'registry', 'platforms', 'imageOverrides', 'cache', 'documentParsing']
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function validateConfigAtLoad(config: Config): void {
  const unknownKey = Object.keys(config).find(key => !KNOWN_CONFIG_KEYS.includes(key))
  if (unknownKey !== undefined) throw new Error(`environment-images: unknown config key "${unknownKey}"`)
  if (!isAbsolute(config.catalogPath)) throw new Error('environment-images: `catalogPath` must be an absolute path')
  if (
    config.registry !== config.registry.trim()
    || /\s/.test(config.registry)
    || config.registry.includes('://')
    || config.registry.startsWith('/')
    || config.registry.endsWith('/')
  ) {
    throw new Error('environment-images: `registry` must not carry a URL scheme, whitespace, or a leading or trailing slash')
  }
  if (config.platforms.length === 0) throw new Error('environment-images: `platforms` must list at least one platform')
  if (new Set(config.platforms).size !== config.platforms.length) throw new Error('environment-images: `platforms` repeats a platform')
  if (config.imageOverrides !== undefined) {
    for (const key of Object.keys(config.imageOverrides)) {
      if (!(IMAGE_NAMES as readonly string[]).includes(key)) {
        throw new Error(`environment-images: unknown image override "${key}"`)
      }
    }
  }
  const { volumeName, mountPath, uvDir, pixiDir } = config.cache
  if (!SEGMENT.test(volumeName)) throw new Error('environment-images: `cache.volumeName` must be a plain name')
  if (!/^\/[^\s]+$/.test(mountPath) || mountPath.endsWith('/')) throw new Error('environment-images: `cache.mountPath` must be an absolute path without a trailing slash')
  if (!SEGMENT.test(uvDir) || !SEGMENT.test(pixiDir)) throw new Error('environment-images: `cache.uvDir` and `cache.pixiDir` must be single directory names')
  if (uvDir === pixiDir) throw new Error('environment-images: `cache.uvDir` and `cache.pixiDir` must differ')
  resolveDocumentParsing(config.documentParsing.serverName)
}

/**
 * Load and verify the catalog, then mount `ctx.environmentImages`.
 * @param ctx - Host Cordis context.
 * @param config - validated plugin configuration.
 * @throws Error or EnvironmentError when the configuration is invalid, the catalog has an unpinned reference, an
 *   SBOM is missing or altered, or an image lacks a configured platform; nothing registers.
 */
export function apply(ctx: Context, config: Config): void {
  validateConfigAtLoad(config)
  const catalog = loadCatalog(config.catalogPath)
  const service = new ImageCatalogService(catalog, {
    registry: config.registry,
    platforms: config.platforms,
    cache: config.cache,
    ...(config.imageOverrides === undefined ? {} : { imageOverrides: config.imageOverrides }),
  })
  ctx.effect(function* () {
    yield ctx.provide('environmentImages', service)
  }, 'environment-images.service')
  mountDocumentEvidence(ctx, resolveDocumentParsing(config.documentParsing.serverName))
  // The environment service reads on-demand services and default image refs from the catalog when mounted, in either order.
  void ctx.inject(['environments'], (scope) => {
    scope.effect(() => [
      scope.environments.registerLazyServiceSource(service),
      scope.environments.registerDefaultImageSource(service),
    ])
  })
}
