/** Late-ENOSPC rollback tests for canonical skill create, trash, and dual-override updates. */

import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setup, type Host } from './harness.ts'

const writeHook = vi.hoisted(() => ({
  handler: undefined as ((path: string) => Error | Promise<void> | undefined) | undefined,
  rmHandler: undefined as ((path: string) => Error | undefined) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      const injected = writeHook.handler?.(target)
      if (injected instanceof Error) throw injected
      if (injected !== undefined) await injected
      return actual.writeFile(...args)
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      const injected = writeHook.rmHandler?.(target)
      if (injected !== undefined) throw injected
      return actual.rm(...args)
    },
  }
})

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

beforeEach(async () => {
  writeHook.handler = undefined
  writeHook.rmHandler = undefined
  const dir = await mkdtemp(join(tmpdir(), 'orsus-q02-r3-skill-'))
  tempDirs.push(dir)
  process.env.ORSUS_HOME = dir
})

afterEach(async () => {
  writeHook.handler = undefined
  writeHook.rmHandler = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function enospc(): Error {
  const error = new Error('ENOSPC: no space left on device')
  return Object.assign(error, { code: 'ENOSPC' })
}

describe('Q02-R3 skill rollback safety under late ENOSPC', () => {
  it('preserves pre-existing directory files when createSkill fails late on .disabled.json write (Q02-R3-SKILL-ROLLBACK-DATA-LOSS)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')
    const refsDir = join(skillsDir, 'alpha', 'references')
    await mkdir(refsDir, { recursive: true })
    await writeFile(join(refsDir, 'old-note.md'), 'keep me intact', 'utf8')
    await writeFile(join(skillsDir, '.disabled.json'), '["alpha"]\n', 'utf8')

    writeHook.handler = target => (target.includes('.disabled.json.tmp-') ? enospc() : undefined)
    await expect(host.act('createSkill', { name: 'alpha', desc: ['甲', 'Alpha'], body: 'new body' }, admin))
      .rejects.toThrow(/ENOSPC/)

    expect(existsSync(join(skillsDir, 'alpha', 'SKILL.md'))).toBe(false)
    expect(await readFile(join(refsDir, 'old-note.md'), 'utf8')).toBe('keep me intact')
    expect(await readFile(join(skillsDir, '.disabled.json'), 'utf8')).toBe('["alpha"]\n')
  })

  it('restores canonical skill directory when deleteSkill fails late on .disabled.json write (Q02-R3-SKILL-TRASH-LATE-FAILURE)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')

    const created = await host.act('createSkill', { name: 'beta', desc: ['乙', 'Beta'], body: 'beta body', on: false }, admin)
    expect(created).toMatchObject({ ok: true, value: 'beta' })
    const skillPath = join(skillsDir, 'beta', 'SKILL.md')
    const beforeSkill = await readFile(skillPath, 'utf8')
    const beforeDisabled = await readFile(join(skillsDir, '.disabled.json'), 'utf8')

    writeHook.handler = target => (target.includes('.disabled.json.tmp-') ? enospc() : undefined)
    await expect(host.act('deleteSkill', { id: 'beta' }, admin)).rejects.toThrow(/ENOSPC/)

    expect(await readFile(skillPath, 'utf8')).toBe(beforeSkill)
    expect(await readFile(join(skillsDir, '.disabled.json'), 'utf8')).toBe(beforeDisabled)
    expect(readdirSync(skillsDir).some(name => name.startsWith('.trash-tmp-'))).toBe(false)
    expect(host.domain.get('skill', 'beta' as never, admin)).not.toHaveProperty('trashed', true)
  })

  it('restores raw .disabled.json bytes when the second dual-override write fails (NOTE-EXT-SKILL-DUAL-OVERRIDE-ROLLBACK)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')

    expect(await host.act('createSkill', { name: 'dup-skill', desc: ['一', 'First'], body: 'first' }, admin))
      .toMatchObject({ ok: true, value: 'dup-skill' })
    expect(await host.act('deleteSkill', { id: 'dup-skill' }, admin)).toMatchObject({ ok: true })
    // Second skill with same display name gets id 'dup-skill-2' while slug(name[1]) is 'dup-skill'.
    expect(await host.act('createSkill', { name: 'dup-skill', desc: ['二', 'dup-skill'], body: 'old second', on: false }, admin))
      .toMatchObject({ ok: true, value: 'dup-skill-2' })
    const skillPath = join(skillsDir, 'dup-skill-2', 'SKILL.md')
    const disabledPath = join(skillsDir, '.disabled.json')
    const beforeSkill = await readFile(skillPath, 'utf8')
    await writeFile(disabledPath, '["dup-skill","dup-skill-2"]\n', 'utf8')
    const beforeDisabled = await readFile(disabledPath, 'utf8')

    let tmpWrites = 0
    writeHook.handler = (target) => {
      if (!target.includes('.disabled.json.tmp-')) return undefined
      tmpWrites += 1
      return tmpWrites === 1 ? enospc() : undefined
    }
    await expect(host.act('updateSkill', { id: 'dup-skill-2', on: true }, admin)).rejects.toThrow(/ENOSPC/)

    expect(tmpWrites).toBe(1)
    expect(await readFile(skillPath, 'utf8')).toBe(beforeSkill)
    expect(await readFile(disabledPath, 'utf8')).toBe(beforeDisabled)
  })

  it('serializes concurrent .disabled.json updates so a failing write never deletes another committed override (Q02-R4-SKILL-CONCURRENT-DISABLE)', async () => {
    const { writeDisabledSkillOverride } = await import('../src/skills.ts')
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')
    const disabledPath = join(skillsDir, '.disabled.json')

    const gate = Promise.withResolvers<undefined>()
    const startedFirst = Promise.withResolvers<undefined>()
    let tmpWrites = 0
    writeHook.handler = (target) => {
      if (!target.includes('.disabled.json.tmp-')) return undefined
      tmpWrites += 1
      if (tmpWrites === 1) {
        startedFirst.resolve(undefined)
        return gate.promise
      }
      return undefined
    }
    const failingCreate = host.act('createSkill', { name: 'one', desc: ['一', 'One'], body: 'one', on: false }, admin)
    await startedFirst.promise
    const secondDisable = writeDisabledSkillOverride('two', true, tempHome)
    gate.reject(enospc())
    await expect(failingCreate).rejects.toThrow(/ENOSPC/)
    await expect(secondDisable).resolves.toBeUndefined()

    expect(existsSync(join(skillsDir, 'one', 'SKILL.md'))).toBe(false)
    expect(JSON.parse(await readFile(disabledPath, 'utf8'))).toEqual(['two'])
  })

  it('stages trashed skill directories outside skills/ so EACCES cleanup never leaves them discoverable (Q02-R4-SKILL-STAGED-DISCOVERY)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')
    const stagingDir = join(tempHome, '.skills-trash-staging')

    expect(await host.act('createSkill', { name: 'gamma', desc: ['丙', 'Gamma'], body: 'gamma body' }, admin))
      .toMatchObject({ ok: true, value: 'gamma' })

    writeHook.rmHandler = target => (target.includes('.skills-trash-staging')
      ? Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      : undefined)
    expect(await host.act('deleteSkill', { id: 'gamma' }, admin)).toMatchObject({ ok: true })

    expect(existsSync(join(skillsDir, 'gamma'))).toBe(false)
    expect(readdirSync(skillsDir).some(name => name.startsWith('.trash-tmp-'))).toBe(false)
    expect(existsSync(stagingDir)).toBe(true)
    const stagedEntries = readdirSync(stagingDir)
    expect(stagedEntries.filter(name => !name.endsWith('.orsus-trash-committed'))).toHaveLength(1)
    expect(stagedEntries.filter(name => name.endsWith('.orsus-trash-committed'))).toHaveLength(1)
    expect(host.domain.get('skill', 'gamma' as never, admin)).toMatchObject({ trashed: true })
  })

  it('never sweeps unmarked in-flight rollback copies or unrelated entries, sweeps committed marked trash, and refuses symlink staging roots (Q02-R5-SKILL-SWEEP-ROLLBACK, Q02-R5-SKILL-STAGING-OWNERSHIP)', async () => {
    const tempHome = process.env.ORSUS_HOME!
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const skillsDir = join(tempHome, 'skills')
    const stagingDir = join(tempHome, '.skills-trash-staging')
    await mkdir(stagingDir, { recursive: true })
    const unrelatedFile = join(stagingDir, 'keep-unrelated.txt')
    await writeFile(unrelatedFile, 'do not delete', 'utf8')
    // Simulate another process's active in-flight rollback copy (no .orsus-trash-committed marker).
    const inflightDir = join(stagingDir, 'beta-in-flight-1234')
    await mkdir(inflightDir, { recursive: true })
    const inflightSkill = join(inflightDir, 'SKILL.md')
    await writeFile(inflightSkill, 'rollback copy', 'utf8')
    // Simulate a previously committed staged trash entry whose deferred rm can now succeed.
    const committedName = 'old-committed-5678'
    const committedDir = join(stagingDir, committedName)
    await mkdir(committedDir, { recursive: true })
    await writeFile(join(committedDir, 'SKILL.md'), 'old trashed', 'utf8')
    const committedMarker = `${committedDir}.orsus-trash-committed`
    await writeFile(committedMarker, `${JSON.stringify({ kind: 'orsus-skill-trash', version: 1, entry: committedName })}\n`, 'utf8')

    expect(await host.act('createSkill', { name: 'alpha-del', desc: ['甲', 'AlphaDel'], body: 'a', on: true }, admin))
      .toMatchObject({ ok: true, value: 'alpha-del' })
    expect(await host.act('deleteSkill', { id: 'alpha-del' }, admin)).toMatchObject({ ok: true })

    expect(await readFile(unrelatedFile, 'utf8')).toBe('do not delete')
    expect(await readFile(inflightSkill, 'utf8')).toBe('rollback copy')
    expect(existsSync(committedDir)).toBe(false)
    expect(existsSync(committedMarker)).toBe(false)

    // Pre-planted symlink staging root must be refused without touching the target directory.
    const symHome = await mkdtemp(join(tmpdir(), 'orsus-q02-r5-sym-'))
    tempDirs.push(symHome)
    const outsideDir = await mkdtemp(join(tmpdir(), 'orsus-q02-r5-outside-'))
    tempDirs.push(outsideDir)
    const outsideFile = join(outsideDir, 'precious.txt')
    await writeFile(outsideFile, 'untouched', 'utf8')
    await symlink(outsideDir, join(symHome, '.skills-trash-staging'))
    const prevHome = process.env.ORSUS_HOME
    process.env.ORSUS_HOME = symHome
    try {
      const symHost = await setup({ skills: true })
      hosts.push(symHost)
      const symAdmin = symHost.human(symHost.owner)
      expect(await symHost.act('createSkill', { name: 'sym-skill', desc: ['软', 'Sym'], body: 's' }, symAdmin))
        .toMatchObject({ ok: true, value: 'sym-skill' })
      await expect(symHost.act('deleteSkill', { id: 'sym-skill' }, symAdmin))
        .rejects.toThrow(/not a real directory/i)
      expect(await readFile(outsideFile, 'utf8')).toBe('untouched')
      expect(existsSync(join(symHome, 'skills', 'sym-skill', 'SKILL.md'))).toBe(true)
    } finally {
      process.env.ORSUS_HOME = prevHome
    }
    expect(existsSync(skillsDir)).toBe(true)
  })
})
