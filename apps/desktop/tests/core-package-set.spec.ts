import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  desktopCorePackageOverrides,
  desktopOrsusPackageSpec,
  parseDesktopCorePackageSet,
  verifyDesktopCoreLockfile,
  verifyDesktopCorePackageSet,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { createRuntimeProjectMetadata } from '../src/project-manager.ts'

const roots: string[] = []

function record(name: string, file: string, body: Buffer, version = '1.2.3'): DesktopCorePackageRecord {
  return {
    name,
    version,
    file,
    bytes: body.byteLength,
    integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
  }
}

function packageSetProject(): {
  root: string
  orsus: DesktopCorePackageRecord
  base: DesktopCorePackageRecord
  host: DesktopCorePackageRecord
} {
  const root = mkdtempSync(join(tmpdir(), 'orsus-desktop-package-set-'))
  roots.push(root)
  const packageDir = join(root, DESKTOP_PACKAGES_DIR)
  mkdirSync(packageDir)
  const orsusBody = Buffer.from('orsus')
  const baseBody = Buffer.from('base')
  const hostBody = Buffer.from('host')
  const orsus = record('@moonweaveai/orsus', 'orsus.tgz', orsusBody)
  const base = record('@moonweaveai/orsus-base', 'orsus-base.tgz', baseBody)
  const host = record('@moonweaveai/orsus-desktop-host', 'orsus-desktop-host.tgz', hostBody)
  writeFileSync(join(packageDir, orsus.file), orsusBody)
  writeFileSync(join(packageDir, base.file), baseBody)
  writeFileSync(join(packageDir, host.file), hostBody)
  writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify({
    schemaVersion: 1,
    packages: [orsus, base, host],
  })}\n`)
  return { root, orsus, base, host }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop core package set', () => {
  it('pins the direct orsus dependency and every internal package to local tarballs', () => {
    const { root } = packageSetProject()
    const packageSet = verifyDesktopCorePackageSet(root, '1.2.3')
    expect(desktopOrsusPackageSpec(packageSet)).toBe('file:./desktop-packages/orsus.tgz')
    expect(desktopCorePackageOverrides(packageSet)).toEqual({
      '@moonweaveai/orsus': 'file:./desktop-packages/orsus.tgz',
      '@moonweaveai/orsus-base': 'file:./desktop-packages/orsus-base.tgz',
      '@moonweaveai/orsus-desktop-host': 'file:./desktop-packages/orsus-desktop-host.tgz',
    })
  })

  it('rejects version drift, descriptor disorder, corruption, and extra files', () => {
    const { root, orsus, base, host } = packageSetProject()
    expect(() => verifyDesktopCorePackageSet(root, '2.0.0')).toThrow(/does not match Desktop/u)
    expect(() => parseDesktopCorePackageSet({
      schemaVersion: 1,
      packages: [orsus, base, { ...host, version: '2.0.0' }],
    }, '1.2.3')).toThrow(/orsus-desktop-host@2\.0\.0 does not match Desktop 1\.2\.3/u)
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [base, orsus, host] }))
      .toThrow(/sorted by name/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, orsus.file), 'changed')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/integrity check failed/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, 'extra.tgz'), '')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/does not match its descriptor/u)
  })

  it('rejects registry resolutions for names supplied by the local package set', () => {
    const orsus = record('@moonweaveai/orsus', 'orsus.tgz', Buffer.from('orsus'))
    const host = record('@moonweaveai/orsus-desktop-host', 'host.tgz', Buffer.from('host'))
    const packageSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: [orsus, host] })
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@moonweaveai/orsus@file:desktop-packages/orsus.tgz':\n    resolution: {}\n",
        packageSet,
      )
    }).not.toThrow()
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@moonweaveai/orsus@1.2.3':\n    resolution: {integrity: sha512-registry}\n",
        packageSet,
      )
    }).toThrow(/outside the local package set/u)
  })

  it('writes blockExoticSubdeps: false into bundled runtime pnpm-workspace.yaml for reviewed URL subdependencies', () => {
    const { root } = packageSetProject()
    createRuntimeProjectMetadata(root, {
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.21.0',
      pnpmVersion: '11.28.5',
    })
    const workspaceYaml = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
    expect(workspaceYaml).toContain('blockExoticSubdeps: false')
  })

  it('refuses every install script that the repository refuses', () => {
    const { root } = packageSetProject()
    createRuntimeProjectMetadata(root, {
      schemaVersion: 1,
      version: '1.2.3',
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
      nodeVersion: '24.21.0',
      pnpmVersion: '11.28.5',
    })
    const settings = (path: string) => yaml.load(readFileSync(path, 'utf8')) as { allowBuilds: Record<string, boolean> }
    const refused = Object.entries(settings(join(import.meta.dirname, '../../../pnpm-workspace.yaml')).allowBuilds)
      .filter(([, allowed]) => !allowed)
    expect(settings(join(root, 'pnpm-workspace.yaml')).allowBuilds).toMatchObject(Object.fromEntries(refused))
  })
})
