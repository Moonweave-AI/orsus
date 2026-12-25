import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open) }
})

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(fs.open).mockReset()
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.open).mockImplementation(actual.open)
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

// Windows has no directory-fsync step in this provider's publication protocol.
it.skipIf(process.platform === 'win32')('quarantines a renamed batch when directory durability cannot be confirmed', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'orsus-storage-uncertain-'))
  roots.push(root)
  const descriptor = { name: 'uncertain', version: 1, tables: ['records'], hasGlobal: true }
  const backend = new JsonStorageBackend(root)
  const unit = await backend.kv.open(descriptor)
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.open).mockImplementation(async (path, flags, mode) => {
    const handle = await actual.open(path, flags, mode)
    if (path === root && flags === 'r') {
      vi.spyOn(handle, 'sync').mockRejectedValueOnce(new Error('directory fsync failed'))
    }
    return handle
  })
  try {
    await expect(unit.batch!([
      { operation: 'put', table: 'records', key: 'a', value: { n: 1 } },
      { operation: 'put', table: 'records', key: 'b', value: { n: 2 } },
      { operation: 'global', value: { n: 3 } },
    ])).rejects.toMatchObject({ code: 'commit-uncertain', cause: new Error('directory fsync failed') })
    await expect(unit.loadAll()).rejects.toMatchObject({ code: 'commit-uncertain' })
    await expect(unit.putRecord('records', 'later', {})).rejects.toMatchObject({ code: 'commit-uncertain' })
    const document: unknown = JSON.parse(await fs.readFile(join(root, 'uncertain.json'), 'utf8'))
    expect(document).toMatchObject({ tables: { records: { a: { n: 1 }, b: { n: 2 } } }, global: { n: 3 } })
  } finally {
    await backend.close()
  }
  await expect(unit.loadAll()).rejects.toMatchObject({ code: 'closed' })
  const reopened = new JsonStorageBackend(root)
  try {
    const snapshot = await (await reopened.kv.open(descriptor)).loadAll()
    expect(snapshot).toEqual({ tables: { records: { a: { n: 1 }, b: { n: 2 } } }, global: { n: 3 } })
  } finally {
    await reopened.close()
  }
})
