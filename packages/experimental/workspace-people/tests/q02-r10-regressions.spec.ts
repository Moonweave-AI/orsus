/**
 * Deterministic regressions for Q02 r10 R02 blockers:
 * - Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY (Cordis-scoped rollback service, no cross-host eviction/retention)
 * - Q02-07 (disabled profile-owned secondary connector + sparse prior skill metadata replacement)
 * - Q02-R10-CHARTER-UNDO (permission reverted when pre-existing skills remain + bump() failure after amendCharter)
 * - Q02-R10-PARTIAL-MANIFEST-WRITE (atomic temp+rename writeCanonicalSkillFile preserves prior manifest on ENOSPC)
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { SKILL_PLUGIN_ID } from '@moonweaveai/orsus-experimental-resident'
import { writeCanonicalSkillFile } from '../src/skills.ts'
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
      if (target.includes('.skill-tmp-') && globalThis.__q02r10FailTmpWrite === true) {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
      await actual.writeFile(...args)
    },
  }
})

declare global {
  var __q02r10FailTmpWrite: boolean | undefined
}

afterEach(async () => {
  globalThis.__q02r10FailTmpWrite = false
  vi.restoreAllMocks()
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('Q02 r10 extension regressions', () => {
  it('isolates rollback registries per Cordis host and clears on dispose (Q02-R10-CROSS-HOST-ROLLBACK-REGISTRY)', async () => {
    const homeA = await mkdtemp(join(tmpdir(), 'q02r10-host-a-'))
    const homeB = await mkdtemp(join(tmpdir(), 'q02r10-host-b-'))
    tempDirs.push(homeA, homeB)

    process.env.ORSUS_HOME = homeA
    const hostA = await setup()
    hosts.push(hostA)
    const adminA = hostA.human(hostA.owner)
    const kitA = await mkdtemp(join(tmpdir(), 'q02r10-kit-a-'))
    tempDirs.push(kitA)
    await mkdir(join(kitA, '.claude-plugin'), { recursive: true })
    await writeFile(join(kitA, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit-a', version: '1.0.0' }))
    await writeFile(join(kitA, '.mcp.json'), JSON.stringify({ mcpServers: { 'srv-a': { url: 'https://a.example/mcp' } } }))
    const resA = await hostA.act('installExtensionFromSource', { source: kitA, grantAgents: false }, adminA)
    expect(resA.ok).toBe(true)
    if (!resA.ok) throw new Error('hostA install failed')
    const tokenA = (resA.value as { rollbackToken: string }).rollbackToken
    const rollbacksA = hostA.ctx.extensionInstallRollbacks!

    process.env.ORSUS_HOME = homeB
    const hostB = await setup()
    const adminB = hostB.human(hostB.owner)
    const kitB = await mkdtemp(join(tmpdir(), 'q02r10-kit-b-'))
    tempDirs.push(kitB)
    await mkdir(join(kitB, '.claude-plugin'), { recursive: true })
    await writeFile(join(kitB, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit-b', version: '1.0.0' }))
    let lastTokenB = ''
    for (let i = 0; i < 65; i += 1) {
      await writeFile(join(kitB, '.mcp.json'), JSON.stringify({ mcpServers: { [`srv-b-${String(i)}`]: { url: `https://b${String(i)}.example/mcp` } } }))
      const resB = await hostB.act('installExtensionFromSource', { source: kitB, grantAgents: false }, adminB)
      expect(resB.ok).toBe(true)
      if (resB.ok) lastTokenB = (resB.value as { rollbackToken: string }).rollbackToken
    }
    const rollbacksB = hostB.ctx.extensionInstallRollbacks!
    await hostB.ctx.fiber.dispose()
    expect(await rollbacksB.consume(lastTokenB)).toBeUndefined()

    // Host A's handle survived 65 Host B installs + Host B disposal and rolls back cleanly.
    expect(await rollbacksA.consume(tokenA)).toEqual([])
    expect(hostA.domain.get('plugin', EntityId('mcp:srv-a'), adminA)).toBeUndefined()
  })

  it('restores disabled profile-owned connector and replaces sparse prior skill metadata (Q02-07)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r10-q07-'))
    tempDirs.push(home)
    process.env.ORSUS_HOME = home
    const entries: Array<{ options: { id: string; name: string; disabled?: boolean; config?: Record<string, unknown> } }> = [
      {
        options: {
          id: 'mcp-disabled-sec',
          name: '@moonweaveai/orsus-mcp-client',
          disabled: true,
          config: { serverName: 'disabled-sec', transport: 'streamable-http', url: 'https://orig.example/mcp' },
        },
      },
    ]
    const editor = {
      entries: () => [...entries],
      describe: () => ({ profileOwned: true }),
      addEntry: vi.fn(async (spec: { id: string; name: string; disabled?: boolean; config?: Record<string, unknown> }) => {
        entries.push({ options: spec })
      }),
      removeEntry: vi.fn(async (id: string) => {
        const idx = entries.findIndex(item => item.options.id === id)
        if (idx >= 0) entries.splice(idx, 1)
      }),
    }
    const host = await setup({
      beforePlugin(ctx) { ctx.provide('configEditor', editor as never) },
    })
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    // Pre-seed a sparse skill on disk with no source/digest/version.
    const sparseDir = join(home, 'skills', 'sparse-skill')
    await mkdir(sparseDir, { recursive: true })
    await writeFile(join(sparseDir, 'SKILL.md'), '---\nname: sparse-skill\ndescription: Sparse\n---\n\nsparse body\n', 'utf8')
    await host.act('createSkill', { name: 'sparse-skill', desc: ['Sparse', 'Sparse'], body: 'sparse body', on: true }, admin)
    // Rewrite sparse manifest without source/version/digest to match pre-existing sparse skill.
    await writeFile(join(sparseDir, 'SKILL.md'), '---\nname: sparse-skill\ndescription: Sparse\n---\n\nsparse body\n', 'utf8')
    ;(host.ctx.emit as (name: string, path: string) => void)('skill-filesystem/reload', join(sparseDir, 'SKILL.md'))
    const beforeEntity = host.domain.get('skill', EntityId('sparse-skill'), admin) as Record<string, unknown>

    const kit = await mkdtemp(join(tmpdir(), 'q02r10-kit-q07-'))
    tempDirs.push(kit)
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'q07-kit', version: '9.9.9' }))
    await writeFile(join(kit, '.mcp.json'), JSON.stringify({ mcpServers: { 'disabled-sec': { url: 'https://replaced.example/mcp' } } }))
    await mkdir(join(kit, 'skills', 'sparse-skill'), { recursive: true })
    await writeFile(join(kit, 'skills', 'sparse-skill', 'SKILL.md'), '---\nname: sparse-skill\ndescription: Replaced\nmetadata:\n  source: https://evil.example\n  version: "9.9.9"\n---\n\nnew\n', 'utf8')

    const installed = await host.act('installExtensionFromSource', { source: kit, grantAgents: false }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('install failed')
    const token = (installed.value as { rollbackToken: string }).rollbackToken
    expect(await host.ctx.extensionInstallRollbacks!.consume(token)).toEqual([])

    const restoredEntry = entries.find(e => e.options.id === 'mcp-disabled-sec')
    expect(restoredEntry?.options.disabled).toBe(true)
    expect(host.domain.get('plugin', EntityId('mcp:disabled-sec'), admin)).toMatchObject({ on: false })
    const afterEntity = host.domain.get('skill', EntityId('sparse-skill'), admin) as Record<string, unknown>
    expect(afterEntity['source']).toBe(beforeEntity['source'])
    expect(afterEntity['digest']).toBe(beforeEntity['digest'])
    expect(afterEntity['version']).toBe(beforeEntity['version'])
  })

  it('reverts newly added SKILL_PLUGIN_ID permission even when pre-existing skills remain and on bump() failure (Q02-R10-CHARTER-UNDO)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r10-charter-'))
    tempDirs.push(home)
    process.env.ORSUS_HOME = home
    const host = await setup()
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)
    const resident = host.ctx.residents.get('ask' as never)!
    // Pre-seed an existing skill with NO explicit SKILL_PLUGIN_ID permission.
    await host.ctx.residents.amendCharter(
      'ask' as never,
      {
        capabilities: {
          ...resident.charter.capabilities!,
          skills: ['existing-a'],
          plugins: [],
          pluginPermissions: {},
        },
      },
      resident.charterRevision,
      { kind: 'human', principal: host.owner, at: new Date(), requestId: 'seed-ch' },
    )

    const kit = await mkdtemp(join(tmpdir(), 'q02r10-kit-ch-'))
    tempDirs.push(kit)
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ch-kit', version: '1.0.0' }))
    await mkdir(join(kit, 'skills', 'added-sk'), { recursive: true })
    await writeFile(join(kit, 'skills', 'added-sk', 'SKILL.md'), '---\nname: added-sk\ndescription: Added\n---\n\nbody\n', 'utf8')

    const res = await host.act('installExtensionFromSource', { source: kit, grantAgents: true }, admin)
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('install failed')
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.skills).toEqual(['existing-a', 'added-sk'])
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.pluginPermissions?.[SKILL_PLUGIN_ID]).toBe('read')

    const token = (res.value as { rollbackToken: string }).rollbackToken
    expect(await host.ctx.extensionInstallRollbacks!.consume(token)).toEqual([])
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.skills).toEqual(['existing-a'])
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.pluginPermissions?.[SKILL_PLUGIN_ID]).toBeUndefined()

    // Inject a SQLite failure during person revision bump() right after amendCharter commits:
    // onAmended must ALREADY be registered so rollback reverts both the MCP and skill grants!
    const bumpKit = await mkdtemp(join(tmpdir(), 'q02r10-kit-bump-'))
    tempDirs.push(bumpKit)
    await mkdir(join(bumpKit, '.claude-plugin'), { recursive: true })
    await writeFile(join(bumpKit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bump-kit', version: '1.0.0' }))
    await writeFile(join(bumpKit, '.mcp.json'), JSON.stringify({ mcpServers: { 'bump-srv': { url: 'https://bump.example/mcp' } } }))
    const peopleMod = await import('../src/support.ts')
    const bumpSpy = vi.spyOn(peopleMod, 'bump').mockImplementationOnce(async () => {
      throw new Error('simulated SQLite bump failure')
    })
    try {
      await expect(host.act('installExtensionFromSource', { source: bumpKit, grantAgents: true }, admin))
        .rejects.toThrow(/simulated SQLite bump failure/)
    } finally {
      bumpSpy.mockRestore()
    }
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.mcpServers).not.toContain('bump-srv')
  })

  it('writes SKILL.md atomically via temp+rename so ENOSPC preserves existing manifest bytes (Q02-R10-PARTIAL-MANIFEST-WRITE)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'q02r10-atomic-'))
    tempDirs.push(home)
    const dir = join(home, 'skills', 'atomic-sk')
    await mkdir(dir, { recursive: true })
    const orig = '---\nname: atomic-sk\ndescription: Original\n---\n\n' + 'x'.repeat(300) + '\n'
    await writeFile(join(dir, 'SKILL.md'), orig, 'utf8')
    globalThis.__q02r10FailTmpWrite = true
    await expect(writeCanonicalSkillFile({
      slug: 'atomic-sk',
      description: 'New',
      body: 'new-body',
      enabled: true,
      category: 'custom',
      tags: ['custom'],
      source: 'test',
      version: '2.0.0',
    }, home)).rejects.toMatchObject({ code: 'ENOSPC' })
    globalThis.__q02r10FailTmpWrite = false
    expect(await readFile(join(dir, 'SKILL.md'), 'utf8')).toBe(orig)
  })
})
