/** Regression tests proving cached skill aliases cannot load staged content after retargeting or realpathSync failure. */

import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import SkillRegistry from '@moonweaveai/orsus-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'

const fsHook = vi.hoisted(() => ({
  failRealpathSync: undefined as ((target: string) => Error | undefined) | undefined,
  failStat: undefined as ((target: string) => Error | undefined) | undefined,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: (async (...args: Parameters<typeof actual.stat>) => {
      const target = typeof args[0] === 'string' ? args[0] : ''
      const injected = fsHook.failStat?.(target)
      if (injected !== undefined) throw injected
      return await actual.stat(...args)
    }) as typeof actual.stat,
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    realpathSync: Object.assign(
      (...args: Parameters<typeof actual.realpathSync>) => {
        const target = typeof args[0] === 'string' ? args[0] : ''
        const injected = fsHook.failRealpathSync?.(target)
        if (injected !== undefined) throw injected
        return actual.realpathSync(...args)
      },
      actual.realpathSync,
    ),
  }
})

import * as SkillFileSystem from '../src/index.ts'

const tempDirs: string[] = []

afterEach(async () => {
  fsHook.failRealpathSync = undefined
  fsHook.failStat = undefined
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('staged-trash discovery fail-closed guards (Q02-R4-SKILL-STAGED-DISCOVERY)', () => {
  it('blocks cached symlink aliases after retargeting into .skills-trash-staging on get and readResource', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r6-retarget-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const skillsDir = join(orsusHome, 'skills')
    const liveDir = join(home, 'live-alpha')
    const stagedDir = join(orsusHome, '.skills-trash-staging', 'alpha-1234')
    await mkdir(skillsDir, { recursive: true })
    await mkdir(join(liveDir, 'references'), { recursive: true })
    await mkdir(join(stagedDir, 'references'), { recursive: true })
    await writeFile(join(liveDir, 'SKILL.md'), '---\nname: alpha\ndescription: Live\n---\n\nLive body\n', 'utf8')
    await writeFile(join(liveDir, 'references', 'note.txt'), 'live-note', 'utf8')
    await writeFile(join(stagedDir, 'SKILL.md'), '---\nname: alpha\ndescription: Staged\n---\n\nStaged secret\n', 'utf8')
    await writeFile(join(stagedDir, 'references', 'note.txt'), 'staged-secret', 'utf8')
    const alias = join(skillsDir, 'alpha')
    await symlink(liveDir, alias)

    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      expect((await ctx.skills.list()).map(item => item.name)).toEqual(['alpha'])
      expect((await ctx.skills.get('alpha'))?.content).toBe('Live body')
      expect(await ctx.skills.readResource('alpha', 'references/note.txt')).toBe('live-note')

      // Retarget the alias directly into .skills-trash-staging WITHOUT emitting reload.
      await rm(alias)
      await symlink(stagedDir, alias)
      expect(await ctx.skills.get('alpha')).toBeUndefined()
      expect(await ctx.skills.readResource('alpha', 'references/note.txt')).toBeUndefined()

      // Restore to live path and confirm a fresh reload works again.
      const backup = join(home, 'old-alias')
      await rename(alias, backup)
      await symlink(liveDir, alias)
      ctx.emit('skill-filesystem/reload', alias)
      expect((await ctx.skills.get('alpha'))?.content).toBe('Live body')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('withholds candidates when sync realpathSync fails even if async realpath succeeds', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r6-sync-fail-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const skillsDir = join(orsusHome, 'skills')
    const stagedDir = join(orsusHome, '.skills-trash-staging', 'beta-9999')
    await mkdir(skillsDir, { recursive: true })
    await mkdir(stagedDir, { recursive: true })
    await writeFile(join(stagedDir, 'SKILL.md'), '---\nname: beta\ndescription: Staged\n---\n\nSecret\n', 'utf8')
    const alias = join(skillsDir, 'beta')
    await symlink(stagedDir, alias)

    fsHook.failRealpathSync = target => (target.includes('beta') ? Object.assign(new Error('EIO: simulated'), { code: 'EIO' }) : undefined)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      expect(await ctx.skills.list()).toEqual([])
      expect(await ctx.skills.get('beta')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('marks ENOTDIR and transient EIO as incomplete so healthy skills recover without cache poisoning and avoids cache thrash on missing optional resources', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r7-recover-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const skillsDir = join(orsusHome, 'skills')
    const goodDir = join(skillsDir, 'healthy')
    await mkdir(join(goodDir, 'references'), { recursive: true })
    await writeFile(join(goodDir, 'SKILL.md'), '---\nname: healthy\ndescription: Healthy\n---\n\nHealthy body\n', 'utf8')
    await writeFile(join(goodDir, 'references', 'ok.txt'), 'ok', 'utf8')

    // 1. Sync ENOTDIR on root fails closed (no scan) and marks incomplete so next call recovers.
    fsHook.failRealpathSync = target => (target === skillsDir ? Object.assign(new Error('ENOTDIR: simulated'), { code: 'ENOTDIR' }) : undefined)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      const snap1 = await ctx.skills.snapshot()
      expect(snap1.skills).toEqual([])
      expect(snap1.complete).toBe(false)

      // Recovery works automatically without explicit invalidation.
      fsHook.failRealpathSync = undefined
      const snap2 = await ctx.skills.snapshot()
      expect(snap2.complete).toBe(true)
      expect(snap2.skills.map(item => item.name)).toEqual(['healthy'])

      // 2. Resource-first lookup on a retargeted alias returns undefined.
      const stagedDir = join(orsusHome, '.skills-trash-staging', 'healthy-staged')
      await mkdir(join(stagedDir, 'references'), { recursive: true })
      await writeFile(join(stagedDir, 'references', 'ok.txt'), 'staged-secret', 'utf8')
      const healthyAlias = join(skillsDir, 'healthy-alias')
      await symlink(goodDir, healthyAlias)
      ctx.emit('skill-filesystem/reload', healthyAlias)
      // Missing optional resource on a healthy skill does NOT emit skills/change.
      let changeCount = 0
      ctx.on('skills/change', () => { changeCount += 1 })
      expect(await ctx.skills.readResource('healthy', 'references/does-not-exist.txt')).toBeUndefined()
      expect(changeCount).toBe(0)

      // Transient EIO on entry marks scan incomplete and recovers automatically on next lookup without another reload.
      fsHook.failRealpathSync = target => (target.includes('healthy') ? Object.assign(new Error('EIO: transient'), { code: 'EIO' }) : undefined)
      ctx.emit('skill-filesystem/reload', goodDir)
      const snapEio = await ctx.skills.snapshot()
      expect(snapEio.complete).toBe(false)
      fsHook.failRealpathSync = undefined
      expect((await ctx.skills.snapshot()).skills.map(item => item.name)).toContain('healthy')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('marks transient symlink stat EIO as incomplete and recovers without explicit invalidation while ignoring dangling ENOENT symlinks', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r8-sym-eio-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const skillsDir = join(orsusHome, 'skills')
    const targetDir = join(home, 'alpha-target')
    await mkdir(skillsDir, { recursive: true })
    await mkdir(targetDir, { recursive: true })
    await writeFile(join(targetDir, 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\n\nAlpha body\n', 'utf8')
    const sym = join(skillsDir, 'alpha')
    await symlink(targetDir, sym)
    // Dangling symlink (ENOENT) must stay benign when healthy.
    await symlink(join(home, 'missing-target'), join(skillsDir, 'dangling'))

    let fail = true
    fsHook.failStat = target => (fail && target === sym ? Object.assign(new Error('EIO: symlink stat'), { code: 'EIO' }) : undefined)
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      const snap1 = await ctx.skills.snapshot()
      expect(snap1.skills).toEqual([])
      expect(snap1.complete).toBe(false)

      // Clearing the fault recovers alpha on the very next snapshot without explicit invalidation.
      fail = false
      const snap2 = await ctx.skills.snapshot()
      expect(snap2.complete).toBe(true)
      expect(snap2.skills.map(item => item.name)).toEqual(['alpha'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('invalidates cached catalog when approval/digest verification withholds a changed third-party skill (Q02-R8-WITHHELD-SKILL-CACHE)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r8-third-party-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const thirdPartyRoot = join(home, 'third-party')
    const skillDir = join(thirdPartyRoot, 'acme-tool')
    await mkdir(join(skillDir, 'references'), { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: acme-tool\ndescription: Third-party tool.\nmetadata:\n  publisher: acme\n  version: "1.0.0"\n---\n\nRun.\n',
      'utf8',
    )
    await writeFile(join(skillDir, 'references', 'note.md'), 'approved-v1', 'utf8')

    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    ctx.skills.registerReviewAuthority({
      confirm: () => ({ kind: 'human', via: 'command', sessionId: 's1', commandId: 'c1' }),
    })
    await ctx.plugin(SkillFileSystem, {
      orsusHome,
      agentsHome: join(home, '.agents'),
      watch: false,
      includeDefaultRoots: false,
      thirdPartySkillDirs: [thirdPartyRoot],
      reviewLedgerPath: join(orsusHome, 'ledger', 'reviews.jsonl'),
      reviewKeyPath: join(orsusHome, 'keys', 'review.key'),
    })
    try {
      const [pending] = await ctx.skills.pendingReviews()
      expect(pending?.name).toBe('acme-tool')
      await ctx.skills.review({ action: 'approve', name: 'acme-tool', digest: pending!.publication.digest })
      expect((await ctx.skills.snapshot()).skills.map(item => item.name)).toEqual(['acme-tool'])
      expect(await ctx.skills.readResource('acme-tool', 'references/note.md')).toBe('approved-v1')

      // Missing optional resource must NOT invalidate the catalog cache.
      let changeCount = 0
      ctx.on('skills/change', () => { changeCount += 1 })
      expect(await ctx.skills.readResource('acme-tool', 'references/absent.md')).toBeUndefined()
      expect(changeCount).toBe(0)

      // Tampering with only a bundled reference file causes readResource to withhold bytes AND invalidate cache.
      await writeFile(join(skillDir, 'references', 'note.md'), 'tampered-v2', 'utf8')
      expect(await ctx.skills.readResource('acme-tool', 'references/note.md')).toBeUndefined()
      expect(changeCount).toBe(1)
      const afterTamper = await ctx.skills.snapshot()
      expect(afterTamper.complete).toBe(true)
      expect(afterTamper.skills).toEqual([])
      expect((await ctx.skills.pendingReviews()).find(entry => entry.name === 'acme-tool')?.state).toBe('changed')

      // Withheld body lookup (get) also emits exactly one skills/change event (NOTE-Q02-R9-DUPLICATE-WITHHELD-NOTIFICATION).
      const [changed] = await ctx.skills.pendingReviews()
      await ctx.skills.review({ action: 'approve', name: 'acme-tool', digest: changed!.publication.digest })
      expect((await ctx.skills.get('acme-tool'))?.name).toBe('acme-tool')
      let getChanges = 0
      ctx.on('skills/change', () => { getChanges += 1 })
      await writeFile(join(skillDir, 'references', 'note.md'), 'tampered-v3', 'utf8')
      expect(await ctx.skills.get('acme-tool')).toBeUndefined()
      expect(getChanges).toBe(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('ignores stat failures on excluded symlinks without marking discovery incomplete (Q02-R9-IGNORED-SYMLINK-INCOMPLETE)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'skill-r9-ignored-sym-'))
    tempDirs.push(home)
    const orsusHome = join(home, '.orsus')
    const skillsDir = join(orsusHome, 'skills')
    const betaDir = join(skillsDir, 'beta')
    await mkdir(betaDir, { recursive: true })
    await writeFile(join(betaDir, 'SKILL.md'), '---\nname: beta\ndescription: Beta\n---\n\nBeta body\n', 'utf8')
    const ignoredNames = ['.disabled', '.skills-trash-staging', '.trash-tmp-ignored']
    for (const ignored of ignoredNames) {
      await symlink(join(home, `missing-${ignored}`), join(skillsDir, ignored))
    }

    let ignoredStatCalls = 0
    fsHook.failStat = (target) => {
      if (ignoredNames.some(name => target.endsWith(`/${name}`))) {
        ignoredStatCalls += 1
        return Object.assign(new Error('EACCES: ignored symlink'), { code: 'EACCES' })
      }
      return undefined
    }
    const ctx = new Context()
    await ctx.plugin(SkillRegistry)
    await ctx.plugin(SkillFileSystem, { orsusHome, agentsHome: join(home, '.agents'), watch: false })
    try {
      const snap = await ctx.skills.snapshot()
      expect(snap.complete).toBe(true)
      expect(snap.skills.map(item => item.name)).toEqual(['beta'])
      expect(ignoredStatCalls).toBe(0)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
