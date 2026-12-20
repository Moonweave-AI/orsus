/**
 * Deterministic regressions for standalone pre-write override rollback failure
 * (`Q02-R9-SKILL-ROLLBACK-READ-FAILURE`) and `CapabilityInstallations` unresolved rollback reporting.
 */
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import SessionStore, { SessionId } from '@moonweaveai/orsus-session'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { createCapabilityCatalogPlugin, Config as CatalogConfig, fetchTransport } from '../src/index.ts'
import { capabilityEntryId } from '../src/ids.ts'
import { createSkillInstaller } from '../src/plugin-installer.ts'
import { planDigest } from '../src/plan-digest.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async mkdir(...args: Parameters<typeof actual.mkdir>) {
      const target = typeof args[0] === 'string' ? args[0] : ''
      if (globalThis.__q02r10BreakMkdirFor !== undefined && target === globalThis.__q02r10BreakMkdirFor) {
        const disabledFile = globalThis.__q02r10DisabledToDir
        if (disabledFile !== undefined) {
          rmSync(disabledFile, { force: true })
          mkdirSync(disabledFile, { recursive: true })
        }
        throw new Error('forced mkdir failure before write')
      }
      await actual.mkdir(...args)
    },
  }
})

declare global {
  var __q02r10BreakMkdirFor: string | undefined
  var __q02r10DisabledToDir: string | undefined
}

const tempDirs: string[] = []

afterEach(async () => {
  globalThis.__q02r10BreakMkdirFor = undefined
  globalThis.__q02r10DisabledToDir = undefined
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r10 standalone pre-write rollback and install-service unresolved reporting', () => {
  it('removes the original active manifest even when standalone install fails before wroteSkill and override restore fails', async () => {
    const tmpHome = await mkdtemp(join(tmpdir(), 'cap-r10-prewrite-'))
    tempDirs.push(tmpHome)
    const skillsDir = join(tmpHome, 'skills')
    const disabledPath = join(skillsDir, '.disabled.json')
    const skillDir = join(skillsDir, 'pre-write-sk')
    const skillMd = join(skillDir, 'SKILL.md')
    await mkdir(skillDir, { recursive: true })
    await writeFile(skillMd, '---\nname: pre-write-sk\n---\norig', 'utf8')
    await writeFile(disabledPath, JSON.stringify(['pre-write-sk'], null, 2) + '\n', 'utf8')
    globalThis.__q02r10BreakMkdirFor = skillDir
    globalThis.__q02r10DisabledToDir = disabledPath
    const reloads: string[] = []
    await expect(createSkillInstaller({
      workspaceDomain: () => undefined,
      configEditor: () => undefined,
      skills: () => undefined,
      emitSkillReload: (p?: string) => { if (p !== undefined) reloads.push(p) },
      defaultSpaceId: () => 'sp-a',
      defaultApproverId: () => 'owner-a',
      orsusHome: () => tmpHome,
      residentGrants: () => undefined,
    }).install({
      entry: {
        id: capabilityEntryId('skill', 'pre-write-sk', '1.0.0'),
        kind: 'skill',
        name: 'pre-write-sk',
        version: '1.0.0',
        description: 'd',
        publisher: 'acme',
        publisherEvidence: 'none',
        digest: undefined,
        permissions: [],
        network: [],
        credentials: [],
        costNotes: '',
      },
      scope: 'deployment',
      agent: { id: 'a-1', ctx: new Context() } as never,
      approver: { kind: 'human', id: 'owner-a' },
    }, new AbortController().signal)).rejects.toSatisfy((error: unknown) => (
      typeof error === 'object' && error !== null
      && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
      && error instanceof Error && /pre-write-sk/.test(error.message) && /unresolved/.test(error.message)
    ))
    expect(existsSync(skillMd)).toBe(false)
    expect(reloads).toContain(skillMd)
    expect(reloads).toContain(disabledPath)
  })

  it('preserves unresolved Phase 2 rollback details instead of claiming nothing was installed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    await ctx.plugin(
      createCapabilityCatalogPlugin({ clock: createFakeClock(new Date(0)), transport: fetchTransport }),
      CatalogConfig({ install: { allowDeploymentScope: true, timeoutSeconds: 30 } }),
    )
    const entry = {
      id: capabilityEntryId('skill', 'unres-sk', '1.0.0'),
      kind: 'skill' as const,
      name: 'unres-sk',
      version: '1.0.0',
      publisher: 'acme',
      publisherEvidence: 'none' as const,
      digest: undefined,
      description: 'unres',
      permissions: [],
      network: [],
      credentials: [],
      costNotes: '',
    }
    ctx.capabilities.registerSource({ name: 'unres', read: async () => ({ entries: [entry], rejected: [] }) })
    await ctx.capabilities.refresh()
    ctx.capabilityInstalls.registerInstaller({
      kind: 'skill',
      preview: () => ({ changes: ['install'] }),
      install: async () => {
        throw new Error('disk full; rollback unresolved for: unres-sk (EISDIR)')
      },
    })
    try {
      const session = ctx.sessions.create(SessionId('unres-ses'))
      const agent = { id: session.id, session, ctx } as never
      const plan = ctx.capabilityInstalls.plan({ entry: entry.id, scope: 'deployment', agent, reason: 'r10' })
      await expect(ctx.capabilityInstalls.install(
        plan,
        agent,
        { approver: { kind: 'human', id: 'owner' }, requestId: 'req-1', planDigest: planDigest(plan) },
        new AbortController().signal,
      )).rejects.toSatisfy((error: unknown) => (
        typeof error === 'object' && error !== null
        && 'code' in error && error.code === 'CAPABILITY_INSTALL_FAILED'
        && error instanceof Error
        && /rollback is unresolved/.test(error.message)
        && !/nothing was installed/i.test(error.message)
      ))
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
