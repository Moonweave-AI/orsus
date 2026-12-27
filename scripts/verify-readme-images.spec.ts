/** Acceptance and rejection cases for each rule of `verify-readme-images`. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findViolations } from './verify-readme-images.ts'

interface Canvas {
  create: { width: number; height: number; channels: 3; background: string }
}
type Sharp = (input: Canvas) => { png(): { toBuffer(): Promise<Uint8Array> } }
const load = createRequire(resolve(import.meta.dirname, '../packages/attachment/attachment-local/package.json'))
const sharp = load('sharp') as Sharp

const LIGHT = 'docs/assets/readme/demo.png'
const DARK = 'docs/assets/readme/demo-dark.png'
const picture = (media = '(prefers-color-scheme: dark)'): string =>
  `<picture><source media="${media}" srcset="${DARK}"><img src="${LIGHT}" alt="Demo"></picture>\n`

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function reasons(readme: string, files: Record<string, { color: string; width?: number }> = {}): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'readme-images-'))
  roots.push(root)
  writeFileSync(join(root, 'README.md'), readme)
  const all: Record<string, { color: string; width?: number }> = { [LIGHT]: { color: '#ffffff' }, [DARK]: { color: '#101013' }, ...files }
  for (const [path, { color, width = 40 }] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), await sharp({ create: { width, height: 30, channels: 3, background: color } }).png().toBuffer())
  }
  return (await findViolations(root, 'README.md')).map(violation => `${violation.path} ${violation.reason}`)
}

describe('verify-readme-images', () => {
  it('accepts a themed pair, a listed picture, a remote picture and code samples', async () => {
    const readme = `${picture()}<img src="docs/assets/readme/team/get-macos.png">\n![badge](https://example.com/a.png)\n\`<img src="x.png">\`\n`
    expect(await reasons(readme)).toEqual([])
  })

  it('rejects a picture without a dark version in HTML, in <picture> and in Markdown', async () => {
    const found = await reasons(`<img src="${LIGHT}">\n![demo](${LIGHT})\n<picture><img src="${LIGHT}"></picture>\n`)
    expect(found).toHaveLength(3)
    expect(found[0]).toContain('has no dark version')
  })

  it('rejects a source whose media GitHub would not rewrite', async () => {
    const readme = picture().replace('<source', `<source media="(prefers-reduced-motion: reduce)" srcset="${LIGHT}"><source`)
    expect(await reasons(readme)).toEqual([expect.stringContaining('media must contain')])
    expect(await reasons(picture('(prefers-color-scheme:dark)'))).toContainEqual(expect.stringContaining('media must contain'))
  })

  it('rejects a missing file', async () => {
    const readme = picture().replace(DARK, 'docs/assets/readme/absent.png')
    expect(await reasons(readme)).toEqual(['docs/assets/readme/absent.png file does not exist'])
  })

  it('checks a published picture through its source file', async () => {
    const release = 'https://github.com/Moonweave-AI/orsus/releases/download/readme-pictures/'
    const published = picture().replace(LIGHT, `${release}demo.png`).replace(DARK, `${release}demo-dark.png`)
    const button = 'docs/assets/readme/team/get-macos.png'
    expect(await reasons(`${published}<img src="${release}get-macos.png">\n`, { [button]: { color: '#6040c0' } })).toEqual([])
    expect(await reasons(published, { [DARK]: { color: '#f0f0f0' } })).toEqual([expect.stringContaining(`${DARK} is not dark`)])
    expect(await reasons(published.replace('demo-dark', 'absent'))).toEqual(['docs/assets/readme/absent.png file does not exist'])
    expect(await reasons(`<img src="${release}demo.png">\n`)).toEqual([expect.stringContaining('has no dark version')])
    expect(await reasons(`<img src="${release}logo.svg">\n`)).toContain(`${release}logo.svg is an SVG, which a release file cannot show`)
  })

  it('rejects files of different pixel sizes', async () => {
    expect(await reasons(picture(), { [DARK]: { color: '#101013', width: 41 } })).toEqual([`${DARK} is 41x30, its light version is 40x30`])
  })

  it('rejects a light file offered as dark and a dark file offered as light', async () => {
    expect(await reasons(picture(), { [DARK]: { color: '#f0f0f0' } })).toEqual([expect.stringContaining(`${DARK} is not dark`)])
    expect(await reasons(picture(), { [LIGHT]: { color: '#101013' } })).toEqual([expect.stringContaining(`${LIGHT} is not light`)])
  })
})
