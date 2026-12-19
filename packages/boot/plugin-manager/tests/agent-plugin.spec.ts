/** Conformance, isolation, staging, and teardown tests for Agent Plugins 1.1.0. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_PLUGINS_HOOKS_SCHEMA,
  AGENT_PLUGINS_MCP_SCHEMA,
  AGENT_PLUGINS_PLUGIN_SCHEMA,
  activateAgentPlugin,
  agentPluginDisplayName,
  expandPluginPlaceholders,
  isValidAgentPluginName,
  loadAgentPlugin,
  mergeAgentPluginMcpHeaders,
  stageAndActivateAgentPlugin,
  validateAgentPluginManifest,
} from '../src/index.ts'

const tempDirs: string[] = []
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

describe('validateAgentPluginManifest', () => {
  it('accepts minimal and full v1.1.0 manifests, ignores unknown top-level fields with warning, and does not enforce URL/semver syntax', () => {
    const minimal = validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'a' })
    expect(minimal.ok).toBe(true)
    if (minimal.ok) {
      expect(minimal.diagnostics).toEqual([])
      expect(agentPluginDisplayName(minimal.manifest)).toBe('a')
    }

    const full = validateAgentPluginManifest({
      $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
      name: 'acme.tools-1',
      displayName: '   ',
      version: 'not-semver',
      homepage: 'not-a-url',
      repository: 'also-not-url',
      license: 'custom-license',
      privacyPolicyUrl: 'plain-text',
      termsOfServiceUrl: 'plain-text',
      author: { name: 'Ada', email: 'not-an-email', url: 'x' },
      keywords: ['lint'],
      extensions: { 'com.example.orsus': { flag: true } },
      extraUnknown: 123,
    })
    expect(full.ok).toBe(true)
    if (full.ok) {
      expect(agentPluginDisplayName(full.manifest)).toBe('acme.tools-1')
      expect(full.diagnostics).toEqual([
        expect.objectContaining({ severity: 'warning', scope: 'manifest', code: 'unknown-top-level-field', path: 'plugin.json.extraUnknown' }),
      ])
      expect('extraUnknown' in full.manifest).toBe(false)
    }
  })

  it('rejects invalid names, unsupported schemas, closed author violations, and non-object extensions fatally', () => {
    for (const bad of ['', 'My-Plugin', '-lead', 'trail-', 'dot.', '.dot', 'has--dash', 'has..dot', 'a'.repeat(65), 'bad_under']) {
      expect(isValidAgentPluginName(bad)).toBe(false)
    }
    expect(validateAgentPluginManifest(null).ok).toBe(false)
    expect(validateAgentPluginManifest({ name: 'ok' }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: 'https://agent-plugins.org/schemas/9.9.9/plugin.schema.json', name: 'ok' }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'Bad' }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'ok', version: 123 }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'ok', author: { name: 'A', role: 'extra' } }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'ok', keywords: ['ok', 42] }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'ok', extensions: 'bad' }).ok).toBe(false)
    expect(validateAgentPluginManifest({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'ok', extensions: { 'com.a': 'bad' } }).ok).toBe(false)
  })
})

describe('loadAgentPlugin — containment, isolation, and zero network', () => {
  it('loads valid components without fetching $schema and enforces non-recursive placeholders and header precedence', async () => {
    const fetchSpy = vi.fn(() => { throw new Error('must never fetch') })
    vi.stubGlobal('fetch', fetchSpy)

    const root = await makeTemp('ap-full-')
    const dataDir = await makeTemp('ap-data-')
    await writeFile(join(root, 'plugin.json'), JSON.stringify({
      $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
      name: 'demo-plugin',
      displayName: 'Demo Plugin',
      version: '1.0.0',
      unknownTop: 'ignore-me',
    }))
    await mkdir(join(root, 'bin'), { recursive: true })
    await writeFile(join(root, 'bin', 'srv'), '#!/bin/sh\n')
    await writeFile(join(root, 'bin', 'hk'), '#!/bin/sh\n')
    await mkdir(join(root, 'assets', 'icons'), { recursive: true })
    await writeFile(join(root, 'assets', 'icon.png'), PNG_HEADER)
    await writeFile(join(root, 'assets', 'icon.png.backup'), 'ignored')
    await writeFile(join(root, 'assets', 'icons', 'icon.png'), PNG_HEADER)
    await mkdir(join(root, 'com.example.ext'), { recursive: true })
    await mkdir(join(root, 'skills', 'valid-skill'), { recursive: true })
    await writeFile(join(root, 'skills', 'valid-skill', 'SKILL.md'), '---\nname: valid-skill\ndescription: ok\n---\n')
    await mkdir(join(root, 'skills', 'nested', 'too-deep'), { recursive: true })
    await writeFile(join(root, 'skills', 'nested', 'too-deep', 'SKILL.md'), '---\nname: too-deep\ndescription: no\n---\n')
    await mkdir(join(root, 'skills', 'wrong-case'), { recursive: true })
    await writeFile(join(root, 'skills', 'wrong-case', 'skill.md'), '---\nname: wrong-case\ndescription: no\n---\n')
    await mkdir(join(root, 'skills', 'bad-skill'), { recursive: true })
    await writeFile(join(root, 'skills', 'bad-skill', 'SKILL.md'), 'invalid')
    await writeFile(join(root, 'mcp.json'), JSON.stringify({
      $schema: AGENT_PLUGINS_MCP_SCHEMA,
      mcpServers: {
        okStdio: {
          type: 'stdio',
          command: './bin/srv',
          args: ['--root', '${PLUGIN_ROOT}', '--data', '${PLUGIN_DATA}', '--lit', '${OTHER}'],
          env: { CACHE: '${PLUGIN_DATA}/cache' },
          cwd: '${PLUGIN_DATA}/sub',
        },
        okHttp: {
          type: 'streamable-http',
          url: 'https://mcp.example.com/endpoint',
          headers: { 'X-Tenant': 'demo', Authorization: 'plugin-val' },
        },
        okLoopback: { type: 'streamable-http', url: 'http://127.0.0.1:9999/mcp' },
        badSseUnsupported: { type: 'sse', url: 'https://legacy.example.com/sse' },
        badCmdSpace: { type: 'stdio', command: 'node server.js' },
        badCmdPlaceholder: { type: 'stdio', command: '${PLUGIN_ROOT}/bin/srv' },
        badCmdEscape: { type: 'stdio', command: './../outside' },
        badReservedEnv: { type: 'stdio', command: 'npx', env: { PLUGIN_ROOT: '/evil' } },
        badCwdEscape: { type: 'stdio', command: 'npx', cwd: '${PLUGIN_ROOT}/../etc' },
        badHttpRemote: { type: 'streamable-http', url: 'http://evil.example.com/mcp' },
        badUserinfo: { type: 'streamable-http', url: 'https://u:p@example.com/mcp' },
        badDupHeader: { type: 'streamable-http', url: 'https://ok.example.com/mcp', headers: { 'X-A': '1', 'x-a': '2' } },
        badExtType: { type: 'stdio', command: 'npx', extensions: 'not-object' },
        badExtraField: { type: 'streamable-http', url: 'https://ok.example.com/mcp', command: 'cross-variant' },
      },
    }))
    await writeFile(join(root, 'hooks.json'), JSON.stringify({
      $schema: AGENT_PLUGINS_HOOKS_SCHEMA,
      hooks: {
        PreToolUse: [
          { command: './bin/hk', args: ['--dir', '${PLUGIN_ROOT}'] },
          { command: './bin/hk --bad' },
          { command: './bin/hk', extensions: { 'com.a': 1 } },
        ],
        UnknownEvent: [{ command: './bin/hk' }],
        Stop: [],
      },
    }))

    const loaded = await loadAgentPlugin(root, {
      pluginDataDir: dataDir,
      validateSkill: skill => skill.name === 'bad-skill' ? 'invalid frontmatter' : undefined,
    })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.plugin.iconPath?.endsWith('icon.png')).toBe(true)
    expect(Object.keys(loaded.plugin.extensionDirs)).toEqual(['com.example.ext'])
    expect(loaded.plugin.skills.map(s => s.name)).toEqual(['valid-skill'])
    expect(loaded.plugin.mcpServers.map(s => s.name)).toEqual(['okStdio', 'okHttp', 'okLoopback'])
    const stdio = loaded.plugin.mcpServers[0]
    expect(stdio?.type).toBe('stdio')
    if (stdio?.type === 'stdio') {
      expect(stdio.args).toEqual(['--root', loaded.plugin.root, '--data', loaded.plugin.pluginDataDir, '--lit', '${OTHER}'])
      expect(stdio.cwd).toBe(join(loaded.plugin.pluginDataDir, 'sub'))
    }
    expect(loaded.plugin.hooks.PreToolUse).toHaveLength(1)
    expect(loaded.plugin.hooks.Stop).toBeUndefined()
    // Non-recursive placeholder expansion check.
    expect(expandPluginPlaceholders('${PLUGIN_ROOT}', '${PLUGIN_DATA}/literal', '/real-data')).toBe('${PLUGIN_DATA}/literal')
    // Client headers win case-insensitively.
    expect(mergeAgentPluginMcpHeaders({ 'X-Tenant': 'demo', authorization: 'plugin' }, { Authorization: 'client-auth' }))
      .toEqual({ 'X-Tenant': 'demo', Authorization: 'client-auth' })
  })

  it('rejects plugin.json symlink escape and isolates corrupt icons, wrong-kind locations, and schema mismatches', async () => {
    const outside = await makeTemp('ap-outside-')
    await writeFile(join(outside, 'plugin.json'), JSON.stringify({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'escape' }))
    const escapedRoot = await makeTemp('ap-escape-')
    await symlink(join(outside, 'plugin.json'), join(escapedRoot, 'plugin.json'))
    const escapedRes = await loadAgentPlugin(escapedRoot)
    expect(escapedRes.ok).toBe(false)

    const partialRoot = await makeTemp('ap-partial-')
    await writeFile(join(partialRoot, 'plugin.json'), JSON.stringify({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'partial' }))
    await writeFile(join(partialRoot, 'skills'), 'not-a-dir')
    await mkdir(join(partialRoot, 'assets'), { recursive: true })
    await writeFile(join(partialRoot, 'assets', 'icon.png'), 'corrupt-bytes')
    const upperIconRoot = await makeTemp('ap-upper-icon-')
    await writeFile(join(upperIconRoot, 'plugin.json'), JSON.stringify({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'upper-icon' }))
    await mkdir(join(upperIconRoot, 'assets'), { recursive: true })
    await writeFile(join(upperIconRoot, 'assets', 'Icon.png'), PNG_HEADER)
    const upperIcon = await loadAgentPlugin(upperIconRoot)
    expect(upperIcon.ok && upperIcon.plugin.iconPath).toBeUndefined()
    await writeFile(join(partialRoot, 'mcp.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {},
    }))
    await writeFile(join(partialRoot, 'hooks.json'), JSON.stringify({
      $schema: AGENT_PLUGINS_HOOKS_SCHEMA,
      hooks: { SessionStart: [{ command: 'echo' }] },
    }))
    const partial = await loadAgentPlugin(partialRoot)
    expect(partial.ok).toBe(true)
    if (!partial.ok) return
    expect(partial.plugin.iconPath).toBeUndefined()
    expect(partial.plugin.skills).toEqual([])
    expect(partial.plugin.mcpServers).toEqual([])
    expect(partial.plugin.hooks.SessionStart).toHaveLength(1)
    expect(partial.plugin.diagnostics.some(d => d.code === 'icon-corrupt-png')).toBe(true)
    expect(partial.plugin.diagnostics.some(d => d.code === 'skills-invalid-location')).toBe(true)
    expect(partial.plugin.diagnostics.some(d => d.code === 'mcp-schema-mismatch')).toBe(true)
  })
})

describe('stageAndActivateAgentPlugin and activateAgentPlugin', () => {
  it('stages under lock, preserves PLUGIN_DATA across updates, rolls back invalid updates, and unwinds disposers LIFO', async () => {
    const installRoot = await makeTemp('ap-install-')
    const srcV1 = await makeTemp('ap-v1-')
    await writeFile(join(srcV1, 'plugin.json'), JSON.stringify({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'demo', version: '1.0.0' }))
    await writeFile(join(srcV1, 'hooks.json'), JSON.stringify({ $schema: AGENT_PLUGINS_HOOKS_SCHEMA, hooks: { Stop: [{ command: 'hook-a' }] } }))

    const first = await stageAndActivateAgentPlugin(srcV1, installRoot)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    await writeFile(join(first.pointer.pluginDataDir, 'state.txt'), 'keep-me', 'utf8')

    // Lock contention is refused cleanly without altering active.json.
    await mkdir(join(installRoot, '.install.lock'))
    const locked = await stageAndActivateAgentPlugin(srcV1, installRoot)
    expect(locked.ok).toBe(false)
    await rm(join(installRoot, '.install.lock'), { recursive: true, force: true })

    // Invalid v2 rolls back without modifying active.json or data/state.txt.
    const srcBad = await makeTemp('ap-bad-')
    await writeFile(join(srcBad, 'plugin.json'), JSON.stringify({ name: 'missing-schema' }))
    const failed = await stageAndActivateAgentPlugin(srcBad, installRoot)
    expect(failed).toMatchObject({ ok: false, rolledBack: true })
    expect(JSON.parse(await readFile(join(installRoot, 'active.json'), 'utf8'))).toMatchObject({ version: '1.0.0' })
    expect(await readFile(join(first.pointer.pluginDataDir, 'state.txt'), 'utf8')).toBe('keep-me')

    // Valid v2 updates pointer while preserving PLUGIN_DATA.
    const srcV2 = await makeTemp('ap-v2-')
    await writeFile(join(srcV2, 'plugin.json'), JSON.stringify({ $schema: AGENT_PLUGINS_PLUGIN_SCHEMA, name: 'demo', version: '2.0.0' }))
    const second = await stageAndActivateAgentPlugin(srcV2, installRoot)
    expect(second.ok).toBe(true)
    expect(await readFile(join(first.pointer.pluginDataDir, 'state.txt'), 'utf8')).toBe('keep-me')

    // LIFO zero-residue teardown + activation failure isolation.
    const order: string[] = []
    const activated = await activateAgentPlugin(first.plugin, {
      registerHook: async () => {
        order.push('register-hook')
        return () => { order.push('dispose-hook') }
      },
      registerSkill: async () => { throw new Error('boom') },
    })
    expect(activated.diagnostics.some(d => d.code === 'hook-activate-failed')).toBe(false)
    await activated.dispose()
    await activated.dispose()
    expect(order).toEqual(['register-hook', 'dispose-hook'])
  })
})
