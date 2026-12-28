// @vitest-environment jsdom
/** The worktree rows, dialogs, header label and Host client, and how checkpoint rows name the automatic start. */
import { act as settle, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { CheckpointEntity } from '../src/kinds.ts'
import { BranchWorktreeRow, type BranchWorktreeRowProps } from '../src/session/BranchWorktreeRow.tsx'
import { CheckpointList, checkpointTitle, openCheckpoints } from '../src/session/CheckpointList.tsx'
import { en, zh } from '../src/session/locales.ts'
import {
  WorktreeDialogs, WorktreeHeaderStatus, WorktreeRows, worktreeFailure, type WorktreeHeaderStatusProps,
} from '../src/session/WorktreeSection.tsx'
import { createWorktreeClient, newBranchName, type WorktreeState } from '../src/session/worktrees.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const state: WorktreeState = { ok: true, current: { branch: 'fix', path: '/p/fix' }, branches: [{ name: 'main' }] }
const refused = (code: string) => ({ ok: false as const, code, detail: 'x' })

describe('worktree client', () => {
  it('reads the state, posts an action and reads again, and reports an unreachable Host', async () => {
    const calls: string[] = []
    const client = createWorktreeClient((input, init) => {
      calls.push(`${init?.method ?? ''} ${input}`)
      return Promise.resolve(Response.json(init?.method === 'POST' ? { ok: true } : state))
    })
    const listener = vi.fn()
    const stop = client.states.subscribe(listener)
    expect(await client.run('s 1', { action: 'leave' })).toEqual({ ok: true })
    expect(calls).toEqual(['POST api/workbench.worktree', 'GET api/workbench.worktree?sessionId=s+1'])
    expect(client.states.getSnapshot().get('s 1')).toEqual(state)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    const offline = createWorktreeClient(() => Promise.reject(new Error('offline')))
    expect(await offline.run('s', { action: 'leave' })).toEqual({ ok: false, code: 'request-failed', detail: 'offline' })
    expect(offline.states.getSnapshot().get('s')).toMatchObject({ ok: false, code: 'unavailable' })
  })
})

describe('worktree client defaults', () => {
  it('uses the browser fetch, and reports a rejection that is not an Error without a detail', async () => {
    const fetcher = vi.fn(async () => Response.json(state))
    vi.stubGlobal('fetch', fetcher)
    try {
      const client = createWorktreeClient()
      await client.refresh('s')
      expect(fetcher).toHaveBeenCalledWith('api/workbench.worktree?sessionId=s', { method: 'GET' })
      expect(client.states.getSnapshot().get('s')).toEqual(state)
    } finally {
      vi.unstubAllGlobals()
    }
    const dropped = createWorktreeClient(async () => { throw 'gone' })
    expect(await dropped.run('s', { action: 'leave' })).toEqual({ ok: false, code: 'request-failed', detail: '' })
  })
})

describe('worktree controls', () => {
  it('opens nothing on Enter without a branch name, and offers no branches before the Host answers', async () => {
    const run = vi.fn()
    render(<WorktreeDialogs dialog={{ kind: 'open' }} state={undefined} t={t} run={run} remove={() => {}} onClose={() => {}} />)
    await settle(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: en.worktreeBranchName }), { key: 'Enter', ctrlKey: true, metaKey: true }) })
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.worktreeExistingBranch }))
    fireEvent.click(screen.getByText(en.worktreeChooseBranch))
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('offers leaving and removing only in a worktree, and nothing without Host support', () => {
    const commands = { onOpen: vi.fn(), onLeave: vi.fn(), onRemove: vi.fn() }
    const view = render(<WorktreeRows state={{ ok: false, code: 'unavailable', detail: '' }} busy={false} t={t} {...commands} />)
    expect(view.container.textContent).toBe('')
    view.rerender(<WorktreeRows state={{ ok: true, branches: [] }} busy={false} t={t} {...commands} />)
    expect(screen.queryByRole('button', { name: en.worktreeRemove })).toBeNull()
    view.rerender(<WorktreeRows state={state} busy={false} t={t} {...commands} />)
    for (const name of [en.worktreeOpen, en.worktreeLeave, en.worktreeRemove]) fireEvent.click(screen.getByRole('button', { name }))
    for (const command of Object.values(commands)) expect(command).toHaveBeenCalledOnce()
  })

  it('opens a new branch, keeps the dialog with the reason when refused, and confirms a removal', async () => {
    const run = vi.fn().mockResolvedValueOnce(refused('branch-exists')).mockResolvedValue({ ok: true })
    const remove = vi.fn()
    const onClose = vi.fn()
    const view = render(<WorktreeDialogs dialog={{ kind: 'open' }} state={state} t={t} run={run} remove={remove} onClose={onClose} />)
    fireEvent.change(screen.getByRole('textbox', { name: en.worktreeBranchName }), { target: { value: ' feature ' } })
    const submit = () => settle(async () => { fireEvent.click(screen.getByRole('button', { name: en.worktreeConfirmOpen })) })
    await submit()
    expect(screen.getByRole('alert').textContent).toBe(en.worktreeBranchExists)
    expect(onClose).not.toHaveBeenCalled()
    await submit()
    expect(run).toHaveBeenLastCalledWith({ action: 'open', branch: 'feature', create: true })
    expect(onClose).toHaveBeenCalledOnce()
    view.rerender(<WorktreeDialogs dialog={{ kind: 'confirm', unpushed: 2, ignored: ['.env'] }} state={state} t={t} run={run} remove={remove} onClose={onClose} />)
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('.env')
    fireEvent.click(within(dialog).getByRole('button', { name: en.worktreeRemove }))
    expect(remove).toHaveBeenCalledWith(true)
  })

  it('opens an existing branch that is picked and does nothing while no branch is named', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    render(<WorktreeDialogs dialog={{ kind: 'open' }} state={state} t={t} run={run} remove={() => {}} onClose={() => {}} />)
    const submit = () => settle(async () => { fireEvent.click(screen.getByRole('button', { name: en.worktreeConfirmOpen })) })
    await submit()
    fireEvent.click(screen.getByRole('button', { name: en.worktreeExistingBranch }))
    await submit()
    expect(run).not.toHaveBeenCalled()
    const project = render(<WorktreeHeaderStatus {...{
      sessionId: 'other', t, refreshWorktree: () => {},
      useWorktrees: <T,>(select: (states: ReadonlyMap<string, WorktreeState>) => T) => select(new Map()),
    } as never as WorktreeHeaderStatusProps} />)
    expect(project.container.textContent).toBe('')
  })

  it('names the worktree in the header and explains every refusal in both languages', () => {
    const refreshWorktree = vi.fn()
    const props = {
      sessionId: 's', t, refreshWorktree,
      useWorktrees: <T,>(select: (states: ReadonlyMap<string, WorktreeState>) => T) => select(new Map([['s', state]])),
    } as never as WorktreeHeaderStatusProps
    const view = render(<WorktreeHeaderStatus {...props} />)
    expect(view.container.textContent).toContain('fix')
    expect(refreshWorktree).toHaveBeenCalledWith('s')
    for (const code of ['uncommitted', 'in-use', 'detached-commits', 'something-else']) {
      expect(worktreeFailure(refused(code), t)).not.toBe('')
      expect(worktreeFailure(refused(code), makeTranslate(zh))).not.toBe('')
    }
    // What Git said stays readable under the sentence, without credentials in a remote address.
    const said = worktreeFailure({ ok: false, code: 'git-failed', detail: 'fatal: https://ann:hunter2@host refused' }, t)
    expect(said).toContain('Git said: fatal:')
    expect(said).not.toContain('hunter2')
  })
})

describe('branch worktree copy', () => {
  it('names a new branch from the Session name and numbers it past taken names', () => {
    expect(newBranchName(' Fix login: timeout (branch) ', [])).toBe('Fix-login-timeout-branch')
    expect(newBranchName('修复登录（分支）', [])).toBe('修复登录-分支')
    expect(newBranchName('..//', [])).toBe('branch')
    expect(newBranchName('Fix', [{ name: 'fix' }, { name: 'Fix-2/part' }])).toBe('Fix-3')
  })

  it('opens the branch Session on a free name with the source files', async () => {
    const posts: unknown[] = []
    const client = createWorktreeClient((input, init) => {
      if (init?.method !== 'POST') {
        return Promise.resolve(Response.json(input.endsWith('=source') ? { ok: true, branches: [{ name: 'fix' }] } : state))
      }
      posts.push(JSON.parse(init.body as string))
      return Promise.resolve(Response.json({ ok: true }))
    })
    expect(await client.openCopy('source', 'child', 'fix')).toEqual({ ok: true })
    expect(posts).toEqual([{ sessionId: 'child', action: 'open', branch: 'fix-2', create: true, carryFrom: 'source' }])
    const offline = createWorktreeClient(() => Promise.reject(new Error('offline')))
    expect(await offline.openCopy('source', 'child', 'fix')).toMatchObject({ code: 'request-failed' })
  })

  it('stays hidden without Host support, is on by default, and registers no step when off', async () => {
    const setStep = vi.fn()
    const openBranchWorktree = vi.fn().mockResolvedValueOnce(refused('carry-failed')).mockResolvedValue({ ok: true })
    const refreshWorktree = vi.fn()
    const host: { state?: WorktreeState } = {}
    const props = () => ({
      sessionId: 's', disabled: false, setStep, t, refreshWorktree, openBranchWorktree,
      useWorktrees: <T,>(select: (states: ReadonlyMap<string, WorktreeState>) => T) =>
        select(new Map(host.state === undefined ? [] : [['s', host.state]])),
    } as never as BranchWorktreeRowProps)
    const view = render(<BranchWorktreeRow {...props()} />)
    expect(view.container.textContent).toBe('')
    expect(setStep).not.toHaveBeenCalled()
    expect(refreshWorktree).toHaveBeenCalledWith('s')
    host.state = state
    view.rerender(<BranchWorktreeRow {...props()} />)
    const toggle = screen.getByRole('switch', { name: en.branchWorktreeSwitch })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(view.container.textContent).toContain(en.branchWorktree)
    expect(view.container.textContent).toContain(en.branchWorktreeOn)
    const step = setStep.mock.lastCall?.[0] as (childId: string, name: string) => Promise<void>
    await expect(step('child', 'name')).rejects.toThrow(makeTranslate(en)('worktreeCarryFailed', { detail: 'x' }))
    await step('child', 'name')
    expect(openBranchWorktree).toHaveBeenLastCalledWith('s', 'child', 'name')
    fireEvent.click(toggle)
    expect(view.container.textContent).toContain(en.branchWorktreeOff)
    expect(setStep).toHaveBeenLastCalledWith(undefined)
  })
})

describe('automatic start checkpoint rows', () => {
  const row = (patch: Partial<CheckpointEntity>): CheckpointEntity =>
    ({ id: EntityId('c'), rev: 1, session: 'prod', title: '', at: 1, kind: 'checkpoint', status: 'open', by: 'system', auto: true, ...patch })

  it('labels the start checkpoint, says why none was saved, and lists it without a work Session', () => {
    const list = (checkpoint: CheckpointEntity) => (
      <CheckpointList checkpoints={[checkpoint]} nameOf={id => id} viewer={false} matches={() => Promise.resolve(false)} t={t}
        onRestore={() => {}} />
    )
    const view = render(list(row({ snapshot: 'snap' })))
    expect(view.container.textContent).toContain(en.startCheckpoint)
    expect(view.container.textContent).toContain(en.checkpointAutomatic)
    const { auto: _auto, ...kept } = row({ replacedBy: 'revert', ofStart: true })
    expect(checkpointTitle(kept, t))
      .toBe(en.beforeRestoring.replace('{name}', en.startCheckpoint))
    view.rerender(list(row({ failure: { code: 'not-a-git-repository', detail: '' } })))
    expect(view.container.textContent).toContain(en.checkpointNotGit)
    expect(screen.queryByRole('button')).toBeNull()
    expect(openCheckpoints([row({})], '', 'prod')).toHaveLength(1)
    expect(openCheckpoints([row({})], 'other')).toHaveLength(0)
  })
})
