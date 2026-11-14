import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import { SessionId } from '@moonweaveai/dsh-session'
import { captureOffboardingGenerations, verifyOffboardingGenerations } from '../src/offboarding-integrity.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open) }
})

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
async function fixture(id = 'resident/session') {
  const directory = await mkdtemp(join(tmpdir(), 'offboarding-integrity-'))
  roots.push(directory)
  return { directory, sessionId: SessionId(id) }
}

describe('offboarding Session generation integrity', () => {
  it('reads every committed encoding without changing any generation and ignores uncommitted or noncanonical files', async () => {
    const session = await fixture()
    const files = ['session.jsonl', 'session.jsonl.zstd', 'session.v1.jsonl', 'session.v4.jsonl.zstd']
    for (const file of files) await writeFile(join(session.directory, file), `bytes:${file}`)
    for (const file of ['session.v0.jsonl', 'session.v01.jsonl', 'session.v4.jsonl.tmp', 'session.V4.jsonl', 'lock']) {
      await writeFile(join(session.directory, file), 'not committed')
    }
    const before = await captureOffboardingGenerations([session])
    expect(Object.keys(before[session.sessionId]!)).toEqual([...files].sort())
    await verifyOffboardingGenerations([session], before)
    for (const file of files) expect(await readFile(join(session.directory, file), 'utf8')).toBe(`bytes:${file}`)
    expect(await captureOffboardingGenerations([])).toEqual({})
  })

  it('compares the complete Session inventory independently of enumeration order', async () => {
    const one = await fixture('one')
    const two = await fixture('two')
    await writeFile(join(one.directory, 'session.v4.jsonl'), 'one')
    await writeFile(join(two.directory, 'session.v4.jsonl'), 'two')
    const before = await captureOffboardingGenerations([one, two])
    await verifyOffboardingGenerations([two, one], before)
    await expect(verifyOffboardingGenerations([one], before)).rejects.toMatchObject({ reason: 'changed' })
  })

  it.each(['overwrite', 'remove', 'add'] as const)('refuses to archive after a generation %s', async (action) => {
    const session = await fixture()
    const path = join(session.directory, 'session.v4.jsonl')
    await writeFile(path, 'original')
    const before = await captureOffboardingGenerations([session])
    if (action === 'overwrite') await writeFile(path, 'modified')
    if (action === 'remove') await rm(path)
    if (action === 'add') await writeFile(join(session.directory, 'session.v5.jsonl'), 'successor')
    await expect(verifyOffboardingGenerations([session], before)).rejects.toMatchObject({
      code: 'offboarding-integrity-failed', reason: 'changed',
    })
  })

  it('refuses a generation that changes while being read', async () => {
    const session = await fixture()
    const path = join(session.directory, 'session.v4.jsonl')
    await writeFile(path, 'original')
    const file = await fs.open(path, 'r')
    const stat = file.stat.bind(file)
    const before = await stat()
    vi.spyOn(file, 'stat').mockResolvedValueOnce(before).mockImplementationOnce(async () => {
      await writeFile(path, 'longer replacement')
      return stat()
    })
    vi.mocked(fs.open).mockResolvedValueOnce(file)
    await expect(captureOffboardingGenerations([session])).rejects.toMatchObject({ reason: 'unstable' })
  })

  it('refuses missing directories, non-files, and generation symlinks', async () => {
    const session = await fixture()
    await expect(captureOffboardingGenerations([{ ...session, directory: join(session.directory, 'missing') }]))
      .rejects.toMatchObject({ code: 'offboarding-integrity-failed', reason: 'unreadable', cause: { code: 'ENOENT' } })
    const path = join(session.directory, 'session.v4.jsonl')
    await mkdir(path)
    await expect(captureOffboardingGenerations([session])).rejects.toMatchObject({ reason: 'unreadable' })
    await rm(path, { recursive: true })
    const target = join(session.directory, 'private')
    await writeFile(target, 'secret')
    await symlink(target, path)
    await expect(captureOffboardingGenerations([session])).rejects.toMatchObject({ reason: 'unreadable' })
    expect(await readFile(target, 'utf8')).toBe('secret')
  })
})

it('refuses duplicate Session identities, duplicate directories, and directories without committed generations', async () => {
  const session = await fixture()
  await expect(captureOffboardingGenerations([session])).rejects.toMatchObject({ reason: 'changed' })
  await writeFile(join(session.directory, 'session.v4.jsonl'), 'generation')
  await expect(captureOffboardingGenerations([session, session])).rejects.toMatchObject({ reason: 'unreadable' })
  await expect(captureOffboardingGenerations([session, { ...session, sessionId: SessionId('other') }]))
    .rejects.toMatchObject({ reason: 'unreadable' })
})
