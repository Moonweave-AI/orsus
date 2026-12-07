import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialKey, credentialRef } from '@moonweaveai/cantilune-credentials'
import type { CredentialKey, CredentialRecord, CredentialRef } from '@moonweaveai/cantilune-credentials'
import { KeychainError, LocalCredentialProvider, parseCredentialsDocument, resolveKeychainSpec, runKeychainCommand } from '../src/index.ts'
import type { Config, KeychainBackend, KeychainCommandRunner } from '../src/index.ts'

const KEY = credentialRef('DSH_KC_KEY')
const OTHER = credentialRef('DSH_KC_OTHER')
const RECORD = credentialKey('llm-pi-ai', 'openai')
const GRANT: CredentialRecord = { kind: 'grant', payload: { access: 'tok-secret', n: 1 } }
const API_KEY: CredentialRecord = { kind: 'api-key', key: 'sk-record-secret' }

/** In-memory OS keychain that can be made to fail per operation. */
class FakeKeychain implements KeychainBackend {
  readonly name = 'fake-keychain'
  readonly items = new Map<string, string>()
  reachable = true
  failing = new Set<'read' | 'write' | 'delete'>()
  reads = 0

  probe(): Promise<boolean> {
    return Promise.resolve(this.reachable)
  }

  read(account: string): Promise<string | undefined> {
    this.reads += 1
    if (this.failing.has('read')) return Promise.reject(new KeychainError(this.name, 'read', 'command-failed', 1))
    return Promise.resolve(this.items.get(account))
  }

  write(account: string, secret: string): Promise<void> {
    if (this.failing.has('write')) return Promise.reject(new KeychainError(this.name, 'write', 'command-failed', 1))
    this.items.set(account, secret)
    return Promise.resolve()
  }

  delete(account: string): Promise<void> {
    if (this.failing.has('delete')) return Promise.reject(new KeychainError(this.name, 'delete', 'command-failed', 1))
    this.items.delete(account)
    return Promise.resolve()
  }
}

let fake: FakeKeychain | undefined
let platformSupported = true
let seenRunner: KeychainRunnerProbe | undefined

type KeychainRunnerProbe = KeychainCommandRunner

let opened = 0

class TestProvider extends LocalCredentialProvider {
  protected override openKeychain(): KeychainBackend | undefined {
    opened += 1
    return platformSupported ? fake : undefined
  }
}

class DefaultOpenProvider extends LocalCredentialProvider {
  protected override keychainRunner(): KeychainCommandRunner {
    return seenRunner!
  }
}

class ExposedRunner extends LocalCredentialProvider {
  runner(): KeychainCommandRunner {
    return this.keychainRunner()
  }
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  vi.restoreAllMocks()
  fake = new FakeKeychain()
  platformSupported = true
  opened = 0
  seenRunner = undefined
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-credentials-keychain-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'credentials.yaml')
}

async function boot(
  config: Config,
  Provider: typeof LocalCredentialProvider = TestProvider,
): Promise<{ ctx: Context; provider: LocalCredentialProvider; warnings: string[]; stop: () => Promise<void> }> {
  const ctx = new Context()
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  })
  const fiber = ctx.plugin(Provider, { watch: false, ...config })
  cleanups.push(async () => { await fiber.dispose() })
  await fiber
  return { ctx, provider: ctx.credentials as LocalCredentialProvider, warnings, stop: async () => { await fiber.dispose() } }
}

function events(ctx: Context): { refs: CredentialRef[]; records: CredentialKey[] } {
  const seen = { refs: [] as CredentialRef[], records: [] as CredentialKey[] }
  ctx.on('credentials/reference-updated', (ref) => { seen.refs.push(ref) })
  ctx.on('credentials/record-updated', (key) => { seen.records.push(key) })
  return seen
}

fake = new FakeKeychain()

describe('keychain storage', () => {
  it('keeps the file by default and never opens a keychain', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path })
    await provider.set(KEY, 'sk-in-file')
    expect(opened).toBe(0)
    expect(provider.storageStatus()).toEqual({ requested: 'file', active: 'file' })
    expect(await readFile(path, 'utf8')).toContain('sk-in-file')
    expect(fake!.items.size).toBe(0)
  })

  it('stores references in the keychain: the document keeps the name, the keychain keeps the value', async () => {
    const path = await tempFile()
    const { ctx, provider } = await boot({ path, storage: 'keychain' })
    const seen = events(ctx)
    await provider.set(KEY, 'sk-sealed')
    const text = await readFile(path, 'utf8')
    expect(text).not.toContain('sk-sealed')
    expect(text).toContain('keychain:')
    expect(fake!.items.get(`ref:${KEY}`)).toBe('sk-sealed')
    expect(provider.storageStatus()).toEqual({ requested: 'keychain', active: 'keychain', backend: 'fake-keychain' })
    expect(await provider.resolve(KEY)).toEqual({ value: 'sk-sealed', source: 'keychain' })
    expect(await provider.describe(KEY)).toEqual({ configured: true, source: 'keychain', writable: true })
    expect(seen.refs).toEqual([KEY])
    expect(parseCredentialsDocument(text, path).keychain.refs).toEqual(new Set([KEY]))
  })

  it('replaces a keychain value in place and removes it with unset, leaving no residue in the document', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'one')
    await provider.set(KEY, 'two')
    expect(fake!.items.get(`ref:${KEY}`)).toBe('two')
    await provider.unset(KEY)
    expect(fake!.items.size).toBe(0)
    expect(await provider.describe(KEY)).toEqual({ configured: false, writable: true })
    expect(await readFile(path, 'utf8')).not.toContain('keychain')
    await provider.unset(KEY)
  })

  it('keeps other index entries when one reference is removed', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'a')
    await provider.set(OTHER, 'b')
    await provider.unset(KEY)
    const document = parseCredentialsDocument(await readFile(path, 'utf8'), path)
    expect([...document.keychain.refs]).toEqual([OTHER])
  })

  it('reads an indexed reference whose keychain item was removed behind its back as not configured', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'sealed')
    fake!.items.delete(`ref:${KEY}`)
    expect(await provider.resolve(KEY)).toBeUndefined()
    expect(await provider.describe(KEY)).toEqual({ configured: false, writable: true })
  })

  it('does not touch the keychain when its write fails: the document and the value are unchanged', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'old')
    fake!.failing.add('write')
    await expect(provider.set(KEY, 'new')).rejects.toBeInstanceOf(KeychainError)
    fake!.failing.delete('write')
    expect(await provider.resolve(KEY)).toEqual({ value: 'old', source: 'keychain' })
  })

  it('refuses an unset when the keychain cannot delete, so the secret never looks removed', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'old')
    fake!.failing.add('delete')
    await expect(provider.unset(KEY)).rejects.toBeInstanceOf(KeychainError)
    fake!.failing.delete('delete')
    expect(await provider.describe(KEY)).toMatchObject({ configured: true, source: 'keychain' })
  })

  it('lets the file win when the same reference is also written there by hand', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nrefs:\n  ${KEY}: from-file\nkeychain:\n  refs:\n    - ${KEY}\n`, { mode: 0o600 })
    fake!.items.set(`ref:${KEY}`, 'from-keychain')
    const { provider } = await boot({ path })
    expect(await provider.resolve(KEY)).toEqual({ value: 'from-file', source: 'file' })
  })
})

describe('fallback to the file', () => {
  it('warns and keeps the file when the platform has no keychain', async () => {
    const path = await tempFile()
    platformSupported = false
    const { provider, warnings } = await boot({ path, storage: 'keychain' })
    await provider.set(KEY, 'in-file')
    expect(provider.storageStatus()).toEqual({ requested: 'keychain', active: 'file', fallback: 'platform-unsupported' })
    expect(warnings.some(line => line.includes('not available'))).toBe(true)
    expect(await readFile(path, 'utf8')).toContain('in-file')
  })

  it('warns and keeps the file when the keychain does not answer', async () => {
    const path = await tempFile()
    fake!.reachable = false
    const { provider } = await boot({ path, storage: 'keychain' })
    expect(provider.storageStatus()).toEqual({ requested: 'keychain', active: 'file', fallback: 'keychain-unavailable' })
    await provider.set(KEY, 'in-file')
    expect(await provider.resolve(KEY)).toEqual({ value: 'in-file', source: 'file' })
  })

  it('cannot read or delete indexed entries while the keychain is unreachable and says so', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nkeychain:\n  refs:\n    - ${KEY}\n  records:\n    ${RECORD}: grant\n`, { mode: 0o600 })
    fake!.reachable = false
    const { provider, warnings } = await boot({ path })
    expect(warnings.some(line => line.includes('keychain entries cannot be read'))).toBe(true)
    expect(await provider.describe(KEY)).toEqual({ configured: false, writable: true })
    expect(await provider.readRecord(RECORD)).toBeUndefined()
    await expect(provider.unset(KEY)).rejects.toMatchObject({ reason: 'unavailable', operation: 'delete' })
    await expect(provider.deleteRecord(RECORD)).rejects.toMatchObject({ reason: 'unavailable' })
    await expect(provider.migrateToKeychain()).rejects.toMatchObject({ reason: 'unavailable', operation: 'write' })
  })

  it('moves a value back to the file when storage is file and the old keychain copy is discarded', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nkeychain:\n  refs:\n    - ${KEY}\n`, { mode: 0o600 })
    fake!.items.set(`ref:${KEY}`, 'sealed')
    const { provider } = await boot({ path })
    expect(await provider.resolve(KEY)).toEqual({ value: 'sealed', source: 'keychain' })
    await provider.set(KEY, 'now-in-file')
    expect(fake!.items.size).toBe(0)
    expect(await provider.resolve(KEY)).toEqual({ value: 'now-in-file', source: 'file' })
    expect(await readFile(path, 'utf8')).not.toContain('keychain')
  })

  it('reports an orphaned keychain copy instead of failing the committed move', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nkeychain:\n  refs:\n    - ${KEY}\n`, { mode: 0o600 })
    fake!.items.set(`ref:${KEY}`, 'sealed')
    const { provider, warnings } = await boot({ path })
    fake!.failing.add('delete')
    await provider.set(KEY, 'now-in-file')
    expect(warnings.some(line => line.includes('could not be removed'))).toBe(true)
    expect(await provider.resolve(KEY)).toEqual({ value: 'now-in-file', source: 'file' })
  })
})

describe('records in the keychain', () => {
  it('stores a record as JSON in the keychain, indexes its tag, and reads it back', async () => {
    const path = await tempFile()
    const { ctx, provider } = await boot({ path, storage: 'keychain' })
    const seen = events(ctx)
    expect(await provider.modifyRecord(RECORD, () => Promise.resolve(GRANT))).toEqual(GRANT)
    const text = await readFile(path, 'utf8')
    expect(text).not.toContain('tok-secret')
    expect(fake!.items.get(`record:${RECORD}`)).toBe(JSON.stringify(GRANT))
    expect(await provider.readRecord(RECORD)).toEqual(GRANT)
    expect(await provider.describeRecord(RECORD)).toEqual({ configured: true, kind: 'grant', writable: true })
    expect(await provider.listRecords()).toEqual([{ key: RECORD, kind: 'grant' }])
    expect(seen.records).toEqual([RECORD])
    // The mutation sees the keychain copy as the current record.
    const rotated = await provider.modifyRecord(RECORD, current => Promise.resolve(
      current?.kind === 'grant' ? { kind: 'grant', payload: { access: 'tok-2' } } : undefined,
    ))
    expect(rotated).toEqual({ kind: 'grant', payload: { access: 'tok-2' } })
    expect(await provider.modifyRecord(RECORD, () => Promise.resolve(undefined))).toEqual(rotated)
  })

  it('lists file and keychain records together, with the file entry winning a clash', async () => {
    const path = await tempFile()
    const fileKey = credentialKey('llm-pi-ai', 'anthropic')
    await writeFile(path, `version: 1\nrecords:\n  ${fileKey}:\n    kind: api-key\n    key: in-file\n  ${RECORD}:\n    kind: api-key\n    key: dup\nkeychain:\n  records:\n    ${RECORD}: grant\n`, { mode: 0o600 })
    const { provider } = await boot({ path })
    expect(await provider.listRecords()).toEqual([
      { key: RECORD, kind: 'api-key' },
      { key: fileKey, kind: 'api-key' },
    ])
    expect(await provider.describeRecord(RECORD)).toEqual({ configured: true, kind: 'api-key', writable: true })
    expect(await provider.describeRecord(credentialKey('x', 'absent'))).toEqual({ configured: false, writable: true })
  })

  it('refuses a keychain entry whose JSON is corrupt without quoting it, and one that is not a record', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.modifyRecord(RECORD, () => Promise.resolve(API_KEY))
    fake!.items.set(`record:${RECORD}`, '{broken sk-record-secret')
    const corrupt = await provider.readRecord(RECORD).catch((error: unknown) => error as Error)
    expect(corrupt).toMatchObject({ reason: 'corrupt-entry' })
    expect((corrupt as Error).message).not.toContain('sk-record-secret')
    fake!.items.set(`record:${RECORD}`, JSON.stringify({ kind: 'mystery' }))
    await expect(provider.readRecord(RECORD)).rejects.toThrow(/unknown kind/)
    fake!.items.delete(`record:${RECORD}`)
    expect(await provider.readRecord(RECORD)).toBeUndefined()
  })

  it('does not store a record when the keychain write fails', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    fake!.failing.add('write')
    await expect(provider.modifyRecord(RECORD, () => Promise.resolve(GRANT))).rejects.toBeInstanceOf(KeychainError)
    expect(await provider.describeRecord(RECORD)).toEqual({ configured: false, writable: true })
  })

  it('deletes from the keychain, refuses while the keychain cannot delete, and ignores an absent record', async () => {
    const path = await tempFile()
    const { ctx, provider } = await boot({ path, storage: 'keychain' })
    await provider.modifyRecord(RECORD, () => Promise.resolve(GRANT))
    const seen = events(ctx)
    fake!.failing.add('delete')
    await expect(provider.deleteRecord(RECORD)).rejects.toBeInstanceOf(KeychainError)
    fake!.failing.delete('delete')
    await provider.deleteRecord(RECORD)
    await provider.deleteRecord(RECORD)
    expect(fake!.items.size).toBe(0)
    expect(seen.records).toEqual([RECORD])
    expect(await readFile(path, 'utf8')).not.toContain('keychain')
  })

  it('keeps the index of the remaining records when one keychain record is deleted', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path, storage: 'keychain' })
    const second = credentialKey('llm-pi-ai', 'anthropic')
    await provider.modifyRecord(RECORD, () => Promise.resolve(GRANT))
    await provider.modifyRecord(second, () => Promise.resolve(API_KEY))
    await provider.deleteRecord(RECORD)
    expect([...parseCredentialsDocument(await readFile(path, 'utf8'), path).keychain.records.keys()]).toEqual([second])
  })

  it('moves a record back to the file when storage is file, discarding the keychain copy', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nkeychain:\n  records:\n    ${RECORD}: grant\n`, { mode: 0o600 })
    fake!.items.set(`record:${RECORD}`, JSON.stringify(GRANT))
    const { provider } = await boot({ path })
    await provider.modifyRecord(RECORD, () => Promise.resolve(API_KEY))
    expect(fake!.items.size).toBe(0)
    expect(await provider.readRecord(RECORD)).toEqual(API_KEY)
  })

  it('moves a file record into the keychain when storage becomes keychain', async () => {
    const path = await tempFile()
    const { provider: first } = await boot({ path })
    await first.modifyRecord(RECORD, () => Promise.resolve(API_KEY))
    const { provider } = await boot({ path, storage: 'keychain' })
    await provider.modifyRecord(RECORD, () => Promise.resolve(API_KEY))
    expect(fake!.items.get(`record:${RECORD}`)).toBe(JSON.stringify(API_KEY))
    expect(await readFile(path, 'utf8')).not.toContain('sk-record-secret')
  })
})

describe('migration to the keychain', () => {
  async function seeded(): Promise<{ path: string; text: string }> {
    const path = await tempFile()
    const text = [
      'version: 1',
      'refs:',
      `  ${KEY}: sk-one`,
      `  ${OTHER}: sk-two`,
      'records:',
      `  ${RECORD}:`,
      '    kind: grant',
      '    payload:',
      '      access: tok-secret',
      '',
    ].join('\n')
    await writeFile(path, text, { mode: 0o600 })
    return { path, text }
  }

  it('moves every file entry on demand and reports names only', async () => {
    const { path } = await seeded()
    const { ctx, provider } = await boot({ path, storage: 'keychain' })
    const seen = events(ctx)
    const moved = await provider.migrateToKeychain()
    expect(moved).toEqual({ refs: [KEY, OTHER], records: [RECORD] })
    const text = await readFile(path, 'utf8')
    for (const secret of ['sk-one', 'sk-two', 'tok-secret']) expect(text).not.toContain(secret)
    expect(fake!.items.get(`ref:${KEY}`)).toBe('sk-one')
    expect(await provider.resolve(OTHER)).toEqual({ value: 'sk-two', source: 'keychain' })
    expect(await provider.readRecord(RECORD)).toEqual({ kind: 'grant', payload: { access: 'tok-secret' } })
    expect(seen).toEqual({ refs: [], records: [] })
    expect(await provider.migrateToKeychain()).toEqual({ refs: [], records: [] })
  })

  it('migrates at boot only when asked to', async () => {
    const { path } = await seeded()
    await boot({ path, storage: 'keychain' })
    expect(fake!.items.size).toBe(0)
    const { provider } = await boot({ path, storage: 'keychain', migrate: true })
    expect(fake!.items.size).toBe(3)
    expect(await provider.describe(KEY)).toMatchObject({ source: 'keychain' })
  })

  it('does not migrate at boot while the keychain is unavailable', async () => {
    const { path, text } = await seeded()
    platformSupported = false
    await boot({ path, storage: 'keychain', migrate: true })
    expect(await readFile(path, 'utf8')).toBe(text)
  })

  it('stops loudly at the first failure and leaves every entry in exactly one place', async () => {
    const { path } = await seeded()
    const { provider } = await boot({ path, storage: 'keychain' })
    const write = fake!.write.bind(fake)
    let calls = 0
    vi.spyOn(fake!, 'write').mockImplementation((account, secret) => {
      calls += 1
      return calls === 2 ? Promise.reject(new KeychainError('fake', 'write', 'command-failed', 1)) : write(account, secret)
    })
    await expect(provider.migrateToKeychain()).rejects.toBeInstanceOf(KeychainError)
    expect(await provider.resolve(KEY)).toEqual({ value: 'sk-one', source: 'keychain' })
    expect(await provider.resolve(OTHER)).toEqual({ value: 'sk-two', source: 'file' })
    vi.restoreAllMocks()
    expect(await provider.migrateToKeychain()).toEqual({ refs: [OTHER], records: [RECORD] })
  })

  it('warns instead of failing boot when the opted-in migration stops', async () => {
    const { path } = await seeded()
    fake!.failing.add('write')
    const { provider, warnings } = await boot({ path, storage: 'keychain', migrate: true })
    expect(warnings.some(line => line.includes('migration to the keychain stopped'))).toBe(true)
    expect(await provider.resolve(KEY)).toEqual({ value: 'sk-one', source: 'file' })
  })

  it('refuses after disposal', async () => {
    const { path } = await seeded()
    const { provider, stop } = await boot({ path, storage: 'keychain' })
    await stop()
    await expect(provider.migrateToKeychain()).rejects.toThrow(/disposed/)
  })
})

describe('reload', () => {
  it('publishes a change when an external edit moves an entry into or out of the keychain index', async () => {
    const path = await tempFile()
    await writeFile(path, `version: 1\nrefs:\n  ${KEY}: sk-one\nrecords:\n  ${RECORD}:\n    kind: grant\n    payload: {}\n`, { mode: 0o600 })
    const { ctx, provider } = await boot({ path, watch: false })
    const seen = events(ctx)
    await writeFile(path, `version: 1\nkeychain:\n  refs:\n    - ${KEY}\n  records:\n    ${RECORD}: grant\n`, { mode: 0o600 })
    // A write reconciles with the on-disk text first.
    await provider.set(OTHER, 'x')
    expect(seen.refs).toEqual([KEY, OTHER])
    expect(seen.records).toEqual([RECORD])
  })
})

describe('document index', () => {
  it('rejects malformed keychain sections by name, never quoting a value', () => {
    const parse = (body: string): unknown => parseCredentialsDocument(`version: 1\n${body}`, 'f.yaml')
    expect(() => parse('keychain: []')).toThrow(/must be a mapping/)
    expect(() => parse('keychain:\n  extra: 1')).toThrow(/unknown field "extra"/)
    expect(() => parse('keychain:\n  refs: {}')).toThrow(/must be a list/)
    expect(() => parse('keychain:\n  refs: [1]')).toThrow(/must list reference names/)
    expect(() => parse('keychain:\n  refs: [bad-name]')).toThrow(TypeError)
    expect(() => parse('keychain:\n  records:\n    bad: grant')).toThrow(TypeError)
    expect(() => parse('keychain:\n  records:\n    a/b: nonsense')).toThrow(/unknown kind/)
    expect(parseCredentialsDocument('version: 1\nkeychain:\n  refs:\n', 'f.yaml').keychain.refs.size).toBe(0)
    expect(parseCredentialsDocument('', 'f.yaml').keychain.refs.size).toBe(0)
  })

  it('does not report the keychain section as an ignored foreign key', () => {
    const doc = parseCredentialsDocument('version: 1\nkeychain:\n  refs: [A]\nforeign: 1\n', 'f.yaml')
    expect(doc.ignoredKeys).toEqual(['foreign'])
  })
})

describe('keychain configuration', () => {
  it('resolves defaults in one explicit step', () => {
    expect(resolveKeychainSpec({})).toEqual({ storage: 'file', service: 'moonweaveai-dsh', migrate: false })
    expect(resolveKeychainSpec({ storage: 'keychain', keychainService: 'x.y', migrate: true }))
      .toEqual({ storage: 'keychain', service: 'x.y', migrate: true })
  })

  it('rejects a service name that needs quoting at boot', async () => {
    const path = await tempFile()
    await expect(boot({ path, keychainService: 'bad name' })).rejects.toThrow(TypeError)
  })

  it('defaults to the shell-free child-process runner', async () => {
    const path = await tempFile()
    const { provider } = await boot({ path }, ExposedRunner)
    expect((provider as ExposedRunner).runner()).toBe(runKeychainCommand)
  })

  it('opens the platform keychain through the injected command runner', async () => {
    const path = await tempFile()
    const commands: string[] = []
    seenRunner = (command) => {
      commands.push(`${command.file} ${command.args.join(' ')}`)
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' })
    }
    const { provider } = await boot({ path, storage: 'keychain', keychainService: 'custom.svc' }, DefaultOpenProvider)
    if (process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32') {
      expect(provider.storageStatus().active).toBe('keychain')
      expect(commands.length).toBeGreaterThan(0)
    } else {
      expect(provider.storageStatus().fallback).toBe('platform-unsupported')
    }
  })
})
