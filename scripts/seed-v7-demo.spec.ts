/** Tests for the unified Design Lab v7 demo seed script. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { seedV7Demo } from './seed-v7-demo.ts'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('seed-v7-demo', () => {
  it('refuses to seed the default ~/.dsh home', async () => {
    await expect(seedV7Demo(join(homedir(), '.dsh'), 'demo-password-only')).rejects.toThrow(/refusing to seed/)
  })

  it('seeds unified v7 demo entities and Desktop/Web profiles into an isolated home', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-seed-v7-'))
    dirs.push(dir)
    const summary = await seedV7Demo(dir, 'demo-password-only', 'Yuki Lin', Date.UTC(2026, 10, 30))
    expect(summary.people).toBeGreaterThanOrEqual(10)
    expect(summary.teams).toBe(3)
    expect(summary.roles).toBe(8)
    expect(summary.workActions).toBeGreaterThan(20)
    expect(summary.docs).toBeGreaterThan(10)
    expect(summary.files).toBeGreaterThan(10)
    expect(summary.conversations).toBeGreaterThan(8)
    expect(summary.goals).toBe(2)

    const desktopManifest = JSON.parse(readFileSync(join(dir, 'profiles', 'desktop', 'package.json'), 'utf8')) as {
      dsh: { profile: { bundles: string[] } }
    }
    expect(desktopManifest.dsh.profile.bundles).toContain('@moonweaveai/dsh-experimental-org-system-profile')
    expect(existsSync(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'))).toBe(true)
    expect(existsSync(join(dir, 'profiles', 'web', 'package.json'))).toBe(true)
  }, 30_000)
})
