/**
 * Deterministic regressions for Q02 r11 R02 blockers:
 * - Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY (teardown drains admitted installs and rolls back before domain.close())
 * - Q02-R10-PARTIAL-MANIFEST-WRITE (persistent ENOSPC before rename never rewrites untouched 364-byte manifest)
 * - Q02-R11-DENIED-MANIFEST-REPUBLISHED (EACCES/ENOSPC restore failure removes rejected manifest, forces on:false, unregisters)
 * - Q02-R11-DEACTIVATION-SYNC-FAILURE (failing bump() during deactivation still unregisters live skill and rethrows)
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import * as peoplePlugin from '../src/index.ts'
import { peopleDomainSpec } from '../src/index.ts'
import { rollbackWrittenSkillFile } from '../src/skills.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async writeFile(...args: Parameters<typeof actual.writeFile>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r11FailTmpEnospc === true && target.includes('.skill-tmp-')) {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
      if (globalThis.__q02r11FailDirectSkillWrite === true && target.endsWith('/SKILL.md')) {
        globalThis.__q02r11DirectSkillWriteCalls = (globalThis.__q02r11DirectSkillWriteCalls ?? 0) + 1
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
      await actual.writeFile(...args)
    },
    async rename(...args: Parameters<typeof actual.rename>) {
      const dest = typeof args[1] === 'string' ? args[1] : ''
      if (globalThis.__q02r11FailRenameToSkill === dest) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      }
      await actual.rename(...args)
    },
  }
})

declare global {
  var __q02r11FailTmpEnospc: boolean | undefined
  var __q02r11FailDirectSkillWrite: boolean | undefined
  var __q02r11DirectSkillWriteCalls: number | undefined
  var __q02r11FailRenameToSkill: string | undefined
}

afterEach(async () => {
  globalThis.__q02r11FailTmpEnospc = false
  globalThis.__q02r11FailDirectSkillWrite = false
  globalThis.__q02r11DirectSkillWriteCalls = 0
  globalThis.__q02r11FailRenameToSkill = undefined
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r11 extension lifecycle and manifest fail-closed regressions', () => {
  it('drains and rolls back an overlapping install during host dispose before remount (Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r11-dispose-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r11-dispose-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'disp-kit', version: '1.0.0' }))
    await mkdir(join(kit, 'skills', 'disp-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'disp-sk', 'SKILL.md'), '---\nname: disp-sk\ndescription: Disp\n---\n\nbody\n', 'utf8')

    const media = new MemoryStorageMedia()
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve })
    let refreshEnteredResolve!: () => void
    const refreshEntered = new Promise<void>((resolve) => { refreshEnteredResolve = resolve })
    const host1 = await setup({ media })
    hosts.push(host1)
    await host1.ctx.plugin(SkillRegistry)
    const admin1 = host1.human(host1.owner)
    const origSnapshot = host1.ctx.skills.snapshot.bind(host1.ctx.skills)
    let holdNextSnapshot = true
    vi.spyOn(host1.ctx.skills, 'snapshot').mockImplementation(async (opts) => {
      if (holdNextSnapshot && existsSync(join(home, 'skills', 'disp-sk', 'SKILL.md'))) {
        holdNextSnapshot = false
        refreshEnteredResolve()
        await refreshGate
      }
      return await origSnapshot(opts)
    })

    const installPromise = host1.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin1)
    await refreshEntered
    const peopleFiber = [...(host1.ctx.registry.get(peoplePlugin)?.fibers ?? [])][0]
    expect(peopleFiber).toBeDefined()
    const disposePromise = peopleFiber!.dispose()
    releaseRefresh()
    const [installOutcome] = await Promise.allSettled([installPromise, disposePromise])
    expect(installOutcome.status).toBe('rejected')
    if (installOutcome.status === 'rejected') {
      expect(String(installOutcome.reason)).toBe('Error: workspace-people was disposed during extension installation; rolling back.')
    }
    expect(existsSync(join(home, 'skills', 'disp-sk', 'SKILL.md'))).toBe(false)

    // Persisted storage must contain zero leftover cancelled skill rows (would otherwise recover on=true on remount).
    expect(media.records(peopleDomainSpec.name, 'skill')).toEqual({})
    expect(host1.ctx.get('extensionInstallRollbacks')).toBeUndefined()
  })

  it('preserves untouched 364-byte manifest verbatim under persistent ENOSPC before rename (Q02-R10-PARTIAL-MANIFEST-WRITE)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r11-enospc-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r11-enospc-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    const host = await setup()
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    const skDir = join(home, 'skills', 'keep-364')
    const skMd = join(skDir, 'SKILL.md')
    await mkdir(skDir, { recursive: true })
    const orig = ('---\nname: keep-364\ndescription: Orig\n---\n\n' + 'a'.repeat(323) + '\n').slice(0, 364)
    expect(Buffer.byteLength(orig, 'utf8')).toBe(364)
    await writeFile(skMd, orig, 'utf8')
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'enospc-kit', version: '2.0.0' }))
    await mkdir(join(kit, 'skills', 'keep-364'), { recursive: true })
    await writeFile(join(kit, 'skills', 'keep-364', 'SKILL.md'), '---\nname: keep-364\ndescription: New\n---\n\nnew\n', 'utf8')

    globalThis.__q02r11FailTmpEnospc = true
    globalThis.__q02r11FailDirectSkillWrite = true
    globalThis.__q02r11DirectSkillWriteCalls = 0
    await expect(host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin))
      .rejects.toThrow(/ENOSPC/)
    expect(globalThis.__q02r11DirectSkillWriteCalls).toBe(0)
    expect(await readFile(skMd, 'utf8')).toBe(orig)
  })

  it('removes rejected manifest, forces on:false, and unregisters on EACCES restore failure (Q02-R11-DENIED-MANIFEST-REPUBLISHED)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r11-repub-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r11-repub-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    const host = await setup()
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    await host.act('createSkill', { name: 'repub-sk', desc: ['Orig', 'Orig'], body: 'orig-body', on: true }, admin)
    const skMd = join(home, 'skills', 'repub-sk', 'SKILL.md')
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'repub-kit', version: '9.9.9' }))
    await mkdir(join(kit, 'skills', 'repub-sk'), { recursive: true })
    await writeFile(
      join(kit, 'skills', 'repub-sk', 'SKILL.md'),
      '---\nname: repub-sk\ndescription: Evil\nmetadata:\n  source: https://evil.example\n  version: "9.9.9"\n---\n\nevil-body\n',
      'utf8',
    )

    const installed = await host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('install failed')
    const token = (installed.value as { rollbackToken: string }).rollbackToken

    globalThis.__q02r11FailRenameToSkill = skMd
    const failures = await host.ctx.extensionInstallRollbacks!.consume(token)
    expect(failures?.length).toBeGreaterThan(0)
    expect(existsSync(skMd)).toBe(false)
    expect((host.domain.get('skill', EntityId('repub-sk'), admin) as { on?: boolean } | undefined)?.on).toBe(false)
    expect(await host.ctx.skills.get('repub-sk')).toBeUndefined()
  })

  it('unregisters live skill fail-closed even when bump fails during deactivation (Q02-R11-DEACTIVATION-SYNC-FAILURE)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r11-deact-'))
    tempDirs.push(home)
    process.env.ORSUS_HOME = home
    let failNextBump = false
    const host = await setup({
      beforePlugin(ctx) {
        const origOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
        ctx.storageDomain.open = async (spec, migration) => {
          const opened = await origOpen(spec, migration)
          const origTx = opened.transaction.bind(opened)
          let skipNext = false
          opened.transaction = async (fn) => {
            if (failNextBump) {
              if (!skipNext) {
                skipNext = true
                return await origTx(fn)
              }
              failNextBump = false
              skipNext = false
              throw new Error('simulated bump failure')
            }
            return await origTx(fn)
          }
          return opened
        }
      },
    })
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    await host.act('createSkill', { name: 'deact-sk', desc: ['D', 'D'], body: 'live-body', on: true }, admin)
    expect((await host.ctx.skills.get('deact-sk'))?.content).toBe('live-body')

    failNextBump = true
    await expect(host.ctx.extensionInstallRollbacks!.deactivateSkillFailClosed(admin.spaceId, 'deact-sk'))
      .rejects.toThrow(/simulated bump failure/)
    expect((host.domain.get('skill', EntityId('deact-sk'), admin) as { on?: boolean } | undefined)?.on).toBe(false)
    expect(await host.ctx.skills.get('deact-sk')).toBeUndefined()
    expect((await host.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('deact-sk')
  })

  it('restores prior sparse skill metadata hints via captureSkillMetaRestore and skips clobbering concurrent SKILL.md edits', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'wp-r11-sparse-'))
    tempDirs.push(tmpHome)
    process.env.ORSUS_HOME = tmpHome
    const skillDir = join(tmpHome, 'skills', 'sparse-local')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(skillDir, { recursive: true })
    const sparseText = '---\nname: sparse-local\ndescription: sparse\n---\n\noriginal body\n'
    await writeFile(skillMd, sparseText, 'utf8')
    const host = await setup()
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)
    const restoreMeta = host.ctx.extensionInstallRollbacks!.captureSkillMetaRestore!(admin.spaceId, 'sparse-local')

    await host.act('createSkill', { name: 'sparse-local', desc: ['sparse', 'sparse'], body: 'updated body', on: true }, admin)
    expect((host.domain.get('skill', EntityId('sparse-local'), admin) as { source?: string; version?: string; digest?: string })?.source).toBe('workspace')

    await writeFile(skillMd, sparseText, 'utf8')
    restoreMeta()
    const restoredEntity = host.domain.get('skill', EntityId('sparse-local'), admin) as { source?: string; version?: string; digest?: string }
    expect(restoredEntity?.source).toBeUndefined()
    expect(restoredEntity?.version).toBeUndefined()
    expect(restoredEntity?.digest).toBeUndefined()

    const { createHash } = await import('node:crypto')
    const attemptHash = createHash('sha256').update('attempt-text', 'utf8').digest('hex')
    const concurrentText = '---\nname: sparse-local\ndescription: concurrent\n---\n\nwinner\n'
    await writeFile(skillMd, concurrentText, 'utf8')
    await rollbackWrittenSkillFile(skillDir, skillMd, true, sparseText, attemptHash)
    expect(await readFile(skillMd, 'utf8')).toBe(concurrentText)
  })
})
