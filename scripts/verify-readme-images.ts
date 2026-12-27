/**
 * Require every local picture of the root READMEs to suit both GitHub themes:
 * a `<picture>` with a light and a dark file of the same pixel size, or an entry
 * in {@link BOTH_BACKGROUNDS}. Screen recordings and stills that sit directly in
 * `docs/assets/readme` must also be dark in the dark file and light in the light one.
 *
 * GitHub applies a reader's chosen theme by rewriting each `<source>` whose
 * `media` contains `prefers-color-scheme: light` or `prefers-color-scheme: dark`
 * to match always or never, so every source names a scheme in exactly that form.
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { posix, resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '..')

/** Decoded pixels of one frame, row by row. */
interface Pixels {
  data: Uint8Array
  info: { width: number; height: number; channels: number }
}

/** The part of the `sharp` API this check reads. */
type Sharp = (file: string, options?: { page: number }) => {
  metadata(): Promise<{ width: number; height: number; pages?: number; pageHeight?: number }>
  removeAlpha(): { raw(): { toBuffer(options: { resolveWithObject: true }): Promise<Pixels> } }
}

/** Single-version pictures that read well on white and on GitHub's dark background. */
export const BOTH_BACKGROUNDS: ReadonlyArray<{ path: RegExp; reason: string }> = [
  { path: /^docs\/assets\/readme\/team\/section-[1-8]\.webp$/, reason: 'transparent divider drawn in half-transparent colour' },
  { path: /^docs\/assets\/readme\/team\/everyone\.webp$/, reason: 'transparent figures without a background' },
  { path: /^docs\/assets\/readme\/team\/get-(?:macos|windows|linux)\.png$/, reason: 'filled button with its own white lettering' },
]

/** Highest mean luminance (0 to 255) of a dark file, and lowest of a light file. */
const DARK_CEILING = 100
const LIGHT_FLOOR = 160

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i
const SCHEME = /prefers-color-scheme: (light|dark)/

/** One broken rule, attributed to a README line. */
export interface Violation {
  line: number
  path: string
  reason: string
}

interface Pair {
  line: number
  light: string
  dark: string
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
}

/** Blank fenced and inline code, keeping line numbers. */
function withoutCode(source: string): string {
  return source.replace(/^(`{3,}|~{3,})[\s\S]*?^\1|`[^`\n]*`/gm, match => match.replace(/[^\n]/g, ''))
}

function collect(source: string): { pairs: Pair[]; violations: Violation[] } {
  const pairs: Pair[] = []
  const violations: Violation[] = []
  let rest = withoutCode(source)
  const lineAt = (index: number): number => rest.slice(0, index).split('\n').length
  const single = (path: string, line: number): void => {
    if (!EXTERNAL.test(path) && !BOTH_BACKGROUNDS.some(entry => entry.path.test(posix.normalize(path)))) {
      violations.push({ line, path, reason: 'has no dark version: wrap it in <picture> or list it in BOTH_BACKGROUNDS with a reason' })
    }
  }
  rest = rest.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/g, (block: string, offset: number) => {
    const line = lineAt(offset)
    const fallback = attribute(/<img\b[^>]*>/.exec(block)?.[0] ?? '', 'src')
    const sources = [...block.matchAll(/<source\b[^>]*>/g)].map(([tag]) => {
      const media = attribute(tag, 'media') ?? ''
      return { path: attribute(tag, 'srcset') ?? '', scheme: SCHEME.exec(media)?.[1], condition: media.replace(SCHEME, '').replace(/\(\)| and /g, '') }
    })
    if (fallback !== undefined && !EXTERNAL.test(fallback)) {
      for (const source of sources.filter(item => item.scheme === undefined)) {
        violations.push({ line, path: source.path, reason: 'its <source> media must contain "prefers-color-scheme: light" or "prefers-color-scheme: dark"' })
      }
      const dark = sources.filter(item => item.scheme === 'dark')
      if (dark.length === 0) single(fallback, line)
      for (const item of dark) {
        const light = sources.find(other => other.scheme === 'light' && other.condition === item.condition)?.path ?? fallback
        pairs.push({ line, light, dark: item.path })
      }
    }
    return block.replace(/[^\n]/g, '')
  })
  for (const match of rest.matchAll(/<img\b[^>]*>|!\[[^\]]*\]\(([^)\s]+)[^)]*\)/g)) {
    const path = match[1] ?? attribute(match[0], 'src')
    if (path !== undefined) single(path, lineAt(match.index))
  }
  return { pairs, violations }
}

/** Mean luminance of the whole picture and of its outer two percent, over the first, middle and last frame. */
async function brightness(sharp: Sharp, file: string): Promise<{ whole: number; edge: number }[]> {
  const pages = (await sharp(file).metadata()).pages ?? 1
  const frames = [...new Set([0, Math.floor(pages / 2), pages - 1])]
  return await Promise.all(frames.map(async (page) => {
    const { data, info } = await sharp(file, { page }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const margin = Math.max(1, Math.round(Math.min(info.width, info.height) * 0.02))
    let whole = 0
    let edge = 0
    let edgePixels = 0
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        const at = (y * info.width + x) * info.channels
        const value = 0.2126 * (data[at] ?? 0) + 0.7152 * (data[at + 1] ?? 0) + 0.0722 * (data[at + 2] ?? 0)
        whole += value
        if (x < margin || y < margin || x >= info.width - margin || y >= info.height - margin) {
          edge += value
          edgePixels++
        }
      }
    }
    return { whole: whole / (info.width * info.height), edge: edge / edgePixels }
  }))
}

/**
 * Check the pictures of one README.
 * @param root - repository root that the README's relative picture paths start from.
 * @param readme - README path relative to `root`.
 * @returns every broken rule, in document order per rule group.
 */
export async function findViolations(root: string, readme: string): Promise<Violation[]> {
  const load = createRequire(resolve(repositoryRoot, 'packages/attachment/attachment-local/package.json'))
  const sharp = load('sharp') as Sharp
  const { pairs, violations } = collect(readFileSync(resolve(root, readme), 'utf8'))
  for (const { line, light, dark } of pairs) {
    const missing = [light, dark].filter(path => !existsSync(resolve(root, path)))
    if (missing.length > 0) {
      violations.push(...missing.map(path => ({ line, path, reason: 'file does not exist' })))
      continue
    }
    const [lightSize, darkSize] = await Promise.all([light, dark].map(async (path) => {
      const { width, height, pageHeight } = await sharp(resolve(root, path)).metadata()
      return `${width}x${pageHeight ?? height}`
    }))
    if (lightSize !== darkSize) violations.push({ line, path: dark, reason: `is ${darkSize}, its light version is ${lightSize}` })
    for (const [path, theme] of [[light, 'light'], [dark, 'dark']] as const) {
      if (!/^docs\/assets\/readme\/[^/]+\.(?:png|webp)$/.test(posix.normalize(path))) continue
      const values = await brightness(sharp, resolve(root, path))
      const fits = values.every(({ whole, edge }) => theme === 'dark'
        ? whole <= DARK_CEILING && edge <= DARK_CEILING
        : whole >= LIGHT_FLOOR && edge >= LIGHT_FLOOR)
      const measured = values.map(({ whole, edge }) => `${Math.round(whole)}/${Math.round(edge)}`).join(', ')
      if (!fits) violations.push({ line, path, reason: `is not ${theme}: ${measured} (whole/edge luminance)` })
    }
  }
  return violations
}

async function main(): Promise<void> {
  const readmes = ['README.md', 'README.zh.md']
  const found = (await Promise.all(readmes.map(async readme =>
    (await findViolations(repositoryRoot, readme)).map(violation => ({ readme, ...violation }))))).flat()
  if (found.length === 0) {
    console.log(`verify-readme-images: ${readmes.length} file(s) checked, every local picture suits both themes.`)
    return
  }
  console.error('verify-readme-images: pictures that do not suit both themes:')
  for (const violation of found) console.error(`  ${violation.readme}:${violation.line}  ${violation.path} ${violation.reason}`)
  process.exitCode = 1
}

if (import.meta.main) void main()
