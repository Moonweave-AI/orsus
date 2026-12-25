import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { createInstalledUpdateRun } from '../scripts/installed-update-qualification.ts'
import { prepareInstalledUpdateRuntime } from '../scripts/prepare-installed-update-runtime.ts'
import {
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'
import {
  DESKTOP_EXCLUDED_PACKAGES,
  DESKTOP_HOST_PACKAGE,
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  assertNoExcludedDesktopPackages,
  isExcludedDesktopPackage,
  parseDesktopCorePackageSet,
  verifyDesktopCoreLockfile,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { writeDesktopRuntime } from '../src/runtime-tree.ts'
import { runtimeFixture, writePackage } from './runtime-fixture.ts'

const execFileAsync = promisify(execFile)
const SMOKE_SCRIPT = resolve(import.meta.dirname, '../scripts/memory-release-smoke.mjs')
const LEGACY_MEMORY_PACKAGE = '@moonweaveai/orsus-experimental-memory-sqlite'

const roots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function makeRecord(name: string, file: string, content: string, version = '1.2.3'): DesktopCorePackageRecord {
  const body = Buffer.from(content)
  return {
    name,
    version,
    file,
    bytes: body.byteLength,
    integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
  }
}

function makePacked(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('desktop legacy memory-sqlite exclusion', () => {
  it('identifies the retired legacy SQLite provider and rejects it in package-set descriptors and lockfiles', () => {
    expect(DESKTOP_EXCLUDED_PACKAGES).toContain(LEGACY_MEMORY_PACKAGE)
    expect(isExcludedDesktopPackage(LEGACY_MEMORY_PACKAGE)).toBe(true)
    expect(isExcludedDesktopPackage('@moonweaveai/orsus-experimental-memory-pipeline')).toBe(false)
    expect(isExcludedDesktopPackage('@moonweaveai/orsus-experimental-memory-embedded')).toBe(false)

    expect(() => {
      assertNoExcludedDesktopPackages([
        '@moonweaveai/orsus',
        '@moonweaveai/orsus-experimental-memory-pipeline',
        '@moonweaveai/orsus-experimental-memory-embedded',
      ])
    }).not.toThrow()
    expect(() => {
      assertNoExcludedDesktopPackages(['@moonweaveai/orsus', LEGACY_MEMORY_PACKAGE])
    }).toThrow(/excluded legacy package.*orsus-experimental-memory-sqlite/u)

    const orsus = makeRecord('@moonweaveai/orsus', 'orsus.tgz', 'orsus')
    const host = makeRecord(DESKTOP_HOST_PACKAGE, 'host.tgz', 'host')
    const legacy = makeRecord(LEGACY_MEMORY_PACKAGE, 'memory-sqlite.tgz', 'legacy')
    expect(() => parseDesktopCorePackageSet({
      schemaVersion: 1,
      packages: [orsus, host, legacy].sort((a, b) => a.name.localeCompare(b.name)),
    }, '1.2.3')).toThrow(/excluded legacy package.*orsus-experimental-memory-sqlite/u)

    const cleanSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: [orsus, host] }, '1.2.3')
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@moonweaveai/orsus-experimental-memory-sqlite@1.2.3':\n    resolution: {}\n",
        cleanSet,
      )
    }).toThrow(/lockfile resolved excluded legacy package @moonweaveai\/orsus-experimental-memory-sqlite/u)
  })

  it('excludes optional legacy memory-sqlite from the Desktop closure and rejects required edges to it', () => {
    const withOptional = new Map<string, PackedDesktopPackage>([
      ['@moonweaveai/orsus', makePacked('@moonweaveai/orsus', {
        dependencies: { '@moonweaveai/orsus-experimental-memory-pipeline': '^1.0.0' },
        optionalDependencies: { [LEGACY_MEMORY_PACKAGE]: '^1.0.0' },
      })],
      [DESKTOP_HOST_PACKAGE, makePacked(DESKTOP_HOST_PACKAGE, {
        dependencies: { '@moonweaveai/orsus': '^1.0.0' },
      })],
      ['@moonweaveai/orsus-experimental-memory-pipeline', makePacked('@moonweaveai/orsus-experimental-memory-pipeline')],
      [LEGACY_MEMORY_PACKAGE, makePacked(LEGACY_MEMORY_PACKAGE)],
    ])
    const closureNames = selectDesktopPackageClosure(withOptional).map(entry => entry.manifest.name)
    expect(closureNames).toEqual([
      '@moonweaveai/orsus',
      DESKTOP_HOST_PACKAGE,
      '@moonweaveai/orsus-experimental-memory-pipeline',
    ])
    expect(closureNames).not.toContain(LEGACY_MEMORY_PACKAGE)

    const withRequired = new Map<string, PackedDesktopPackage>([
      ['@moonweaveai/orsus', makePacked('@moonweaveai/orsus', {
        dependencies: { [LEGACY_MEMORY_PACKAGE]: '^1.0.0' },
      })],
      [DESKTOP_HOST_PACKAGE, makePacked(DESKTOP_HOST_PACKAGE)],
      [LEGACY_MEMORY_PACKAGE, makePacked(LEGACY_MEMORY_PACKAGE)],
    ])
    expect(() => selectDesktopPackageClosure(withRequired)).toThrow(/requires excluded legacy package/u)
  })

  it('rejects a prepared installed-update source runtime containing legacy memory-sqlite', async () => {
    const dir = makeTempDir('orsus-update-legacy-memory-')
    const sourceRoot = join(dir, 'source')
    const version = '0.1.5-rc.2'
    const descriptor = runtimeFixture(sourceRoot, version)
    writePackage(join(sourceRoot, 'node_modules'), LEGACY_MEMORY_PACKAGE, { version })
    writeDesktopRuntime(
      sourceRoot,
      { ...descriptor.release, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION },
      [...descriptor.sharedPackages.map(entry => entry.name), LEGACY_MEMORY_PACKAGE],
    )
    const run = await createInstalledUpdateRun(
      join(dir, 'runs'),
      ['0.1.6-nightly.20260914.1', '0.1.6-nightly.20260914.2'],
      { version, commit: 'a'.repeat(40), dirtyFiles: [] },
    )
    await expect(prepareInstalledUpdateRuntime(join(run.root, 'run.json'), sourceRoot))
      .rejects.toThrow(/excluded legacy package.*orsus-experimental-memory-sqlite/u)
  })
})

describe('memory-release-smoke.mjs desktop closure verification', () => {
  it('passes --check-closure-only on the repository workspace and a clean prepared Desktop directory', async () => {
    const cleanDesktopDir = makeTempDir('orsus-clean-desktop-dir-')
    const packageDir = join(cleanDesktopDir, DESKTOP_PACKAGES_DIR)
    mkdirSync(packageDir, { recursive: true })
    mkdirSync(join(cleanDesktopDir, 'node_modules', '@moonweaveai', 'orsus-experimental-memory-pipeline'), { recursive: true })
    writeFileSync(join(packageDir, 'orsus.tgz'), 'orsus')
    writeFileSync(join(cleanDesktopDir, DESKTOP_PACKAGE_SET_FILE), JSON.stringify({
      schemaVersion: 1,
      packages: [makeRecord('@moonweaveai/orsus', 'orsus.tgz', 'orsus')],
    }))
    writeFileSync(join(cleanDesktopDir, 'desktop-runtime.json'), JSON.stringify({
      schemaVersion: 1,
      sharedPackages: [
        { name: '@moonweaveai/orsus', version: '1.2.3', path: 'node_modules/@moonweaveai/orsus' },
        { name: '@moonweaveai/orsus-experimental-memory-pipeline', version: '1.2.3', path: 'node_modules/@moonweaveai/orsus-experimental-memory-pipeline' },
      ],
      files: [],
    }))

    const { stdout } = await execFileAsync(process.execPath, [
      SMOKE_SCRIPT,
      '--check-closure-only',
      '--desktop-dir',
      cleanDesktopDir,
    ])
    const report = JSON.parse(stdout.trim()) as {
      ok: boolean
      desktopClosureVerified: boolean
      legacySqliteExcluded: boolean
      inspectedDesktopDir: { checks: string[] }
    }
    expect(report.ok).toBe(true)
    expect(report.desktopClosureVerified).toBe(true)
    expect(report.legacySqliteExcluded).toBe(true)
    expect(report.inspectedDesktopDir.checks).toEqual([
      'desktop-packages.json',
      'desktop-packages/',
      'desktop-runtime.json',
      'node_modules/',
    ])
  })

  it.each(['desktop-packages', 'tarball', 'desktop-runtime', 'node_modules'] as const)(
    'fails --check-closure-only when %s contains legacy memory-sqlite',
    async (leakSurface) => {
      const leakedDir = makeTempDir(`orsus-leaked-${leakSurface}-`)
      if (leakSurface === 'desktop-packages') {
        writeFileSync(join(leakedDir, DESKTOP_PACKAGE_SET_FILE), JSON.stringify({
          schemaVersion: 1,
          packages: [makeRecord(LEGACY_MEMORY_PACKAGE, 'legacy.tgz', 'legacy')],
        }))
      } else if (leakSurface === 'tarball') {
        mkdirSync(join(leakedDir, DESKTOP_PACKAGES_DIR), { recursive: true })
        writeFileSync(join(leakedDir, DESKTOP_PACKAGES_DIR, 'moonweaveai-orsus-experimental-memory-sqlite-0.1.0.tgz'), 'legacy')
      } else if (leakSurface === 'desktop-runtime') {
        writeFileSync(join(leakedDir, 'desktop-runtime.json'), JSON.stringify({
          schemaVersion: 1,
          sharedPackages: [{ name: LEGACY_MEMORY_PACKAGE, version: '0.1.0-beta.1', path: `node_modules/${LEGACY_MEMORY_PACKAGE}` }],
          files: [],
        }))
      } else {
        mkdirSync(join(leakedDir, 'node_modules', ...LEGACY_MEMORY_PACKAGE.split('/')), { recursive: true })
      }

      await expect(execFileAsync(process.execPath, [
        SMOKE_SCRIPT,
        '--check-closure-only',
        '--desktop-dir',
        leakedDir,
      ])).rejects.toThrow(/memory-sqlite/u)
    },
  )
})
