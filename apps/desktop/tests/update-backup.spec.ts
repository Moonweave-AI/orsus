import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LAST_UPDATE_ROLLBACK_FILE,
  PENDING_UPDATE_VERIFICATION_FILE,
  PRE_UPDATE_BACKUP_PREFIX,
  beginPendingUpdateVerification,
  completePendingUpdateVerification,
  createPreUpdateBackup,
  deferPendingUpdateVerification,
  markPendingUpdateFailed,
  pruneUpdateBackups,
  readPendingUpdateVerification,
  restorePreUpdateBackup,
  updateBackupsRoot,
  verifyUpdateBackupSnapshot,
} from '../src/update-backup.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orsus-update-backup-'))
  dirs.push(dir)
  await mkdir(join(dir, 'storages'), { recursive: true })
  await mkdir(join(dir, 'memory'), { recursive: true })
  await mkdir(join(dir, 'profiles', 'desktop'), { recursive: true })
  await writeFile(join(dir, 'storages', 'orsus.sqlite'), 'sqlite-v1-primary')
  await writeFile(join(dir, 'storages', 'orsus.sqlite-wal'), 'sqlite-v1-wal')
  await writeFile(join(dir, 'memory', 'memory.sqlite'), 'memory-v1-primary')
  await writeFile(join(dir, 'profiles', 'desktop', 'package.json'), '{"name":"desktop-profile"}\n')
  await writeFile(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: custom\n')
  return dir
}

describe('pre-update atomic backup snapshot and boot-crash auto-rollback', () => {
  it('rolls back the active memory database, including committed WAL pages, alongside a legacy store', async () => {
    const home = await makeHome()
    const path = join(home, 'memory', 'agent-memory.sqlite')
    await writeFile(join(home, 'memory.sqlite'), 'historical')
    const db = new DatabaseSync(path)
    try {
      db.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE imported (statement TEXT);
        INSERT INTO imported VALUES ('已保存');`)
      const created = await createPreUpdateBackup({ orsusHome: home, fromVersion: '0.1.0', toVersion: '0.2.0' })
      expect(created.manifest.files.map(file => file.relativePath)).toEqual(expect.arrayContaining([
        'memory/agent-memory.sqlite', 'memory/agent-memory.sqlite-wal', 'memory/agent-memory.sqlite-shm',
        'memory/memory.sqlite', 'memory.sqlite',
      ]))
      db.exec('DROP TABLE imported')
    } finally {
      db.close()
    }
    await markPendingUpdateFailed(home, 'interrupted migration')
    expect((await beginPendingUpdateVerification(home)).status).toBe('restored')
    const restored = new DatabaseSync(path)
    try {
      expect(restored.prepare('SELECT statement FROM imported').get()?.['statement']).toBe('已保存')
      expect(restored.prepare('PRAGMA integrity_check').get()?.['integrity_check']).toBe('ok')
    } finally {
      restored.close()
    }
  })

  it('does not roll back after a start that failed for a reason outside the update', async () => {
    const home = await makeHome()
    await createPreUpdateBackup({ orsusHome: home, fromVersion: '0.1.0', toVersion: '0.2.0' })
    expect((await beginPendingUpdateVerification(home)).status).toBe('verifying')

    await deferPendingUpdateVerification(home)

    expect((await beginPendingUpdateVerification(home)).status).toBe('verifying')
  })

  it('creates a checksum-verified snapshot and writes pending-update-verification.json', async () => {
    const home = await makeHome()
    const created = await createPreUpdateBackup({
      orsusHome: home,
      fromVersion: '0.1.0-beta.1',
      toVersion: '0.2.0',
      now: new Date('2026-12-07T20:30:42.123Z'),
    })

    expect(created.backupName).toBe(`${PRE_UPDATE_BACKUP_PREFIX}0.1.0-beta.1-to-0.2.0-20261207T203042123Z`)
    expect(created.manifest.files.map(file => file.relativePath)).toEqual([
      'storages/orsus.sqlite',
      'storages/orsus.sqlite-wal',
      'memory/memory.sqlite',
      'profiles/desktop/package.json',
      'profiles/desktop/cordis.patch.yml',
    ])
    const verified = await verifyUpdateBackupSnapshot(created.backupDir)
    expect(verified.files).toHaveLength(5)

    const marker = await readPendingUpdateVerification(home)
    expect(marker).toMatchObject({
      schemaVersion: 1,
      backupName: created.backupName,
      fromVersion: '0.1.0-beta.1',
      toVersion: '0.2.0',
      launchAttempts: 0,
    })
  })

  it('auto-restores the verified backup snapshot after a simulated startup migration crash', async () => {
    const home = await makeHome()
    const created = await createPreUpdateBackup({
      orsusHome: home,
      fromVersion: '0.1.0-beta.1',
      toVersion: '0.2.0',
    })

    // First launch of v0.2.0 arms verification (launchAttempts: 0 -> 1).
    const firstBoot = await beginPendingUpdateVerification(home)
    expect(firstBoot.status).toBe('verifying')
    if (firstBoot.status === 'verifying') {
      expect(firstBoot.marker.launchAttempts).toBe(1)
    }

    // Simulate a broken migration mutating databases and profile config before crashing.
    await writeFile(join(home, 'storages', 'orsus.sqlite'), 'CORRUPTED-AFTER-CRASH')
    await writeFile(join(home, 'storages', 'orsus.sqlite-shm'), 'STALE-SHM')
    await writeFile(join(home, 'memory', 'memory.sqlite'), 'CORRUPTED-MEMORY')
    await writeFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: broken\n')

    // Next launch detects launchAttempts >= 1 and automatically restores verified files.
    const recovery = await beginPendingUpdateVerification(home)
    expect(recovery).toEqual({
      status: 'restored',
      backupDir: created.backupDir,
      fromVersion: '0.1.0-beta.1',
      toVersion: '0.2.0',
      restoredFiles: [
        'storages/orsus.sqlite',
        'storages/orsus.sqlite-wal',
        'memory/memory.sqlite',
        'profiles/desktop/package.json',
        'profiles/desktop/cordis.patch.yml',
      ],
    })

    expect(await readFile(join(home, 'storages', 'orsus.sqlite'), 'utf8')).toBe('sqlite-v1-primary')
    expect(await readFile(join(home, 'memory', 'memory.sqlite'), 'utf8')).toBe('memory-v1-primary')
    expect(await readFile(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')).toBe('- id: custom\n')
    expect(existsSync(join(home, 'storages', 'orsus.sqlite-shm'))).toBe(false)
    expect(existsSync(join(updateBackupsRoot(home), PENDING_UPDATE_VERIFICATION_FILE))).toBe(false)
    expect(existsSync(join(updateBackupsRoot(home), LAST_UPDATE_ROLLBACK_FILE))).toBe(true)

    // Subsequent normal launch sees no pending marker.
    expect(await beginPendingUpdateVerification(home)).toEqual({ status: 'none' })
  })

  it('restores when markPendingUpdateFailed flags a caught migration error', async () => {
    const home = await makeHome()
    await createPreUpdateBackup({ orsusHome: home, fromVersion: '0.1.0', toVersion: '0.2.0' })
    await markPendingUpdateFailed(home, 'sqlite schema failure')
    await writeFile(join(home, 'storages', 'orsus.sqlite'), 'damaged')

    const recovery = await beginPendingUpdateVerification(home)
    expect(recovery.status).toBe('restored')
    expect(await readFile(join(home, 'storages', 'orsus.sqlite'), 'utf8')).toBe('sqlite-v1-primary')
  })

  it('refuses to restore a tampered backup snapshot whose checksum no longer matches', async () => {
    const home = await makeHome()
    const created = await createPreUpdateBackup({ orsusHome: home, fromVersion: '0.1.0', toVersion: '0.2.0' })
    await writeFile(join(created.backupDir, 'storages', 'orsus.sqlite'), 'tampered-backup-bytes')
    await expect(restorePreUpdateBackup(created.backupDir, home)).rejects.toThrow(/checksum mismatch/u)
  })

  it('retains the latest N backups and prunes older snapshots after healthy boot', async () => {
    const home = await makeHome()
    const names: string[] = []
    for (let index = 1; index <= 7; index++) {
      const created = await createPreUpdateBackup({
        orsusHome: home,
        fromVersion: `0.1.${String(index - 1)}`,
        toVersion: `0.1.${String(index)}`,
        now: new Date(`2026-12-0${String(index)}T00:00:00.000Z`),
      })
      names.push(created.backupName)
    }

    const removed = await completePendingUpdateVerification(home, 5)
    expect(removed).toHaveLength(2)
    expect(removed).toEqual([names[1], names[0]])

    const remaining = (await readdir(updateBackupsRoot(home)))
      .filter(entry => entry.startsWith(PRE_UPDATE_BACKUP_PREFIX))
      .sort()
    expect(remaining).toEqual(names.slice(2).sort())
    expect(existsSync(join(updateBackupsRoot(home), PENDING_UPDATE_VERIFICATION_FILE))).toBe(false)

    await expect(pruneUpdateBackups(home, 0)).rejects.toThrow(/positive integer/u)
  })

  it('backs up and atomically restores credentials, root configs, storage JSON, skills metadata, and session manifests', async () => {
    const home = await makeHome()
    await mkdir(join(home, 'skills', 'code-review'), { recursive: true })
    await mkdir(join(home, 'sessions', 'session-1'), { recursive: true })
    await writeFile(join(home, '.credentials.yaml'), 'openai: sk-secret\n')
    await writeFile(join(home, 'settings.json'), '{"locale":"zh"}\n')
    await writeFile(join(home, 'cordis.patch.yml'), '- id: root-patch\n')
    await writeFile(join(home, 'cordis.yml'), 'plugins: []\n')
    await writeFile(join(home, 'auth.json'), '{"token":"abc"}\n')
    await writeFile(join(home, 'config.json'), '{"channel":"beta"}\n')
    await writeFile(join(home, 'storages', 'workspace-index.json'), '{"items":1}\n')
    await writeFile(join(home, 'skills', 'code-review', 'SKILL.md'), '# Code Review\n')
    await writeFile(join(home, 'sessions', 'index.json'), '{"sessions":["session-1"]}\n')
    await writeFile(join(home, 'sessions', 'session-1', 'manifest.json'), '{"id":"session-1"}\n')

    const created = await createPreUpdateBackup({
      orsusHome: home,
      fromVersion: '0.1.0-beta.1',
      toVersion: '0.2.0',
    })
    const paths = created.manifest.files.map(file => file.relativePath)
    expect(paths).toEqual(expect.arrayContaining([
      'storages/orsus.sqlite',
      'storages/orsus.sqlite-wal',
      'memory/memory.sqlite',
      '.credentials.yaml',
      'settings.json',
      'cordis.patch.yml',
      'cordis.yml',
      'auth.json',
      'config.json',
      'profiles/desktop/package.json',
      'profiles/desktop/cordis.patch.yml',
      'storages/workspace-index.json',
      'skills/code-review/SKILL.md',
      'sessions/index.json',
      'sessions/session-1/manifest.json',
    ]))

    // Simulate corruption across all extended targets and trigger rollback.
    await writeFile(join(home, '.credentials.yaml'), 'corrupted')
    await writeFile(join(home, 'settings.json'), '{}')
    await writeFile(join(home, 'storages', 'workspace-index.json'), '{}')
    await writeFile(join(home, 'skills', 'code-review', 'SKILL.md'), 'broken')
    await writeFile(join(home, 'sessions', 'index.json'), '{}')
    await markPendingUpdateFailed(home, 'schema error')

    const recovery = await beginPendingUpdateVerification(home)
    expect(recovery.status).toBe('restored')
    expect(await readFile(join(home, '.credentials.yaml'), 'utf8')).toBe('openai: sk-secret\n')
    expect(await readFile(join(home, 'settings.json'), 'utf8')).toBe('{"locale":"zh"}\n')
    expect(await readFile(join(home, 'storages', 'workspace-index.json'), 'utf8')).toBe('{"items":1}\n')
    expect(await readFile(join(home, 'skills', 'code-review', 'SKILL.md'), 'utf8')).toBe('# Code Review\n')
    expect(await readFile(join(home, 'sessions', 'index.json'), 'utf8')).toBe('{"sessions":["session-1"]}\n')
  })
})
