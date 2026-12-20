/**
 * Deterministic regressions for Q02 r12 R02 blockers:
 * - Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY (mid-consume() dispose drains rollback before domain.close())
 * - Q02-R11-DENIED-MANIFEST-REPUBLISHED (failed row/bump after restore EACCES still unregisters & preserves both errors)
 * - Q02-R12-ACTIVE-SKILL-DISPOSE-RESYNC (overlapping dispose on replacement skill skips resync onto unloading context)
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
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async rm(...args: Parameters<typeof actual.rm>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r12PauseRmFor === target && globalThis.__q02r12RmGate !== undefined) {
        globalThis.__q02r12PauseRmFor = undefined
        globalThis.__q02r12RmEntered?.()
        await globalThis.__q02r12RmGate
      }
      await actual.rm(...args)
    },
    async rename(...args: Parameters<typeof actual.rename>) {
      const dest = typeof args[1] === 'string' ? args[1] : ''
      if (globalThis.__q02r12FailRenameDest === dest) {
        throw Object.assign(new Error('EACCES: restore rename denied'), { code: 'EACCES' })
      }
      await actual.rename(...args)
    },
  }
})

declare global {
  var __q02r12PauseRmFor: string | undefined
  var __q02r12RmEntered: (() => void) | undefined
  var __q02r12RmGate: Promise<void> | undefined
  var __q02r12FailRenameDest: string | undefined
}

afterEach(async () => {
  globalThis.__q02r12PauseRmFor = undefined
  globalThis.__q02r12RmEntered = undefined
  globalThis.__q02r12RmGate = undefined
  globalThis.__q02r12FailRenameDest = undefined
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r12 extension rollback drain, runtime cleanup, and teardown resync regressions', () => {
  it('drains an already-accepted consume() rollback before closing storage on dispose (Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r12-consume-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r12-consume-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ckit', version: '1.0.0' }))
    await mkdir(join(kit, 'skills', 'mid-cons'), { recursive: true })
    await writeFile(join(kit, 'skills', 'mid-cons', 'SKILL.md'), '---\nname: mid-cons\ndescription: C\n---\n\ncancel-body\n', 'utf8')

    const media = new MemoryStorageMedia()
    const host = await setup({ media })
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    const installed = await host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('install failed')
    const token = (installed.value as { rollbackToken: string }).rollbackToken

    const skMd = join(home, 'skills', 'mid-cons', 'SKILL.md')
    let releaseRm!: () => void
    let enteredResolve!: () => void
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
    globalThis.__q02r12PauseRmFor = skMd
    globalThis.__q02r12RmEntered = enteredResolve
    globalThis.__q02r12RmGate = new Promise<void>((resolve) => { releaseRm = resolve })

    const consumeP = host.ctx.extensionInstallRollbacks!.consume(token)
    await entered
    const peopleFiber = [...(host.ctx.registry.get(peoplePlugin)?.fibers ?? [])][0]
    expect(peopleFiber).toBeDefined()
    const disposeP = peopleFiber!.dispose()
    releaseRm()
    const [failures] = await Promise.all([consumeP, disposeP])
    expect(failures).toEqual([])
    expect(existsSync(skMd)).toBe(false)
    expect(media.records(peopleDomainSpec.name, 'skill')).toEqual({})
    expect(host.ctx.get('extensionInstallRollbacks')).toBeUndefined()
  })

  it('still clears meta, unregisters, refreshes, and preserves both errors when bump fails after EACCES (Q02-R11-DENIED-MANIFEST-REPUBLISHED)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r12-both-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r12-both-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    let failNextBump = false
    const host = await setup({
      beforePlugin(ctx) {
        const origOpen = ctx.storageDomain.open.bind(ctx.storageDomain)
        ctx.storageDomain.open = async (spec, migration) => {
          const opened = await origOpen(spec, migration)
          const origTx = opened.transaction.bind(opened)
          let skipFirst = false
          opened.transaction = async (fn) => {
            if (failNextBump) {
              if (!skipFirst) {
                skipFirst = true
                return await origTx(fn)
              }
              failNextBump = false
              skipFirst = false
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

    await host.act('createSkill', { name: 'both-sk', desc: ['Orig', 'Orig'], body: 'orig-body', on: true }, admin)
    const skMd = join(home, 'skills', 'both-sk', 'SKILL.md')
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bkit', version: '9.9.9' }))
    await mkdir(join(kit, 'skills', 'both-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'both-sk', 'SKILL.md'), '---\nname: both-sk\ndescription: Evil\n---\n\nevil-body\n', 'utf8')

    const installed = await host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('install failed')
    const token = (installed.value as { rollbackToken: string }).rollbackToken

    globalThis.__q02r12FailRenameDest = skMd
    failNextBump = true
    const failures = await host.ctx.extensionInstallRollbacks!.consume(token)
    expect(failures).toHaveLength(1)
    expect(failures?.[0]?.error).toMatch(/EACCES/)
    expect(failures?.[0]?.error).toMatch(/storage rollback failed: simulated bump failure/)
    expect(existsSync(skMd)).toBe(false)
    expect((host.domain.get('skill', EntityId('both-sk'), admin) as { on?: boolean } | undefined)?.on).toBe(false)
    expect(await host.ctx.skills.get('both-sk')).toBeUndefined()
    expect((await host.ctx.skills.snapshot()).skills.map(s => s.name)).not.toContain('both-sk')
  })

  it('skips re-registering an enabled replacement skill onto an unloading context during dispose (Q02-R12-ACTIVE-SKILL-DISPOSE-RESYNC)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r12-resync-'))
    const kit = await mkdtemp(join(tmpdir(), 'q02r12-resync-kit-'))
    tempDirs.push(home, kit)
    process.env.ORSUS_HOME = home
    const media = new MemoryStorageMedia()
    const host = await setup({ media })
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    await host.act('createSkill', { name: 'repl-sk', desc: ['Orig', 'Orig'], body: 'orig-body', on: true }, admin)
    const skMd = join(home, 'skills', 'repl-sk', 'SKILL.md')
    const origText = await readFile(skMd, 'utf8')
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'rkit', version: '2.0.0' }))
    await mkdir(join(kit, 'skills', 'repl-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'repl-sk', 'SKILL.md'), '---\nname: repl-sk\ndescription: New\n---\n\nnew-body\n', 'utf8')

    let releaseSnap!: () => void
    let enteredResolve!: () => void
    const entered = new Promise<void>((resolve) => { enteredResolve = resolve })
    const snapGate = new Promise<void>((resolve) => { releaseSnap = resolve })
    const origSnap = host.ctx.skills.snapshot.bind(host.ctx.skills)
    let holdNext = true
    vi.spyOn(host.ctx.skills, 'snapshot').mockImplementation(async (opts) => {
      if (holdNext && (await readFile(skMd, 'utf8')).includes('new-body')) {
        holdNext = false
        enteredResolve()
        await snapGate
      }
      return await origSnap(opts)
    })

    const installP = host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin)
    await entered
    const peopleFiber = [...(host.ctx.registry.get(peoplePlugin)?.fibers ?? [])][0]
    expect(peopleFiber).toBeDefined()
    const disposeP = peopleFiber!.dispose()
    releaseSnap()
    const [outcome] = await Promise.allSettled([installP, disposeP])
    expect(outcome.status).toBe('rejected')
    if (outcome.status === 'rejected') {
      expect(String(outcome.reason)).toBe('Error: workspace-people was disposed during extension installation; rolling back.')
    }
    expect(await readFile(skMd, 'utf8')).toBe(origText)
  })
})
