/** Late-ENOSPC rollback tests for canonical skill create, trash, and dual-override updates. */

import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setup, type Host } from './harness.ts'

const writeHook = vi.hoisted(() => ({
  handler: undefined as ((path: string) => Error | undefined) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      const injected = writeHook.handler?.(target)
      if (injected !== undefined) throw injected
      return actual.writeFile(...args)
    },
  }
})

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

beforeEach(async () => {
  writeHook.handler = undefined
  const dir = await mkdtemp(join(tmpdir(), 'orsus-q02-r3-skill-'))
  tempDirs.push(dir)
  process.env.ORSUS_HOME = dir
})

afterEach(async () => {
  writeHook.handler = undefined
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
      return tmpWrites === 2 ? enospc() : undefined
    }
    await expect(host.act('updateSkill', { id: 'dup-skill-2', on: true }, admin)).rejects.toThrow(/ENOSPC/)

    expect(tmpWrites).toBe(2)
    expect(await readFile(skillPath, 'utf8')).toBe(beforeSkill)
    expect(await readFile(disabledPath, 'utf8')).toBe(beforeDisabled)
  })
})
