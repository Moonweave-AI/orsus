/** Managed macOS helpers resolve only from the verified Desktop installation. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadBundledMessageAssets, resolveBundledMessageConfig } from '../src/bundled-assets.ts'
import { Config } from '../src/index.ts'

it.skipIf(process.platform === 'win32')('requires the Desktop anchor and verifies both fixed native payloads before selecting defaults', async () => {
  const root = await mkdtemp(join(tmpdir(), 'canti-bundled-messages-'))
  const contents = join(root, 'Cantilune.app', 'Contents')
  const resources = join(contents, 'Resources')
  const directory = join(resources, 'runtime', 'messages')
  const executable = join(directory, 'message-service')
  const readerExecutable = join(directory, 'wechat-scan')
  const sha256 = createHash('sha256').update('service').digest('hex')
  const readerSha256 = createHash('sha256').update('reader').digest('hex')
  const profile = { name: 'desktop', installAnchor: join(resources, 'app.asar', 'dsh', 'node_modules', '@moonweaveai', 'dsh', 'package.json') }
  const host = { execPath: join(contents, 'MacOS', 'Cantilune'), platform: 'darwin' as const, arch: 'arm64' as const,
    versions: { ...process.versions, electron: 'fixture' } }
  try {
    await expect(loadBundledMessageAssets(profile, host)).resolves.toBeUndefined()
    await mkdir(directory, { recursive: true })
    await writeFile(executable, 'service', { mode: 0o700 })
    await writeFile(readerExecutable, 'reader', { mode: 0o700 })
    await writeFile(join(directory, 'manifest.json'), JSON.stringify({
      schemaVersion: 1, platform: 'darwin', arch: 'arm64', serviceSha256: sha256, readerSha256,
    }))
    await expect(loadBundledMessageAssets({ ...profile, name: 'web' }, host)).resolves.toBeUndefined()
    await expect(loadBundledMessageAssets({ ...profile, installAnchor: join(root, 'package.json') }, host)).resolves.toBeUndefined()
    await expect(loadBundledMessageAssets(profile, { ...host, arch: 'x64' })).resolves.toBeUndefined()
    const assets = await loadBundledMessageAssets(profile, host)
    expect(assets).toEqual({ service: { executable, sha256 }, reader: { executable: readerExecutable, sha256: readerSha256 } })
    const snapshot = Config({ home: join(root, 'store'), runtimeEnabled: false,
      native: { timeoutMs: 3000, maxInflight: 4, stopTimeoutMs: 1000 },
      wechatSources: [{ enabled: false, id: 'wechat', root: join(root, 'a', 'db_storage'), accountId: 'a',
        intervalMs: 5000, timeoutMs: 3000, checkIntervalMs: 100, maxTextBytes: 4096, batchRows: 10, batchBytes: 8192 }],
    }).get()
    const accepted: Config = { ...snapshot, accountIds: [...snapshot.accountIds], conversationIds: [...snapshot.conversationIds] }
    expect(accepted.native).toMatchObject({ executable: '', sha256: '' })
    expect(accepted.wechatSources?.[0]).toMatchObject({ readerExecutable: '', readerSha256: '' })
    expect(resolveBundledMessageConfig(accepted, assets)).toMatchObject({
      native: { executable, sha256, timeoutMs: 3000 }, wechatSources: [{ readerExecutable, readerSha256 }],
      runtimeEnabled: false, accountIds: [], conversationIds: [],
    })
    const explicitService = { executable: '/approved/service', sha256: 'a'.repeat(64), timeoutMs: 3000, maxInflight: 4, stopTimeoutMs: 1000 }
    const [source] = accepted.wechatSources ?? []
    if (source === undefined) throw new Error('Expected the configured fixture source')
    const explicitSource = { ...source, readerExecutable: '/approved/reader', readerSha256: 'b'.repeat(64) }
    const explicit = Object.assign({}, accepted, { native: explicitService, wechatSources: [explicitSource] })
    expect(resolveBundledMessageConfig(explicit, assets)).toEqual(explicit)
    const incomplete = Object.assign({}, accepted, { native: { ...explicitService, sha256: '' } })
    expect(resolveBundledMessageConfig(incomplete, assets).native).toEqual(incomplete.native)
    await writeFile(readerExecutable, 'tampered')
    await expect(loadBundledMessageAssets(profile, host)).resolves.toBeUndefined()
    expect(resolveBundledMessageConfig(accepted, undefined)).toBe(accepted)
  } finally { await rm(root, { recursive: true, force: true }) }
})
