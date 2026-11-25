import { expect, it } from 'vitest'
import type { CredentialKey, CredentialRecord } from '@moonweaveai/dsh-credentials'
import { AccountDirectory, DirectoryError, type DirectoryStore } from '../src/directory.ts'

function memoryStore(): DirectoryStore & { record: CredentialRecord | undefined } {
  const state: { record: CredentialRecord | undefined } = { record: undefined }
  return {
    get record() { return state.record },
    set record(value) { state.record = value },
    readRecord: () => Promise.resolve(state.record),
    modifyRecord: async (_key: CredentialKey, mutate) => {
      const next = await mutate(state.record)
      if (next !== undefined) state.record = next
      return state.record
    },
  }
}

it('registers and signs in with a password, and rejects a wrong one without distinguishing absence', async () => {
  const directory = new AccountDirectory(memoryStore())
  const created = await directory.register('Person@Example.com', 'correct-horse')
  expect(created.email).toBe('person@example.com')
  expect(created.name).toBe('person')
  await expect(directory.login('person@example.com', 'correct-horse')).resolves.toMatchObject({ id: created.id })
  await expect(directory.login('person@example.com', 'wrong-password')).rejects.toMatchObject({ code: 'rejected' })
  await expect(directory.login('missing@example.com', 'correct-horse')).rejects.toMatchObject({ code: 'rejected' })
  await expect(directory.register('person@example.com', 'correct-horse')).rejects.toMatchObject({ code: 'conflict' })
})

it('remembers a broker account without replacing an existing person', async () => {
  const directory = new AccountDirectory(memoryStore())
  const id = '11111111-1111-4111-8111-111111111111'
  await expect(directory.admitRemote(id, 'Person@Example.com', '')).resolves.toMatchObject({ id, email: 'person@example.com', name: 'person' })
  await expect(directory.admitRemote('22222222-2222-4222-8222-222222222222', 'other@example.com', ` ${'A'.repeat(250)} `)).resolves.toMatchObject({ name: 'A'.repeat(200) })
  await expect(directory.admitRemote('33333333-3333-4333-8333-333333333333', 'person@example.com', 'Other')).resolves.toMatchObject({ id, name: 'person' })
  await expect(directory.admitRemote('not-a-uuid', 'a@b.co', 'A')).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.admitRemote(id, 'not-an-email', 'A')).rejects.toMatchObject({ code: 'invalid' })
})

it('rejects malformed email and short or long passwords before writing', async () => {
  const store = memoryStore()
  const directory = new AccountDirectory(store)
  await expect(directory.register('not-an-email', 'correct-horse')).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.register('a@b.co', 'short')).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.register('a@b.co', 'x'.repeat(129))).rejects.toMatchObject({ code: 'invalid' })
  expect(store.record).toBeUndefined()
})

it('rejects admitPassword when the directory changes before the write', async () => {
  const source = memoryStore()
  await new AccountDirectory(source).admitPassword('github', 'a@b.co', 'correct-horse')
  const saved = source.record
  const missing = new AccountDirectory({
    readRecord: () => Promise.resolve(saved),
    modifyRecord: (_key, mutate) => mutate({ kind: 'grant', payload: { version: 1, activeUserId: null, users: [] } }),
  })
  await expect(missing.admitPassword('github', 'a@b.co', 'correct-horse')).rejects.toMatchObject({ code: 'rejected' })
  const raced = new AccountDirectory({
    readRecord: () => Promise.resolve(undefined),
    modifyRecord: (_key, mutate) => mutate(saved),
  })
  await expect(raced.admitPassword('github', 'a@b.co', 'correct-horse')).rejects.toMatchObject({ code: 'conflict' })
})

it('admits a password account and a proved provider, and keeps an existing password', async () => {
  const directory = new AccountDirectory(memoryStore())
  const created = await directory.admitPassword('github', 'Person@Example.com', 'correct-horse')
  expect(created.email).toBe('person@example.com')
  await expect(directory.admitPassword('github', 'person@example.com', 'wrong-password')).rejects.toMatchObject({ code: 'rejected' })
  await expect(directory.admitPassword('github', 'person@example.com', 'correct-horse')).resolves.toMatchObject({ id: created.id })
  await expect(directory.admitPassword('github', 'not-an-email', 'correct-horse')).rejects.toMatchObject({ code: 'invalid' })
  await directory.admitProvider('apple', 'apple-1', 'nopw@example.com', 'No')
  await expect(directory.admitPassword('apple', 'nopw@example.com', 'correct-horse')).rejects.toMatchObject({ code: 'rejected' })
  const proved = await directory.admitProvider('google', 'subject-1', 'ada@example.com', 'Ada')
  expect(proved.name).toBe('Ada')
  await expect(directory.admitProvider('google', 'subject-1', 'ada@example.com', '')).resolves.toMatchObject({ id: proved.id })
  await directory.register('linked@example.com', 'correct-horse')
  await directory.loginProvider('github', 'gh-9', 'linked@example.com', '')
  await expect(directory.admitPassword('github', 'linked@example.com', 'correct-horse')).rejects.toMatchObject({ code: 'conflict' })
  await expect(directory.admitProvider('google', 'subject-2', 'ada@example.com', 'Ada')).rejects.toMatchObject({ code: 'conflict' })
  await directory.admitPassword('apple', 'other@example.com', 'correct-horse')
  await expect(directory.admitProvider('google', 'subject-1', 'other@example.com', 'Other')).rejects.toMatchObject({ code: 'conflict' })
})

it('keeps a local name and picture apart from the provider, and scopes sessions to the active person', async () => {
  const directory = new AccountDirectory(memoryStore())
  expect([...(await directory.visibleSessions(['old']))]).toEqual(['old'])
  const created = await directory.admitProvider('google', 'subject-1', 'ada@example.com', 'Ada', 'https://example.com/a.png')
  expect(created.picture).toBe('https://example.com/a.png')
  expect(created.displayName).toBeNull()
  await directory.noteSession('before-sign-in')
  await directory.activate(created.id)
  const renamed = await directory.updateLocalProfile(created.id, 'Cantilune Ada', 'data:image/png;base64,aaaa')
  expect(renamed.displayName).toBe('Cantilune Ada')
  expect(renamed.name).toBe('Ada')
  expect(renamed.displayAvatar).toBe('data:image/png;base64,aaaa')
  await expect(directory.updateLocalProfile(created.id, '  ', undefined)).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.updateLocalProfile(created.id, 'Ada', 'http://example.com/a.png')).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.updateLocalProfile('11111111-1111-4111-8111-111111111111', 'X', undefined)).rejects.toMatchObject({ code: 'rejected' })
  const cleared = await directory.updateLocalProfile(created.id, null, null)
  expect(cleared.displayName).toBeNull()
  expect(cleared.displayAvatar).toBeNull()
  expect(await directory.visibleSessions(['old', 'fresh'])).toEqual(new Set(['old', 'fresh']))
  await directory.noteSession('fresh')
  const other = await directory.admitProvider('github', 'gh-2', 'bea@example.com', 'Bea')
  await directory.activate(other.id)
  expect(await directory.visibleSessions(['old', 'fresh'])).toEqual(new Set())
  await directory.noteSession('ignored')
  expect(await directory.visibleSessions(['old', 'fresh', 'ignored'])).toEqual(new Set(['ignored']))
  await directory.clearActive()
  expect([...(await directory.visibleSessions(['old', 'fresh']))]).toEqual([])
})

it('links a provider subject on login and refuses a second subject for the same provider', async () => {
  const directory = new AccountDirectory(memoryStore())
  const created = await directory.registerProvider('google', 'subject-1', 'a@b.co', 'Ada')
  expect((await directory.registerProvider('github', 'gh-new', 'blank@b.co', '  ')).name).toBe('blank')
  await expect(directory.loginProvider('google', 'subject-1', 'a@b.co', '')).resolves.toMatchObject({ id: created.id, name: 'Ada' })
  await directory.register('other@b.co', 'correct-horse')
  const linked = await directory.loginProvider('github', 'gh-9', 'other@b.co', '')
  expect(linked.email).toBe('other@b.co')
  await expect(directory.loginProvider('github', 'gh-other', 'other@b.co', '')).rejects.toMatchObject({ code: 'conflict' })
  await expect(directory.registerProvider('google', 'subject-2', 'a@b.co', 'Ada')).rejects.toMatchObject({ code: 'conflict' })
  await expect(directory.registerProvider('google', 'subject-1', 'fresh@b.co', 'Bea')).rejects.toMatchObject({ code: 'conflict' })
  await expect(directory.loginProvider('apple', ' ', 'missing@b.co', 'Name')).rejects.toMatchObject({ code: 'invalid' })
  await expect(directory.loginProvider('apple', 'apple-1', 'missing@b.co', 'Name')).rejects.toMatchObject({ code: 'rejected' })
})

it('activates only a known person and clear is a no-op without a directory', async () => {
  const store = memoryStore()
  const directory = new AccountDirectory(store)
  await expect(directory.clearActive()).resolves.toBeUndefined()
  expect(store.record).toBeUndefined()
  const created = await directory.register('a@b.co', 'correct-horse')
  expect(await directory.active()).toBeUndefined()
  await directory.activate(created.id)
  expect(await directory.active()).toMatchObject({ email: 'a@b.co' })
  await directory.clearActive()
  expect(await directory.active()).toBeUndefined()
  await expect(directory.activate('00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(DirectoryError)
})

it('rejects a corrupt directory and a store that skips the write', async () => {
  const corrupt = new AccountDirectory({
    readRecord: () => Promise.resolve({ kind: 'grant', payload: { version: 1 } }),
    modifyRecord: (_key, mutate) => mutate({ kind: 'grant', payload: { version: 1 } }),
  })
  await expect(corrupt.active()).rejects.toMatchObject({ code: 'storage' })
  await expect(corrupt.register('a@b.co', 'correct-horse')).rejects.toMatchObject({ code: 'storage' })
  const skipped = new AccountDirectory({
    readRecord: () => Promise.resolve(undefined),
    modifyRecord: () => Promise.resolve(undefined),
  })
  await expect(skipped.register('a@b.co', 'correct-horse')).rejects.toMatchObject({ code: 'storage' })
})

it('rejects a directory record that is not the directory grant', async () => {
  const store = memoryStore()
  store.record = { kind: 'api-key', key: 'secret' }
  const directory = new AccountDirectory(store)
  await expect(directory.active()).rejects.toMatchObject({ code: 'storage' })
  await expect(directory.register('a@b.co', 'correct-horse')).rejects.toMatchObject({ code: 'storage' })
})

it('rotates a password with a single-use mailed code and suppresses repeated issuance', async () => {
  const store = memoryStore()
  const directory = new AccountDirectory(store)
  const email = 'recovery@example.invalid'
  await directory.register(email, 'old-password')
  const code = await directory.issueReset(email)
  expect(code).toMatch(/^[a-f0-9]{32}$/)
  if (!code) throw new Error('Expected one delivery')
  expect(JSON.stringify(store.record)).not.toContain(code)
  expect(await directory.issueReset(email)).toBeUndefined()
  expect(await directory.issueReset('absent@example.invalid')).toBeUndefined()
  await new AccountDirectory(store).resetPassword(code, 'new-password')
  await expect(directory.login(email, 'old-password')).rejects.toMatchObject({ code: 'rejected' })
  await expect(directory.login(email, 'new-password')).resolves.toMatchObject({ email })
  await expect(directory.resetPassword(code, 'other-password')).rejects.toMatchObject({ code: 'rejected' })
})
