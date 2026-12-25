/**
 * Deterministic regressions for Q02 r11 manifest restore and deactivation propagation
 * in `capability-catalog` (`Q02-R11-DENIED-MANIFEST-REPUBLISHED`, `Q02-R11-DEACTIVATION-SYNC-FAILURE`).
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { capabilityEntryId } from '../src/ids.ts'
import { installFailure } from '../src/errors.ts'
import { createSkillInstaller } from '../src/plugin-installer.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async writeFile(...args: Parameters<typeof actual.writeFile>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r11CapFailRestoreTmp === true && target.includes('.skill-tmp-')) {
        throw Object.assign(new Error('ENOSPC: restore tmp failed'), { code: 'ENOSPC' })
      }
      await actual.writeFile(...args)
    },
  }
})

declare global {
  var __q02r11CapFailRestoreTmp: boolean | undefined
}

const tempDirs: string[] = []

afterEach(async () => {
  globalThis.__q02r11CapFailRestoreTmp = false
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r11 capability-catalog manifest restore and deactivation propagation', () => {
  it('removes rejected manifest and reports unresolved when standalone atomic restore hits ENOSPC', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-r11-enospc-'))
    tempDirs.push(tmpHome)
    const skillDir = join(tmpHome, 'skills', 'std-sk')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(skillDir, { recursive: true })
    await writeFile(skillMd, '---\nname: std-sk\n---\norig', 'utf8')
    const reloads: string[] = []

    await expect(createSkillInstaller({
      workspaceDomain: () => undefined,
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: (p?: string) => { if (p !== undefined) reloads.push(p) },
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: async () => {
          globalThis.__q02r11CapFailRestoreTmp = true
          throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' })
        },
      }),
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'std-sk', '1.0.0'),
        kind: 'skill',
        name: 'std-sk',
        version: '1.0.0',
        publisher: 'acme',
        publisherEvidence: 'none',
        digest: undefined,
        costNotes: '',
        description: 'd',
        permissions: [],
        network: [],
        credentials: [],
      },
      scope: 'agent',
      agent: { id: 'a-1', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
      typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
      && error instanceof Error
      && /ENOSPC/.test(error.message)
      && /unresolved/.test(error.message)
    ))

    expect(existsSync(skillMd)).toBe(false)
    expect(reloads).toContain(skillMd)
  })

  it('puts the prior manifest back when a workspace install over an existing skill is cancelled', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-prior-manifest-'))
    tempDirs.push(tmpHome)
    const skillDir = join(tmpHome, 'skills', 'std-sk')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(skillDir, { recursive: true })
    await writeFile(skillMd, '---\nname: std-sk\n---\norig', 'utf8')
    const cancel = new AbortController()

    await expect(createSkillInstaller({
      workspaceDomain: () => ({
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await writeFile(skillMd, '---\nname: std-sk\n---\nreplaced', 'utf8')
            cancel.abort(new DOMException('cancelled', 'AbortError'))
          }
          return { ok: true, value: 'std-sk' }
        }),
      }),
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      residentGrants: () => undefined,
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'std-sk', '1.0.0'),
        kind: 'skill',
        name: 'std-sk',
        version: '1.0.0',
        publisher: 'acme',
        publisherEvidence: 'none',
        digest: undefined,
        costNotes: '',
        description: 'd',
        permissions: [],
        network: [],
        credentials: [],
      },
      scope: 'deployment',
      agent: { id: 'a-1', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' })

    expect(await readFile(skillMd, 'utf8')).toBe('---\nname: std-sk\n---\norig')
  })

  it('propagates deactivation failure details instead of swallowing them in rollbackWorkspaceSkill', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-r11-deact-'))
    tempDirs.push(tmpHome)
    const disabledPath = join(tmpHome, 'skills', '.disabled.json')
    await mkdir(join(tmpHome, 'skills'), { recursive: true })
    await writeFile(disabledPath, '[]\n', 'utf8')

    await expect(createSkillInstaller({
      workspaceDomain: () => ({
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await rm(disabledPath, { recursive: true, force: true })
            await mkdir(disabledPath, { recursive: true })
            return { ok: true, value: 'deact-fail' }
          }
          return { ok: false, reason: 'delete blocked' }
        }),
      }),
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: vi.fn(),
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      extensionRollbacks: () => ({
        consume: async () => undefined,
        discard: () => undefined,
        deactivateSkillFailClosed: async () => { throw new Error('bump failed') },
      }),
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
      }),
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'deact-fail', '1.0.0'),
        kind: 'skill',
        name: 'deact-fail',
        version: '1.0.0',
        publisher: 'acme',
        publisherEvidence: 'none',
        digest: undefined,
        costNotes: '',
        description: 'd',
        permissions: [],
        network: [],
        credentials: [],
      },
      scope: 'agent',
      agent: { id: 'a-2', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
      typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
      && error instanceof Error
      && /deactivation failed: bump failed/.test(error.message)
      && /unresolved/.test(error.message)
    ))
  })

  it('restores prior sparse skill metadata hint closure on failed local update compensation', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-r11-sparse-'))
    tempDirs.push(tmpHome)
    const skillDir = join(tmpHome, 'skills', 'sparse-sk')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(skillDir, { recursive: true })
    await writeFile(skillMd, '---\nname: sparse-sk\ndescription: sparse\n---\norig sparse body\n', 'utf8')
    const events: string[] = []
    const restoreMeta = vi.fn(() => { events.push('restoreMeta') })

    await expect(createSkillInstaller({
      workspaceDomain: () => ({
        get: (kind: string, id: string) => kind === 'skill' && id === 'sparse-sk'
          ? { id: 'sparse-sk', desc: ['sparse', 'sparse'], body: 'orig sparse body', on: true }
          : undefined,
        act: vi.fn(async () => {
          events.push('updateSkill')
          await writeFile(skillMd, '---\nname: sparse-sk\nsource: workspace\nversion: 1.0.0\n---\nnew body\n', 'utf8')
          return { ok: true, value: 'sparse-sk' }
        }),
      }),
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: (p?: string) => { if (p === skillMd) events.push('reload') },
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      extensionRollbacks: () => ({
        consume: async () => undefined,
        discard: () => undefined,
        deactivateSkillFailClosed: async () => undefined,
        captureSkillMetaRestore: () => restoreMeta,
      }),
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
      }),
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'sparse-sk', '2.0.0'),
        kind: 'skill',
        name: 'sparse-sk',
        version: '2.0.0',
        publisher: 'acme',
        publisherEvidence: 'none',
        digest: undefined,
        costNotes: '',
        description: 'updated',
        permissions: [],
        network: [],
        credentials: [],
      },
      scope: 'agent',
      agent: { id: 'a-3', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toThrow(/denied/)

    expect(restoreMeta).toHaveBeenCalledTimes(1)
    expect(events.indexOf('restoreMeta')).toBeLessThan(events.indexOf('reload'))
  })
})
