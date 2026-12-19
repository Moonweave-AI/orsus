/**
 * X08 unified Agent Plugins 1.1.0 lifecycle tests: deterministic digests, identity/source stability,
 * version/digest drift rejection, isolated health-check and abort rollback, persisted enable/disable,
 * atomic previous-release rollback with tamper detection, and reference-checked uninstall.
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_PLUGINS_PLUGIN_SCHEMA,
  computeAgentPluginDigest,
  readAgentPluginPointer,
  rollbackAgentPlugin,
  setAgentPluginEnabled,
  stageAndActivateAgentPlugin,
  uninstallAgentPlugin,
} from '../src/agent-plugin.ts'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeTemp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function writePlugin(
  dir: string,
  name: string,
  version: string,
  extraFile?: { readonly name: string; readonly content: string },
): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'plugin.json'), JSON.stringify({
    $schema: AGENT_PLUGINS_PLUGIN_SCHEMA,
    name,
    version,
  }), 'utf8')
  if (extraFile !== undefined) {
    await writeFile(join(dir, extraFile.name), extraFile.content, 'utf8')
  }
}

describe('X08 Agent Plugin unified lifecycle', () => {
  it('computes deterministic digests that ignore root .plugin-data and detect content edits', async () => {
    const dirA = await makeTemp('x08-dig-a-')
    const dirB = await makeTemp('x08-dig-b-')
    await writePlugin(dirA, 'demo', '1.0.0', { name: 'README.md', content: 'hello' })
    await writePlugin(dirB, 'demo', '1.0.0', { name: 'README.md', content: 'hello' })
    await mkdir(join(dirA, '.plugin-data'), { recursive: true })
    await writeFile(join(dirA, '.plugin-data', 'cache.json'), '{"x":1}', 'utf8')

    const digestA = await computeAgentPluginDigest(dirA)
    const digestB = await computeAgentPluginDigest(dirB)
    expect(digestA).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(digestA).toBe(digestB)

    await writeFile(join(dirB, 'README.md'), 'tampered', 'utf8')
    expect(await computeAgentPluginDigest(dirB)).not.toBe(digestA)
  })

  it('rejects version drift, digest drift, cross-name overwrite, and unapproved source changes without disturbing v1', async () => {
    const installRoot = await makeTemp('x08-install-')
    const v1Dir = await makeTemp('x08-v1-')
    const v2Dir = await makeTemp('x08-v2-')
    const otherDir = await makeTemp('x08-other-')
    await writePlugin(v1Dir, 'demo', '1.0.0', { name: 'note.txt', content: 'v1' })
    await writePlugin(v2Dir, 'demo', '2.0.0', { name: 'note.txt', content: 'v2' })
    await writePlugin(otherDir, 'evil', '1.0.0')

    const v1Digest = await computeAgentPluginDigest(v1Dir)
    const first = await stageAndActivateAgentPlugin(v1Dir, installRoot, {
      expectedName: 'demo',
      expectedVersion: '1.0.0',
      expectedDigest: v1Digest,
      source: 'marketplace:official/demo',
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.pointer).toMatchObject({
      name: 'demo',
      version: '1.0.0',
      digest: v1Digest,
      enabled: true,
      source: 'marketplace:official/demo',
    })
    await writeFile(join(first.pointer.pluginDataDir, 'prefs.json'), '{"theme":"dark"}', 'utf8')

    const badFormat = await stageAndActivateAgentPlugin(v2Dir, installRoot, { expectedDigest: 'md5:123' })
    expect(badFormat.ok).toBe(false)
    if (!badFormat.ok) expect(badFormat.diagnostics.some(d => d.code === 'invalid-expected-digest')).toBe(true)

    const versionDrift = await stageAndActivateAgentPlugin(v2Dir, installRoot, { expectedVersion: '1.9.0' })
    expect(versionDrift.ok).toBe(false)
    if (!versionDrift.ok) expect(versionDrift.diagnostics.some(d => d.code === 'version-drift')).toBe(true)

    const digestDrift = await stageAndActivateAgentPlugin(v2Dir, installRoot, { expectedDigest: v1Digest })
    expect(digestDrift.ok).toBe(false)
    if (!digestDrift.ok) expect(digestDrift.diagnostics.some(d => d.code === 'digest-drift')).toBe(true)

    const wrongName = await stageAndActivateAgentPlugin(otherDir, installRoot)
    expect(wrongName.ok).toBe(false)
    if (!wrongName.ok) expect(wrongName.diagnostics.some(d => d.code === 'plugin-name-mismatch')).toBe(true)

    const sourceChange = await stageAndActivateAgentPlugin(v2Dir, installRoot, { source: 'git:https://evil.example/demo.git' })
    expect(sourceChange.ok).toBe(false)
    if (!sourceChange.ok) expect(sourceChange.diagnostics.some(d => d.code === 'source-mismatch')).toBe(true)

    const pointer = await readAgentPluginPointer(installRoot)
    expect(pointer).toMatchObject({ name: 'demo', version: '1.0.0', digest: v1Digest, source: 'marketplace:official/demo' })
    expect(await readFile(join(first.pointer.pluginDataDir, 'prefs.json'), 'utf8')).toBe('{"theme":"dark"}')
  })

  it('rolls back on isolated health-check failure and abort signal, preserving active release and PLUGIN_DATA', async () => {
    const installRoot = await makeTemp('x08-health-')
    const v1Dir = await makeTemp('x08-h-v1-')
    const v2Dir = await makeTemp('x08-h-v2-')
    await writePlugin(v1Dir, 'demo', '1.0.0')
    await writePlugin(v2Dir, 'demo', '2.0.0')

    const first = await stageAndActivateAgentPlugin(v1Dir, installRoot, { source: 'local:demo' })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    await writeFile(join(first.pointer.pluginDataDir, 'state.txt'), 'keep', 'utf8')

    const failedHealth = await stageAndActivateAgentPlugin(v2Dir, installRoot, {
      healthCheck: () => { throw new Error('probe refused') },
    })
    expect(failedHealth.ok).toBe(false)
    if (!failedHealth.ok) expect(failedHealth.diagnostics.some(d => d.code === 'health-check-failed')).toBe(true)

    const controller = new AbortController()
    const aborted = await stageAndActivateAgentPlugin(v2Dir, installRoot, {
      signal: controller.signal,
      healthCheck: () => { controller.abort(new Error('user cancelled')) },
    })
    expect(aborted.ok).toBe(false)
    expect(await readAgentPluginPointer(installRoot)).toMatchObject({ version: '1.0.0', digest: first.pointer.digest })
    expect(await readFile(join(first.pointer.pluginDataDir, 'state.txt'), 'utf8')).toBe('keep')
  })

  it('persists enable/disable, rolls back v2->v1 with tamper detection, and enforces reference-checked uninstall', async () => {
    const installRoot = await makeTemp('x08-full-')
    const v1Dir = await makeTemp('x08-f-v1-')
    const v2Dir = await makeTemp('x08-f-v2-')
    await writePlugin(v1Dir, 'demo', '1.0.0', { name: 'entry.txt', content: 'one' })
    await writePlugin(v2Dir, 'demo', '2.0.0', { name: 'entry.txt', content: 'two' })

    const first = await stageAndActivateAgentPlugin(v1Dir, installRoot, { source: 'git:https://github.com/acme/demo.git' })
    expect(first.ok).toBe(true)
    if (!first.ok) return
    await writeFile(join(first.pointer.pluginDataDir, 'user.db'), 'sqlite-bytes', 'utf8')

    const disabled = await setAgentPluginEnabled(installRoot, false)
    expect(disabled.ok).toBe(true)
    if (!disabled.ok) return
    expect(disabled.pointer.enabled).toBe(false)

    const second = await stageAndActivateAgentPlugin(v2Dir, installRoot, {
      allowSourceChange: true,
      source: 'marketplace:official/demo',
    })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    // Persisted disabled state survives update unless explicitly re-enabled.
    expect(second.pointer.enabled).toBe(false)
    expect(second.pointer.previousVersion).toBe('1.0.0')
    expect(second.pointer.previousDigest).toBe(first.pointer.digest)

    const blockedUninstall = await uninstallAgentPlugin(installRoot, { activeReferences: ['schedule:daily', 'agent:ada'] })
    expect(blockedUninstall.ok).toBe(false)
    if (!blockedUninstall.ok) {
      expect(blockedUninstall.diagnostics.some(d => d.code === 'plugin-in-use')).toBe(true)
      expect(blockedUninstall.diagnostics[0]?.message).toContain('schedule:daily')
    }
    expect(await readAgentPluginPointer(installRoot)).toMatchObject({ version: '2.0.0' })

    // Lock contention refuses mutations cleanly.
    await mkdir(join(installRoot, '.install.lock'))
    expect((await setAgentPluginEnabled(installRoot, true)).ok).toBe(false)
    expect((await rollbackAgentPlugin(installRoot)).ok).toBe(false)
    expect((await uninstallAgentPlugin(installRoot)).ok).toBe(false)
    await rm(join(installRoot, '.install.lock'), { recursive: true, force: true })

    // Tampered previous release refuses rollback instead of activating corrupted bytes.
    await writeFile(join(first.pointer.activeRoot, 'entry.txt'), 'corrupted', 'utf8')
    const tamperedRollback = await rollbackAgentPlugin(installRoot)
    expect(tamperedRollback.ok).toBe(false)
    if (!tamperedRollback.ok) expect(tamperedRollback.diagnostics.some(d => d.code === 'digest-drift')).toBe(true)

    // Restore original bytes and roll back cleanly while preserving PLUGIN_DATA.
    await writeFile(join(first.pointer.activeRoot, 'entry.txt'), 'one', 'utf8')
    const rolledBack = await rollbackAgentPlugin(installRoot)
    expect(rolledBack.ok).toBe(true)
    if (!rolledBack.ok) return
    expect(rolledBack.pointer).toMatchObject({ version: '1.0.0', digest: first.pointer.digest, enabled: false })
    expect(await readFile(join(first.pointer.pluginDataDir, 'user.db'), 'utf8')).toBe('sqlite-bytes')

    const secondRollback = await rollbackAgentPlugin(installRoot)
    expect(secondRollback.ok).toBe(false)
    if (!secondRollback.ok) expect(secondRollback.diagnostics.some(d => d.code === 'no-previous-release')).toBe(true)

    const keptDataUninstall = await uninstallAgentPlugin(installRoot)
    expect(keptDataUninstall).toEqual({ ok: true, removedReleases: true, removedData: false })
    expect(await readAgentPluginPointer(installRoot)).toBeUndefined()
    expect(await readFile(join(first.pointer.pluginDataDir, 'user.db'), 'utf8')).toBe('sqlite-bytes')

    const purgedUninstall = await uninstallAgentPlugin(installRoot, { removeData: true })
    expect(purgedUninstall).toEqual({ ok: true, removedReleases: false, removedData: true })
  })
})
