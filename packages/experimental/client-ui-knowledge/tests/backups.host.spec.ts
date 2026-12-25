import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { storedBackups } from '../src/backups.ts'

describe('backup files on disk', () => {
  it('lists only engine backups and leaves an unknown deletion count out', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orsus-backups-'))
    try {
      const live = join(root, 'memory.sqlite')
      expect(await storedBackups(live)).toEqual([])
      const directory = join(root, 'backups')
      await mkdir(directory)
      const counted = join(directory, 'agent-memory-backup-a.sqlite')
      const bare = join(directory, 'agent-memory-backup-b.sqlite')
      await writeFile(counted, 'data')
      await writeFile(`${counted}.tombstones.json`, JSON.stringify({ tombstones: [{}, {}] }))
      await writeFile(bare, 'data')
      // A companion file of another shape leaves the count unknown too.
      await writeFile(`${bare}.tombstones.json`, '{}')
      const alone = join(directory, 'agent-memory-backup-d.sqlite')
      await writeFile(alone, 'data')
      await writeFile(join(directory, 'notes.txt'), 'other')
      // A file removed between listing and reading it.
      await symlink(join(directory, 'removed'), join(directory, 'agent-memory-backup-c.sqlite'))
      const found = await storedBackups(live)
      expect(found.map(file => file.backupPath).sort()).toEqual([counted, bare, alone])
      expect(found.find(file => file.backupPath === counted)).toMatchObject({ bytes: 4, tombstonesCount: 2 })
      expect(found.find(file => file.backupPath === bare)).not.toHaveProperty('tombstonesCount')
      expect(found.find(file => file.backupPath === alone)).not.toHaveProperty('tombstonesCount')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
