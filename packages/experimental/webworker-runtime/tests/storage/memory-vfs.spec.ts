/**
 * The identity, timestamp, link, mutation, and durability-sink guarantees
 * MemoryVfs owes its consumers, asserted directly rather than through the
 * `node:fs` bridge.
 *
 * `orsus-fs-local` builds a version token from `dev:ino:size:mtimeNs:ctimeNs` and
 * refuses a write whose token moved since it read. Two properties carry that:
 * `ino` identifies the entry at a path, and `mtimeMs` moves on every write. The
 * timestamp cases freeze the clock, because these writes are in memory and two
 * revisions routinely land in the same millisecond — a real-clock test passes
 * whether or not the strict increment exists.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryVfs } from '../../src/storage/memory.ts'
import type { VfsBigIntStats, VfsMutation, VfsMutationSink, VfsStats } from '../../src/storage/types.ts'

const identity = (vfs: MemoryVfs, path: string): bigint =>
  (vfs.statSync(path, { bigint: true }) as VfsBigIntStats).ino

const linkCount = (vfs: MemoryVfs, path: string): bigint =>
  (vfs.statSync(path, { bigint: true }) as VfsBigIntStats).nlink

const modified = (vfs: MemoryVfs, path: string): number => (vfs.statSync(path) as VfsStats).mtimeMs

afterEach(() => { vi.restoreAllMocks() })

describe('entry identity', () => {
  it('distinguishes paths and holds each identity across repeated stats', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/one.txt', 'one')
    vfs.seed('/orsus/two.txt', 'two')
    const first = identity(vfs, '/orsus/one.txt')
    expect(identity(vfs, '/orsus/two.txt')).not.toBe(first)
    expect(identity(vfs, '/orsus/one.txt')).toBe(first)
  })

  it('forgets the identities under a directory removed as a subtree', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/skills/git/SKILL.md', '# git\n')
    const before = identity(vfs, '/orsus/skills/git/SKILL.md')
    vfs.rmSync('/orsus/skills', { recursive: true })
    vfs.seed('/orsus/skills/git/SKILL.md', '# git rebuilt\n')
    expect(identity(vfs, '/orsus/skills/git/SKILL.md')).not.toBe(before)
  })

  it('moves the source identity when a file replaces another path', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/from.txt', 'moved')
    vfs.seed('/orsus/to.txt', 'replaced')
    const [source, destination] = [identity(vfs, '/orsus/from.txt'), identity(vfs, '/orsus/to.txt')]
    vfs.renameSync('/orsus/from.txt', '/orsus/to.txt')
    const renamed = identity(vfs, '/orsus/to.txt')
    expect(vfs.readFileSync('/orsus/to.txt', 'utf8')).toBe('moved')
    expect([renamed === source, renamed === destination]).toEqual([true, false])
  })
})

describe('modification time', () => {
  it('hydrates explicit metadata without confusing timestamps with permission bits', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/restored', 'value', { mode: 0o600, mtimeMs: 1_600_000_000_000 })
    vfs.seedDirectory('/orsus/restored-directory', { mode: 0o700, mtimeMs: 1_600_000_000_001 })
    const stats = vfs.statSync('/orsus/restored') as VfsStats
    const directory = vfs.statSync('/orsus/restored-directory') as VfsStats
    expect([stats.mode & 0o777, stats.mtimeMs]).toEqual([0o600, 1_600_000_000_000])
    expect([directory.mode & 0o777, directory.mtimeMs]).toEqual([0o700, 1_600_000_000_001])
  })

  it('advances on every write even while the clock stands still', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/log.jsonl', 'first\n')
    const seeded = modified(vfs, '/orsus/log.jsonl')
    vfs.writeFileSync('/orsus/log.jsonl', 'second\n')
    const written = modified(vfs, '/orsus/log.jsonl')
    vfs.appendFileSync('/orsus/log.jsonl', 'third\n')
    const appended = modified(vfs, '/orsus/log.jsonl')
    vfs.truncateSync('/orsus/log.jsonl', 6)
    const truncated = modified(vfs, '/orsus/log.jsonl')
    expect([written > seeded, appended > written, truncated > appended]).toEqual([true, true, true])
    // One millisecond per revision: the increment is the minimum that separates
    // two tokens, not a coarser bump that would skew a real timestamp.
    expect(truncated - seeded).toBe(3)
  })

  it('takes the clock once the clock has passed the entry', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/log.jsonl', 'first\n')
    clock.mockReturnValue(1_700_000_005_000)
    vfs.writeFileSync('/orsus/log.jsonl', 'second\n')
    expect(modified(vfs, '/orsus/log.jsonl')).toBe(1_700_000_005_000)
  })

  it('extends truncation with zero bytes', async () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/file', new Uint8Array([1, 2]))
    vfs.truncateSync('/orsus/file', 5)
    expect([...vfs.readFileSync('/orsus/file') as Uint8Array]).toEqual([1, 2, 0, 0, 0])
    const handle = vfs.open('/orsus/file', 'r+')
    await handle.truncate(7)
    expect([...vfs.readFileSync('/orsus/file') as Uint8Array]).toEqual([1, 2, 0, 0, 0, 0, 0])
  })

  it('advances a directory only when its immediate entry set changes', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/orsus/workspace')
    const empty = modified(vfs, '/orsus/workspace')
    vfs.writeFileSync('/orsus/workspace/file.txt', 'one')
    const created = modified(vfs, '/orsus/workspace')
    vfs.writeFileSync('/orsus/workspace/file.txt', 'two')
    const rewritten = modified(vfs, '/orsus/workspace')
    vfs.rmSync('/orsus/workspace/file.txt')
    const removed = modified(vfs, '/orsus/workspace')
    expect([created > empty, rewritten === created, removed > rewritten]).toEqual([true, true, true])
  })
})

describe('mutation publication', () => {
  it('publishes only committed runtime changes and keeps image seeding silent', () => {
    const vfs = new MemoryVfs()
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })
    vfs.seed('/orsus/seeded.txt', 'seeded')
    expect(mutations).toEqual([])
    vfs.writeFileSync('/orsus/seeded.txt', 'changed')
    vfs.mkdirSync('/orsus/created')
    vfs.chmodSync('/orsus/created', 0o700)
    vfs.renameSync('/orsus/seeded.txt', '/orsus/renamed.txt')
    vfs.rmSync('/orsus/created', { recursive: true })
    expect(mutations.map(mutation => ({
      kind: mutation.kind,
      path: mutation.path,
      ...mutation.kind === 'write' ? { entryChanged: mutation.entryChanged } : {},
      ...mutation.kind === 'chmod' ? { mode: mutation.mode } : {},
    }))).toEqual([
      { kind: 'write', path: '/orsus/seeded.txt', entryChanged: false },
      { kind: 'mkdir', path: '/orsus/created' },
      { kind: 'chmod', path: '/orsus/created', mode: 0o700 },
      { kind: 'remove', path: '/orsus/seeded.txt' },
      { kind: 'write', path: '/orsus/renamed.txt', entryChanged: true },
      { kind: 'remove', path: '/orsus/created' },
    ])
    const renamed = mutations[4]
    expect(renamed?.kind === 'write' && new TextDecoder().decode(renamed.bytes)).toBe('changed')
    expect(() => { vfs.writeFileSync('/missing/file', 'no') }).toThrow(/ENOENT/)
    expect(mutations).toHaveLength(6)
  })

  it('contains a faulty observer and lets disposal stop later notifications', () => {
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/orsus')
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = vfs.subscribe(() => { throw new Error('observer failed') })
    const seen: string[] = []
    const second = vfs.subscribe((mutation) => { seen.push(mutation.path) })
    vfs.writeFileSync('/orsus/one', '1')
    first()
    second()
    vfs.writeFileSync('/orsus/two', '2')
    expect(seen).toEqual(['/orsus/one'])
    expect(reported).toHaveBeenCalledOnce()
  })

  it('feeds the same complete mutations to a durable sink and live subscribers', async () => {
    const recorded: VfsMutation[] = []
    let flushes = 0
    const sink: VfsMutationSink = {
      record: (mutation) => { recorded.push(mutation) },
      flush: async () => { flushes += 1 },
    }
    const vfs = new MemoryVfs({ sink })
    vfs.seedDirectory('/orsus')
    const observed: VfsMutation[] = []
    vfs.subscribe((mutation) => { observed.push(mutation) })
    vfs.writeFileSync('/orsus/log', 'a')
    vfs.appendFileSync('/orsus/log', 'bc')
    await vfs.flush()
    expect(observed).toEqual(recorded)
    expect(observed[0]).toBe(recorded[0])
    expect(recorded[0]).toMatchObject({ kind: 'write', path: '/orsus/log', mode: 0o644, entryChanged: true })
    expect(recorded[1]).toMatchObject({ kind: 'write', path: '/orsus/log', mode: 0o644, entryChanged: false, appendedFrom: 1 })
    expect(recorded[1]?.kind === 'write' && new TextDecoder().decode(recorded[1].bytes)).toBe('abc')
    expect(flushes).toBe(1)
  })

  it('publishes descriptor writes at the file identity current path', () => {
    const mutations: VfsMutation[] = []
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/source', 'old')
    const descriptor = vfs.openFileSync('/orsus/source', 'r+')
    vfs.subscribe((mutation) => { mutations.push(mutation) })
    vfs.renameSync('/orsus/source', '/orsus/destination')
    mutations.length = 0
    descriptor.write(0, new TextEncoder().encode('new'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/orsus/destination'])
    expect(vfs.readFileSync('/orsus/destination', 'utf8')).toBe('new')
    vfs.unlinkSync('/orsus/destination')
    mutations.length = 0
    descriptor.write(0, new TextEncoder().encode('detached'))
    expect(mutations).toEqual([])
    expect(new TextDecoder().decode(descriptor.read(0, descriptor.stat().size))).toBe('detached')
  })

  it('reports the path identity through a BigInt file handle stat', async () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/session.lock', '')
    const handle = vfs.open('/orsus/session.lock', 'w')
    const held = await handle.stat({ bigint: true }) as VfsBigIntStats
    const current = vfs.statSync('/orsus/session.lock', { bigint: true }) as VfsBigIntStats

    expect([held.dev, held.ino]).toEqual([current.dev, current.ino])
    await handle.chmod(0o600)
    expect((vfs.statSync('/orsus/session.lock') as VfsStats).mode & 0o777).toBe(0o600)
    await handle.close()
  })

  it('decomposes a directory rename into replayable destination state', () => {
    const recorded: VfsMutation[] = []
    const vfs = new MemoryVfs({
      sink: { record: (mutation) => { recorded.push(mutation) }, flush: () => Promise.resolve() },
    })
    vfs.seedDirectory('/orsus/staging/nested', { mode: 0o700 })
    vfs.seed('/orsus/staging/nested/file', 'value', { mode: 0o600 })
    vfs.renameSync('/orsus/staging', '/orsus/published')

    expect(recorded.map(mutation => [mutation.kind, mutation.path])).toEqual([
      ['remove', '/orsus/staging'],
      ['mkdir', '/orsus/published'],
      ['mkdir', '/orsus/published/nested'],
      ['write', '/orsus/published/nested/file'],
    ])
    expect(recorded[3]).toMatchObject({ kind: 'write', mode: 0o600, entryChanged: true })
    expect(recorded[3]?.kind === 'write' && new TextDecoder().decode(recorded[3].bytes)).toBe('value')
  })
})

describe('directory rename', () => {
  it('rejects file, non-empty directory, and missing-parent destinations before mutation', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/source/nested/file', 'source')
    vfs.seed('/orsus/file', 'destination')
    vfs.seed('/orsus/non-empty/child', 'destination')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    expect(() => { vfs.renameSync('/orsus/source', '/orsus/file') })
      .toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    expect(() => { vfs.renameSync('/orsus/source', '/orsus/non-empty') })
      .toThrow(expect.objectContaining({ code: 'ENOTEMPTY' }))
    expect(() => { vfs.renameSync('/orsus/source', '/missing/destination') })
      .toThrow(expect.objectContaining({ code: 'ENOENT' }))

    expect(vfs.readFileSync('/orsus/source/nested/file', 'utf8')).toBe('source')
    expect(vfs.readFileSync('/orsus/file', 'utf8')).toBe('destination')
    expect(vfs.readFileSync('/orsus/non-empty/child', 'utf8')).toBe('destination')
    expect(mutations).toEqual([])
  })

  it('replaces an empty directory with the source subtree', () => {
    const vfs = new MemoryVfs()
    vfs.seedDirectory('/orsus/source/nested', { mode: 0o700 })
    vfs.seed('/orsus/source/nested/file', 'source')
    vfs.seedDirectory('/orsus/destination', { mode: 0o711 })

    vfs.renameSync('/orsus/source', '/orsus/destination')

    expect(vfs.existsSync('/orsus/source')).toBe(false)
    expect(vfs.readFileSync('/orsus/destination/nested/file', 'utf8')).toBe('source')
    expect((vfs.statSync('/orsus/destination') as VfsStats).mode & 0o777).toBe(0o755)
    expect((vfs.statSync('/orsus/destination/nested') as VfsStats).mode & 0o777).toBe(0o700)
  })
})

describe('hard links', () => {
  it('shares identity, bytes, and mode until one name is removed', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/session.jsonl', 'committed\n')
    vfs.linkSync('/orsus/session.jsonl', '/orsus/session-latest.jsonl')
    vfs.linkSync('/orsus/session-latest.jsonl', '/orsus/session-archive.jsonl')
    expect(identity(vfs, '/orsus/session-latest.jsonl')).toBe(identity(vfs, '/orsus/session.jsonl'))
    expect(linkCount(vfs, '/orsus/session.jsonl')).toBe(3n)
    expect(vfs.readFileSync('/orsus/session-latest.jsonl', 'utf8')).toBe('committed\n')
    const changedPaths: string[] = []
    vfs.subscribe((mutation) => { changedPaths.push(mutation.path) })
    vfs.appendFileSync('/orsus/session.jsonl', 'appended\n')
    expect(changedPaths).toEqual([
      '/orsus/session.jsonl',
      '/orsus/session-latest.jsonl',
      '/orsus/session-archive.jsonl',
    ])
    expect(vfs.readFileSync('/orsus/session.jsonl', 'utf8')).toBe('committed\nappended\n')
    expect(vfs.readFileSync('/orsus/session-latest.jsonl', 'utf8')).toBe('committed\nappended\n')
    vfs.chmodSync('/orsus/session-latest.jsonl', 0o600)
    expect((vfs.statSync('/orsus/session.jsonl') as VfsStats).mode & 0o777).toBe(0o600)
    vfs.unlinkSync('/orsus/session-latest.jsonl')
    expect(linkCount(vfs, '/orsus/session.jsonl')).toBe(2n)
    vfs.unlinkSync('/orsus/session-archive.jsonl')
    expect(linkCount(vfs, '/orsus/session.jsonl')).toBe(1n)
    expect(vfs.readFileSync('/orsus/session.jsonl', 'utf8')).toBe('committed\nappended\n')
  })

  it('treats rename between names of the same node as a no-op', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/source', 'value')
    vfs.linkSync('/orsus/source', '/orsus/alias')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    vfs.renameSync('/orsus/source', '/orsus/alias')

    expect(vfs.readFileSync('/orsus/source', 'utf8')).toBe('value')
    expect(vfs.readFileSync('/orsus/alias', 'utf8')).toBe('value')
    expect(linkCount(vfs, '/orsus/source')).toBe(2n)
    expect(mutations).toEqual([])
  })

  it('retargets linked names through file replacement and directory moves', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/replacement', 'replacement')
    vfs.seed('/orsus/target', 'old')
    vfs.linkSync('/orsus/target', '/orsus/target-alias')
    const replaced = vfs.openFileSync('/orsus/target', 'r+')
    vfs.renameSync('/orsus/replacement', '/orsus/target')
    const mutations: VfsMutation[] = []
    vfs.subscribe((mutation) => { mutations.push(mutation) })

    replaced.write(0, new TextEncoder().encode('changed'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/orsus/target-alias'])
    expect(vfs.readFileSync('/orsus/target', 'utf8')).toBe('replacement')
    expect(vfs.readFileSync('/orsus/target-alias', 'utf8')).toBe('changed')
    expect(linkCount(vfs, '/orsus/target-alias')).toBe(1n)

    vfs.seed('/orsus/tree/file', 'tree')
    vfs.linkSync('/orsus/tree/file', '/orsus/outside')
    const moved = vfs.openFileSync('/orsus/tree/file', 'r+')
    vfs.renameSync('/orsus/tree', '/orsus/moved')
    mutations.length = 0
    moved.write(0, new TextEncoder().encode('moved'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/orsus/outside', '/orsus/moved/file'])
    expect(linkCount(vfs, '/orsus/moved/file')).toBe(2n)

    vfs.rmSync('/orsus/moved', { recursive: true })
    mutations.length = 0
    moved.write(0, new TextEncoder().encode('kept!'))
    expect(mutations.map(mutation => mutation.path)).toEqual(['/orsus/outside'])
    expect(vfs.readFileSync('/orsus/outside', 'utf8')).toBe('kept!')
    expect(linkCount(vfs, '/orsus/outside')).toBe(1n)
  })

  it('rejects renaming a file over an existing directory', () => {
    const vfs = new MemoryVfs()
    vfs.seed('/orsus/file', 'value')
    vfs.seedDirectory('/orsus/directory')
    expect(() => { vfs.renameSync('/orsus/file', '/orsus/directory') }).toThrow(expect.objectContaining({ code: 'EISDIR' }))
    expect(vfs.readFileSync('/orsus/file', 'utf8')).toBe('value')
    expect(vfs.statSync('/orsus/directory').isDirectory()).toBe(true)
  })
})
