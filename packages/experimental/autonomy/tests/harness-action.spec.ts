/** Questions of command-line agents without a Session, with input the log does not hold yet, and without any rules. */
import { describe, expect, it } from 'vitest'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import type { ContextualReviewVerdict, HarnessActionInput, HarnessWorkerRun } from '../src/index.ts'
import { AutonomyServiceImpl } from '../src/service.ts'
import { WORKTREE, agentOf, boot } from './harness.ts'

const unsure: ContextualReviewVerdict = { decision: 'uncertain', risk: 'medium', reason: 'No review model route is configured' }

interface Reviewed {
  readonly agent?: unknown
  readonly task?: readonly string[]
  readonly pendingInput?: unknown
  readonly externalAction?: unknown
}

/** `null` mounts no reviewer. */
async function rules(verdict: ContextualReviewVerdict | null = { decision: 'allow', risk: 'low' }) {
  const reviewed: Reviewed[] = []
  const host = await boot({}, [], 'native', async (ctx) => {
    ctx.provide('permissionPresets' as never, { current: () => 'workspace-write' } as never)
    if (verdict === null) return
    ctx.provide('autoReview' as never, {
      reviewContextualAction(request: Reviewed) {
        reviewed.push(request)
        return Promise.resolve(verdict)
      },
    } as never)
  })
  const run = (more: Partial<HarnessWorkerRun> = {}): HarnessWorkerRun => ({
    id: 'hrun-1', permissionMode: 'auto', folder: WORKTREE, task: ['Ship the release.'], ...more,
  })
  const decide = (action: HarnessActionInput, worker = run(), cwd = worker.folder ?? WORKTREE) =>
    host.service.decideHarnessAction!({ run: worker, harnessId: 'codex', toolName: 'shell', action, cwd, reason: 'codex asks' })
  return { host, reviewed, run, decide }
}

const command = (text: string): HarnessActionInput => ({ kind: 'command', command: text })

describe('a command-line agent that no Session started', () => {
  it('changes project files without the reviewer, and gives it the task of the person for a risk', async () => {
    const s = await rules()
    expect(await s.decide({ kind: 'write', paths: [`${WORKTREE}/a.ts`] })).toMatchObject({ action: 'allow' })
    expect(s.reviewed).toEqual([])

    expect(await s.decide(command('npm publish'))).toMatchObject({ action: 'allow', origin: { source: 'auto-review' } })
    expect(s.reviewed).toMatchObject([{
      task: ['Ship the release.'],
      externalAction: { description: "The command-line agent 'codex', which a person started, asks: codex asks", cwd: WORKTREE },
    }])
    expect(s.reviewed[0]?.agent).toBeUndefined()
  })

  it('asks when the reviewer does', async () => {
    const s = await rules({ decision: 'ask', risk: 'high', reason: 'Publishes' })
    expect(await s.decide(command('npm publish'))).toMatchObject({
      action: 'ask', details: { riskLevel: 'high', riskReason: expect.stringContaining('Publishes') as string },
    })
  })

  it('keeps an answer "from now on" for the next worker in the same folder, and one "for this session" for the run', async () => {
    const s = await rules({ decision: 'ask', risk: 'medium', reason: 'Writes to others' })
    const comment = async (worker: HarnessWorkerRun, cwd?: string) => {
      const decision = await s.decide(command('gh pr comment 1'), worker, cwd)
      if (decision.action === 'deny') throw new Error('unexpected refusal')
      return decision
    }
    const first = await comment(s.run())
    if (first.action !== 'ask') throw new Error('expected a question')
    expect(first.details).toMatchObject({ similar: { en: 'commands with “gh pr comment”' } })
    await first.remember('session')
    expect((await comment(s.run())).action).toBe('allow')
    const second = await comment(s.run({ id: 'hrun-2' }))
    if (second.action !== 'ask') throw new Error('a session answer covers its own run only')
    await second.remember('always')

    // Another worker, also one in a worktree of that folder.
    expect((await comment(s.run({ id: 'hrun-3' }), '/worktrees/of-the-folder')).action).toBe('allow')
    expect((await comment(s.run({ id: 'hrun-4', folder: '/somewhere/else' }))).action).toBe('ask')
    // The Session's own tools in the folder follow it too.
    const agent = agentOf('work-1', s.host.ctx)
    agent.session.append('turn/start', { turn: 1 })
    expect((await s.host.run(agent, 'bash', { command: 'gh pr comment 2' })).isError).toBe(false)
  })

  it('follows the mode of the run', async () => {
    const s = await rules()
    const asking = s.run({ permissionMode: 'ask' })
    expect((await s.decide({ kind: 'write', paths: [`${WORKTREE}/a.ts`] }, asking)).action).toBe('allow')
    expect((await s.decide({ kind: 'write', paths: ['/elsewhere/a.ts'] }, asking)).action).toBe('ask')
    expect((await s.decide({ kind: 'read', paths: [`${WORKTREE}/a.ts`] }, asking)).action).toBe('allow')
    expect((await s.decide(command('npm publish'), s.run({ permissionMode: 'full' }))).action).toBe('allow')
    expect((await s.decide(command('rm -rf /'), s.run({ permissionMode: 'full' }))).action).toBe('ask')
    expect(s.reviewed).toEqual([])
  })

  it.each<[string, ContextualReviewVerdict | null]>([
    ['the reviewer has no model route', unsure],
    ['no reviewer is mounted', null],
  ])('runs everyday commands and asks for a high risk when %s', async (_case, verdict) => {
    const s = await rules(verdict)
    expect((await s.decide(command('npm install left-pad'))).action).toBe('allow')
    expect(await s.decide(command('npm publish'))).toMatchObject({ action: 'ask', details: { riskLevel: 'high' } })
  })

  it('rates a run whose directory is unknown', async () => {
    const s = await rules()
    const { folder: _folder, ...worker } = s.run()
    expect(await s.host.service.decideHarnessAction!({
      run: worker, harnessId: 'codex', toolName: 'shell', action: command('ls'), reason: 'codex asks',
    })).toMatchObject({ action: 'allow' })
  })
})

describe('input that the Session log does not hold yet', () => {
  it('reaches the reviewer with the Session', async () => {
    const s = await rules()
    const agent = agentOf('work-2', s.host.ctx)
    agent.session.append('turn/start', { turn: 1 })
    const pendingInput = [createUserMessage({ content: [{ type: 'text', text: 'publish it' }], source: { kind: 'user' } })]
    await s.host.service.decideHarnessAction!({
      agent, pendingInput, harnessId: 'codex', toolName: 'shell', action: command('npm publish'), cwd: WORKTREE, reason: 'codex asks',
    })
    expect(s.reviewed[0]).toMatchObject({ agent, pendingInput })
    expect(s.reviewed[0]?.task).toBeUndefined()
  })
})

describe('without a rules function', () => {
  it('asks a person one time instead of refusing', async () => {
    const service = new AutonomyServiceImpl([], () => false)
    const decision = await service.decideHarnessAction({
      run: { id: 'hrun-1', permissionMode: 'auto', task: [] },
      harnessId: 'codex', toolName: 'shell', action: command('ls'), reason: 'codex asks',
    })
    expect(decision).toMatchObject({ action: 'ask', details: { riskTier: 3, riskLevel: 'high', freshApproval: true } })
    if (decision.action !== 'ask') throw new Error('expected a question')
    await expect(decision.remember('always')).resolves.toBeUndefined()
  })
})
