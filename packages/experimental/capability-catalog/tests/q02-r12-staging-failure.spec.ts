/**
 * Deterministic regressions for Q02 r12 local skill staging failures in `capability-catalog`
 * (`Q02-R12-SKILL-ROLLBACK-STAGING-FAILURE`).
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
    async mkdir(...args: Parameters<typeof actual.mkdir>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r12FailStagingMkdir === target) {
        throw Object.assign(new Error('ENOSPC: staging mkdir failed'), { code: 'ENOSPC' })
      }
      await actual.mkdir(...args)
    },
    async rename(...args: Parameters<typeof actual.rename>) {
      const src = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r12FailStagingRenameSrc === src) {
        throw Object.assign(new Error('EACCES: staging rename failed'), { code: 'EACCES' })
      }
      await actual.rename(...args)
    },
  }
})

declare global {
  var __q02r12FailStagingMkdir: string | undefined
  var __q02r12FailStagingRenameSrc: string | undefined
}

const tempDirs: string[] = []

afterEach(async () => {
  globalThis.__q02r12FailStagingMkdir = undefined
  globalThis.__q02r12FailStagingRenameSrc = undefined
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r12 local skill staging failure containment', () => {
  it.each([
    { label: 'ENOSPC on staging root mkdir', mode: 'mkdir' as const, codePattern: /ENOSPC/ },
    { label: 'EACCES on initial directory rename', mode: 'rename' as const, codePattern: /EACCES/ },
  ])('removes only SKILL.md, preserves references/*, and deactivates on $label', async ({ mode, codePattern }) => {
    const tmpHome = await mkdtemp(join(tmpdir(), `cap-r12-stage-${mode}-`))
    tempDirs.push(tmpHome)
    const skillDir = join(tmpHome, 'skills', 'stage-sk')
    const refFile = join(skillDir, 'references', 'keep.md')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(join(skillDir, 'references'), { recursive: true })
    await writeFile(refFile, 'keep-me', 'utf8')
    const deactivateSpy = vi.fn(async () => undefined)
    const reloads: string[] = []

    await expect(createSkillInstaller({
      workspaceDomain: () => ({
        get: () => undefined,
        act: vi.fn(async (name: string) => {
          if (name === 'createSkill') {
            await writeFile(skillMd, '---\nname: stage-sk\n---\nrejected-body', 'utf8')
            if (mode === 'mkdir') globalThis.__q02r12FailStagingMkdir = join(tmpHome, '.skills-trash-staging')
            else globalThis.__q02r12FailStagingRenameSrc = skillDir
            return { ok: true, value: 'stage-sk' }
          }
          return { ok: true }
        }),
      }),
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: (p?: string) => { if (p !== undefined) reloads.push(p) },
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      extensionRollbacks: () => ({
        consume: async () => undefined,
        discard: () => undefined,
        deactivateSkillFailClosed: deactivateSpy,
      }),
      residentGrants: () => ({
        resolveAgentSpace: () => ({ residentId: 'res-a', spaceId: 'sp-a' }),
        grantPlugins: async () => undefined,
        grantMcpServer: async () => undefined,
        grantSkill: async () => { throw installFailure('CAPABILITY_SCOPE_DENIED', { en: 'denied', zh: '拒绝' }) },
      }),
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'stage-sk', '1.0.0'),
        kind: 'skill',
        name: 'stage-sk',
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
      agent: { id: 'a-st', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
      typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
      && error instanceof Error
      && codePattern.test(error.message)
      && /unresolved/.test(error.message)
    ))

    expect(existsSync(skillMd)).toBe(false)
    expect(await readFile(refFile, 'utf8')).toBe('keep-me')
    expect(deactivateSpy).toHaveBeenCalledWith('sp-a', 'stage-sk')
    expect(reloads).toContain(skillMd)
  })
})
