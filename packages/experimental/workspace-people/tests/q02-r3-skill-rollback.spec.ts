/** Late-ENOSPC rollback tests for canonical skill create, trash, and dual-override updates. */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setup, type Host } from './harness.ts'

const writeHook = vi.hoisted(() => ({
  handler: undefined as ((path: string) => Error | Promise<void> | undefined) | undefined,
  rmHandler: undefined as ((path: string) => Error | undefined) | undefined,
  onReadFile: undefined as ((path: string) => Promise<void> | undefined) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      const hook = writeHook.onReadFile
      if (hook !== undefined) await hook(target)
      return actual.readFile(...args)
    },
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
  writeHook.onReadFile = undefined
  const dir = await mkdtemp(join(tmpdir(), 'orsus-q02-r3-skill-'))
  tempDirs.push(dir)
  process.env.ORSUS_HOME = dir
})

afterEach(async () => {
  writeHook.handler = undefined
  writeHook.rmHandler = undefined
  writeHook.onReadFile = undefined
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
    const committedStat = await lstat(committedDir, { bigint: true })
    const markerName = (entry: string) => `.${createHash('sha256').update(entry).digest('hex')}.orsus-trash-committed`
    const committedMarker = join(stagingDir, markerName(committedName))
    await writeFile(committedMarker, `${JSON.stringify({ kind: 'orsus-skill-trash', version: 2, entry: committedName, dev: committedStat.dev.toString(), ino: committedStat.ino.toString() })}\n`, 'utf8')

    // Regular file occupying a former directory name with a valid v2 marker must NEVER be deleted.
    const regName = 'replaced-with-file-9999'
    const regPath = join(stagingDir, regName)
    await writeFile(regPath, 'keep-regular-file', 'utf8')
    const regStat = await lstat(regPath, { bigint: true })
    const regMarker = join(stagingDir, markerName(regName))
    await writeFile(regMarker, `${JSON.stringify({ kind: 'orsus-skill-trash', version: 2, entry: regName, dev: regStat.dev.toString(), ino: regStat.ino.toString() })}\n`, 'utf8')

    // Replacement directory with mismatched inode must NEVER be deleted.
    const swappedName = 'replaced-dir-inode-8888'
    const swappedDir = join(stagingDir, swappedName)
    await mkdir(swappedDir, { recursive: true })
    await writeFile(join(swappedDir, 'SKILL.md'), 'keep-swapped-dir', 'utf8')
    const swappedStat = await lstat(swappedDir, { bigint: true })
    const swappedMarker = join(stagingDir, markerName(swappedName))
    await writeFile(swappedMarker, `${JSON.stringify({ kind: 'orsus-skill-trash', version: 2, entry: swappedName, dev: swappedStat.dev.toString(), ino: (swappedStat.ino + 1n).toString() })}\n`, 'utf8')

    expect(await host.act('createSkill', { name: 'alpha-del', desc: ['甲', 'AlphaDel'], body: 'a', on: true }, admin))
      .toMatchObject({ ok: true, value: 'alpha-del' })
    expect(await host.act('deleteSkill', { id: 'alpha-del' }, admin)).toMatchObject({ ok: true })

    expect(await readFile(unrelatedFile, 'utf8')).toBe('do not delete')
    expect(await readFile(inflightSkill, 'utf8')).toBe('rollback copy')
    expect(await readFile(regPath, 'utf8')).toBe('keep-regular-file')
    expect(await readFile(join(swappedDir, 'SKILL.md'), 'utf8')).toBe('keep-swapped-dir')
    expect(existsSync(committedDir)).toBe(false)
    expect(existsSync(committedMarker)).toBe(false)

    // 200-char skill ID produces a bounded hashed marker basename (< 255 bytes) and cleans up cleanly after transient rm failure.
    const longName = 'l'.repeat(200)
    expect(await host.act('createSkill', { name: longName, desc: ['长', 'LongSkill'], body: 'long', on: true }, admin))
      .toMatchObject({ ok: true })
    writeHook.rmHandler = target => (target.includes('.skills-trash-staging')
      ? Object.assign(new Error('EACCES: transient'), { code: 'EACCES' })
      : undefined)
    expect(await host.act('deleteSkill', { id: longName }, admin)).toMatchObject({ ok: true })
    writeHook.rmHandler = undefined
    const longMarkers = readdirSync(stagingDir).filter(name => name.endsWith('.orsus-trash-committed') && name !== markerName(regName) && name !== markerName(swappedName))
    expect(longMarkers).toHaveLength(1)
    expect(Buffer.byteLength(longMarkers[0]!, 'utf8')).toBeLessThan(255)
    expect(await host.act('createSkill', { name: 'sweep-long', desc: ['清', 'SweepLong'], body: 's', on: true }, admin)).toMatchObject({ ok: true })
    expect(await host.act('deleteSkill', { id: 'sweep-long' }, admin)).toMatchObject({ ok: true })
    expect(existsSync(join(stagingDir, longMarkers[0]!))).toBe(false)

    // Staging-root replacement after marker read must abort deletion and preserve the unmarked replacement directory.
    const raceName = 'toctou-race-7777'
    const raceDir = join(stagingDir, raceName)
    await mkdir(raceDir, { recursive: true })
    const raceStat = await lstat(raceDir, { bigint: true })
    const raceMarker = join(stagingDir, markerName(raceName))
    await writeFile(raceMarker, `${JSON.stringify({ kind: 'orsus-skill-trash', version: 2, entry: raceName, dev: raceStat.dev.toString(), ino: raceStat.ino.toString() })}\n`, 'utf8')
    const movedOriginal = join(tempHome, '.skills-trash-staging-orig')
    let swappedRoot = false
    writeHook.onReadFile = async (target) => {
      if (!swappedRoot && target === raceMarker) {
        swappedRoot = true
        await rename(stagingDir, movedOriginal)
        await mkdir(stagingDir, { recursive: true })
        await mkdir(join(stagingDir, raceName), { recursive: true })
        await writeFile(join(stagingDir, raceName, 'precious.txt'), 'unmarked-replacement', 'utf8')
      }
    }
    expect(await host.act('createSkill', { name: 'sweep-toctou', desc: ['竞', 'SweepToctou'], body: 't', on: true }, admin)).toMatchObject({ ok: true })
    expect(await host.act('deleteSkill', { id: 'sweep-toctou' }, admin)).toMatchObject({ ok: true })
    writeHook.onReadFile = undefined
    expect(await readFile(join(stagingDir, raceName, 'precious.txt'), 'utf8')).toBe('unmarked-replacement')

    // Pre-marker inode swap during awaited .disabled.json write must NOT certify or delete the replacement dir.
    expect(await host.act('createSkill', { name: 'swap-pre-marker', desc: ['换', 'SwapPre'], body: 'orig', on: false }, admin)).toMatchObject({ ok: true })
    let swappedStaged = false
    let replacedDirPath = ''
    writeHook.handler = async (target) => {
      if (!swappedStaged && target.includes('.disabled.json.tmp-')) {
        swappedStaged = true
        const candidates = readdirSync(stagingDir).filter(name => name.startsWith('swap-pre-marker-'))
        if (candidates.length === 1) {
          replacedDirPath = join(stagingDir, candidates[0]!)
          await rename(replacedDirPath, join(tempHome, 'orig-swap-pre-marker'))
          await mkdir(replacedDirPath, { recursive: true })
          await writeFile(join(replacedDirPath, 'keep.txt'), 'replacement-inode', 'utf8')
        }
      }
    }
    expect(await host.act('deleteSkill', { id: 'swap-pre-marker' }, admin)).toMatchObject({ ok: true })
    writeHook.handler = undefined
    expect(swappedStaged).toBe(true)
    expect(await readFile(join(replacedDirPath, 'keep.txt'), 'utf8')).toBe('replacement-inode')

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
