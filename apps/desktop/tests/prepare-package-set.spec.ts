import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertDesktopHostPackageFiles,
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'

function packed(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

describe('desktop package-set selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not select a packaging target when imported as a library', async () => {
    vi.stubEnv('DSH_DESKTOP_TARGET_PLATFORM', 'linux')
    vi.stubEnv('DSH_DESKTOP_TARGET_ARCH', 'x64')
    vi.resetModules()
    await expect(import('../scripts/prepare-package-set.ts')).resolves.toHaveProperty('prepareDesktopPackageSet')
  })

  it('includes only the available internal production closure', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@moonweaveai/cantilune', packed('@moonweaveai/cantilune', {
        dependencies: { '@moonweaveai/cantilune-base': '^1.0.0', external: '^2.0.0' },
        optionalDependencies: { '@moonweaveai/platform-package': '1.0.0', '@moonweaveai/missing-platform': '1.0.0' },
      })],
      ['@moonweaveai/cantilune-desktop-host', packed('@moonweaveai/cantilune-desktop-host', {
        dependencies: { '@moonweaveai/cantilune': '^1.0.0' },
      })],
      ['@moonweaveai/cantilune-base', packed('@moonweaveai/cantilune-base', {
        peerDependencies: { '@moonweaveai/cordis': '^1.0.0' },
      })],
      ['@moonweaveai/cordis', packed('@moonweaveai/cordis')],
      ['@moonweaveai/platform-package', packed('@moonweaveai/platform-package')],
      ['@moonweaveai/unused', packed('@moonweaveai/unused')],
    ])
    expect(selectDesktopPackageClosure(available).map(entry => entry.manifest.name)).toEqual([
      '@moonweaveai/cantilune',
      '@moonweaveai/cantilune-base',
      '@moonweaveai/cantilune-desktop-host',
      '@moonweaveai/cordis',
      '@moonweaveai/platform-package',
    ])
  })

  it.each([
    '@moonweaveai/cantilune-base', '@moonweaveai/cordis', '@moonweaveai/node-addon-system',
  ])('rejects required prepared package %s absent from the packed release inputs', (dependency) => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@moonweaveai/cantilune', packed('@moonweaveai/cantilune', {
        dependencies: { [dependency]: '^1.0.0' },
      })],
      ['@moonweaveai/cantilune-desktop-host', packed('@moonweaveai/cantilune-desktop-host', {
        dependencies: { '@moonweaveai/cantilune': '^1.0.0' },
      })],
    ])
    expect(() => selectDesktopPackageClosure(available)).toThrow(/unpacked package/u)
    expect(() => selectDesktopPackageClosure(new Map([
      ['@moonweaveai/cantilune', packed('@moonweaveai/cantilune')],
    ]))).toThrow(/omit @moonweaveai\/cantilune-desktop-host/u)
  })

  it('leaves independently published Office packages to npm resolution', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@moonweaveai/cantilune', packed('@moonweaveai/cantilune', {
        dependencies: {
          '@deepseek-ai/libreoffice-kit': '0.0.1',
          '@deepseek-ai/libreoffice-kit-wasm': '0.0.1',
        },
      })],
      ['@moonweaveai/cantilune-desktop-host', packed('@moonweaveai/cantilune-desktop-host')],
    ])
    expect(selectDesktopPackageClosure(available).map(entry => entry.manifest.name)).toEqual([
      '@moonweaveai/cantilune', '@moonweaveai/cantilune-desktop-host',
    ])
  })

  it('requires both Desktop Host and public CLI entries', () => {
    const files = [
      'package/lib/index.js',
      'package/lib/cli.js',
    ]
    expect(() => {
      assertDesktopHostPackageFiles(files)
    }).not.toThrow()
    expect(() => {
      assertDesktopHostPackageFiles(files.slice(1))
    }).toThrow(/lib\/index\.js/u)
    expect(() => { assertDesktopHostPackageFiles(files.slice(0, 1)) }).toThrow(/lib\/cli\.js/u)
  })
})
