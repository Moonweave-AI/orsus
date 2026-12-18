/** Development home convergence copies missing historical user data non-destructively and idempotently. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
    const sandbox = makeTempDir('dsh-dev-discover-')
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
    const sandbox = makeTempDir('dsh-dev-converge-')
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
        'cantilune-account-platform/default': { token: 'recovered-cantilune-token' },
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
    expect(mergedCreds.records['cantilune-account-platform/default']?.token).toBe('recovered-cantilune-token')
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
})
