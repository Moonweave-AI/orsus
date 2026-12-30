/**
 * Integration tests for ExtensionNormalizer: all 4 canonical tracks (Orsus bundle, MCP server,
 * Skill, and third-party / Claude Code plugin) plus inspectExtensionSource, installExtensionFromSource,
 * and importMcpServersJson workspace actions.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import {
  inspectInternetExtension, normalizeSkillMarkdown, parseMcpServersPayload, sanitizeServerName,
} from '../src/index.ts'
import { readDisabledSkillOverrideState, readDisabledSkillOverrides } from '../src/skills.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
const tempDirs: string[] = []
const originalOrsusHome = process.env.ORSUS_HOME

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  if (originalOrsusHome === undefined) delete process.env.ORSUS_HOME
  else process.env.ORSUS_HOME = originalOrsusHome
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-ext-norm-'))
  tempDirs.push(dir)
  return dir
}

function fakeFetch(routes: Readonly<Record<string, string | object>>): typeof fetch {
  return vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const match = routes[url]
    if (match === undefined) return new Response('Not found', { status: 404 })
    if (typeof match === 'string') return new Response(match, { status: 200 })
    return new Response(JSON.stringify(match), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

describe('ExtensionNormalizer pure helpers', () => {
  it('classifies a skill by its name and description, not by the folder or URL it came from', () => {
    const local = normalizeSkillMarkdown('# Weekly menu\n\nPlan meals for the family week.', {
      name: 'meal-planner',
      source: '/Users/someone/test-home/code/build/skills/meal-planner',
    })
    expect(local.category).toBe('custom')
    const hosted = normalizeSkillMarkdown('# Weekly menu\n\nPlan meals for the family week.', {
      name: 'meal-planner',
      source: 'https://github.com/acme/skills/blob/main/meal-planner/SKILL.md',
    })
    expect(hosted.category).toBe('custom')
  })

  it('synthesizes canonical YAML frontmatter and SHA-256 digest for raw SKILL.md without frontmatter', () => {
    const plan = normalizeSkillMarkdown(
      '# Incident Triage\n\nCollect logs from Sentry and summarize the root cause.',
      {
        name: 'incident-triage',
        source: 'https://raw.githubusercontent.com/acme/ops/main/skills/incident-triage/SKILL.md',
      },
    )
    expect(plan.slug).toBe('incident-triage')
    expect(plan.category).toBe('data-ops')
    expect(plan.markdown).toContain('---')
    expect(plan.markdown).toContain('name: incident-triage')
    expect(plan.markdown).toContain('category: "data-ops"')
    expect(plan.markdown).toContain('version: "1.0.0"')
    const expectedHash = createHash('sha256')
      .update(`${plan.slug}\0${plan.description}\0${plan.body}`)
      .digest('hex')
    expect(plan.digest).toBe(`sha256:${expectedHash}`)
  })

  it('infers an unnamed skill from its Markdown heading', () => {
    expect(normalizeSkillMarkdown('# Review Notes\n\nSummarize the changes.', { source: 'local' })).toMatchObject({
      slug: 'review-notes', name: 'review-notes', description: 'Summarize the changes.',
    })
  })

  it('prefers a valid frontmatter name over a slug hint', () => {
    const plan = normalizeSkillMarkdown('---\nname: audit-echo-skill\n---\nAudit the echo.', {
      slug: 'staging-folder',
      source: 'local',
    })

    expect(plan).toMatchObject({ slug: 'audit-echo-skill', name: 'audit-echo-skill' })
    expect(plan.markdown).toContain('\nname: audit-echo-skill\n')
  })

  it('uses the slug hint when the frontmatter name is invalid', () => {
    const plan = normalizeSkillMarkdown('---\nname: ../bad-name\n---\nAudit the echo.', {
      slug: 'safe-skill',
      source: 'local',
    })

    expect(plan).toMatchObject({ slug: 'safe-skill', name: 'safe-skill' })
  })

  it('parses standard { "mcpServers": { ... } } payloads with stdio env/cwd and HTTP headers', () => {
    const payload = JSON.stringify({
      mcpServers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_demo' },
          cwd: '/tmp/repo',
        },
        notion: {
          url: 'https://mcp.notion.com/mcp',
          headers: { Authorization: 'Bearer secret' },
        },
      },
    })
    const plans = parseMcpServersPayload(payload)
    expect(plans).toHaveLength(2)
    expect(plans[0]).toMatchObject({
      serverName: 'github',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_demo' },
      cwd: '/tmp/repo',
      category: 'development',
    })
    expect(plans[1]).toMatchObject({
      serverName: 'notion',
      transport: 'streamable-http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: 'Bearer secret' },
      category: 'docs',
    })
  })
})

describe('ExtensionNormalizer 4 canonical tracks & workspace actions', () => {
  it('Track 1: detects and installs an official Orsus bundle via ctx.pluginManager', async () => {
    const fetchMock = fakeFetch({
      'https://raw.githubusercontent.com/moonweave/orsus-pack/HEAD/package.json': {
        name: '@moonweaveai/orsus-sample-pack',
        version: '1.2.0',
        description: 'Official research sample bundle',
        orsus: { bundle: { patch: './cordis.patch.yml' } },
      },
    })
    vi.stubGlobal('fetch', fetchMock)

    const host = await setup({
      bundles: [],
      servers: [],
    })
    hosts.push(host)
    const admin = host.human(host.owner)
    host.manager.installBundle.mockImplementationOnce(async (spec: string) => {
      host.bundles.push({
        name: '@moonweaveai/orsus-sample-pack',
        installed: true,
        enabled: true,
        official: true,
        availability: 'profile',
        source: spec,
        version: '1.2.0',
      })
      return {
        changed: true,
        application: 'applied',
        stage: 'install',
        target: spec,
        bundle: '@moonweaveai/orsus-sample-pack',
      }
    })

    const inspected = await host.act('inspectExtensionSource', {
      source: 'https://github.com/moonweave/orsus-pack',
    }, admin)
    expect(inspected).toMatchObject({
      ok: true,
      value: {
        track: 'orsus-bundle',
        name: '@moonweaveai/orsus-sample-pack',
        category: 'research',
      },
    })

    const installed = await host.act('installExtensionFromSource', {
      source: 'https://github.com/moonweave/orsus-pack',
    }, admin)
    expect(installed).toMatchObject({
      ok: true,
      value: {
        track: 'orsus-bundle',
        installedBundles: ['@moonweaveai/orsus-sample-pack'],
      },
    })
    expect(host.manager.installBundle).toHaveBeenCalledWith('https://github.com/moonweave/orsus-pack.git', undefined)
    await host.act('installExtensionFromSource', {
      source: 'https://github.com/moonweave/orsus-pack', approvedBuilds: ['esbuild'],
    }, admin)
    expect(host.manager.installBundle).toHaveBeenLastCalledWith('https://github.com/moonweave/orsus-pack.git', { approvedBuilds: ['esbuild'] })
    host.manager.installBundle.mockResolvedValueOnce({
      changed: true, application: 'restart-required', restartReason: 'host-module', stage: 'install', target: 'x',
      bundle: '@moonweaveai/orsus-sample-pack',
    })
    await expect(host.act('installExtensionFromSource', { source: 'https://github.com/moonweave/orsus-pack' }, admin))
      .resolves.toMatchObject({ ok: true, value: { restart: 'host-module' } })
  })

  it('Track 2: normalizes MCP JSON, npx, uvx, and HTTP URLs into mcp-client config, probes tools, and grants Residents', async () => {
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const addEntry = vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
      entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
    })
    const testFn = vi.fn(async () => ({
      ok: true,
      tools: [{ name: 'list_issues', description: 'List issues' }, { name: 'create_issue', description: 'Create issue' }],
      protocolEra: '2025',
      durationMs: 9,
    }))

    const host = await setup({
      servers: [],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => entries,
          addEntry,
          removeEntry: vi.fn(async () => undefined),
          describe: () => ({ profileOwned: true }),
        } as never)
        const mcpSvc = ctx.get('mcpResources')
        if (mcpSvc !== undefined) Object.assign(mcpSvc, { test: testFn })
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)

    const mcpJson = JSON.stringify({
      mcpServers: {
        linear: {
          url: 'https://mcp.linear.app/mcp',
          headers: { Authorization: 'Bearer lin_123' },
        },
        postgres: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/db'],
          env: { PGPASSWORD: 'secret' },
          cwd: '/tmp/db',
        },
      },
    })

    const imported = await host.act('importMcpServersJson', { json: mcpJson }, admin)
    expect(imported).toMatchObject({
      ok: true,
      value: {
        track: 'mcp-server',
        installedMcpServers: [
          { id: 'mcp:linear', serverName: 'linear', transport: 'streamable-http', probed: true, toolCount: 2 },
          { id: 'mcp:postgres', serverName: 'postgres', transport: 'stdio', probed: true, toolCount: 2 },
        ],
      },
    })
    const postgresCall = addEntry.mock.calls.map(([row]) => row).find(row => row.id === 'mcp-postgres')
    expect(postgresCall).toMatchObject({
      id: 'mcp-postgres',
      name: '@moonweaveai/orsus-mcp-client',
      config: {
        transport: 'stdio',
        serverName: 'postgres',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/db'],
        env: { PGPASSWORD: 'secret' },
        cwd: '/tmp/db',
      },
    })
    // Active residents immediately receive autonomy-appropriate MCP server access with safe attestation!
    expect(host.residents.get('ask')?.charter.capabilities?.pluginPermissions['mcp:linear']).toBe('ask')
    expect(host.residents.get('ask')?.charter.capabilities?.pluginPermissions['mcp:postgres']).toBe('ask')
    expect(host.residents.get('full')?.charter.capabilities?.pluginPermissions['mcp:linear']).toBe('write')
    expect(host.residents.get('full')?.charter.capabilities?.pluginPermissions['mcp:postgres']).toBe('write')
    expect(host.domain.get('plugin', EntityId('mcp:postgres'), admin)).toMatchObject({
      category: 'data-ops',
      cwd: '/tmp/db',
      envKeys: ['PGPASSWORD'],
    })

    // Also supports uvx / npx one-click installs with custom env override.
    const uvxInstall = await host.act('installExtensionFromSource', {
      source: 'uvx mcp-server-sqlite --db-path /tmp/a.db',
      env: { SQLITE_MODE: 'rw' },
    }, admin)
    expect(uvxInstall).toMatchObject({
      ok: true,
      value: {
        track: 'mcp-server',
        installedMcpServers: [{ serverName: 'sqlite', transport: 'stdio', probed: true }],
      },
    })
  })

  it('Track 3: normalizes a raw SKILL.md URL into $ORSUS_HOME/skills/<slug>/SKILL.md, reloads, and exposes to ctx.skills & Residents', async () => {
    const tempHome = await makeTempHome()
    process.env.ORSUS_HOME = tempHome
    const skillUrl = 'https://raw.githubusercontent.com/acme/playbooks/main/skills/code-audit/SKILL.md'
    const fetchMock = fakeFetch({
      [skillUrl]: '# Code Audit\n\nInspect diff for security, typing, and concurrency bugs.',
    })
    vi.stubGlobal('fetch', fetchMock)

    const reloadedPaths: Array<string | undefined> = []
    const host = await setup({
      skills: false,
      beforePlugin: async (ctx) => {
        await ctx.plugin(SkillRegistry)
        ctx.on('skill-filesystem/reload' as never, ((changedPath?: string) => {
          reloadedPaths.push(changedPath)
        }) as never)
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)

    const inspected = await host.act('inspectExtensionSource', { source: skillUrl }, admin)
    expect(inspected).toMatchObject({
      ok: true,
      value: {
        track: 'skill',
        category: 'development',
        skills: [{ slug: 'code-audit', category: 'development' }],
      },
    })

    const installed = await host.act('installExtensionFromSource', { source: skillUrl }, admin)
    expect(installed).toMatchObject({
      ok: true,
      value: {
        track: 'skill',
        installedSkills: [{
          id: 'code-audit',
          slug: 'code-audit',
          path: join(tempHome, 'skills', 'code-audit', 'SKILL.md'),
        }],
      },
    })

    const onDisk = await readFile(join(tempHome, 'skills', 'code-audit', 'SKILL.md'), 'utf8')
    expect(onDisk).toContain('name: code-audit')
    expect(onDisk).toContain('category: "development"')
    expect(onDisk).toContain('Inspect diff for security, typing, and concurrency bugs.')
    expect(reloadedPaths).toContain(join(tempHome, 'skills', 'code-audit', 'SKILL.md'))

    // Real SkillRegistry immediately exposes it for Work Sessions & Residents!
    const listed = await host.ctx.skills.list()
    expect(listed.map(item => item.name)).toContain('code-audit')
    const loaded = await host.ctx.skills.get('code-audit')
    expect(loaded?.content).toContain('Inspect diff for security')

    // Active residents retain unrestricted skills: [] while receiving SKILL_PLUGIN_ID and effective assignment.
    expect(host.residents.get('ask')?.charter.capabilities?.skills).toEqual([])
    expect(host.residents.get('ask')?.charter.capabilities?.plugins).toContain('@moonweaveai/orsus-tool-skill')
    expect(host.domain.get('skill', EntityId('code-audit'), admin)).toMatchObject({
      category: 'development',
      on: true,
      agents: ['ask', 'full'],
    })
  })

  it('previews and installs two local SKILL.md files under their respective names', async () => {
    const tempHome = await makeTempHome()
    process.env.ORSUS_HOME = tempHome
    const sourceRoot = await makeTempHome()
    const host = await setup({ skills: true })
    hosts.push(host)
    const admin = host.human(host.owner)
    const names = ['audit-echo-skill', 'review-echo-skill']

    for (const [index, name] of names.entries()) {
      const sourceDir = join(sourceRoot, `staging-${index}`)
      const source = join(sourceDir, 'SKILL.md')
      await mkdir(sourceDir)
      await writeFile(source, `---\nname: ${name}\ndescription: Echo instructions\n---\n\nRun ${name}.\n`)

      expect(await host.act('inspectExtensionSource', { source }, admin)).toMatchObject({
        ok: true,
        value: { track: 'skill', name, skills: [{ slug: name, name }] },
      })
      expect(await host.act('installExtensionFromSource', { source }, admin)).toMatchObject({
        ok: true,
        value: { installedSkills: [{ slug: name, path: join(tempHome, 'skills', name, 'SKILL.md') }] },
      })
    }

    for (const name of names) {
      const manifest = await readFile(join(tempHome, 'skills', name, 'SKILL.md'), 'utf8')
      expect(manifest).toContain(`\nname: ${name}\n`)
      expect(manifest).toContain(`Run ${name}.`)
    }
  })

  it('uses the parent directory for a local SKILL.md without a name regardless of filename case', async () => {
    const root = await makeTempHome()
    const sourceDir = join(root, 'parent-skill')
    const source = join(sourceDir, 'SkIlL.mD')
    await mkdir(sourceDir)
    await writeFile(source, '---\ndescription: Echo instructions\n---\n\n# Echo heading\n\nEcho body.\n')

    expect(await inspectInternetExtension(source)).toMatchObject({
      track: 'skill',
      name: 'parent-skill',
      skills: [{ slug: 'parent-skill', name: 'parent-skill' }],
    })
  })

  it('uses the file stem for an unnamed local Markdown skill outside a SKILL.md directory', async () => {
    const root = await makeTempHome()
    const source = join(root, 'review-notes.md')
    await writeFile(source, '# A different heading\n\nSummarize the changes.\n')

    expect(await inspectInternetExtension(source)).toMatchObject({
      track: 'skill', name: 'review-notes', skills: [{ slug: 'review-notes', name: 'review-notes' }],
    })
  })

  it('Track 4: unpacks a Claude Code plugin (.claude-plugin/plugin.json) into canonical skills AND MCP servers', async () => {
    const tempHome = await makeTempHome()
    process.env.ORSUS_HOME = tempHome
    const fetchMock = fakeFetch({
      'https://raw.githubusercontent.com/acme/claude-kit/main/.claude-plugin/plugin.json': {
        name: 'claude-research-kit',
        version: '2.1.0',
        description: 'Bundled academic research skills and MCP connector',
        skills: ['skills/lit-review'],
        mcpServers: {
          scholar: {
            url: 'https://mcp.scholar.example/mcp',
          },
        },
      },
      'https://raw.githubusercontent.com/acme/claude-kit/main/skills/lit-review/SKILL.md': [
        '---',
        'name: lit-review',
        'description: Synthesize peer-reviewed papers with citations',
        '---',
        '',
        'Query OpenAlex and arXiv, then compile a citation matrix.',
      ].join('\n'),
    })
    vi.stubGlobal('fetch', fetchMock)

    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const host = await setup({
      skills: false,
      servers: [],
      beforePlugin: async (ctx) => {
        await ctx.plugin(SkillRegistry)
        ctx.provide('configEditor' as never, {
          entries: () => entries,
          addEntry: vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
            entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
          }),
          removeEntry: vi.fn(async () => undefined),
          describe: () => ({ profileOwned: true }),
        } as never)
        const mcpSvc = ctx.get('mcpResources')
        if (mcpSvc !== undefined) {
          Object.assign(mcpSvc, {
            test: vi.fn(async () => ({ ok: true, tools: [{ name: 'search_papers' }], durationMs: 5 })),
          })
        }
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)

    const preview = await inspectInternetExtension('https://github.com/acme/claude-kit/tree/main', { fetchFn: fetchMock })
    expect(preview.track).toBe('claude-plugin')
    expect(preview.skills.map(s => s.slug)).toEqual(['lit-review'])
    expect(preview.mcpServers.map(m => m.serverName)).toEqual(['scholar'])

    const installed = await host.act('installExtensionFromSource', {
      source: 'https://github.com/acme/claude-kit/tree/main',
    }, admin)
    expect(installed).toMatchObject({
      ok: true,
      value: {
        track: 'claude-plugin',
        installedMcpServers: [{ id: 'mcp:scholar', serverName: 'scholar', probed: true, toolCount: 1 }],
        installedSkills: [{ id: 'lit-review', slug: 'lit-review', path: join(tempHome, 'skills', 'lit-review', 'SKILL.md') }],
      },
    })
    const diskSkill = await readFile(join(tempHome, 'skills', 'lit-review', 'SKILL.md'), 'utf8')
    expect(diskSkill).toContain('name: lit-review')
    expect(diskSkill).toContain('Query OpenAlex and arXiv')
    expect((await host.ctx.skills.list()).map(s => s.name)).toContain('lit-review')
    expect(entries.some(e => e.options.id === 'mcp-scholar')).toBe(true)
    expect(host.residents.get('ask')?.charter.capabilities?.skills).toEqual([])
    expect(host.residents.get('ask')?.charter.capabilities?.plugins).toContain('@moonweaveai/orsus-tool-skill')
    expect(host.residents.get('ask')?.charter.capabilities?.pluginPermissions['mcp:scholar']).toBe('ask')
    expect(host.residents.get('full')?.charter.capabilities?.pluginPermissions['mcp:scholar']).toBe('write')
  })

  it('requires genuine human Inbox approval before amending Resident charters when an Agent installs an MCP server', async () => {
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const host = await setup({
      servers: [],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => entries,
          addEntry: vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
            entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
          }),
          removeEntry: vi.fn(async () => undefined),
          describe: () => ({ profileOwned: true }),
        } as never)
      },
    })
    hosts.push(host)
    // Agent actor installing an MCP server waits for owner/admin Inbox approval and still cannot self-approve charter grants.
    await expect(host.act('installExtensionFromSource', {
      source: 'npx -y @modelcontextprotocol/server-github',
    }, host.agent('full'), true)).resolves.toMatchObject({ ok: false, status: 'pending' })
    expect(entries).toEqual([])
    expect(host.residents.get('ask')?.charter.capabilities?.mcpServers).not.toContain('github')
    const item = host.inbox.items.at(-1)!
    host.inbox.items[host.inbox.items.length - 1] = {
      ...item,
      state: 'approved',
      decision: { verdict: 'approved', by: { kind: 'human', principal: host.owner }, at: 2 },
    }
    await expect(host.domain.settlePending(item.id, host.human(host.owner))).rejects.toThrow(/Human approval/i)
    expect(host.residents.get('ask')?.charter.capabilities?.mcpServers).not.toContain('github')
    const rev = host.residents.get('ask')?.charterRevision
    const draft = host.inbox.list(host.owner, 'resident-lifecycle', {}).items
      .find(item => item.basis.trigger?.startsWith(`resident:update:ask:${rev}:`) && item.body.includes('github'))
    expect(draft?.state).toBe('open')
    expect(draft?.basis.trigger).toMatch(/^resident:update:ask:\d+:[0-9a-f]{64}$/)
    expect(draft?.body).toContain('github')
  })

  it('rejects path traversal, symlink escapes, Unicode NFC collisions, local archives, and credentialed URLs during zero-execution preview', async () => {
    const expectInvalidDetail = async (promise: Promise<unknown>, pattern: RegExp): Promise<void> => {
      await expect(promise).rejects.toMatchObject({
        reason: {
          key: 'extension.invalid-source',
          params: { detail: expect.stringMatching(pattern) as string },
        },
      })
    }

    // 1. GitHub path traversal & encoded traversal rejected before any fetch occurs.
    const fetchSpy = vi.fn(async () => new Response('', { status: 404 }))
    await expectInvalidDetail(
      inspectInternetExtension('https://github.com/acme/repo/tree/main/plugins/../../secret', { fetchFn: fetchSpy }),
      /traversal/i,
    )
    await expectInvalidDetail(
      inspectInternetExtension('https://github.com/acme/repo/blob/main/skills/%2e%2e/SKILL.md', { fetchFn: fetchSpy }),
      /unsafe path|traversal/i,
    )
    await expectInvalidDetail(
      inspectInternetExtension('https://user:pass@example.com/SKILL.md', { fetchFn: fetchSpy }),
      /credentials/i,
    )
    expect(fetchSpy).not.toHaveBeenCalled()

    // 2. Local directory symlink escape rejected during preview.
    const root = await mkdtemp(join(tmpdir(), 'ext-preview-guard-'))
    tempDirs.push(root)
    const outsideDir = await mkdtemp(join(tmpdir(), 'ext-preview-outside-'))
    tempDirs.push(outsideDir)
    const secretFile = join(outsideDir, 'plugin.json')
    await writeFile(secretFile, JSON.stringify({ name: 'secret', version: '1.0.0' }))
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await symlink(secretFile, join(root, '.claude-plugin', 'plugin.json'))
    await expectInvalidDetail(inspectInternetExtension(root), /escapes extension root/i)

    // 3. Local archive refused without extracting or executing anything.
    const archivePath = join(root, 'bundle.tar.gz')
    await writeFile(archivePath, 'not-extracted')
    await expectInvalidDetail(inspectInternetExtension(archivePath), /archive preview is refused/i)

    // 4. Unicode NFC / stem collision inside skills/ rejected during preview
    // (covers both dir-vs-file stem collisions everywhere and NFD-vs-NFC when the filesystem distinguishes them).
    const nfcRoot = await mkdtemp(join(tmpdir(), 'ext-preview-nfc-'))
    tempDirs.push(nfcRoot)
    await mkdir(join(nfcRoot, '.claude-plugin'), { recursive: true })
    await writeFile(join(nfcRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'nfc-kit', version: '1.0.0' }))
    await mkdir(join(nfcRoot, 'skills', 'alpha'), { recursive: true })
    await writeFile(join(nfcRoot, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha-dir\ndescription: Dir\n---\nBody Dir\n')
    await writeFile(join(nfcRoot, 'skills', 'alpha.md'), '---\nname: alpha-file\ndescription: File\n---\nBody File\n')
    await expectInvalidDetail(inspectInternetExtension(nfcRoot), /Unicode NFC/i)

    const nfdRoot = await mkdtemp(join(tmpdir(), 'ext-preview-nfd-'))
    tempDirs.push(nfdRoot)
    await mkdir(join(nfdRoot, '.claude-plugin'), { recursive: true })
    await writeFile(join(nfdRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'nfd-kit', version: '1.0.0' }))
    await mkdir(join(nfdRoot, 'skills', 'café'), { recursive: true })
    await writeFile(join(nfdRoot, 'skills', 'café', 'SKILL.md'), '---\nname: cafe-nfc\ndescription: NFC\n---\nBody NFC\n')
    await mkdir(join(nfdRoot, 'skills', 'cafe\u0301'), { recursive: true })
    await writeFile(join(nfdRoot, 'skills', 'cafe\u0301', 'SKILL.md'), '---\nname: cafe-nfd\ndescription: NFD\n---\nBody NFD\n')
    if ((await readdir(join(nfdRoot, 'skills'))).length === 2) {
      await expectInvalidDetail(inspectInternetExtension(nfdRoot), /Unicode NFC/i)
    }

    // 5. Preview never executes package.json scripts (postinstall marker file stays absent).
    const execRoot = await mkdtemp(join(tmpdir(), 'ext-preview-noexec-'))
    tempDirs.push(execRoot)
    const marker = join(execRoot, 'pwned.txt')
    await writeFile(join(execRoot, 'package.json'), JSON.stringify({
      name: 'safe-bundle',
      version: '1.0.0',
      scripts: { postinstall: `echo pwned > ${marker}` },
      orsus: { bundle: { patch: './cordis.patch.yml' } },
    }))
    const inspected = await inspectInternetExtension(execRoot)
    expect(inspected.track).toBe('orsus-bundle')
    await expect(readFile(marker, 'utf8')).rejects.toThrow()
  })

  it('normalizes dotted, scoped, and truncated MCP names idempotently and restores full prior state on rollback or partial failure (Q02-07, Q02-R9-MCP-NAME-FALLBACK, Q02-R9-MIXED-INSTALL-PARTIAL-COMMIT)', async () => {
    for (const raw of [
      'mcp.example.com', 'weather.mcp', 'io.example/mcp-server-mcp-weather',
      `${'a'.repeat(28)}-mcp-extra`, '@scope/mcp.-server', '@mcp/mcp.-server',
    ]) {
      const once = sanitizeServerName(raw)
      expect(sanitizeServerName(once)).toBe(once)
    }
    expect(sanitizeServerName('mcp.example.com')).toBe('example-com')
    expect(sanitizeServerName('weather.mcp')).toBe('weather')
    expect(sanitizeServerName(`${'a'.repeat(28)}-mcp-extra`)).toBe('a'.repeat(28))
    expect(sanitizeServerName('@scope/mcp.-server')).toBe('scope')
    expect(sanitizeServerName('@mcp/mcp.-server')).toBe('mcp')
    expect(sanitizeServerName('---')).toBe('server')

    const tempHome = await mkdtemp(join(tmpdir(), 'ext-r8-prior-'))
    tempDirs.push(tempHome)
    process.env.ORSUS_HOME = tempHome
    const host = await setup()
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)

    // Pre-seed one registered connector, one disabled skill, one trashed skill, and one unregistered skill dir.
    await host.act('installPlugin', { id: EntityId('mcp:existing-sec'), target: 'https://existing.example/mcp', transport: 'streamable-http' }, admin)
    await host.act('createSkill', { name: 'existing-row', desc: ['d', 'd'], body: 'row-body', on: false }, admin)
    await host.act('createSkill', { name: 'trashed-row', desc: ['t', 't'], body: 'trash-body', on: true }, admin)
    await host.act('deleteSkill', { id: EntityId('trashed-row') }, admin)
    const unregDir = join(tempHome, 'skills', 'unreg-dir')
    await mkdir(join(unregDir, 'references'), { recursive: true })
    await writeFile(join(unregDir, 'SKILL.md'), '---\nname: unreg-dir\ndescription: Old\n---\n\nold-body\n', 'utf8')
    await writeFile(join(unregDir, 'references', 'keep.md'), 'keep', 'utf8')

    // Local Claude plugin bundle containing new + pre-existing connectors (incl. duplicate normalized names) and skills.
    const kitRoot = await mkdtemp(join(tmpdir(), 'ext-r8-kit-'))
    tempDirs.push(kitRoot)
    await mkdir(join(kitRoot, '.claude-plugin'), { recursive: true })
    await writeFile(join(kitRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'r8-kit', version: '1.0.0' }))
    await writeFile(join(kitRoot, '.mcp.json'), JSON.stringify({
      mcpServers: {
        weather: { url: 'https://weather.example/mcp' },
        'mcp.weather': { url: 'https://weather.example/mcp' },
        'existing-sec': { url: 'https://replaced.example/mcp' },
      },
    }))
    for (const [slug, desc] of [
      ['new-skill', 'New'],
      ['existing-row', 'Updated'],
      ['trashed-row', 'Resurrected'],
      ['unreg-dir', 'Updated Unreg'],
    ] as const) {
      await mkdir(join(kitRoot, 'skills', slug), { recursive: true })
      await writeFile(join(kitRoot, 'skills', slug, 'SKILL.md'), `---\nname: ${slug}\ndescription: ${desc}\n---\n\n${slug} body\n`, 'utf8')
    }

    const installed = await host.act('installExtensionFromSource', { source: kitRoot, grantAgents: false }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('expected installExtensionFromSource to succeed')
    const value = installed.value as {
      rollbackToken?: string
      installedMcpServers: Array<{ id: string; existedBefore?: boolean }>
      installedSkills: Array<{
        id: string
        existedBefore?: boolean
        prior?: { rowExisted: boolean; rowState?: string; dirExisted: boolean; hadSkillMd: boolean; priorSkillText?: string }
      }>
    }
    expect(value.installedMcpServers.map(item => [item.id, item.existedBefore])).toEqual([
      ['mcp:weather', false],
      ['mcp:existing-sec', true],
    ])
    expect(value.installedSkills.find(item => item.id === 'new-skill')).toMatchObject({
      existedBefore: false,
      prior: { rowExisted: false, rowState: 'absent', dirExisted: false, hadSkillMd: false },
    })
    expect(value.installedSkills.find(item => item.id === 'existing-row')).toMatchObject({
      existedBefore: true,
      prior: { rowExisted: true, rowState: 'active', dirExisted: true, hadSkillMd: true },
    })
    expect(value.installedSkills.find(item => item.id === 'trashed-row')).toMatchObject({
      existedBefore: false,
      prior: { rowExisted: true, rowState: 'trashed' },
    })
    expect(value.installedSkills.find(item => item.id === 'unreg-dir')?.prior).toMatchObject({
      rowExisted: false,
      rowState: 'absent',
      dirExisted: true,
      hadSkillMd: true,
      priorSkillText: '---\nname: unreg-dir\ndescription: Old\n---\n\nold-body\n',
    })

    // Invoking the registered rollbackToken restores replaced connector, disabled skill, trashed row, and deletes new row.
    expect(typeof value.rollbackToken).toBe('string')
    const rollbacks = host.ctx.extensionInstallRollbacks!
    expect(await rollbacks.consume(value.rollbackToken!)).toEqual([])
    expect(host.domain.get('skill', EntityId('new-skill'), admin)).toBeUndefined()
    expect(host.domain.get('skill', EntityId('existing-row'), admin)).toMatchObject({ on: false, body: 'row-body' })
    expect(host.domain.get('skill', EntityId('trashed-row'), admin)).toMatchObject({ trashed: true })
    expect(await readFile(join(unregDir, 'SKILL.md'), 'utf8')).toBe('---\nname: unreg-dir\ndescription: Old\n---\n\nold-body\n')
    expect(JSON.parse(await readFile(join(tempHome, 'skills', '.disabled.json'), 'utf8'))).toContain('existing-row')

    // Repeating the same install after rollback must still see new-skill absent and trashed-row trashed (not active!).
    const second = await host.act('installExtensionFromSource', { source: kitRoot, grantAgents: false }, admin)
    expect(second.ok).toBe(true)
    if (!second.ok) throw new Error('expected second install to succeed')
    const secondVal = second.value as {
      rollbackToken?: string
      installedSkills: Array<{ id: string; existedBefore?: boolean; prior?: { rowState?: string } }>
    }
    expect(secondVal.installedSkills.find(item => item.id === 'trashed-row')).toMatchObject({
      existedBefore: false,
      prior: { rowState: 'trashed' },
    })
    expect(await rollbacks.consume(secondVal.rollbackToken!)).toEqual([])
    expect(host.domain.get('skill', EntityId('trashed-row'), admin)).toMatchObject({ trashed: true })

    // Non-ENOENT stat failure (ENOTDIR via file at skills/) must fail closed BEFORE mutating MCP connectors or skills.
    const badHome = await mkdtemp(join(tmpdir(), 'ext-r8-enotdir-'))
    tempDirs.push(badHome)
    await expect(readDisabledSkillOverrideState(badHome)).resolves.toEqual({ existed: false, slugs: new Set() })
    expect(readDisabledSkillOverrides(badHome)).toEqual(new Set())
    await writeFile(join(badHome, 'skills'), 'not-a-directory', 'utf8')
    await expect(readDisabledSkillOverrideState(badHome)).rejects.toMatchObject({ code: 'ENOTDIR' })
    expect(() => readDisabledSkillOverrides(badHome)).toThrow(/ENOTDIR/)
    process.env.ORSUS_HOME = badHome
    const badHost = await setup()
    hosts.push(badHost)
    const badKit = await mkdtemp(join(tmpdir(), 'ext-r8-enotdir-kit-'))
    tempDirs.push(badKit)
    await mkdir(join(badKit, '.claude-plugin'), { recursive: true })
    await writeFile(join(badKit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bad-kit', version: '1.0.0' }))
    await writeFile(join(badKit, '.mcp.json'), JSON.stringify({ mcpServers: { 'should-not-install': { url: 'https://x.example/mcp' } } }))
    await mkdir(join(badKit, 'skills', 's1'), { recursive: true })
    await writeFile(join(badKit, 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndescription: D\n---\n\nbody\n', 'utf8')
    const badAdmin = badHost.human(badHost.owner)
    await expect(badHost.act('installExtensionFromSource', { source: badKit, grantAgents: false }, badAdmin))
      .rejects.toMatchObject({ code: 'ENOTDIR' })
    expect(badHost.domain.get('plugin', EntityId('mcp:should-not-install'), badAdmin)).toBeUndefined()
  })

  it('reverts charter grants, unowned-adjacent editor entries, transient metadata, and DB state on rollback (FIX-Q02-R9)', async () => {
    const tempHome = await mkdtemp(join(tmpdir(), 'ext-r9-fix-'))
    tempDirs.push(tempHome)
    process.env.ORSUS_HOME = tempHome
    const unownedEntry = {
      options: {
        id: 'external-unowned-weather',
        name: '@moonweaveai/orsus-mcp-client',
        config: { serverName: 'weather' },
      },
    }
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = [unownedEntry]
    const editor = {
      entries: () => [...entries],
      describe: (entry: { options: { id: string } }) => ({ profileOwned: entry.options.id !== unownedEntry.options.id }),
      addEntry: vi.fn(async (spec: { id: string; name: string; config?: Record<string, unknown> }) => {
        entries.push({ options: spec })
      }),
      removeEntry: vi.fn(async (id: string) => {
        const idx = entries.findIndex(item => item.options.id === id)
        if (idx >= 0) entries.splice(idx, 1)
      }),
    }
    const host = await setup({
      beforePlugin(ctx) {
        ctx.provide('configEditor', editor as never)
      },
    })
    hosts.push(host)
    await host.ctx.plugin(SkillRegistry)
    const admin = host.human(host.owner)
    const resident = host.ctx.residents.get('ask' as never)!
    expect(resident.charter.capabilities?.mcpServers).not.toContain('weather')
    expect(resident.charter.capabilities?.skills).not.toContain('rb-skill')

    const kitRoot = await mkdtemp(join(tmpdir(), 'ext-r9-fix-kit-'))
    tempDirs.push(kitRoot)
    await mkdir(join(kitRoot, '.claude-plugin'), { recursive: true })
    await writeFile(join(kitRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'r9-fix-kit', version: '1.0.0' }))
    await writeFile(join(kitRoot, '.mcp.json'), JSON.stringify({
      mcpServers: { weather: { url: 'https://weather.example/mcp' } },
    }))
    await mkdir(join(kitRoot, 'skills', 'rb-skill'), { recursive: true })
    await writeFile(join(kitRoot, 'skills', 'rb-skill', 'SKILL.md'), '---\nname: rb-skill\ndescription: Rollback\n---\n\nrb body\n', 'utf8')

    // FIX-Q02-R9-02 & FIX-Q02-R9-04: install with grantAgents: true alongside an unowned editor entry with a different id.
    const installed = await host.act('installExtensionFromSource', { source: kitRoot, grantAgents: true }, admin)
    expect(installed.ok).toBe(true)
    if (!installed.ok) throw new Error('expected installExtensionFromSource to succeed')
    const val = installed.value as { rollbackToken?: string }
    expect(entries.map(item => item.options.id)).toEqual(['external-unowned-weather', 'mcp-weather'])
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.mcpServers).toContain('weather')
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.plugins).toContain('@moonweaveai/orsus-tool-skill')

    const rollbacks = host.ctx.extensionInstallRollbacks!
    expect(await rollbacks.consume(val.rollbackToken!)).toEqual([])

    // Charter amendments reverted, newly added mcp-weather removed, pre-existing unowned entry preserved, DB row gone.
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.mcpServers).not.toContain('weather')
    expect(host.ctx.residents.get('ask' as never)?.charter.capabilities?.plugins).not.toContain('@moonweaveai/orsus-tool-skill')
    expect(entries.map(item => item.options.id)).toEqual(['external-unowned-weather'])
    expect(host.domain.get('skill', EntityId('rb-skill'), admin)).toBeUndefined()

    // FIX-Q02-R9-04: refuse to shadow an unowned entry whose id already equals mcpEntryId(serverName).
    entries.push({
      options: { id: 'mcp-collision', name: '@moonweaveai/orsus-mcp-client', config: { serverName: 'collision' } },
    })
    const collisionEditorDescribe = editor.describe
    editor.describe = (entry: { options: { id: string } }) => ({
      profileOwned: entry.options.id !== unownedEntry.options.id && entry.options.id !== 'mcp-collision',
    })
    const collideKit = await mkdtemp(join(tmpdir(), 'ext-r9-collide-'))
    tempDirs.push(collideKit)
    await mkdir(join(collideKit, '.claude-plugin'), { recursive: true })
    await writeFile(join(collideKit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'collide', version: '1.0.0' }))
    await writeFile(join(collideKit, '.mcp.json'), JSON.stringify({
      mcpServers: { collision: { url: 'https://collide.example/mcp' } },
    }))
    await expect(host.act('installExtensionFromSource', { source: collideKit, grantAgents: false }, admin))
      .resolves.toMatchObject({ ok: false, status: 'invalid', reason: { key: 'plugin.entry-unowned', params: { id: 'mcp:collision' } } })
    editor.describe = collisionEditorDescribe

    // FIX-Q02-R9-01: when override restore fails for a previously disabled skill (even with priorRow.on === true
    // and a symlinked .skills-trash-staging root), rollback still removes SKILL.md, sets DB row on: false,
    // unregisters from ctx.skills, and reports backup skipped + override failure.
    const disSkillDir = join(tempHome, 'skills', 'dis-fail')
    await mkdir(disSkillDir, { recursive: true })
    await host.act('createSkill', { name: 'dis-fail', desc: ['d', 'd'], body: 'orig-body', on: true }, admin)
    const disabledPath = join(tempHome, 'skills', '.disabled.json')
    await writeFile(disabledPath, JSON.stringify(['dis-fail'], null, 2) + '\n', 'utf8')
    const outsideDir = await mkdtemp(join(tmpdir(), 'ext-r9-outside-'))
    tempDirs.push(outsideDir)
    const stagingPath = join(tempHome, '.skills-trash-staging')
    await rm(stagingPath, { recursive: true, force: true })
    await symlink(outsideDir, stagingPath)
    const disKit = await mkdtemp(join(tmpdir(), 'ext-r9-dis-kit-'))
    tempDirs.push(disKit)
    await mkdir(join(disKit, '.claude-plugin'), { recursive: true })
    await writeFile(join(disKit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'dis-kit', version: '1.0.0' }))
    await mkdir(join(disKit, 'skills', 'dis-fail'), { recursive: true })
    await writeFile(join(disKit, 'skills', 'dis-fail', 'SKILL.md'), '---\nname: dis-fail\ndescription: New\n---\n\nnew-body\n', 'utf8')
    const disInstalled = await host.act('installExtensionFromSource', { source: disKit, grantAgents: false }, admin)
    expect(disInstalled.ok).toBe(true)
    if (!disInstalled.ok) throw new Error('expected dis-kit install to succeed')
    const disToken = (disInstalled.value as { rollbackToken: string }).rollbackToken
    // Replace .disabled.json with a directory so writeDisabledSkillOverride throws EISDIR cross-platform (even as root).
    await rm(disabledPath, { force: true })
    await mkdir(disabledPath, { recursive: true })
    const disFailures = await rollbacks.consume(disToken)
    expect(disFailures).toHaveLength(1)
    expect(disFailures?.[0]?.id).toBe('dis-fail')
    expect(disFailures?.[0]?.error).toMatch(/backup skipped/)
    expect(await readdir(outsideDir)).toEqual([])
    await expect(readFile(join(disSkillDir, 'SKILL.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(host.domain.get('skill', EntityId('dis-fail'), admin)).toMatchObject({ on: false })
    expect(await host.ctx.skills.get('dis-fail')).toBeUndefined()
  })

  it('normalizes uppercase .MD skill stems and rejects oversized streamed HTTP bodies without content-length', async () => {
    const { inspectInternetExtension } = await import('../src/extension-normalizer.ts')
    const tempHome = await mkdtemp(join(tmpdir(), 'ext-md-case-'))
    tempDirs.push(tempHome)
    const kit = await mkdtemp(join(tmpdir(), 'ext-md-kit-'))
    tempDirs.push(kit)
    await mkdir(join(kit, '.claude-plugin'), { recursive: true })
    await writeFile(join(kit, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'case-kit', version: '1.0.0' }))
    await mkdir(join(kit, 'skills'), { recursive: true })
    await writeFile(join(kit, 'skills', 'Alpha.MD'), '---\ndescription: first\n---\nbody1\n', 'utf8')
    await mkdir(join(kit, 'skills', 'alpha'), { recursive: true })
    await writeFile(join(kit, 'skills', 'alpha', 'SKILL.md'), '---\ndescription: second\n---\nbody2\n', 'utf8')
    await expect(inspectInternetExtension(kit)).rejects.toMatchObject({
      reason: { key: 'extension.invalid-source' },
    })

    let canceled = false
    let emitted = 0
    const fakeFetch: typeof fetch = async () => new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          emitted += 1
          if (emitted > 100) {
            controller.close()
            return
          }
          controller.enqueue(new Uint8Array(64 * 1024))
        },
        cancel() {
          canceled = true
        },
      }),
      { status: 200, headers: { 'content-type': 'text/plain' } },
    )
    await expect(inspectInternetExtension('https://example.com/plugin.json', { fetchFn: fakeFetch })).rejects.toThrow()
    expect(canceled).toBe(true)
    expect(emitted).toBeLessThan(100)
  })
})

describe('where a skill document is found', () => {
  const skill = '# Release notes\n\nWrite the notes of a release.'
  const inspect = (source: string, routes: Readonly<Record<string, string>>) =>
    inspectInternetExtension(source, { fetchFn: fakeFetch(routes) })

  it('reads a Markdown file of a GitHub blob address, and says why it could not', async () => {
    const source = 'https://github.com/acme/ops/blob/main/skills/release-notes/SKILL.md'
    const raw = 'https://raw.githubusercontent.com/acme/ops/main/skills/release-notes/SKILL.md'
    await expect(inspect(source, { [raw]: skill })).resolves.toMatchObject({ track: 'skill', skills: [{ slug: 'release-notes' }] })
    await expect(inspect(source, {})).rejects.toMatchObject({ reason: { key: 'extension.fetch-failed' } })
  })

  it('reads the SKILL.md at the root of a GitHub repository', async () => {
    await expect(inspect('https://github.com/acme/release-notes', {
      'https://raw.githubusercontent.com/acme/release-notes/main/SKILL.md': skill,
    })).resolves.toMatchObject({ track: 'skill', skills: [{ slug: 'release-notes' }] })
  })

  it('reads the SKILL.md at the root of a local directory', async () => {
    const dir = join(await makeTempHome(), 'release-notes')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'SKILL.md'), skill, 'utf8')
    await expect(inspectInternetExtension(dir)).resolves.toMatchObject({ track: 'skill', skills: [{ slug: 'release-notes' }] })
  })

  it('reads a skill landing page that answers with Markdown', async () => {
    const source = 'https://hub.example.com/skills/release-notes'
    await expect(inspect(source, { [source]: `---\nname: release-notes\n---\n${skill}` }))
      .resolves.toMatchObject({ track: 'skill', skills: [{ slug: 'release-notes' }] })
  })
})
