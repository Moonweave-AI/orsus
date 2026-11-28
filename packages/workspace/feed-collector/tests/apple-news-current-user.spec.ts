import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { currentAppleNewsUser } from '../src/apple-news-cache-consent.ts'

vi.mock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), userInfo: vi.fn() }))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const setPlatform = (value: string) => { Object.defineProperty(process, 'platform', { ...platform, value }) }

beforeEach(() => { setPlatform('darwin') })
afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.restoreAllMocks()
})

function account(uid: number, homedir: string) {
  vi.mocked(userInfo).mockReturnValue({ uid, gid: 0, username: 'fixture', homedir, shell: '/bin/sh' })
}

it('refuses a platform other than macOS before reading the account', async () => {
  setPlatform('linux')
  await expect(currentAppleNewsUser(new AbortController().signal)).rejects.toMatchObject({ code: 'unsupported' })
  expect(userInfo).not.toHaveBeenCalled()
})

it('refuses an account whose uid is not the process uid or whose home directory is a link', async () => {
  const uid = process.getuid!()
  const home = await realpath(await mkdtemp(join(tmpdir(), 'news-user-')))
  const link = join(home, 'link')
  try {
    await symlink(home, link)
    account(uid + 1, home)
    await expect(currentAppleNewsUser(new AbortController().signal)).rejects.toMatchObject({ code: 'scope-changed' })
    account(uid, link)
    await expect(currentAppleNewsUser(new AbortController().signal)).rejects.toMatchObject({ code: 'scope-changed' })
  } finally { await rm(home, { recursive: true, force: true }) }
})

it('returns the account that owns the process and a canonical home directory', async () => {
  const home = await realpath(process.env.HOME!)
  account(process.getuid!(), home)
  await expect(currentAppleNewsUser(new AbortController().signal)).resolves.toMatchObject({ homedir: home })
})
