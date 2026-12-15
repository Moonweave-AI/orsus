import { EnvironmentError } from '@moonweaveai/orsus-experimental-environment'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertNonPlaceholderDigest,
  buildCatalogEntry,
  canonicalJson,
  IMAGE_NAMES,
  loadCatalog,
  parseBasePins,
  parseCatalog,
  parseRecipe,
  placeholderDigestReason,
  recipeDigest,
  resolveRecipeInputs,
  sbomManifest,
  type BuildReport,
  type CatalogEntry,
  type ImageCatalog,
} from '../src/index.ts'
import { committedReportNames, fakeDigest, fakeHex, fakeReport, IMAGES_DIR, pinnedPins, shippedPins, shippedRecipes } from './support.ts'

function expectCode(run: () => unknown, code: string, message?: RegExp): void {
  try {
    run()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe(code)
    if (message !== undefined) expect((error as EnvironmentError).message).toMatch(message)
    return
  }
  throw new Error(`expected ${code}`)
}

/** Derive the whole catalog in build order from recipes, pins, and reports, with no clock, network, or container runtime. */
function deriveCatalog(salt = ''): ImageCatalog {
  const recipes = shippedRecipes()
  const pins = pinnedPins(salt)
  const images: CatalogEntry[] = []
  for (const name of IMAGE_NAMES) {
    const { recipe, dockerfile } = recipes[name]
    const inputs = resolveRecipeInputs(recipe, pins, { version: 1, images })
    images.push(buildCatalogEntry({ recipe, dockerfile, inputs, report: fakeReport(recipe, salt) }))
  }
  return { version: 1, images }
}

describe('reproducible build', () => {
  it('derives byte-identical catalog entries and SBOM manifest from the same recipes, pins, and reports', () => {
    const first = deriveCatalog()
    const second = deriveCatalog()
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(JSON.stringify(sbomManifest(first))).toBe(JSON.stringify(sbomManifest(second)))
    const platformCount = Object.values(shippedRecipes()).reduce((total, { recipe }) => total + recipe.platforms.length, 0)
    expect(sbomManifest(first)).toHaveLength(platformCount)
  })

  it('takes the build date from the recipe source date, not from the clock', () => {
    const [core] = deriveCatalog().images
    expect(core!.buildDate).toBe(new Date(shippedRecipes()['env-core'].recipe.sourceDateEpoch * 1000).toISOString())
  })

  it('builds every image for linux/amd64 and linux/arm64, except the GPU document-parsing layer, which is amd64 only', () => {
    const expected = (name: string): string[] => (name === 'env-docparse-olmocr' ? ['linux/amd64'] : ['linux/amd64', 'linux/arm64'])
    for (const [name, { recipe }] of Object.entries(shippedRecipes())) {
      expect(recipe.platforms).toEqual(expected(name))
    }
    for (const entry of deriveCatalog().images) {
      expect(Object.keys(entry.platforms)).toEqual(expected(entry.name))
    }
  })

  it('changes the recipe digest when a pinned input, the Dockerfile, or the recipe changes', () => {
    const base = deriveCatalog().images.find(entry => entry.name === 'env-core')!
    expect(deriveCatalog('other-').images.find(entry => entry.name === 'env-core')!.recipeDigest).not.toBe(base.recipeDigest)
    const { recipe, dockerfile } = shippedRecipes()['env-core']
    const inputs = resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] })
    expect(recipeDigest(recipe, dockerfile, inputs, fakeReport(recipe).contextFiles)).toBe(base.recipeDigest)
    expect(recipeDigest(recipe, `${dockerfile}# edit\n`, inputs, fakeReport(recipe).contextFiles)).not.toBe(base.recipeDigest)
    const shifted = { ...recipe, sourceDateEpoch: recipe.sourceDateEpoch + 1 }
    expect(recipeDigest(shifted, dockerfile, inputs, fakeReport(recipe).contextFiles)).not.toBe(base.recipeDigest)
  })

  it.each(['helper', 'egress-relay.mjs'])('changes the recipe digest when the content of %s changes', (file) => {
    const { recipe, dockerfile } = shippedRecipes()['env-core']
    const inputs = resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] })
    const report = fakeReport(recipe)
    const changed = { ...report, contextFiles: { ...report.contextFiles, [file]: fakeHex(`changed:${file}`) } }
    const digest = (build: BuildReport) => buildCatalogEntry({ recipe, dockerfile, inputs, report: build }).recipeDigest
    expect(digest(changed)).not.toBe(digest(report))
  })

  it('rebuilds a child recipe digest when its parent image changes', () => {
    const child = (salt: string) => deriveCatalog(salt).images.find(entry => entry.name === 'env-gui')!
    expect(child('a-').recipeDigest).not.toBe(child('b-').recipeDigest)
    expect(child('a-').recipeDigest).toBe(child('a-').recipeDigest)
  })

  it('writes catalog entries that load back unchanged', () => {
    const catalog = deriveCatalog()
    const sorted = { ...catalog, images: [...catalog.images].sort((a, b) => (a.name < b.name ? -1 : 1)) }
    expect(parseCatalog(JSON.parse(JSON.stringify(catalog)))).toEqual(sorted)
  })

  it('keeps images.json equal to what the committed build reports derive', () => {
    const recipes = shippedRecipes()
    const pins = shippedPins()
    const images: CatalogEntry[] = []
    const reports = new Set(committedReportNames())
    for (const name of IMAGE_NAMES.filter(candidate => reports.has(candidate))) {
      const { recipe, dockerfile } = recipes[name]
      const report = JSON.parse(readFileSync(`${IMAGES_DIR}reports/${name}.json`, 'utf8')) as BuildReport
      images.push(buildCatalogEntry({ recipe, dockerfile, inputs: resolveRecipeInputs(recipe, pins, { version: 1, images }), report }))
    }
    const expected = `${JSON.stringify({ version: 1, images }, null, 2)}\n`
    // ORSUS_IMAGES_WRITE=1 regenerates images.json after a build has added reports.
    if (process.env.ORSUS_IMAGES_WRITE === '1') writeFileSync(`${IMAGES_DIR}images.json`, expected)
    else expect(readFileSync(`${IMAGES_DIR}images.json`, 'utf8')).toBe(expected)
  })

  it('refuses to build while a base pin has no digest', () => {
    const { recipe } = shippedRecipes()['env-core']
    expectCode(() => resolveRecipeInputs(recipe, { ...shippedPins(), uv: { image: 'ghcr.io/astral-sh/uv:latest', digest: null } }, { version: 1, images: [] }), 'IMAGE_NOT_PINNED', /has no digest yet/)
  })

  it('refuses to build a child before its parent is in the catalog', () => {
    const { recipe } = shippedRecipes()['env-gui']
    expectCode(() => resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] }), 'IMAGE_NOT_PINNED', /env-core is not built/)
  })

  it('refuses a pin key that the pins file does not list', () => {
    const { recipe } = shippedRecipes()['env-core']
    expectCode(() => resolveRecipeInputs(recipe, {}, { version: 1, images: [] }), 'IMAGE_NOT_PINNED', /is not listed/)
  })

  it('passes tag-free references to the build', () => {
    const { recipe } = shippedRecipes()['env-core']
    const inputs = resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] })
    expect(inputs.BASE_IMAGE).toBe(`docker.io/library/debian@${fakeDigest('pin:debian-bookworm-slim')}`)
    expect(Object.keys(inputs)).toEqual(['BASE_IMAGE', 'NODE_IMAGE', 'UV_IMAGE', 'PIXI_IMAGE', 'NODE24_IMAGE'])
  })

  it('sorts canonical JSON keys at every depth', () => {
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}')
  })
})

describe('build report validation', () => {
  const { recipe, dockerfile } = shippedRecipes()['env-core']
  const inputs = resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] })
  const good = fakeReport(recipe)
  const build = (report: unknown) => buildCatalogEntry({ recipe, dockerfile, inputs, report: report as never })

  it('accepts a report that covers only some of the recipe platforms', () => {
    const entry = build({ ...good, platforms: { 'linux/arm64': good.platforms['linux/arm64']! } })
    expect(Object.keys(entry.platforms)).toEqual(['linux/arm64'])
  })

  it.each([
    ['an index tag', { ...good, index: 'latest' }, 'IMAGE_NOT_PINNED'],
    ['a platform digest tag', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, digest: 'v1' } } }, 'IMAGE_NOT_PINNED'],
    ['no platform', { ...good, platforms: {} }, 'ENVIRONMENT_INPUT_INVALID'],
    ['a platform the recipe does not support', { ...good, platforms: { ...good.platforms, 'linux/s390x': good.platforms['linux/arm64']! } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['no helper hash', { ...good, contextFiles: { 'egress-relay.mjs': fakeHex('r') } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['an unlisted context file', { ...good, contextFiles: { ...good.contextFiles, 'other.sh': fakeHex('o') } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['an uppercase context file hash', { ...good, contextFiles: { ...good.contextFiles, helper: fakeHex('h').toUpperCase() } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['an uppercase SBOM hash', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, sbom: { path: 'sbom/x.json', sha256: fakeHex('a').toUpperCase() } } } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['an absolute SBOM path', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, sbom: { path: '/etc/x.json', sha256: fakeHex('a') } } } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['a parent-directory SBOM path', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, sbom: { path: 'sbom/../x.json', sha256: fakeHex('a') } } } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['a Windows drive SBOM path', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, sbom: { path: 'C:x.json', sha256: fakeHex('a') } } } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['a backslash SBOM path', { ...good, platforms: { ...good.platforms, 'linux/arm64': { ...good.platforms['linux/arm64']!, sbom: { path: 'sbom\\x.json', sha256: fakeHex('a') } } } }, 'ENVIRONMENT_INPUT_INVALID'],
    ['an unknown field', { ...good, extra: true }, 'ENVIRONMENT_INPUT_INVALID'],
  ])('rejects %s', (_label, report, code) => {
    expectCode(() => build(report), code)
  })
})

const lazy = (name: string) => ({ name, argv: ['x'], settleMs: 10 })

describe('recipe and pins validation', () => {
  const raw = () => JSON.parse(readFileSync(`${IMAGES_DIR}env-core/recipe.json`, 'utf8')) as { inputs: unknown[] }

  it('accepts the shipped recipes and digest-pinned bases', () => {
    expect(Object.keys(shippedRecipes())).toEqual([...IMAGE_NAMES])
    expect(Object.values(shippedPins()).every(pin => pin.digest !== null)).toBe(true)
  })

  it('declares the unified display, dbus, desktop, VNC, noVNC, and Chromium services on env-gui only', () => {
    const recipes = shippedRecipes()
    expect(recipes['env-gui'].recipe.lazyServices.map(service => service.name)).toEqual([
      'display',
      'dbus',
      'desktop',
      'vnc',
      'novnc',
      'browser',
    ])
    expect(recipes['env-core'].recipe.lazyServices).toEqual([])
    expect(recipes['env-gpu'].recipe.lazyServices).toEqual([])
  })

  it('declares the helper path and integrity file in every recipe', () => {
    for (const { recipe } of Object.values(shippedRecipes())) {
      expect(recipe.helper).toEqual({ path: '/opt/orsus/helper', integrityPath: '/opt/orsus/helper.sha256' })
    }
  })

  it.each([
    ['an unknown key', { ...raw(), extra: 1 }],
    ['a repeated platform', { ...raw(), platforms: ['linux/amd64', 'linux/amd64'] }],
    ['a repeated build argument', { ...raw(), inputs: [raw().inputs[0], raw().inputs[0]] }],
    ['an unsupported platform', { ...raw(), platforms: ['windows/amd64'] }],
    ['a relative helper path', { ...raw(), helper: { path: 'helper', integrityPath: '/x' } }],
    ['a repeated context file', { ...raw(), contextFiles: ['a', 'a'] }],
    ['the helper as a context file', { ...raw(), contextFiles: ['helper'] }],
    ['a repeated on-demand service', { ...raw(), lazyServices: [lazy('a'), lazy('a')] }],
    ['an on-demand service without a command', { ...raw(), lazyServices: [{ ...lazy('a'), argv: [] }] }],
    ['an on-demand service that never settles', { ...raw(), lazyServices: [{ ...lazy('a'), settleMs: 0 }] }],
    ['an on-demand service that settles too late', { ...raw(), lazyServices: [{ ...lazy('a'), settleMs: 60_001 }] }],
    ['a misspelled on-demand service name', { ...raw(), lazyServices: [{ ...lazy('A b'), settleMs: 1 }] }],
    ['a recipe without on-demand services', { ...raw(), lazyServices: undefined }],
  ])('rejects a recipe with %s', (_label, document) => {
    expectCode(() => parseRecipe(document), 'ENVIRONMENT_INPUT_INVALID')
  })

  it('rejects a malformed pin digest', () => {
    expectCode(() => parseBasePins({ uv: { image: 'ghcr.io/astral-sh/uv:latest', digest: 'latest' } }), 'ENVIRONMENT_INPUT_INVALID')
  })
})

interface CatalogDoc {
  images: { ref: string; platforms: Record<string, { digest: string; sbom: { path: string; sha256: string } }> }[]
}

describe('catalog loading', () => {
  const catalog = deriveCatalog()
  const json = JSON.stringify(catalog)
  const sbomBytes = new TextEncoder().encode('{"spdxVersion":"SPDX-2.3"}')

  function catalogWithRealSbomHash(): string {
    const hash = createHash('sha256').update(sbomBytes).digest('hex')
    return json.replace(/"sha256":"[0-9a-f]{64}"/g, `"sha256":"${hash}"`)
  }

  it('rejects a reference that is a tag without a digest', () => {
    const tagged = JSON.parse(json) as CatalogDoc
    tagged.images[0]!.ref = 'orsus/env-core:0.1.0'
    expectCode(() => parseCatalog(tagged), 'IMAGE_NOT_PINNED', /env-core/)
  })

  it('rejects a platform entry without a digest', () => {
    const broken = JSON.parse(json) as CatalogDoc
    broken.images[0]!.platforms['linux/amd64']!.digest = ''
    expectCode(() => parseCatalog(broken), 'IMAGE_NOT_PINNED')
  })

  it('rejects an image listed twice, an image without platforms, and a bad SBOM hash', () => {
    const twice = JSON.parse(json) as CatalogDoc
    twice.images.push(twice.images[0]!)
    expectCode(() => parseCatalog(twice), 'ENVIRONMENT_INPUT_INVALID', /twice/)
    const none = JSON.parse(json) as CatalogDoc
    none.images[0]!.platforms = {}
    expectCode(() => parseCatalog(none), 'ENVIRONMENT_INPUT_INVALID', /no platform/)
    const bad = JSON.parse(json) as CatalogDoc
    bad.images[0]!.platforms['linux/amd64']!.sbom.sha256 = 'ABC'
    expectCode(() => parseCatalog(bad), 'ENVIRONMENT_INPUT_INVALID')
  })

  it.each(['/etc/passwd', '../../x.json', 'sbom/../x.json', 'sbom//x.json', 'C:\\x.json'])('rejects the SBOM path %s before any file is read', (path) => {
    const escaping = JSON.parse(json) as CatalogDoc
    escaping.images[0]!.platforms['linux/amd64']!.sbom.path = path
    expectCode(() => parseCatalog(escaping), 'ENVIRONMENT_INPUT_INVALID', /normalized relative path/)
    expectCode(() => loadCatalog('/c/images.json', () => new TextEncoder().encode(JSON.stringify(escaping))), 'ENVIRONMENT_INPUT_INVALID', /normalized relative path/)
  })

  it('rejects a schema-invalid catalog document', () => {
    expectCode(() => parseCatalog({ version: 2, images: [] }), 'ENVIRONMENT_INPUT_INVALID')
    expectCode(() => parseCatalog({ version: 1, images: [], extra: true }), 'ENVIRONMENT_INPUT_INVALID')
  })

  it('orders images by name and SBOM rows by image then platform, skipping absent platforms', () => {
    const reversed = parseCatalog({ version: 1, images: [...catalog.images].reverse() })
    expect(reversed.images.map(entry => entry.name)).toEqual([...IMAGE_NAMES].sort())
    const rows = sbomManifest(reversed)
    expect(rows.map(row => `${row.image} ${row.platform}`)).toEqual([...rows.map(row => `${row.image} ${row.platform}`)].sort())
    const singlePlatform = parseCatalog({
      version: 1,
      images: [{ ...catalog.images[0]!, platforms: { 'linux/arm64': catalog.images[0]!.platforms['linux/arm64']! } }],
    })
    expect(sbomManifest(singlePlatform)).toHaveLength(1)
    expect(sbomManifest(singlePlatform)[0]?.platform).toBe('linux/arm64')
  })

  it('verifies each SBOM file against its recorded hash', () => {
    const text = catalogWithRealSbomHash()
    const reads: string[] = []
    const loaded = loadCatalog('/catalog/images.json', (path) => {
      reads.push(path)
      return path.endsWith('images.json') ? new TextEncoder().encode(text) : sbomBytes
    })
    expect(loaded.images).toHaveLength(IMAGE_NAMES.length)
    expect(reads).toContain('/catalog/sbom/env-core/linux-amd64.spdx.json')
  })

  it('rejects an SBOM whose bytes differ from the recorded hash', () => {
    expectCode(() => loadCatalog('/catalog/images.json', path => (path.endsWith('images.json') ? new TextEncoder().encode(json) : sbomBytes)), 'ENVIRONMENT_INPUT_INVALID', /does not match/)
  })

  it('rejects a missing SBOM file and names the cause', () => {
    const text = new TextEncoder().encode(json)
    expectCode(() => loadCatalog('/c/images.json', (path) => {
      if (path.endsWith('images.json')) return text
      throw new Error('ENOENT')
    }), 'ENVIRONMENT_INPUT_INVALID', /ENOENT/)
    expectCode(() => loadCatalog('/c/images.json', (path) => {
      if (path.endsWith('images.json')) return text
      throw 'gone'
    }), 'ENVIRONMENT_INPUT_INVALID', /gone/)
  })

  it('rejects unreadable or malformed catalog JSON', () => {
    expectCode(() => loadCatalog('/c/images.json', () => new TextEncoder().encode('{')), 'ENVIRONMENT_INPUT_INVALID', /cannot be read as JSON/)
    expectCode(() => loadCatalog('/c/images.json', () => { throw 'nope' }), 'ENVIRONMENT_INPUT_INVALID', /nope/)
  })

  it('loads the shipped images.json from disk with real non-placeholder digests and Syft SBOMs', () => {
    const shipped = loadCatalog(`${IMAGES_DIR}images.json`)
    expect(shipped.version).toBe(1)
    expect(shipped.images.map(entry => entry.name)).toEqual(['env-core', 'env-docparse-grobid', 'env-gui'])
    for (const entry of shipped.images) {
      const refDigest = entry.ref.slice(entry.ref.indexOf('@') + 1)
      expect(placeholderDigestReason(refDigest)).toBeUndefined()
      expect(placeholderDigestReason(entry.recipeDigest)).toBeUndefined()
      for (const [, build] of Object.entries(entry.platforms)) {
        expect(placeholderDigestReason(build.digest)).toBeUndefined()
        expect(placeholderDigestReason(build.sbom.sha256)).toBeUndefined()
        const sbomDoc = JSON.parse(readFileSync(`${IMAGES_DIR}${build.sbom.path}`, 'utf8')) as {
          spdxVersion?: string
          creationInfo?: { creators?: string[] }
          packages?: unknown[]
        }
        expect(sbomDoc.spdxVersion).toBe('SPDX-2.3')
        expect(sbomDoc.creationInfo?.creators?.some(creator => creator.startsWith('Tool: syft-'))).toBe(true)
        expect(sbomDoc.creationInfo?.creators).not.toContain('Tool: orsus-image-catalog')
        expect((sbomDoc.packages ?? []).length).toBeGreaterThan(10)
      }
    }
  })

  it.each([
    ['legacy env-core amd64 placeholder', 'sha256:8f4d9c0e1b2a3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5'],
    ['legacy env-gui amd64 placeholder', 'sha256:2a1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809'],
    ['legacy env-docparse-grobid amd64 placeholder', 'sha256:7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f'],
    ['all-zero digest', `sha256:${'0'.repeat(64)}`],
    ['all-f digest', `sha256:${'f'.repeat(64)}`],
    ['short repeating hex cycle', `sha256:${'deadbeef'.repeat(8)}`],
    ['repeated half-digest', `sha256:${fakeHex('half').slice(0, 32).repeat(2)}`],
    ['ascending sequential hex run', `sha256:0123456789abcdef${fakeHex('tail').slice(16)}`],
    ['descending sequential hex run', `sha256:fedcba9876543210${fakeHex('tail2').slice(16)}`],
    ['interleaved byte-step progression without repetition', `sha256:1b2a3c4d5e6f708192a3${fakeHex('tail3').slice(20)}`],
  ])('rejects %s in catalog entries and build reports with IMAGE_NOT_PINNED', (_label, badDigest) => {
    expect(placeholderDigestReason(badDigest)).toBeDefined()
    expectCode(() => { assertNonPlaceholderDigest(badDigest, 'test') }, 'IMAGE_NOT_PINNED', /placeholder/)

    const badPlatformCatalog = JSON.parse(json) as CatalogDoc
    badPlatformCatalog.images[0]!.platforms['linux/amd64']!.digest = badDigest
    expectCode(() => parseCatalog(badPlatformCatalog), 'IMAGE_NOT_PINNED', /placeholder/)

    const badRefCatalog = JSON.parse(json) as CatalogDoc
    badRefCatalog.images[0]!.ref = `orsus/env-core@${badDigest}`
    expectCode(() => parseCatalog(badRefCatalog), 'IMAGE_NOT_PINNED', /placeholder/)

    const { recipe, dockerfile } = shippedRecipes()['env-core']
    const inputs = resolveRecipeInputs(recipe, pinnedPins(), { version: 1, images: [] })
    const report = fakeReport(recipe)
    expectCode(() => buildCatalogEntry({ recipe, dockerfile, inputs, report: { ...report, index: badDigest } }), 'IMAGE_NOT_PINNED', /placeholder/)
    expectCode(() => buildCatalogEntry({
      recipe,
      dockerfile,
      inputs,
      report: {
        ...report,
        platforms: { ...report.platforms, 'linux/amd64': { ...report.platforms['linux/amd64']!, digest: badDigest } },
      },
    }), 'IMAGE_NOT_PINNED', /placeholder/)
  })

  it('rejects synthetic Tool: orsus-image-catalog placeholder SBOMs even when their SHA-256 matches', () => {
    const syntheticSbom = new TextEncoder().encode(JSON.stringify({
      spdxVersion: 'SPDX-2.3',
      creationInfo: { creators: ['Organization: Moonweave AI', 'Tool: orsus-image-catalog'] },
      packages: [],
    }))
    const hash = createHash('sha256').update(syntheticSbom).digest('hex')
    const catalogJson = json.replace(/"sha256":"[0-9a-f]{64}"/g, `"sha256":"${hash}"`)
    expectCode(
      () => loadCatalog('/catalog/images.json', path => (path.endsWith('images.json') ? new TextEncoder().encode(catalogJson) : syntheticSbom)),
      'ENVIRONMENT_INPUT_INVALID',
      /synthetic placeholder \(Tool: orsus-image-catalog\)/,
    )
  })
})
