import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry, { type SkillReviewDecision, type SkillReviewRecord } from '@moonweaveai/dsh-skill'
import * as SkillFileSystem from '../src/index.ts'
import { digestSkillDirectory } from '../src/third-party.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const REVIEWER = { kind: 'human', id: 'owner' } as const

async function setup(config: Partial<SkillFileSystem.Config> = {}): Promise<{ ctx: Context; root: string; ledger: string }> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-third-party-')))
  tempDirs.push(home)
  const root = join(home, 'third-party')
  const ledger = join(home, 'ledger', 'reviews.jsonl')
  await mkdir(root)
  const ctx = new Context()
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(SkillFileSystem, {
    dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false,
    thirdPartySkillDirs: [root], reviewLedgerPath: ledger, ...config,
  })
  return { ctx, root, ledger }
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
  return { action: 'approve', name, digest, reviewer: REVIEWER }
}

describe('third-party skills', () => {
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

  it('rejects a review of a stale digest, a non-human reviewer, and an unknown skill', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'acme-tool')
    await expect(ctx.skills.review(approve('acme-tool', 'sha256:00'))).rejects.toThrow('changed since it was reviewed')
    // The type admits only humans; this call models wire input that ignores it.
    // @ts-expect-error reviewer.kind must be 'human'
    const robot = ctx.skills.review({ action: 'approve', name: 'acme-tool', digest: 'x', reviewer: { kind: 'agent', id: 'a' } })
    await expect(robot).rejects.toThrow('human reviewer')
    const anonymous: SkillReviewDecision = { action: 'approve', name: 'acme-tool', digest: 'x', reviewer: { kind: 'human', id: '' } }
    await expect(ctx.skills.review(anonymous)).rejects.toThrow('human reviewer')
    await expect(ctx.skills.review(approve('missing-skill', 'x'))).rejects.toThrow('awaiting review')
    await ctx.fiber.dispose()
  })

  it('revokes an approval', async () => {
    const { ctx, root } = await setup()
    await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', digest))
    await ctx.skills.review({ action: 'revoke', name: 'acme-tool', digest, reviewer: REVIEWER })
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

  it('withholds every third-party skill when the ledger is damaged', async () => {
    const { ctx, root, ledger } = await setup()
    await writeThirdParty(root, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', await pendingDigest(ctx, 'acme-tool')))
    await appendFile(ledger, 'not json\n')
    ctx.skills.registerProvider(() => ({ name: 'noop', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }))
    expect(await ctx.skills.list()).toEqual([])
    await writeFile(ledger, '{"unrelated":true}\n')
    ctx.skills.registerProvider(() => ({ name: 'noop2', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined) }))
    expect(await ctx.skills.list()).toEqual([])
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
    const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-owner-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'owner-skill'), { recursive: true })
    await writeFile(join(custom, 'owner-skill', 'SKILL.md'), '---\nname: owner-skill\ndescription: Owner.\n---\n\nBody\n')
    await writeFile(join(home, 'outside.txt'), 'outside')
    await symlink(join(home, 'outside.txt'), join(custom, 'owner-skill', 'link.txt'))
    await writeFile(join(custom, 'flat.md'), '---\nname: flat\ndescription: Flat.\n---\n\nBody\n')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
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
    const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-limits-')))
    tempDirs.push(home)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await expect(ctx.plugin(SkillFileSystem, { dshHome: home, agentsHome: home, watch: false, thirdPartyMaxFiles: 0 })).rejects.toThrow('thirdPartyMaxFiles')
    warn.mockRestore()
    await ctx.fiber.dispose()
  })
})

describe('third-party skills at use time', () => {
  it('refuses a cached skill whose approval was revoked outside this process, or whose directory gained a link', async () => {
    const { ctx, root, ledger } = await setup()
    const dir = await writeThirdParty(root, 'acme-tool')
    const digest = await pendingDigest(ctx, 'acme-tool')
    await ctx.skills.review(approve('acme-tool', digest))
    expect(await ctx.skills.list()).toHaveLength(1)
    await appendFile(ledger, `${JSON.stringify({ action: 'revoke', name: 'acme-tool', digest })}\n`)
    expect(await ctx.skills.get('acme-tool')).toBeUndefined()
    await appendFile(ledger, `${JSON.stringify({ action: 'approve', name: 'acme-tool', digest })}\n`)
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
    const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-loop-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'owner-skill'), { recursive: true })
    await writeFile(join(custom, 'owner-skill', 'SKILL.md'), '---\nname: owner-skill\ndescription: Owner.\n---\n\nBody\n')
    await symlink(join(custom, 'owner-skill', 'loop'), join(custom, 'owner-skill', 'loop'))
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
    await expect(ctx.skills.readResource('owner-skill', 'loop')).rejects.toThrow()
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
    const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-progressive-')))
    tempDirs.push(home)
    const custom = join(home, 'custom')
    await mkdir(join(custom, 'lazy-skill'), { recursive: true })
    const file = join(custom, 'lazy-skill', 'SKILL.md')
    await writeFile(file, '---\nname: lazy-skill\ndescription: Lazy.\n---\n\nFirst body\n')
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false, customSkillDirs: [custom] })
    const listed = await ctx.skills.list()
    expect(listed).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain('First body')
    await writeFile(file, '---\nname: lazy-skill\ndescription: Lazy.\n---\n\nSecond body\n')
    expect((await ctx.skills.get('lazy-skill'))?.content).toBe('Second body')
    await ctx.fiber.dispose()
  })
})
