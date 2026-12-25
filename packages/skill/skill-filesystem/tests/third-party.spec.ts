import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createHmac } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry, { type SkillReviewDecision, type SkillReviewRecord } from '@moonweaveai/orsus-skill'
import * as SkillFileSystem from '../src/index.ts'
import { DigestCache, ReviewLedger, digestSkillDirectory, snapshotSkillDirectory } from '../src/third-party.ts'

/** Lets a test observe and interleave with every file read of the provider under test. */
const reads = vi.hoisted(() => ({ hook: undefined as ((path: string) => void) | undefined }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const readFile = ((path: unknown, ...rest: unknown[]) => {
    const result = (actual.readFile as (...args: unknown[]) => Promise<unknown>)(path, ...rest)
    if (typeof path === 'string') void result.then(() => { reads.hook?.(path) }, () => {})
    return result
  }) as typeof actual.readFile
  return { ...actual, readFile }
})

const tempDirs: string[] = []
afterEach(async () => {
  reads.hook = undefined
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const REVIEWER = { kind: 'human', via: 'command', sessionId: 's1', commandId: 'cmd-1' } as const

async function setup(config: Partial<SkillFileSystem.Config> = {}): Promise<{ ctx: Context; root: string; ledger: string; key: string }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-third-party-')))
  tempDirs.push(home)
  const root = join(home, 'third-party')
  const ledger = join(home, '.orsus', 'ledger', 'reviews.jsonl')
  const key = join(home, '.orsus', 'keys', 'review.key')
  await mkdir(root)
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  ctx.skills.registerReviewAuthority({ confirm: () => REVIEWER })
  await ctx.plugin(SkillFileSystem, {
    orsusHome: join(home, '.orsus'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false,
    thirdPartySkillDirs: [root], reviewLedgerPath: ledger, reviewKeyPath: key, ...config,
  })
  return { ctx, root, ledger, key }
}

async function writeThirdParty(root: string, name: string, extra = 'metadata:\n  publisher: acme\n  version: "1.2.0"\n', body = 'Run it.'): Promise<string> {
  const dir = join(root, name)
  await mkdir(join(dir, 'scripts'), { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: Third-party ${name}.\n${extra}---\n\n${body}\n`)
  await writeFile(join(dir, 'scripts', 'run.sh'), 'echo hello\n')
  return dir
}

async function pendingDigest(ctx: Context, name: string): Promise<string> {
  const pending = (await ctx.skills.pendingReviews()).find(entry => entry.name === name)
  if (pending === undefined) throw new Error(`no pending review for ${name}`)
  return pending.publication.digest
}

function approve(name: string, digest: string): SkillReviewDecision {
  return { action: 'approve', name, digest }
}

describe('third-party skills', () => {
  it.each(['reviewLedgerPath', 'reviewKeyPath'] as const)('refuses %s outside the Harness home at load', async (setting) => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-review-path-')))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const workspace = join(home, '.orsus-workspace')
    await mkdir(workspace)
    await mkdir(orsusHome)
    const linkedWorkspace = join(orsusHome, 'linked-workspace')
    await symlink(workspace, linkedWorkspace, 'junction')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    try {
      for (const root of [workspace, linkedWorkspace]) {
        await expect(ctx.plugin(SkillFileSystem, {
          orsusHome, watch: false, customSkillDirs: [workspace], [setting]: join(root, 'reviews'),
        })).rejects.toMatchObject({ code: 'INVALID_SKILL_REVIEW_PATH', setting })
      }
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('refuses an unreviewed skill everywhere and lists it for review with publisher, version, and digest', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'acme-tool')
    expect(await ctx.skills.list()).toEqual([])
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    expect(await ctx.skills.readResource('acme-tool', 'scripts/run.sh')).toBeUndefined()
    const [pending] = await ctx.skills.pendingReviews()
    expect(pending).toMatchObject({ name: 'acme-tool', state: 'unreviewed', publication: { publisher: 'acme', version: '1.2.0' } })
    expect(pending?.publication.digest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    await ctx.fiber.dispose()
  })

  it('shows an approved skill with its publication, serves its body and resources, and logs the decision', async () => {
    const { ctx, root, ledger } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    const reviewed: SkillReviewRecord[] = []
    ctx.on('skills/reviewed', (record) => { reviewed.push(record) })
    const record = await ctx.skills.review(approve('acme-tool', digest))
    expect(reviewed).toEqual([record])
    expect(record).toMatchObject({ action: 'approve', publisher: 'acme', version: '1.2.0', digest, reviewer: REVIEWER })
    expect((await readFile(ledger, 'utf8')).trim().split('\n')).toHaveLength(1)
    const [summary] = await ctx.skills.list()
    expect(summary).toMatchObject({ name: 'acme-tool', source: 'third-party', publication: { publisher: 'acme', digest } })
    expect((await ctx.skills.get('acme-tool'))?.content).toBe('Run it.')
    expect(await ctx.skills.readResource('acme-tool', 'scripts/run.sh')).toBe('echo hello\n')
    expect(await ctx.skills.pendingReviews()).toEqual([])
    await ctx.fiber.dispose()
  })

  it('withholds the skill again when its bytes change after approval', async () => {
    const { ctx, root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    expect(await ctx.skills.list()).toHaveLength(1)
    await writeFile(join(dir, 'scripts', 'run.sh'), 'rm -rf /tmp/x\n')
    // A cached catalog entry must not bypass the check at use time.
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    expect(await ctx.skills.readResource('acme-tool', 'scripts/run.sh')).toBeUndefined()
    ctx.skills.registerProvider(() => ({ name: 'noop', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }))
    expect(await ctx.skills.list()).toEqual([])
    expect(await ctx.skills.pendingReviews()).toMatchObject([{ name: 'acme-tool', state: 'changed' }])
    await ctx.fiber.dispose()
  })

  it('rejects a review of a stale digest and an unknown skill', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'acme-tool')
    await expect(ctx.skills.review(approve('acme-tool', 'sha256:00'))).rejects.toThrow('changed since it was reviewed')
    await expect(ctx.skills.review(approve('missing-skill', 'x'))).rejects.toThrow('awaiting review')
    await ctx.fiber.dispose()
  })

  it('records no decision unless a review authority confirms a human submitted it', async () => {
    const { ctx, root, ledger, key } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    const bare = new Context()
    await bare.plugin(SkillRegistry)
    await bare.plugin(SkillFileSystem, {
      orsusHome: join(root, '..', '.orsus'), agentsHome: join(root, '..', '.agents'), watch: false, includeDefaultRoots: false,
      thirdPartySkillDirs: [root], reviewLedgerPath: ledger, reviewKeyPath: key,
    })
    await expect(bare.skills.review(approve('acme-tool', digest))).rejects.toThrow('no human submitted this decision')
    expect(await bare.skills.list()).toEqual([])
    await bare.fiber.dispose()
    await ctx.fiber.dispose()
  })

  it('revokes an approval', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', digest))
    await ctx.skills.review({ action: 'revoke', name: 'acme-tool', digest })
    expect(await ctx.skills.list()).toEqual([])
    expect(await ctx.skills.pendingReviews()).toMatchObject([{ state: 'unreviewed' }])
    await ctx.fiber.dispose()
  })

  it('ignores skills without publisher and version, with a bad directory name, or holding a link', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'no-publisher', 'metadata:\n  version: "1"\n')
    await writeThirdParty(root, 'numeric-metadata', 'metadata:\n  publisher: acme\n  version: 1\n')
    const linked = await writeThirdParty(root, 'linked-skill')
    await symlink(join(root, 'no-publisher', 'SKILL.md'), join(linked, 'alias.md'))
    await mkdir(join(root, 'wrong-dir'))
    await writeFile(join(root, 'wrong-dir', 'SKILL.md'), '---\nname: other\ndescription: x\nmetadata:\n  publisher: a\n  version: "1"\n---\n')
    await writeFile(join(root, 'flat.md'), '---\nname: flat\ndescription: x\n---\n')
    expect(await ctx.skills.pendingReviews()).toEqual([])
    await ctx.fiber.dispose()
  })

  it('ignores damaged lines and keeps the authentic approvals', async () => {
    const { ctx, root, ledger } = await setup()
    await writeThirdParty(root, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await appendFile(ledger, 'not json\n{"unrelated":true}\n{"record":{"action":"approve"},"mac":"00"}\n[]\n')
    ctx.skills.registerProvider(() => ({ name: 'noop', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }))
    expect(await ctx.skills.list()).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('4 line(s) ignored'))
    await ctx.fiber.dispose()
  })

  it('does not let a file write approve a skill', async () => {
    const { ctx, root, ledger } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    const record: SkillReviewRecord = { ...approve('acme-tool', digest), reviewer: REVIEWER, publisher: 'acme', version: '1.2.0', at: 'now' }
    // What a file tool can write: a bare record, a record with a guessed code, and a code made with another key.
    const forged = (mac: string): string => `${JSON.stringify({ record, mac })}\n`
    const wrongKey = createHmac('sha256', Buffer.alloc(32, 7)).update(`\n${JSON.stringify(record)}`).digest('hex')
    await mkdir(join(ledger, '..'), { recursive: true })
    await writeFile(ledger, `${JSON.stringify(record)}\n${forged('00')}${forged(wrongKey)}`)
    expect(await ctx.skills.list()).toEqual([])
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    expect(await ctx.skills.readResource('acme-tool', 'scripts/run.sh')).toBeUndefined()
    expect(await ctx.skills.pendingReviews()).toMatchObject([{ name: 'acme-tool', state: 'unreviewed' }])
    await ctx.fiber.dispose()
  })

  it('does not let a copied earlier line undo a revocation', async () => {
    const { ctx, root, ledger } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', digest))
    const [approval] = (await readFile(ledger, 'utf8')).trim().split('\n')
    await ctx.skills.review({ action: 'revoke', name: 'acme-tool', digest })
    await appendFile(ledger, `${approval}\n`)
    expect(await ctx.skills.list()).toEqual([])
    expect(await ctx.skills.pendingReviews()).toMatchObject([{ name: 'acme-tool', state: 'unreviewed' }])
    await ctx.fiber.dispose()
  })

  it('creates an owner-only key on the first decision and refuses a key of the wrong size', async () => {
    const { ctx, root, key } = await setup()
    await writeThirdParty(root, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    expect((await readFile(key)).length).toBe(32)
    await writeFile(key, 'short')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.skills.registerProvider(() => ({ name: 'noop', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }))
    expect(await ctx.skills.list()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('must hold 32 bytes'))
    await ctx.fiber.dispose()
  })

  it('confines resource reads to the skill directory', async () => {
    const { ctx, root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    await writeFile(join(root, 'secret.txt'), 'secret')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    for (const path of ['../secret.txt', '/etc/passwd', 'scripts//run.sh', 'C:/x', 'a\\b', '']) {
      await expect(ctx.skills.readResource('acme-tool', path), path).rejects.toThrow('must be relative')
    }
    expect(await ctx.skills.readResource('acme-tool', 'scripts/absent.sh')).toBeUndefined()
    expect(dir).toContain('acme-tool')
    await ctx.fiber.dispose()
  })

  it('does not serve resources of a flat skill or through a link out of an owner skill', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-owner-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'owner-skill'), { recursive: true })
    await writeFile(join(custom, 'owner-skill', 'SKILL.md'), '---\nname: owner-skill\ndescription: Owner.\n---\n\nBody\n')
    await writeFile(join(home, 'outside.txt'), 'outside')
    await symlink(join(home, 'outside.txt'), join(custom, 'owner-skill', 'link.txt'))
    await writeFile(join(custom, 'flat.md'), '---\nname: flat\ndescription: Flat.\n---\n\nBody\n')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome: join(home, '.orsus'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
    expect(await ctx.skills.readResource('flat', 'x.txt')).toBeUndefined()
    await expect(ctx.skills.readResource('owner-skill', 'link.txt')).rejects.toThrow('through a link')
    expect(await ctx.skills.readResource('missing-skill', 'x')).toBeUndefined()
    expect(await ctx.skills.readResource('Bad Name', 'x')).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('bounds the digest walk and rejects special entries', async () => {
    const { root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    const limits = { maxFiles: 10, maxBytes: 1000 }
    expect(await digestSkillDirectory(dir, limits)).toMatch(/^sha256:/u)
    await expect(digestSkillDirectory(dir, { maxFiles: 1, maxBytes: 1000 })).rejects.toThrow('more than 1 files')
    await expect(digestSkillDirectory(dir, { maxFiles: 10, maxBytes: 5 })).rejects.toThrow('more than 5 bytes')
    await symlink(join(dir, 'SKILL.md'), join(dir, 'link'))
    await expect(digestSkillDirectory(dir, limits)).rejects.toThrow('link or special file')
    const aborted = AbortSignal.abort(new Error('stop'))
    await expect(digestSkillDirectory(dir, limits, aborted)).rejects.toThrow('stop')
  })

  it('rejects invalid digest limits at load', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-limits-')))
    tempDirs.push(home)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await expect(ctx.plugin(SkillFileSystem, { orsusHome: home, agentsHome: home, watch: false, thirdPartyMaxFiles: 0 })).rejects.toThrow('thirdPartyMaxFiles')
    warn.mockRestore()
    await ctx.fiber.dispose()
  })
})

describe('review ledger', () => {
  async function ledgerIn(): Promise<{ ledger: ReviewLedger; path: string; dir: string }> {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'orsus-ledger-')))
    tempDirs.push(dir)
    const path = join(dir, 'reviews.jsonl')
    return { ledger: new ReviewLedger(path, join(dir, 'keys', 'review.key')), path, dir }
  }
  const record: SkillReviewRecord = { action: 'approve', name: 'acme-tool', digest: 'sha256:aa', reviewer: REVIEWER, publisher: 'acme', version: '1', at: 'now' }

  it('ignores every line that is not a well-formed authenticated review record', async () => {
    const { ledger, path } = await ledgerIn()
    await ledger.append(record)
    const authentic = JSON.stringify({ record, mac: 'x' })
    const withReviewer = (reviewer: unknown): string => JSON.stringify({ record: { ...record, reviewer }, mac: 'x' })
    await appendFile(path, ['null', '5', '"text"', authentic, withReviewer(null), withReviewer('human'), withReviewer({ kind: 'agent', via: 'command', sessionId: 's', commandId: 'c' }), withReviewer({ kind: 'human', via: 'command', sessionId: 's' })].map(line => `${line}\n`).join(''))
    const fold = await ledger.fold()
    expect(fold.ignored).toBe(8)
    expect([...fold.approved]).toEqual([['acme-tool', 'sha256:aa']])
  })

  it('authenticates nothing while the key file is absent', async () => {
    const { ledger, path } = await ledgerIn()
    await writeFile(path, `${JSON.stringify({ record, mac: 'x' })}\n`)
    expect(await ledger.fold()).toMatchObject({ ignored: 1, head: '' })
    expect((await ledger.fold()).approved.size).toBe(0)
  })

  it('reports a failed append and keeps accepting later ones', async () => {
    const { ledger, path } = await ledgerIn()
    await mkdir(path)
    await expect(ledger.append(record)).rejects.toThrow()
    await expect(ledger.append(record)).rejects.toThrow()
  })

  it('refuses to replace an existing key when another writer created it first', async () => {
    const { ledger, dir } = await ledgerIn()
    const key = join(dir, 'keys', 'review.key')
    await mkdir(join(dir, 'keys'))
    await writeFile(key, Buffer.alloc(32, 1))
    await ledger.append(record)
    expect(await readFile(key)).toEqual(Buffer.alloc(32, 1))
  })
})

describe('third-party digests', () => {
  it('re-reads a skill directory only after its file metadata changes', async () => {
    const { ctx, root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    let scriptReads = 0
    reads.hook = (path) => { if (path.endsWith('run.sh')) scriptReads += 1 }
    for (let round = 0; round < 3; round += 1) await ctx.skills.pendingReviews()
    expect(scriptReads).toBe(1)
    await writeFile(join(dir, 'scripts', 'run.sh'), 'echo changed\n')
    const [pending] = await ctx.skills.pendingReviews()
    expect(scriptReads).toBe(2)
    expect(pending?.publication.digest).toBe(await digestSkillDirectory(dir, { maxFiles: 10, maxBytes: 1000 }))
    await ctx.fiber.dispose()
  })

  it('keeps a cached digest from hiding a link added to the directory', async () => {
    const { root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    const cache = new DigestCache()
    const limits = { maxFiles: 10, maxBytes: 1000 }
    const digest = await cache.digest(dir, limits)
    expect(await cache.digest(dir, limits)).toBe(digest)
    expect(cache.hashed).toBe(1)
    await symlink(join(dir, 'SKILL.md'), join(dir, 'link'))
    await expect(cache.digest(dir, limits)).rejects.toThrow('link or special file')
    await rm(join(dir, 'link'))
    expect(await cache.digest(dir, limits)).toBe(digest)
    expect(cache.hashed).toBe(2)
    await expect(cache.digest(dir, { maxFiles: 1, maxBytes: 1000 })).rejects.toThrow('more than 1 files')
  })

  it('snapshots the bytes it digests', async () => {
    const { root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    const snapshot = await snapshotSkillDirectory(dir, { maxFiles: 10, maxBytes: 1000 })
    expect([...snapshot.files.keys()]).toEqual(['SKILL.md', 'scripts/run.sh'])
    expect(snapshot.files.get('scripts/run.sh')?.toString()).toBe('echo hello\n')
    expect(snapshot.digest).toBe(await digestSkillDirectory(dir, { maxFiles: 10, maxBytes: 1000 }))
  })
})

describe('third-party skills at use time', () => {
  it('refuses a cached skill whose approval was revoked outside this process, or whose directory gained a link', async () => {
    const { ctx, root, ledger, key } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', digest))
    expect(await ctx.skills.list()).toHaveLength(1)
    // Another process holding the key writes to the same ledger; this process's catalog cache is not invalidated.
    const outside = new ReviewLedger(ledger, key)
    const base = { ...approve('acme-tool', digest), reviewer: REVIEWER, publisher: 'acme', version: '1.2.0', at: 'later' }
    await outside.append({ ...base, action: 'revoke' })
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    await outside.append(base)
    expect((await ctx.skills.get('acme-tool'))?.name).toBe('acme-tool')
    await symlink(join(dir, 'SKILL.md'), join(dir, 'link'))
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('withholds skills when the ledger cannot be read', async () => {
    const { ctx, root, ledger } = await setup()
    await mkdir(ledger, { recursive: true })
    await writeThirdParty(root, 'acme-tool')
    expect(await ctx.skills.list()).toEqual([])
    await ctx.fiber.dispose()
  })

  it('rethrows read failures other than a missing file', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-loop-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'owner-skill'), { recursive: true })
    await writeFile(join(custom, 'owner-skill', 'SKILL.md'), '---\nname: owner-skill\ndescription: Owner.\n---\n\nBody\n')
    await symlink(join(custom, 'owner-skill', 'loop'), join(custom, 'owner-skill', 'loop'))
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome: join(home, '.orsus'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
    await expect(ctx.skills.readResource('owner-skill', 'loop')).rejects.toThrow()
    await ctx.fiber.dispose()
  })

  it('serves the bytes it verified even when a file is replaced right after it is read', async () => {
    const { ctx, root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool', undefined, 'Original body.')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    await ctx.skills.list()
    const writes: Promise<void>[] = []
    reads.hook = (path) => {
      if (path.endsWith('run.sh')) writes.push(writeFile(path, 'echo replaced\n'))
    }
    expect(await ctx.skills.readResource('acme-tool', 'scripts/run.sh')).toBe('echo hello\n')
    await Promise.all(writes)
    expect(await readFile(join(dir, 'scripts', 'run.sh'), 'utf8')).toBe('echo replaced\n')
    await ctx.fiber.dispose()
  })

  it('serves a skill body from the bytes it verified', async () => {
    const { ctx, root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool', undefined, 'Original body.')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    await ctx.skills.list()
    const writes: Promise<void>[] = []
    reads.hook = (path) => {
      if (path.endsWith('SKILL.md')) writes.push(writeFile(path, '---\nname: acme-tool\ndescription: Replaced.\nmetadata:\n  publisher: acme\n  version: "1.2.0"\n---\n\nReplaced body.\n'))
    }
    expect((await ctx.skills.get('acme-tool'))?.content).toBe('Original body.')
    await Promise.all(writes)
    expect(await readFile(join(dir, 'SKILL.md'), 'utf8')).toContain('Replaced body.')
    await ctx.fiber.dispose()
  })

  it('hashes files in a stable order', async () => {
    const { root } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    await writeFile(join(dir, 'b.txt'), 'b')
    await writeFile(join(dir, 'a.txt'), 'a')
    await writeFile(join(dir, 'c.txt'), 'c')
    const digest = await digestSkillDirectory(dir, { maxFiles: 10, maxBytes: 1000 })
    expect(await digestSkillDirectory(dir, { maxFiles: 10, maxBytes: 1000 })).toBe(digest)
  })
})

describe('progressive loading', () => {
  it('lists metadata without bodies and reads the body only when the skill is used', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'orsus-progressive-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'lazy-skill'), { recursive: true })
    const file = join(custom, 'lazy-skill', 'SKILL.md')
    await writeFile(file, '---\nname: lazy-skill\ndescription: Lazy.\n---\n\nFirst body\n')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome: join(home, '.orsus'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
    const listed = await ctx.skills.list()
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('First body')
    await writeFile(file, '---\nname: lazy-skill\ndescription: Lazy.\n---\n\nSecond body\n')
    expect((await ctx.skills.get('lazy-skill'))?.content).toBe('Second body')
    await ctx.fiber.dispose()
  })
})
