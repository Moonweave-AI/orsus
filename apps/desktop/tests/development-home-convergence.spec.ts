/** Development home convergence copies missing historical user data non-destructively and idempotently. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import yaml from 'js-yaml'
import { afterEach, describe, expect, it } from 'vitest'
import { convergeDevelopmentHome, detectHistoricalDevelopmentHomes, prepareDevelopmentLocations } from '../scripts/dev.ts'

const created: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('convergeDevelopmentHome', () => {
  it('imports historical records only for the standard instance and leaves isolated credentials untouched', () => {
    const root = makeTempDir('orsus-dev-isolated-')
    const directory = join(root, 'development')
    const source = join(root, 'previous')
    const options = { repositoryRoot: root, candidateHomes: [source] }
    mkdirSync(join(source, 'sessions'), { recursive: true })
    writeFileSync(join(source, 'sessions', 'session'), 'historical')
    writeFileSync(join(source, '.credentials.yaml'), yaml.dump({ version: 1, records: {}, refs: { TEST: 'fixture' } }))
    for (const environment of [
      { ORSUS_HOME: join(root, 'test-home') },
      { ORSUS_DESKTOP_USER_DATA_DIR: join(root, 'test-user-data') },
    ]) {
      const { home, isolated } = prepareDevelopmentLocations(directory, environment, options)
      expect(isolated).toBe(true)
      expect(existsSync(join(home, 'sessions'))).toBe(false)
      expect(existsSync(join(home, '.credentials.yaml'))).toBe(false)
      const own = yaml.dump({ version: 1, records: {}, refs: { CANTILUNE_API_KEY: 'local-fixture' } })
      writeFileSync(join(home, '.credentials.yaml'), own)
      prepareDevelopmentLocations(directory, environment, options)
      expect(readFileSync(join(home, '.credentials.yaml'), 'utf8')).toBe(own)
      expect(existsSync(join(home, '.credentials.yaml.bak'))).toBe(false)
    }
    const standard = prepareDevelopmentLocations(directory, {}, options)
    expect(standard.isolated).toBe(false)
    expect(readFileSync(join(standard.home, 'sessions', 'session'), 'utf8')).toBe('historical')
    expect(existsSync(join(standard.home, '.credentials.yaml'))).toBe(true)
  })

  it('discovers parent checkout dev home from .worktrees alongside ~/.orsus, ~/.dsh, and ~/.cantilune', () => {
    const sandbox = makeTempDir('orsus-dev-discover-')
    const mainRepo = join(sandbox, 'repo')
    const worktreeRoot = join(mainRepo, '.worktrees', 's2-integration')
    const mainDevHome = join(mainRepo, 'apps', 'desktop', '.desktop-build', 'development', 'home')
    const osHome = join(sandbox, 'os-home')
    const orsusHome = join(osHome, '.orsus')
    const dshHome = join(osHome, '.dsh')
    const cantiluneHome = join(osHome, '.cantilune')

    for (const dir of [worktreeRoot, mainDevHome, orsusHome, dshHome, cantiluneHome]) {
      mkdirSync(dir, { recursive: true })
    }

    const detected = detectHistoricalDevelopmentHomes(worktreeRoot, osHome)
    expect(detected).toEqual([mainDevHome, orsusHome, dshHome, cantiluneHome])
  })

  it('copies missing sessions, attachments, and storages/*.json and merges missing credentials with backup idempotently', () => {
    const sandbox = makeTempDir('orsus-dev-converge-')
    const mainRepo = join(sandbox, 'repo')
    const worktreeRoot = join(mainRepo, '.worktrees', 's2-integration')
    const mainDevHome = join(mainRepo, 'apps', 'desktop', '.desktop-build', 'development', 'home')
    const osHome = join(sandbox, 'os-home')
    const dshHome = join(osHome, '.dsh')
    const targetHome = join(worktreeRoot, 'apps', 'desktop', '.desktop-build', 'development', 'home')

    // Populate target home with existing artifacts that MUST be preserved.
    mkdirSync(join(targetHome, 'sessions', 'enc-cwd', 'ses-existing'), { recursive: true })
    writeFileSync(join(targetHome, 'sessions', 'enc-cwd', 'ses-existing', 'log.v4.jsonl.zstd'), 'newer-session')
    mkdirSync(join(targetHome, 'attachments'), { recursive: true })
    writeFileSync(join(targetHome, 'attachments', 'att-existing.png'), 'newer-attachment')
    mkdirSync(join(targetHome, 'storages'), { recursive: true })
    writeFileSync(join(targetHome, 'storages', 'workspace.json'), '{"unit":{"name":"workspace","version":2},"existing":true}')
    const initialCredentials = yaml.dump({
      version: 1,
      records: {
        'orsus-account-platform/default': { token: 'keep-existing-token' },
      },
      refs: {
        OPENAI_API_KEY: { value: 'keep-openai-key' },
      },
    })
    writeFileSync(join(targetHome, '.credentials.yaml'), initialCredentials)

    // Populate main repo historical dev home with overlapping + missing files and credentials.
    mkdirSync(join(mainDevHome, 'sessions', 'enc-cwd', 'ses-existing'), { recursive: true })
    writeFileSync(join(mainDevHome, 'sessions', 'enc-cwd', 'ses-existing', 'log.v4.jsonl.zstd'), 'older-session-ignored')
    mkdirSync(join(mainDevHome, 'sessions', 'enc-cwd', 'ses-missing'), { recursive: true })
    writeFileSync(join(mainDevHome, 'sessions', 'enc-cwd', 'ses-missing', 'log.v4.jsonl.zstd'), 'recovered-session')
    mkdirSync(join(mainDevHome, 'attachments'), { recursive: true })
    writeFileSync(join(mainDevHome, 'attachments', 'att-existing.png'), 'older-attachment-ignored')
    writeFileSync(join(mainDevHome, 'attachments', 'att-missing.png'), 'recovered-attachment')
    mkdirSync(join(mainDevHome, 'storages'), { recursive: true })
    writeFileSync(join(mainDevHome, 'storages', 'workspace.json'), '{"older":true}')
    writeFileSync(join(mainDevHome, 'storages', 'circle.json'), '{"unit":{"name":"circle","version":1}}')
    writeFileSync(join(mainDevHome, '.credentials.yaml'), yaml.dump({
      version: 1,
      records: {
        'orsus-account-platform/default': { token: 'older-token-must-not-overwrite' },
        'cantilune-account-platform/default': { token: 'recovered-orsus-token' },
      },
      refs: {
        OPENAI_API_KEY: { value: 'older-openai-must-not-overwrite' },
        DEEPSEEK_API_KEY: { value: 'recovered-deepseek-key' },
      },
    }))

    // Populate ~/.dsh with one more missing session and ref.
    mkdirSync(join(dshHome, 'sessions', 'legacy-cwd', 'ses-dsh'), { recursive: true })
    writeFileSync(join(dshHome, 'sessions', 'legacy-cwd', 'ses-dsh', 'log.v4.jsonl.zstd'), 'from-dsh')
    writeFileSync(join(dshHome, '.credentials.yaml'), yaml.dump({
      version: 1,
      refs: {
        ANTHROPIC_API_KEY: { value: 'recovered-anthropic-key' },
      },
    }))

    const first = convergeDevelopmentHome(targetHome, { repositoryRoot: worktreeRoot, osHomeDir: osHome })

    expect(first.copiedSessions).toEqual([
      'enc-cwd/ses-missing/log.v4.jsonl.zstd',
      'legacy-cwd/ses-dsh/log.v4.jsonl.zstd',
    ])
    expect(first.copiedAttachments).toEqual(['att-missing.png'])
    expect(first.copiedStorageJson).toEqual(['circle.json'])
    expect(first.mergedCredentialKeys).toEqual([
      'records:cantilune-account-platform/default',
      'refs:DEEPSEEK_API_KEY',
      'refs:ANTHROPIC_API_KEY',
    ])
    expect(first.credentialsBackupPath).toBe(join(targetHome, '.credentials.yaml.bak'))
    expect(existsSync(join(targetHome, '.credentials.yaml.bak'))).toBe(true)
    expect(readFileSync(join(targetHome, '.credentials.yaml.bak'), 'utf8')).toBe(initialCredentials)

    // Verify existing files were NOT overwritten and missing files WERE copied.
    expect(readFileSync(join(targetHome, 'sessions', 'enc-cwd', 'ses-existing', 'log.v4.jsonl.zstd'), 'utf8')).toBe('newer-session')
    expect(readFileSync(join(targetHome, 'sessions', 'enc-cwd', 'ses-missing', 'log.v4.jsonl.zstd'), 'utf8')).toBe('recovered-session')
    expect(readFileSync(join(targetHome, 'attachments', 'att-existing.png'), 'utf8')).toBe('newer-attachment')
    expect(readFileSync(join(targetHome, 'attachments', 'att-missing.png'), 'utf8')).toBe('recovered-attachment')
    expect(readFileSync(join(targetHome, 'storages', 'workspace.json'), 'utf8')).toBe('{"unit":{"name":"workspace","version":2},"existing":true}')
    expect(readFileSync(join(targetHome, 'storages', 'circle.json'), 'utf8')).toBe('{"unit":{"name":"circle","version":1}}')

    const mergedCreds = yaml.load(readFileSync(join(targetHome, '.credentials.yaml'), 'utf8')) as {
      records: Record<string, { token: string }>
      refs: Record<string, { value: string }>
    }
    expect(mergedCreds.records['orsus-account-platform/default']?.token).toBe('keep-existing-token')
    expect(mergedCreds.records['cantilune-account-platform/default']?.token).toBe('recovered-orsus-token')
    expect(mergedCreds.refs['OPENAI_API_KEY']?.value).toBe('keep-openai-key')
    expect(mergedCreds.refs['DEEPSEEK_API_KEY']?.value).toBe('recovered-deepseek-key')
    expect(mergedCreds.refs['ANTHROPIC_API_KEY']?.value).toBe('recovered-anthropic-key')

    // Second run is strictly idempotent.
    const second = convergeDevelopmentHome(targetHome, { repositoryRoot: worktreeRoot, osHomeDir: osHome })
    expect(second.copiedSessions).toEqual([])
    expect(second.copiedAttachments).toEqual([])
    expect(second.copiedStorageJson).toEqual([])
    expect(second.mergedCredentialKeys).toEqual([])
    expect(second.credentialsBackupPath).toBeUndefined()
  })

  it('converges storages/orsus.sqlite, memory files, and desktop cordis.patch.yml without overwriting existing data', () => {
    const root = makeTempDir('orsus-dev-sqlite-repo-')
    const source = makeTempDir('orsus-dev-sqlite-src-')
    const target = makeTempDir('orsus-dev-sqlite-dst-')
    mkdirSync(join(source, 'storages'), { recursive: true })
    writeFileSync(join(source, 'storages', 'orsus.sqlite'), 'sqlite-bytes')
    mkdirSync(join(source, 'memory'), { recursive: true })
    writeFileSync(join(source, 'memory', 'agent-memory.sqlite'), 'mem-bytes')
    mkdirSync(join(source, 'profiles', 'desktop'), { recursive: true })
    writeFileSync(join(source, 'profiles', 'desktop', 'cordis.patch.yml'), [
      '- id: locale',
      '  name: "@moonweaveai/orsus-client-locale"',
      '  config:',
      '    preference: en',
      '- id: memory-pipeline',
      '  name: "@moonweaveai/orsus-experimental-memory-pipeline"',
      '  config:',
      "    path: !!js orsusHomePath('memory', 'agent-memory.sqlite')",
      '- id: client-ui-messages',
      '  name: "@moonweaveai/orsus-experimental-client-ui-messages"',
      '',
    ].join('\n'))
    mkdirSync(join(target, 'profiles', 'desktop'), { recursive: true })
    writeFileSync(join(target, 'profiles', 'desktop', 'cordis.patch.yml'), [
      '- id: locale',
      '  name: "@moonweaveai/orsus-client-locale"',
      '  config:',
      '    preference: zh',
      '',
    ].join('\n'))

    const first = convergeDevelopmentHome(target, { repositoryRoot: root, candidateHomes: [source] })
    expect(first.copiedStorageSqlite).toBe(true)
    expect(first.copiedDataFiles).toContain('memory/agent-memory.sqlite')
    expect(first.mergedPatchEntryIds).toEqual(['memory-pipeline'])
    expect(readFileSync(join(target, 'storages', 'orsus.sqlite'), 'utf8')).toBe('sqlite-bytes')
    expect(readFileSync(join(target, 'memory', 'agent-memory.sqlite'), 'utf8')).toBe('mem-bytes')
    const mergedPatch = readFileSync(join(target, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
    expect(mergedPatch).toContain('preference: zh')
    expect(mergedPatch).toContain('!!js')
    expect(mergedPatch).not.toContain('client-ui-messages')

    const second = convergeDevelopmentHome(target, { repositoryRoot: root, candidateHomes: [source] })
    expect(second.copiedStorageSqlite).toBe(false)
    expect(second.copiedDataFiles).toEqual([])
    expect(second.mergedPatchEntryIds).toEqual([])
  })

  it('recovers real SQLite stub databases via online backup, backs up originals, copies models/settings, and stays idempotent', () => {
    const root = makeTempDir('orsus-dev-real-sqlite-repo-')
    const source = makeTempDir('orsus-dev-real-sqlite-src-')
    const target = makeTempDir('orsus-dev-real-sqlite-dst-')

    mkdirSync(join(source, 'memory'), { recursive: true })
    mkdirSync(join(target, 'memory'), { recursive: true })
    mkdirSync(join(source, 'storages'), { recursive: true })
    mkdirSync(join(target, 'storages'), { recursive: true })
    mkdirSync(join(source, 'models'), { recursive: true })
    mkdirSync(join(source, 'settings'), { recursive: true })

    // Create a populated WAL-mode source agent-memory.sqlite with 60 fact_versions rows.
    const srcMemPath = join(source, 'memory', 'agent-memory.sqlite')
    const srcMemDb = new DatabaseSync(srcMemPath)
    srcMemDb.exec('PRAGMA journal_mode=WAL; CREATE TABLE fact_versions (id INTEGER PRIMARY KEY, statement TEXT);')
    const insertSrcFact = srcMemDb.prepare('INSERT INTO fact_versions (id, statement) VALUES (?, ?)')
    for (let i = 1; i <= 60; i += 1) insertSrcFact.run(i, `fact-${String(i)}`)
    srcMemDb.close()

    // Create a stub target agent-memory.sqlite with only 2 fact_versions rows.
    const dstMemPath = join(target, 'memory', 'agent-memory.sqlite')
    const dstMemDb = new DatabaseSync(dstMemPath)
    dstMemDb.exec('CREATE TABLE fact_versions (id INTEGER PRIMARY KEY, statement TEXT);')
    dstMemDb.exec("INSERT INTO fact_versions VALUES (1, 'stub-1'), (2, 'stub-2');")
    dstMemDb.close()

    // Create a stray memory.sqlite-wal in source that MUST NOT be raw-copied by copyTreeMissingFiles.
    writeFileSync(join(source, 'memory', 'memory.sqlite-wal'), 'stale-wal-bytes')
    writeFileSync(join(source, 'models', 'catalog.json'), '{"models":[]}')
    writeFileSync(join(source, 'settings', 'prefs.json'), '{"theme":"dark"}')

    // Create source storages/orsus.sqlite with an account-owned space and target stub with 0 account-owned spaces.
    const srcStoragePath = join(source, 'storages', 'orsus.sqlite')
    const srcStorageDb = new DatabaseSync(srcStoragePath)
    srcStorageDb.exec('PRAGMA journal_mode=WAL; CREATE TABLE u_space_spaces (key TEXT PRIMARY KEY, value TEXT NOT NULL);')
    srcStorageDb.prepare('INSERT INTO u_space_spaces (key, value) VALUES (?, ?)').run(
      'space-1',
      JSON.stringify({ id: 'space-1', createdBy: 'account-u1', deleted: false }),
    )
    srcStorageDb.close()

    const dstStoragePath = join(target, 'storages', 'orsus.sqlite')
    const dstStorageDb = new DatabaseSync(dstStoragePath)
    dstStorageDb.exec('CREATE TABLE u_space_spaces (key TEXT PRIMARY KEY, value TEXT NOT NULL);')
    dstStorageDb.prepare('INSERT INTO u_space_spaces (key, value) VALUES (?, ?)').run(
      'space-stub',
      JSON.stringify({ id: 'space-stub', createdBy: null, deleted: false }),
    )
    dstStorageDb.close()

    const first = convergeDevelopmentHome(target, { repositoryRoot: root, candidateHomes: [source] })
    expect(first.copiedStorageSqlite).toBe(true)
    expect(first.copiedDataFiles).toContain('memory/agent-memory.sqlite')
    expect(first.copiedDataFiles).toContain('models/catalog.json')
    expect(first.copiedDataFiles).toContain('settings/prefs.json')
    expect(first.copiedDataFiles).not.toContain('memory/memory.sqlite-wal')
    expect(existsSync(join(target, 'memory', 'memory.sqlite-wal'))).toBe(false)
    expect(existsSync(`${dstMemPath}.pre-converge.bak`)).toBe(true)
    expect(existsSync(`${dstStoragePath}.pre-converge.bak`)).toBe(true)
    expect(existsSync(join(target, 'memory', '.converged-agent-memory.sqlite'))).toBe(true)
    expect(existsSync(join(target, 'storages', '.converged-orsus.sqlite'))).toBe(true)

    const verifyMem = new DatabaseSync(dstMemPath, { readOnly: true })
    try {
      const row = verifyMem.prepare('SELECT COUNT(*) AS cnt FROM fact_versions').get() as { cnt: number }
      expect(row.cnt).toBe(60)
    } finally {
      verifyMem.close()
    }

    const verifyStorage = new DatabaseSync(dstStoragePath, { readOnly: true })
    try {
      const row = verifyStorage.prepare('SELECT value FROM u_space_spaces WHERE key = ?').get('space-1') as { value: string } | undefined
      expect(row?.value).toContain('account-u1')
    } finally {
      verifyStorage.close()
    }

    // Second run is idempotent because convergence markers exist.
    const second = convergeDevelopmentHome(target, { repositoryRoot: root, candidateHomes: [source] })
    expect(second.copiedStorageSqlite).toBe(false)
    expect(second.copiedDataFiles).toEqual([])
  })
})
