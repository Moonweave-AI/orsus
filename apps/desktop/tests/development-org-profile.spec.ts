/** Development desktop launcher wires the workspace org-system profile without clobbering user config. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ensureDevelopmentOrgProfile } from '../scripts/dev.ts'

const ORG_PROFILE_PACKAGE = '@moonweaveai/cantilune-experimental-org-system-profile'
const created: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('ensureDevelopmentOrgProfile', () => {
  it('initializes the desktop profile with org-system-profile symlink, manifest, workspace config, and patch file', () => {
    const root = makeTempDir('dsh-dev-org-repo-')
    const home = makeTempDir('dsh-dev-org-home-')
    const orgDir = join(root, 'packages', 'experimental', 'org-system-profile')
    const packDir = join(root, 'packages', 'experimental', 'pack-ai-research')
    mkdirSync(orgDir, { recursive: true })
    mkdirSync(packDir, { recursive: true })

    ensureDevelopmentOrgProfile(home, root)

    const profileDir = join(home, 'profiles', 'desktop')
    const linkPath = join(profileDir, 'node_modules', '@moonweaveai', 'cantilune-experimental-org-system-profile')
    const packLinkPath = join(profileDir, 'node_modules', '@moonweaveai', 'cantilune-experimental-pack-ai-research')
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(realpathSync(linkPath)).toBe(realpathSync(orgDir))
    expect(lstatSync(packLinkPath).isSymbolicLink()).toBe(true)
    expect(realpathSync(packLinkPath)).toBe(realpathSync(packDir))

    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      name: string
      private: boolean
      dependencies: Record<string, string>
      cantilune: { profile: { bundles: string[] } }
    }
    expect(manifest.name).toBe('dsh-profile-desktop')
    expect(manifest.private).toBe(true)
    expect(manifest.dependencies[ORG_PROFILE_PACKAGE]).toBe(`link:${orgDir}`)
    expect(manifest.dependencies['@moonweaveai/cantilune-experimental-pack-ai-research']).toBe(`link:${packDir}`)
    expect(manifest.cantilune.profile.bundles).toEqual([
      '@moonweaveai/cantilune-base',
      '@moonweaveai/cantilune-web-app',
      ORG_PROFILE_PACKAGE,
    ])
    expect(readFileSync(join(profileDir, 'pnpm-workspace.yaml'), 'utf8')).toContain('nodeLinker: hoisted')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toContain('[]')
  })

  it('preserves user-added bundles, dependencies, and patch files, and replaces broken symlinks', () => {
    const root = makeTempDir('dsh-dev-org-repo-')
    const home = makeTempDir('dsh-dev-org-home-')
    const orgDir = join(root, 'packages', 'experimental', 'org-system-profile')
    mkdirSync(orgDir, { recursive: true })

    const profileDir = join(home, 'profiles', 'desktop')
    const scopeDir = join(profileDir, 'node_modules', '@moonweaveai')
    mkdirSync(scopeDir, { recursive: true })
    const linkPath = join(scopeDir, 'cantilune-experimental-org-system-profile')
    symlinkSync(join(root, 'nonexistent-stale-target'), linkPath, process.platform === 'win32' ? 'junction' : 'dir')

    const customPatch = '- id: custom-plugin\n  name: "@example/custom"\n'
    const customWorkspace = 'packages:\n  - .\nnodeLinker: hoisted\n# custom\n'
    writeFileSync(join(profileDir, 'cordis.patch.yml'), customPatch)
    writeFileSync(join(profileDir, 'pnpm-workspace.yaml'), customWorkspace)
    writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { '@example/user-plugin': '^1.0.0' },
      cantilune: { profile: { bundles: ['@moonweaveai/cantilune-base', '@moonweaveai/cantilune-web-app', '@example/user-bundle'] } },
    }, undefined, 2)}\n`)

    ensureDevelopmentOrgProfile(home, root)
    ensureDevelopmentOrgProfile(home, root)

    expect(realpathSync(linkPath)).toBe(realpathSync(orgDir))
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')).toBe(customPatch)
    expect(readFileSync(join(profileDir, 'pnpm-workspace.yaml'), 'utf8')).toBe(customWorkspace)
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
      cantilune: { profile: { bundles: string[] } }
    }
    expect(manifest.dependencies['@example/user-plugin']).toBe('^1.0.0')
    expect(manifest.dependencies[ORG_PROFILE_PACKAGE]).toBe(`link:${orgDir}`)
    expect(manifest.cantilune.profile.bundles).toEqual([
      '@moonweaveai/cantilune-base',
      '@moonweaveai/cantilune-web-app',
      '@example/user-bundle',
      ORG_PROFILE_PACKAGE,
    ])
  })

  it('is a no-op when org-system-profile does not exist in the workspace', () => {
    const root = makeTempDir('dsh-dev-org-empty-repo-')
    const home = makeTempDir('dsh-dev-org-empty-home-')

    ensureDevelopmentOrgProfile(home, root)

    expect(existsSync(join(home, 'profiles', 'desktop'))).toBe(false)
  })
})
