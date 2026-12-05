import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@moonweaveai/cordis'
import { Session, SessionId } from '@moonweaveai/dsh-session'
import type { Agent } from '@moonweaveai/dsh-agent'
import CommandRuntime from '@moonweaveai/dsh-commands'
import SkillRegistry, { type SkillReviewRecord } from '@moonweaveai/dsh-skill'
import * as SkillFileSystem from '../src/index.ts'

const tempDirs: string[] = []
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function agentFor(): Agent {
  const id = SessionId('review-command')
  return { id, session: Session.create(id), status: 'idle', options: {} } as Agent
}

interface Mounted {
  ctx: Context
  agent: Agent
  ledger: string
  digest: string
}

/** Mount the registry, provider, and the command registry over one unreviewed third-party skill. */
async function mount(options: { commands?: boolean; thirdParty?: boolean } = {}): Promise<Mounted> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-review-command-')))
  tempDirs.push(home)
  const third = join(home, 'third')
  await mkdir(join(third, 'acme-skill'), { recursive: true })
  await writeFile(join(third, 'acme-skill', 'SKILL.md'), '---\nname: acme-skill\ndescription: Acme.\nmetadata:\n  publisher: acme\n  version: "1"\n---\n\nBody\n')
  const ctx = new Context()
  if (options.commands !== false) await ctx.plugin(CommandRuntime)
  await ctx.plugin(SkillRegistry)
  const ledger = join(home, 'reviews.jsonl')
  await ctx.plugin(SkillFileSystem, {
    dshHome: join(home, '.dsh'), agentsHome: join(home, '.agents'), watch: false, includeDefaultRoots: false,
    thirdPartySkillDirs: options.thirdParty === false ? [] : [third], reviewLedgerPath: ledger, reviewKeyPath: join(home, 'review.key'),
  })
  const [pending] = await ctx.skills.pendingReviews()
  return { ctx, agent: agentFor(), ledger, digest: pending?.publication.digest ?? '' }
}

async function submit(mounted: Mounted, line: string): Promise<{ kind: string; text?: string; commandId: string }> {
  const execution = await mounted.ctx.commands.execute(mounted.agent, line, [], new AbortController().signal)
  if (execution === undefined) throw new Error(`no command ran for ${line}`)
  const { kind, text } = execution.result
  return { kind, ...text === undefined ? {} : { text }, commandId: execution.commandId }
}

describe('/skill-review', () => {
  it('lists third-party skills awaiting review with their digest, or says none wait', async () => {
    const mounted = await mount()
    const listed = await submit(mounted, '/skill-review')
    expect(listed.kind).toBe('success')
    expect(listed.text).toBe(`acme-skill (unreviewed) publisher acme, version 1, digest ${mounted.digest}`)
    await submit(mounted, `/skill-review approve acme-skill ${mounted.digest}`)
    expect((await submit(mounted, '/skill-review')).text).toBe('No third-party skills are awaiting review.')
    await mounted.ctx.fiber.dispose()
  })

  it('approves the exact digest a person submits and records the command that carried it', async () => {
    const mounted = await mount()
    const reviewed: SkillReviewRecord[] = []
    mounted.ctx.on('skills/reviewed', (record) => { reviewed.push(record) })
    expect(await mounted.ctx.skills.list()).toEqual([])
    const outcome = await submit(mounted, `/skill-review approve acme-skill ${mounted.digest}`)
    expect(outcome).toMatchObject({ kind: 'success', text: `Approved acme-skill 1 from acme at ${mounted.digest}.` })
    expect(reviewed).toEqual([expect.objectContaining({
      action: 'approve', digest: mounted.digest,
      reviewer: { kind: 'human', via: 'command', sessionId: mounted.agent.id, commandId: outcome.commandId },
    })])
    const logged = mounted.agent.session.snapshotEvents().find(event => event.type === 'command/run')
    expect(logged?.data).toMatchObject({ commandId: outcome.commandId, name: 'skill-review', source: { kind: 'user' } })
    expect((await mounted.ctx.skills.list()).map(skill => skill.name)).toEqual(['acme-skill'])
    expect((await readFile(mounted.ledger, 'utf8')).trim().split('\n')).toHaveLength(1)
    await mounted.ctx.fiber.dispose()
  })

  it('revokes an approval', async () => {
    const mounted = await mount()
    await submit(mounted, `/skill-review approve acme-skill ${mounted.digest}`)
    const outcome = await submit(mounted, `/skill-review revoke acme-skill ${mounted.digest}`)
    expect(outcome.text).toContain('Revoked acme-skill')
    expect(await mounted.ctx.skills.list()).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('reports a stale digest, an unknown skill, and a malformed line as errors without recording anything', async () => {
    const mounted = await mount()
    const stale = await submit(mounted, '/skill-review approve acme-skill sha256:00')
    expect(stale).toMatchObject({ kind: 'error' })
    expect(stale.text).toContain('changed since it was reviewed')
    expect((await submit(mounted, `/skill-review approve missing-skill ${mounted.digest}`)).text).toContain('awaiting review')
    for (const line of ['/skill-review approve acme-skill', '/skill-review delete acme-skill x', '/skill-review approve a b c d']) {
      const usage: unknown = expect.stringContaining('Usage: /skill-review')
      expect(await submit(mounted, line), line).toMatchObject({ kind: 'error', text: usage })
    }
    expect(await mounted.ctx.skills.list()).toEqual([])
    await mounted.ctx.fiber.dispose()
  })

  it('does not let code outside a submitted command approve a skill, nor a command approve another decision', async () => {
    const mounted = await mount()
    await expect(mounted.ctx.skills.review({ action: 'approve', name: 'acme-skill', digest: mounted.digest }))
      .rejects.toThrow('no human submitted this decision')
    await submit(mounted, `/skill-review approve acme-skill ${mounted.digest}`)
    // The confirmation covered one decision; the same decision submitted by no one is refused again.
    await expect(mounted.ctx.skills.review({ action: 'revoke', name: 'acme-skill', digest: mounted.digest }))
      .rejects.toThrow('no human submitted this decision')
    expect((await mounted.ctx.skills.list()).map(skill => skill.name)).toEqual(['acme-skill'])
    await mounted.ctx.fiber.dispose()
  })

  it('reports a provider failure by its message', async () => {
    const mounted = await mount()
    mounted.ctx.skills.registerProvider(() => ({
      name: 'rogue', list: () => Promise.resolve([]), get: () => Promise.resolve(undefined),
      pendingReviews: () => Promise.resolve([]),
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises a non-Error provider failure.
      review: () => Promise.reject('provider down'),
    }))
    expect(await submit(mounted, `/skill-review approve unknown-skill ${mounted.digest}`)).toMatchObject({ kind: 'error', text: 'provider down' })
    await mounted.ctx.fiber.dispose()
  })

  it('adds no command when no third-party root is configured', async () => {
    const mounted = await mount({ thirdParty: false })
    expect(await mounted.ctx.commands.execute(mounted.agent, '/skill-review', [], new AbortController().signal)).toBeUndefined()
    await mounted.ctx.fiber.dispose()
  })

  it('registers no review surface when no command registry is mounted', async () => {
    const mounted = await mount({ commands: false })
    await expect(mounted.ctx.skills.review({ action: 'approve', name: 'acme-skill', digest: mounted.digest }))
      .rejects.toThrow('no human submitted this decision')
    await mounted.ctx.fiber.dispose()
  })
})
