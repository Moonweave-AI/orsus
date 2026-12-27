import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JsonStorageBackend } from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open), rename: vi.fn(actual.rename) }
})

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(fs.open).mockReset()
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  vi.mocked(fs.open).mockImplementation(actual.open)
  vi.mocked(fs.rename).mockReset()
  vi.mocked(fs.rename).mockImplementation(actual.rename)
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

/** Windows refuses a rename over a file a virus scanner holds open. */
function heldByScanner(): NodeJS.ErrnoException {
  return Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
}

it.each([
  ['publishes once the scanner lets go', 2, true],
  ['keeps the old content whole and says what holds the file', Number.POSITIVE_INFINITY, false],
])('on Windows %s', async (_name, refusals, published) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'orsus-storage-held-'))
  roots.push(root)
  const backend = new JsonStorageBackend(root)
  const unit = await backend.kv.open({ name: 'held', version: 1, tables: ['records'], hasGlobal: false })
  await unit.putRecord('records', 'a', { n: 1 })
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  let refused = 0
  vi.mocked(fs.rename).mockImplementation(async (from, to) => {
    if (refused++ < refusals) throw heldByScanner()
    await actual.rename(from, to)
  })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  try {
    const write = unit.putRecord('records', 'a', { n: 2 })
    if (published) await write
    else await expect(write).rejects.toThrow(/another program, for example a virus scanner/)
    vi.restoreAllMocks()
    const document: unknown = JSON.parse(await fs.readFile(join(root, 'held.json'), 'utf8'))
    expect(document).toMatchObject({ tables: { records: { a: { n: published ? 2 : 1 } } } })
    expect((await fs.readdir(root)).filter(entry => entry !== 'held.json')).toEqual([])
  } finally {
    await backend.close()
  }
})
