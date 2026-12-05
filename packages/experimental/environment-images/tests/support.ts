import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  IMAGE_NAMES,
  parseBasePins,
  parseRecipe,
  type BasePins,
  type BuildReport,
  type ImageName,
  type ImagePlatform,
  type ImageRecipe,
} from '../src/index.ts'

export const IMAGES_DIR = fileURLToPath(new URL('../images/', import.meta.url))

/** Deterministic synthetic digest; test-only, never a real image digest. */
export function fakeDigest(label: string): string {
  return `sha256:${createHash('sha256').update(label).digest('hex')}`
}

export function fakeHex(label: string): string {
  return fakeDigest(label).slice('sha256:'.length)
}

export interface ShippedRecipe {
  readonly recipe: ImageRecipe
  readonly dockerfile: string
}

export function shippedRecipes(): Record<ImageName, ShippedRecipe> {
  const entries = IMAGE_NAMES.map((name) => {
    const recipe = parseRecipe(JSON.parse(readFileSync(`${IMAGES_DIR}${name}/recipe.json`, 'utf8')))
    return [name, { recipe, dockerfile: readFileSync(`${IMAGES_DIR}${name}/${recipe.dockerfile}`, 'utf8') }] as const
  })
  return Object.fromEntries(entries) as Record<ImageName, ShippedRecipe>
}

export function shippedPins(): BasePins {
  return parseBasePins(JSON.parse(readFileSync(`${IMAGES_DIR}base-pins.json`, 'utf8')))
}

/** The shipped pins with every pending digest replaced by a synthetic one. */
export function pinnedPins(salt = ''): BasePins {
  return Object.fromEntries(
    Object.entries(shippedPins()).map(([key, pin]) => [key, { image: pin.image, digest: fakeDigest(`${salt}pin:${key}`) }]),
  )
}

export function fakeReport(recipe: ImageRecipe, salt = ''): BuildReport {
  return {
    index: fakeDigest(`${salt}index:${recipe.name}`),
    contextFiles: Object.fromEntries(['helper', ...recipe.contextFiles].map(file => [file, fakeHex(`${salt}file:${file}`)])),
    platforms: Object.fromEntries(recipe.platforms.map((platform: ImagePlatform) => [platform, {
      digest: fakeDigest(`${salt}${recipe.name}:${platform}`),
      sbom: {
        path: `sbom/${recipe.name}/${platform.replace('/', '-')}.spdx.json`,
        sha256: fakeHex(`${salt}sbom:${recipe.name}:${platform}`),
      },
    }])),
  }
}

export function committedReportNames(): string[] {
  // Git does not keep the empty reports directory before the first image build.
  if (!existsSync(`${IMAGES_DIR}reports`)) return []
  return readdirSync(`${IMAGES_DIR}reports`).filter(file => file.endsWith('.json')).map(file => file.slice(0, -'.json'.length))
}

/**
 * Name the process that remains after a service command runs: a leading `env` with its `VAR=value` arguments execs the
 * program that follows, so no `env` process exists once the service is up.
 * @param argv - program and arguments of a lazy service.
 * @returns the base name of the program the service runs.
 */
export function serviceProcessName(argv: readonly string[]): string {
  let start = argv[0] === 'env' ? 1 : 0
  if (start === 1) while (/^[A-Za-z_]\w*=/u.test(argv[start] ?? '')) start += 1
  return (argv[start] as string).split('/').pop() as string
}
