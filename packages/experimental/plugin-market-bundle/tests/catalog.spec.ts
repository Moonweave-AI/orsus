/** Validation of all Stage 2 domain pack and environment image market entries against repository artifacts. */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertPinnedDigest,
  computeImageRecipeDigest,
  computePackContentDigest,
  createStage2MarketCapabilitySource,
  getStage2MarketEntry,
  listStage2MarketEntries,
  loadStage2MarketCatalog,
  MarketBundleError,
  PLACEHOLDER_SHA256_DIGEST,
  requireStage2ImageEntry,
  requireStage2PackEntry,
  SHA256_DIGEST_PATTERN,
  STAGE2_IMAGE_NAMES,
  STAGE2_MARKET_CAPABILITY_SOURCE,
  STAGE2_MARKET_CATALOG,
  STAGE2_PACK_NAMES,
  toStage2CapabilityEntries,
  validateStage2MarketCatalog,
} from '../src/index.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const IMAGES_DIR = join(REPO_ROOT, 'packages/experimental/environment-images/images')
const IMAGES_MANIFEST = JSON.parse(readFileSync(join(IMAGES_DIR, 'images.json'), 'utf8')) as {
  images: Array<{
    name: string
    ref: string
    version: string
    platforms: Record<string, { digest: string }>
    recipeDigest: string
    lazyServices: Array<{ name: string }>
  }>
}
const BUILT_IMAGES = new Map(IMAGES_MANIFEST.images.map(image => [image.name, image]))

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function cloneCatalog(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(STAGE2_MARKET_CATALOG)) as Record<string, unknown>
}

describe('Stage 2 market catalog entries', () => {
  it('lists all nine Stage 2 domain packs and all seven Stage 2 environment images', () => {
    expect(STAGE2_MARKET_CATALOG.schemaVersion).toBe(1)
    expect(STAGE2_MARKET_CATALOG.publisher).toBe('@moonweaveai')
    expect(STAGE2_MARKET_CATALOG.packs.map(pack => pack.name)).toEqual([...STAGE2_PACK_NAMES])
    expect(STAGE2_MARKET_CATALOG.images.map(image => image.name)).toEqual([...STAGE2_IMAGE_NAMES])
    expect(listStage2MarketEntries('pack')).toHaveLength(9)
    expect(listStage2MarketEntries('image')).toHaveLength(7)
    expect(listStage2MarketEntries()).toHaveLength(16)
  })

  it.each(STAGE2_PACK_NAMES)('matches on-disk manifest, overlay, skills, and content digest for %s', (packName) => {
    const entry = requireStage2PackEntry(packName)
    const packDir = join(REPO_ROOT, 'packages/experimental', packName)
    const pkg = JSON.parse(readFileSync(join(packDir, 'package.json'), 'utf8')) as {
      name: string
      version: string
      description: string
    }
    const manifest = JSON.parse(readFileSync(join(packDir, 'eval/manifest.json'), 'utf8')) as {
      suite: string
      version: string
      thresholds: { minPassRate: number; maxCostUsd: number }
      costPerTaskUsd: number
    }
    const tasksRaw: unknown = JSON.parse(readFileSync(join(packDir, 'eval/tasks.json'), 'utf8'))
    const taskCount = Array.isArray(tasksRaw)
      ? tasksRaw.length
      : (tasksRaw as { tasks: unknown[] }).tasks.length
    const diskSkills = readdirSync(join(packDir, 'skills')).filter(item => !item.startsWith('.')).sort()

    expect(entry.kind).toBe('pack')
    expect(entry.publisher).toBe('@moonweaveai')
    expect(entry.packageName).toBe(pkg.name)
    expect(entry.version).toBe(pkg.version)
    expect(entry.description).toBe(pkg.description)
    expect(entry.id).toBe(`pack:${pkg.name}@${pkg.version}`)
    expect(entry.digest).toMatch(SHA256_DIGEST_PATTERN)
    expect(entry.digest).not.toBe(PLACEHOLDER_SHA256_DIGEST)
    expect(entry.digest).not.toContain('latest')
    expect(entry.patchPath).toBe(`packages/experimental/${packName}/cordis.patch.yml`)
    expect(entry.cordisPatch).toBe('./cordis.patch.yml')
    expect(existsSync(join(REPO_ROOT, entry.patchPath))).toBe(true)
    expect(existsSync(join(packDir, entry.cordisPatch))).toBe(true)
    expect(existsSync(join(packDir, 'image/Dockerfile'))).toBe(true)
    expect(entry.skills).toEqual(diskSkills)

    const baseBuilt = BUILT_IMAGES.get(entry.image.baseImage)
    expect(baseBuilt).toBeDefined()
    expect(entry.image.baseImageDigest).toBe(baseBuilt?.ref.split('@')[1])
    expect(entry.digest).toBe(computePackContentDigest(packDir, entry.image.baseImageDigest))
    expect(entry.image.ref).toBe(`cantilune/${packName}@${entry.digest}`)

    expect(entry.evaluatorResults).toMatchObject({
      suiteId: manifest.suite,
      suiteVersion: manifest.version,
      mode: 'keyless-deterministic',
      verdict: 'pass',
      passed: true,
      taskCount,
      passedTasks: taskCount,
      costPerTaskUsd: manifest.costPerTaskUsd,
      thresholds: manifest.thresholds,
    })
    expect(entry.evaluatorResults.passRate).toBeGreaterThanOrEqual(manifest.thresholds.minPassRate)
    expect(entry.permissions.routine.length).toBeGreaterThan(0)
    expect(entry.permissions.capabilityTags).toContain('runs-in-environment')
  })

  it('preserves pack-specific safety boundaries and aligns pack-life with eval/market.json', () => {
    expect(requireStage2PackEntry('pack-finance').permissions.never).toEqual(['trade', 'payment', 'transfer'])
    expect(requireStage2PackEntry('pack-build').permissions.never).toEqual(['stamp-design', 'professional-seal'])
    expect(requireStage2PackEntry('pack-hardware').permissions.sensitive).toEqual(['hardware-flash'])
    expect(requireStage2PackEntry('pack-systems').permissions.sensitive).toEqual(['deploy', 'publish'])
    expect(requireStage2PackEntry('pack-ai-research').permissions.sensitive).toEqual(['publish'])
    expect(requireStage2PackEntry('pack-design').permissions.sensitive).toEqual(['publish'])
    expect(requireStage2PackEntry('pack-science').permissions.never).toEqual(['lab-instrument-control'])

    const lifeMarket = JSON.parse(
      readFileSync(join(REPO_ROOT, 'packages/experimental/pack-life/eval/market.json'), 'utf8'),
    ) as {
      permissions: { requiredActionClasses: string[]; gatedActionClasses: string[]; neverActionClasses: string[] }
      evaluator: { suite: string; totalTasks: number; passedTasks: number; passRate: number }
    }
    const life = requireStage2PackEntry('pack-life')
    expect(life.permissions.routine).toEqual(lifeMarket.permissions.requiredActionClasses)
    expect(life.permissions.sensitive).toEqual(lifeMarket.permissions.gatedActionClasses)
    expect(life.permissions.never).toEqual(lifeMarket.permissions.neverActionClasses)
    expect(life.evaluatorResults.suiteId).toBe(lifeMarket.evaluator.suite)
    expect(life.evaluatorResults.taskCount).toBe(lifeMarket.evaluator.totalTasks)
    expect(life.evaluatorResults.passedTasks).toBe(lifeMarket.evaluator.passedTasks)
    expect(life.evaluatorResults.passRate).toBe(lifeMarket.evaluator.passRate)
  })

  it.each(STAGE2_IMAGE_NAMES)('matches environment-images manifest and recipe on disk for %s', (imageName) => {
    const entry = requireStage2ImageEntry(imageName)
    const imageDir = join(IMAGES_DIR, imageName)
    const recipe = JSON.parse(readFileSync(join(imageDir, 'recipe.json'), 'utf8')) as {
      name: string
      repository: string
      version: string
      platforms: string[]
      lazyServices: Array<{ name: string }>
    }
    expect(existsSync(join(imageDir, 'Dockerfile'))).toBe(true)
    expect(entry.kind).toBe('image')
    expect(entry.publisher).toBe('@moonweaveai')
    expect(entry.version).toBe(recipe.version)
    expect(entry.id).toBe(`environment-image:${imageName}@${recipe.version}`)
    expect(entry.digest).toMatch(SHA256_DIGEST_PATTERN)
    expect(entry.digest).not.toBe(PLACEHOLDER_SHA256_DIGEST)
    expect(entry.ref).toBe(`${recipe.repository}@${entry.digest}`)
    expect(entry.lazyServices).toEqual(recipe.lazyServices.map(service => service.name))

    const built = BUILT_IMAGES.get(imageName)
    if (built !== undefined) {
      expect(entry.buildStatus).toBe('built')
      expect(entry.ref).toBe(built.ref)
      expect(entry.digest).toBe(built.ref.split('@')[1])
      expect(entry.recipeDigest).toBe(built.recipeDigest)
      expect(entry.platforms).toEqual(Object.keys(built.platforms))
    } else {
      expect(entry.buildStatus).toBe('recipe-pinned')
      expect(entry.digest).toBe(computeImageRecipeDigest(imageDir))
      expect(`sha256:${entry.recipeDigest}`).toBe(entry.digest)
      expect(entry.platforms).toEqual(recipe.platforms)
    }
  })
})

describe('lookup helpers and capability-catalog source adapter', () => {
  it('resolves packs and images by id, short name, packageName, or ref and fails loud when unlisted', () => {
    const finance = requireStage2PackEntry('pack-finance')
    expect(getStage2MarketEntry(finance.id)).toEqual(finance)
    expect(getStage2MarketEntry('pack-finance')).toEqual(finance)
    expect(getStage2MarketEntry(finance.packageName)).toEqual(finance)

    const core = requireStage2ImageEntry('env-core')
    expect(getStage2MarketEntry(core.id)).toEqual(core)
    expect(getStage2MarketEntry('env-core')).toEqual(core)
    expect(getStage2MarketEntry(core.ref)).toEqual(core)
    expect(getStage2MarketEntry('nonexistent')).toBeUndefined()

    expect(() => requireStage2PackEntry('pack-unknown')).toThrow(MarketBundleError)
    expect(() => requireStage2PackEntry('pack-unknown')).toThrow(expect.objectContaining({ code: 'MARKET_ENTRY_NOT_FOUND' }))
    expect(() => requireStage2ImageEntry('env-unknown')).toThrow(expect.objectContaining({ code: 'MARKET_ENTRY_NOT_FOUND' }))
  })

  it('projects every pack and image into a CapabilitySource and respects abort signals', async () => {
    const projected = toStage2CapabilityEntries()
    expect(projected).toHaveLength(16)
    expect(projected.filter(item => item.kind === 'pack')).toHaveLength(9)
    expect(projected.filter(item => item.kind === 'environment-image')).toHaveLength(7)
    expect(projected.every(item => item.publisher === 'moonweaveai' && item.publisherEvidence === 'catalog')).toBe(true)

    const source = createStage2MarketCapabilitySource()
    expect(source.name).toBe(STAGE2_MARKET_CAPABILITY_SOURCE)
    const reading = await source.read(new AbortController().signal)
    expect(reading.entries).toEqual(projected)
    expect(reading.rejected).toEqual([])

    const plainPublisherCatalog = {
      ...STAGE2_MARKET_CATALOG,
      packs: STAGE2_MARKET_CATALOG.packs.map(pack => ({ ...pack, publisher: 'moonweaveai' })),
    }
    expect(toStage2CapabilityEntries(plainPublisherCatalog)[0]?.publisher).toBe('moonweaveai')

    const aborted = AbortSignal.abort(new Error('stopped'))
    expect(() => source.read(aborted)).toThrow('stopped')
  })
})

describe('validation and digest pinning errors', () => {
  it('rejects floating, malformed, missing, and placeholder digests', () => {
    for (const bad of ['latest', 'sha256:abc', PLACEHOLDER_SHA256_DIGEST, '', 42, undefined]) {
      expect(() => assertPinnedDigest(bad, 'digest')).toThrow(expect.objectContaining({ code: 'MARKET_DIGEST_INVALID' }))
    }
    const valid = `sha256:${'a'.repeat(64)}`
    expect(assertPinnedDigest(valid, 'digest')).toBe(valid)
  })

  it('fails loud on unreadable or malformed catalog files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stage2-market-'))
    tempDirs.push(dir)
    const missing = pathToFileURL(join(dir, 'missing.json'))
    expect(() => loadStage2MarketCatalog(missing)).toThrow(expect.objectContaining({ code: 'MARKET_CATALOG_INVALID' }))

    const broken = join(dir, 'broken.json')
    writeFileSync(broken, '{not-json')
    expect(() => loadStage2MarketCatalog(pathToFileURL(broken))).toThrow(expect.objectContaining({ code: 'MARKET_CATALOG_INVALID' }))
  })

  it('rejects catalog structure, identity, permission, evaluator, and duplicate violations', () => {
    const cases: Array<() => unknown> = [
      () => 'not-an-object',
      () => ({ ...cloneCatalog(), schemaVersion: 2 }),
      () => ({ ...cloneCatalog(), publisher: '   ' }),
      () => ({ ...cloneCatalog(), packs: 'not-array' }),
      () => ({ ...cloneCatalog(), images: 'not-array' }),
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], name: 'Invalid Pack Name!' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], packageName: 'not a valid npm pkg' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], patchPath: '../escape/cordis.patch.yml' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], kind: 'image' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], id: 'pack:wrong@0.1.0' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], image: { ...(packs[0]?.image as Record<string, unknown>), ref: 'cantilune/pack-ai-research:latest' } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], image: { ...(packs[0]?.image as Record<string, unknown>), baseImage: 'Bad Base!' } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], skills: [] }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = {
          ...packs[0],
          permissions: {
            routine: ['read', 'trade'],
            sensitive: [],
            never: ['trade'],
            network: [],
            filesystem: ['workspace'],
            capabilityTags: ['runs-in-environment'],
          },
        }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), mode: 'live' } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), verdict: 'unknown' } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), passed: 'yes' } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), passed: false } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), passRate: 1.5 } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs[0] = { ...packs[0], evaluatorResults: { ...(packs[0]?.evaluatorResults as Record<string, unknown>), costPerTaskUsd: -1 } }
        return c
      },
      () => {
        const c = cloneCatalog()
        const packs = c.packs as Array<Record<string, unknown>>
        packs.push({ ...packs[0] })
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], name: 'Invalid Image!' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], kind: 'pack' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], id: 'environment-image:wrong@0.1.0' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], ref: 'cantilune/env-core:latest' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], recipeDigest: 'not-hex' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], buildStatus: 'floating' }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images[0] = { ...images[0], platforms: ['windows/amd64'] }
        return c
      },
      () => {
        const c = cloneCatalog()
        const images = c.images as Array<Record<string, unknown>>
        images.push({ ...images[0] })
        return c
      },
    ]

    for (const makeBad of cases) {
      expect(() => validateStage2MarketCatalog(makeBad())).toThrow(MarketBundleError)
    }
  })

  it('validates and exposes an open 10th domain pack (pack-robotics) and 8th image (env-robotics) without code edits', async () => {
    const roboticsImageHex = 'b'.repeat(64)
    const roboticsImageDigest = `sha256:${roboticsImageHex}`
    const roboticsPackDigest = `sha256:${'c'.repeat(64)}`

    const rawExtended = cloneCatalog()
    const packs = rawExtended.packs as Array<Record<string, unknown>>
    const images = rawExtended.images as Array<Record<string, unknown>>
    images.push({
      id: 'environment-image:env-robotics@0.1.0',
      name: 'env-robotics',
      kind: 'image',
      publisher: '@moonweaveai',
      version: '0.1.0',
      description: 'ROS 2 and kinematic simulation environment image.',
      ref: `cantilune/env-robotics@${roboticsImageDigest}`,
      digest: roboticsImageDigest,
      recipeDigest: roboticsImageHex,
      buildStatus: 'recipe-pinned',
      platforms: ['linux/amd64', 'linux/arm64'],
      lazyServices: ['simulator'],
      permissions: {
        routine: ['execute-in-environment'],
        sensitive: [],
        never: ['physical-actuator-control'],
        network: [],
        filesystem: ['workspace'],
        capabilityTags: ['runs-in-environment'],
      },
    })
    packs.push({
      id: 'pack:@moonweaveai/cantilune-experimental-pack-robotics@0.1.0',
      name: 'pack-robotics',
      kind: 'pack',
      publisher: '@moonweaveai',
      packageName: '@moonweaveai/cantilune-experimental-pack-robotics',
      version: '0.1.0',
      description: 'Robotics kinematics, trajectory verification, and simulation pack.',
      digest: roboticsPackDigest,
      image: {
        ref: `cantilune/pack-robotics@${roboticsPackDigest}`,
        baseImage: 'env-robotics',
        baseImageDigest: roboticsImageDigest,
      },
      patchPath: 'packages/experimental/pack-robotics/cordis.patch.yml',
      cordisPatch: './cordis.patch.yml',
      suiteExport: './eval',
      skills: ['trajectory-safety'],
      permissions: {
        routine: ['simulate-kinematics'],
        sensitive: ['publish'],
        never: ['physical-actuator-control'],
        network: [],
        filesystem: ['workspace'],
        capabilityTags: ['runs-in-environment'],
      },
      evaluatorResults: {
        suiteId: 'pack-robotics',
        suiteVersion: '1.0.0',
        mode: 'keyless-deterministic',
        verdict: 'pass',
        passed: true,
        passRate: 1,
        taskCount: 8,
        passedTasks: 8,
        costPerTaskUsd: 0.05,
        thresholds: { minPassRate: 0.85, maxCostUsd: 0.5 },
      },
    })

    const validated = validateStage2MarketCatalog(rawExtended)
    expect(validated.packs).toHaveLength(10)
    expect(validated.images).toHaveLength(8)
    expect(requireStage2PackEntry('pack-robotics', validated).digest).toBe(roboticsPackDigest)
    expect(requireStage2ImageEntry('env-robotics', validated).digest).toBe(roboticsImageDigest)
    expect(getStage2MarketEntry('pack-robotics', validated)?.id).toBe('pack:@moonweaveai/cantilune-experimental-pack-robotics@0.1.0')
    expect(getStage2MarketEntry('env-robotics', validated)?.id).toBe('environment-image:env-robotics@0.1.0')

    const source = createStage2MarketCapabilitySource(validated)
    const { entries, rejected } = await source.read(new AbortController().signal)
    expect(rejected).toEqual([])
    expect(entries).toHaveLength(18)
    expect(entries.some(e => e.id === 'pack:@moonweaveai/cantilune-experimental-pack-robotics@0.1.0' && e.kind === 'pack')).toBe(true)
    expect(entries.some(e => e.id === 'environment-image:env-robotics@0.1.0' && e.kind === 'environment-image')).toBe(true)
  })
})
