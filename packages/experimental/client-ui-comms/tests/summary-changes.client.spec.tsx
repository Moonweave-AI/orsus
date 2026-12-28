// @vitest-environment jsdom
/** Changes page of the Session summary: checkpoints, restoring one, and returning to the start of the Session. */
import { act as settle, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { KindView } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { CheckpointEntity, PersonEntity, SessionEntity } from '../src/kinds.ts'
import { checkpointFailure } from '../src/session/checkpoint-failure.ts'
import { en, zh } from '../src/session/locales.ts'
import {
  createSessionStart, type RevertResult, type SessionRestoreRemote, type SessionStart, type StoppableSession,
} from '../src/session/revert-all.ts'
import { SummaryChanges, type SummaryChangesProps } from '../src/session/SummaryChanges.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)
const PRODUCT = 'product-1' as SessionId
const work: SessionEntity = {
  id: EntityId('w1'), rev: 1, title: 'Fix login timeout', agent: 'atlas', status: 'idle', created: 1, sessionId: PRODUCT,
}
const people: readonly PersonEntity[] = [
  { id: EntityId('atlas'), rev: 1, kind: 'agent', name: 'Atlas', status: 'active', self: false },
  { id: EntityId('chika'), rev: 1, kind: 'human', name: 'Chika', status: 'active', self: true },
]
const checkpoint = (id: string, at: number, patch: Partial<CheckpointEntity> = {}): CheckpointEntity =>
  ({ id: EntityId(id), rev: 1, session: 'w1', title: id, at, kind: 'checkpoint', status: 'open', by: 'chika', snapshot: `snap-${id}`, ...patch })
const FILES = [
  { path: 'auth/client.ts', added: 9, deleted: 4 },
  { path: 'auth/retry.ts', added: 3, deleted: 0 },
]
const reverted = (undo: () => Promise<'done' | 'changed' | 'failed'> = () => Promise.resolve('done')): RevertResult => ({ ok: true, files: 2, undo })

interface Options {
  readonly checkpoints?: readonly CheckpointEntity[]
  readonly work?: SessionEntity | null
  readonly editable?: boolean
  readonly people?: readonly PersonEntity[]
  readonly files?: SummaryChangesProps['files']
  readonly current?: string
  readonly start?: Partial<SessionStart>
  readonly act?: (name: string, input: unknown) => Promise<unknown>
}

function open(options: Options = {}) {
  const toasts: kit.LabToast[] = []
  const act = vi.fn(options.act ?? (() => Promise.resolve({ ok: true })))
  const reload = vi.fn()
  const start: SessionStart = {
    available: vi.fn(() => Promise.resolve(true)),
    revert: vi.fn(async (_session: SessionId, save: () => Promise<boolean>) => await save() ? reverted() : { ok: false, reason: 'failed', detail: '' } as const),
    ...options.start,
  }
  const items = options.work === null ? [] : [options.work ?? work]
  const view: KindView<SessionEntity> = { status: 'ready', refreshing: false, items, byId: new Map(items.map(item => [item.id, item])) }
  const props = {
    sessionId: PRODUCT, editable: options.editable ?? true, files: options.files ?? FILES, reload, act, start, t,
    difference: (action: unknown) => <div data-testid="difference">{action as never}</div>,
    matches: vi.fn((snapshot: string) => Promise.resolve(snapshot === options.current)),
    useWorkSessions: <T,>(select: (value: typeof view) => T) => select(view),
    useCheckpoints: <T,>(select: (value: readonly CheckpointEntity[]) => T) => select(options.checkpoints ?? []),
    usePeople: <T,>(select: (value: typeof people) => T) => select(options.people ?? people),
  } as never as SummaryChangesProps
  render(
    <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}><SummaryChanges {...props} /></kit.LabToastContext.Provider>,
  )
  return { toasts, act, reload, start, props }
}

const openCheckpointPage = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Checkpoints' })) }
const confirm = (name: string): void => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name })) }

describe('checkpoints', () => {
  it('refuses restoring to a viewer even when they were granted this Session', () => {
    const viewer = { ...people[1]!, spaceRole: 'guest', grantedSessions: [PRODUCT] }
    open({ people: [viewer], checkpoints: [checkpoint('Before retry', 1000)] })
    expect(screen.getByRole('button', { name: 'Revert all' }).hasAttribute('disabled')).toBe(true)
    openCheckpointPage()
    expect(screen.getByRole('button', { name: 'Restore “Before retry”' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByText(en.viewersCannotRestore)).toBeTruthy()
  })

  const list = [
    checkpoint('Before retry', 1000),
    checkpoint('Latest', 3000),
    checkpoint('Elsewhere', 4000, { session: 'w2' }),
    checkpoint('Feature', 5000, { kind: 'branch' }),
    checkpoint('Gone', 6000, { status: 'discarded' }),
  ]

  it('explains an empty checkpoint list and creates the first checkpoint', async () => {
    const { act, toasts } = open({ files: [] })
    openCheckpointPage()
    expect(screen.getByRole('heading', { name: en.noCheckpoints })).toBeTruthy()
    expect(screen.queryByText('0 checkpoints')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.createCheckpoint }))
    await waitFor(() => { expect(toasts.map(toast => toast.title)).toEqual([en.checkpointCreated]) })
    expect(act).toHaveBeenCalledWith('createCheckpoint', { session: 'w1' })
  })

  it('offers no new checkpoint to a member who cannot restore', () => {
    open({ files: [], editable: false })
    openCheckpointPage()
    expect(screen.getByRole('heading', { name: en.noCheckpoints })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.createCheckpoint })).toBeNull()
  })

  it('counts a single checkpoint in the singular', () => {
    open({ checkpoints: list.slice(0, 1) })
    openCheckpointPage()
    expect(screen.getByText('1 checkpoint')).toBeTruthy()
  })

  it('lists the open checkpoints of this Session, newest first, with their creators', () => {
    open({ checkpoints: list })
    openCheckpointPage()
    expect(screen.getByText('2 checkpoints')).toBeTruthy()
    expect([...document.querySelectorAll('[data-checkpoint]')].map(row => row.getAttribute('data-checkpoint'))).toEqual(['Latest', 'Before retry'])
    expect(screen.getAllByText(/by Chika/)).toHaveLength(2)
  })

  it('names the newest checkpoint current only while the files equal it', async () => {
    open({ checkpoints: list, current: 'snap-Latest' })
    openCheckpointPage()
    expect(await screen.findByRole('button', { name: 'Current' })).toHaveProperty('disabled', true)
    cleanup()
    open({ checkpoints: list })
    openCheckpointPage()
    await settle(async () => { await Promise.resolve() })
    expect(screen.queryByRole('button', { name: 'Current' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Restore “Latest”' })).toHaveProperty('disabled', false)
  })

  it('restores a checkpoint after confirmation and reads the files again', async () => {
    const { act, reload, toasts } = open({ checkpoints: list })
    openCheckpointPage()
    fireEvent.click(screen.getByRole('button', { name: 'Restore “Before retry”' }))
    expect(act).not.toHaveBeenCalled()
    expect(within(screen.getByRole('dialog')).getByText(en.restoreConsequence)).toBeTruthy()
    confirm('Restore')
    await waitFor(() => { expect(reload).toHaveBeenCalledOnce() })
    expect(act).toHaveBeenCalledWith('requestRevert', { checkpoint: 'Before retry' })
    expect(toasts.map(toast => toast.title)).toEqual(['Restored “Before retry”'])
  })

  it('changes nothing when the confirmation is cancelled', () => {
    const { act } = open({ checkpoints: list })
    openCheckpointPage()
    fireEvent.click(screen.getByRole('button', { name: 'Restore “Before retry”' }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Cancel' }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(act).not.toHaveBeenCalled()
  })

  it('explains a refused restore', async () => {
    const { toasts } = open({
      checkpoints: list,
      act: () => Promise.resolve({ ok: false, reason: { key: 'checkpoint.would-overwrite', params: { path: 'secret.env' } } }),
    })
    openCheckpointPage()
    fireEvent.click(screen.getByRole('button', { name: 'Restore “Before retry”' }))
    confirm('Restore')
    await waitFor(() => { expect(toasts).toEqual([{ v: 'error', title: t('checkpointWouldOverwrite', { path: 'secret.env' }) }]) })
  })

  it('names what a restore kept, and offers no restore for a record without files', () => {
    open({ checkpoints: [
      checkpoint('kept', 3000, { title: 'Before retry', replacedBy: 'revert' }),
      checkpoint('undone', 2000, { title: '', replacedBy: 'undo' }),
      { ...checkpoint('old', 1000), snapshot: undefined } as never,
    ] })
    openCheckpointPage()
    expect(screen.getByText('Before restoring “Before retry”')).toBeTruthy()
    expect(screen.getByText('Before undoing the restore of “Unnamed checkpoint”')).toBeTruthy()
    expect(screen.getByText(/no files saved/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Restore “old”' })).toBeNull()
  })

  it('does not let a viewer restore or revert', () => {
    open({ checkpoints: list, editable: false })
    expect(screen.getByRole('button', { name: 'Revert all' })).toHaveProperty('disabled', true)
    openCheckpointPage()
    expect(screen.getByText('Viewers cannot restore checkpoints.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restore “Before retry”' })).toHaveProperty('disabled', true)
  })
})

describe('revert all', () => {
  const ask = async (): Promise<HTMLElement> => {
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    return screen.findByRole('dialog')
  }

  it('states the files and lines, saves a checkpoint, reverts, and offers an undo', async () => {
    const undo = vi.fn(() => Promise.resolve('done' as const))
    const { act, toasts, reload } = open({ start: { revert: async (_session, save) => { await save(); return reverted(undo) } } })
    const dialog = await ask()
    expect(dialog.textContent).toContain('2 files (auth/client.ts, auth/retry.ts) return to how they were when the session started; +12 −4 lines are discarded')
    confirm('Revert changes')
    await waitFor(() => { expect(toasts).toHaveLength(1) })
    expect(act).toHaveBeenCalledWith('createCheckpoint', { session: 'w1', title: 'Before reverting all' })
    expect(toasts[0]).toMatchObject({ v: 'success', title: 'All changes reverted', action: 'Undo' })
    toasts[0]!.onAction!()
    await waitFor(() => { expect(reload).toHaveBeenCalledTimes(2) })
    expect(undo).toHaveBeenCalledOnce()
    expect(toasts.at(-1)?.title).toBe('Brought back the reverted files')
  })

  it('reverts nothing when the checkpoint cannot be saved', async () => {
    const { toasts } = open({ act: () => Promise.resolve({ ok: false, reason: { key: 'checkpoint.not-a-git-repository' } }) })
    await ask()
    confirm('Revert changes')
    await waitFor(() => { expect(toasts.map(toast => toast.title)).toEqual([en.checkpointNotGit]) })
  })

  it('names one file in the singular and cuts a long list', async () => {
    open({ files: [FILES[0]!] })
    expect((await ask()).textContent).toContain('1 file (auth/client.ts) returns to how it was')
    cleanup()
    open({ files: ['a', 'b', 'c', 'd'].map(path => ({ path, added: 1, deleted: 0 })) })
    expect((await ask()).textContent).toContain('4 files (a, b, c, …) return')
  })

  it('falls back to the oldest checkpoint with files when the start is no longer recorded', async () => {
    const { act } = open({
      start: { available: () => Promise.resolve(false) },
      checkpoints: [checkpoint('First', 1000), checkpoint('Later', 2000), { ...checkpoint('Empty', 500), snapshot: undefined } as never],
    })
    expect((await ask()).textContent).toContain('Restore “First”?')
    confirm('Restore')
    await waitFor(() => { expect(act).toHaveBeenCalledWith('requestRevert', { checkpoint: 'First' }) })
  })

  it('says so when neither the start nor a checkpoint is left', async () => {
    const { toasts } = open({ start: { available: () => Promise.resolve(false) } })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await waitFor(() => { expect(toasts).toEqual([{ v: 'info', title: en.revertAllUnavailable, desc: en.revertAllUnavailableHint }]) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('promises no checkpoint for a conversation without a work session', async () => {
    const { act } = open({ work: null })
    expect((await ask()).textContent).toContain('the notice afterwards can bring them back')
    confirm('Revert changes')
    await settle(async () => { await Promise.resolve() })
    expect(act).not.toHaveBeenCalled()
  })

  it('offers no revert without changed files', () => {
    open({ files: [] })
    expect(screen.queryByRole('button', { name: 'Revert all' })).toBeNull()
  })
})

describe('createSessionStart', () => {
  const point = (turn: number, seq: number, patch: object = {}) => ({ seq, turn, kind: 'turn-start' as const, restorable: true, ...patch })
  function session(running: boolean) {
    const listeners = new Set<() => void>()
    const state = { running }
    const source: StoppableSession = {
      getSnapshot: () => state,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      cancel: vi.fn(() => Promise.resolve({ ok: true })),
    }
    return { source, listeners, stop: () => { state.running = false; for (const listener of [...listeners]) listener() } }
  }
  function remote(points: readonly unknown[]) {
    return {
      restorePoints: vi.fn(() => Promise.resolve({ ok: true as const, value: { points } })),
      restore: vi.fn(() => Promise.resolve({ ok: true as const, value: { saved: 40, seq: 41, files: 2, unrestorable: 0 } })),
    } as never as SessionRestoreRemote & { restore: ReturnType<typeof vi.fn> }
  }
  const saved = (): Promise<boolean> => Promise.resolve(true)

  it('is available from the first turn on, and while that turn still runs', async () => {
    expect(await createSessionStart(() => remote([point(1, 5)]), () => session(false).source).available(PRODUCT)).toBe(true)
    expect(await createSessionStart(() => remote([]), () => session(true).source).available(PRODUCT)).toBe(true)
    expect(await createSessionStart(() => remote([]), () => session(false).source).available(PRODUCT)).toBe(false)
    expect(await createSessionStart(() => remote([point(1, 5, { restorable: false }), point(2, 9)]),
      () => session(true).source).available(PRODUCT)).toBe(false)
    expect(await createSessionStart(() => undefined, () => undefined).available(PRODUCT)).toBe(false)
  })

  it('stops the turn, saves, restores the first turn, and can undo', async () => {
    const live = session(true)
    const service = remote([point(1, 5), point(2, 9)])
    const order: string[] = []
    const pending = createSessionStart(() => service, () => live.source).revert(PRODUCT, () => { order.push('saved'); return saved() })
    await settle(async () => { await Promise.resolve() })
    expect(service.restore).not.toHaveBeenCalled()
    live.stop()
    const result = await pending
    expect(order).toEqual(['saved'])
    expect(service.restore).toHaveBeenCalledWith({ sessionId: PRODUCT, point: 5 })
    expect(live.listeners.size).toBe(0)
    if (!result.ok) throw new Error(result.reason)
    expect(await result.undo()).toBe('done')
    expect(service.restore).toHaveBeenLastCalledWith({ sessionId: PRODUCT, point: 40 })
  })

  it('gives up when the turn does not end, nothing was saved, or the start is gone', async () => {
    vi.useFakeTimers()
    const service = remote([point(1, 5)])
    const pending = createSessionStart(() => service, () => session(true).source).revert(PRODUCT, saved)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await pending).toMatchObject({ ok: false, reason: 'busy' })
    vi.useRealTimers()
    expect(await createSessionStart(() => service, () => session(false).source).revert(PRODUCT, () => Promise.resolve(false))).toMatchObject({ ok: false, reason: 'failed' })
    expect(await createSessionStart(() => remote([]), () => session(false).source).revert(PRODUCT, saved)).toMatchObject({ ok: false, reason: 'no-start' })
    expect(service.restore).not.toHaveBeenCalled()
  })

  it.each([
    ['files edited after the revert', { reason: 'changed' }, 'changed'],
    ['another refusal reason', { reason: 'locked' }, 'failed'],
    ['details without a reason', {}, 'failed'],
    ['null details', null, 'failed'],
    ['no details', undefined, 'failed'],
  ])('reports the outcome of an undo refused with %s', async (_case, details, outcome) => {
    const service = remote([point(1, 5)])
    const result = await createSessionStart(() => service, () => session(false).source).revert(PRODUCT, saved)
    if (!result.ok) throw new Error(result.reason)
    service.restore.mockResolvedValueOnce({ ok: false, error: { code: 'session/restore-refused', message: 'no', details } })
    expect(await result.undo()).toBe(outcome)
  })
})

it('explains every known refusal, keeps what Git said, and falls back for others', () => {
  const gitFailed = checkpointFailure({ key: 'checkpoint.git-failed', params: { detail: 'fatal: disk full' } }, t)
  expect(gitFailed).toBe(`${en.checkpointGitFailed}\nGit said: fatal: disk full`)
  expect(checkpointFailure({ key: 'checkpoint.session-running' }, t)).toBe(en.checkpointRunning)
  expect(checkpointFailure({ key: 'checkpoint.folder-busy' }, t)).toBe(en.checkpointFolderBusy)
  expect(checkpointFailure({ key: 'checkpoint.managers-only' }, t)).toBe(en.checkpointManagersOnly)
  expect(en.checkpointFolderBusy).not.toBe(en.checkpointManagersOnly)
  const tZh = makeTranslate(zh)
  expect(checkpointFailure({ key: 'checkpoint.folder-busy' }, tZh)).toBe(zh.checkpointFolderBusy)
  expect(checkpointFailure({ key: 'checkpoint.managers-only' }, tZh)).toBe(zh.checkpointManagersOnly)
  expect(checkpointFailure({ key: 'other' }, t)).toBe(en.actionFailed)
  expect(checkpointFailure(undefined, t)).toBe(en.actionFailed)
})

describe('failures on the Changes page', () => {
  const list = [checkpoint('First', 1000, { by: 'departed' })]
  const restore = async (): Promise<void> => {
    openCheckpointPage()
    const button = screen.getByRole('button', { name: 'Restore “First”' })
    await waitFor(() => { expect(button).toHaveProperty('disabled', false) })
    fireEvent.click(button)
    confirm('Restore')
  }

  it('names a creator who left by id, and reports a restore that fails without a reason', async () => {
    const { toasts } = open({ checkpoints: list, act: () => Promise.resolve({ ok: false }) })
    openCheckpointPage()
    expect(screen.getByText(/by departed/)).toBeTruthy()
    await restore()
    await waitFor(() => { expect(toasts).toEqual([{ v: 'error', title: en.actionFailed }]) })
  })

  it('reports a restore or an availability check whose call is lost', async () => {
    const { toasts } = open({ checkpoints: list, act: () => Promise.reject(new Error('offline')) })
    await restore()
    await waitFor(() => { expect(toasts).toEqual([{ v: 'error', title: en.changesFailed, desc: 'offline' }]) })
    cleanup()
    const second = open({ start: { available: () => Promise.reject(new Error('offline')) } })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await waitFor(() => { expect(second.toasts).toEqual([{ v: 'error', title: en.changesFailed, desc: 'offline' }]) })
  })

  it('reverts nothing when saving is refused without a reason, or the dialog is closed', async () => {
    const { toasts } = open({ act: () => Promise.resolve({ ok: false }) })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getAllByRole('button', { name: 'Cancel' }).at(-1)!)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await screen.findByRole('dialog')
    confirm('Revert changes')
    await waitFor(() => { expect(toasts).toEqual([{ v: 'error', title: en.actionFailed }]) })
  })

  it.each([
    [{ reason: 'no-start', detail: '' }, { v: 'info', title: en.revertAllUnavailable, desc: en.revertAllUnavailableHint }],
    [{ reason: 'busy', detail: '' }, { v: 'error', title: en.checkpointRunning }],
    [{ reason: 'failed', detail: 'disk full' }, { v: 'error', title: en.changesFailed, desc: 'disk full' }],
  ] as const)('explains a revert that stops with %o', async (failure, toast) => {
    const { toasts } = open({ start: { revert: () => Promise.resolve({ ok: false, ...failure }) } })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await screen.findByRole('dialog')
    confirm('Revert changes')
    await waitFor(() => { expect(toasts).toEqual([toast]) })
  })

  it('says when the undo cannot bring the files back', async () => {
    const { toasts } = open({ start: { revert: () => Promise.resolve(reverted(() => Promise.resolve('failed'))) } })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await screen.findByRole('dialog')
    confirm('Revert changes')
    await waitFor(() => { expect(toasts).toHaveLength(1) })
    await settle(async () => { toasts[0]!.onAction!() })
    expect(toasts.at(-1)).toEqual({ v: 'error', title: en.changesFailed })
  })

  it('offers the newest checkpoint for restoring only after the files are compared', async () => {
    let answer: (current: boolean) => void = () => {}
    const { props } = open({ checkpoints: list })
    vi.mocked(props.matches).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    openCheckpointPage()
    const newest = (): HTMLElement => screen.getByRole('button', { name: `Restore “${list[0]!.title}”` })
    expect(newest()).toHaveProperty('disabled', true)
    await settle(async () => { answer(false); await Promise.resolve() })
    expect(newest()).toHaveProperty('disabled', false)
  })

  it('keeps restore available when the newest record has no files or cannot be compared', async () => {
    const rejected = open({ checkpoints: list })
    vi.mocked(rejected.props.matches).mockRejectedValue(new Error('gone'))
    openCheckpointPage()
    await settle(async () => { await Promise.resolve() })
    expect(screen.getByRole('button', { name: 'Restore “First”' })).toHaveProperty('disabled', false)
    cleanup()
    const empty = open({ checkpoints: [{ ...checkpoint('Bare', 2000), snapshot: undefined } as never] })
    openCheckpointPage()
    expect(empty.props.matches).not.toHaveBeenCalled()
    cleanup()
    let answer: (current: boolean) => void = () => {}
    const late = open({ checkpoints: list })
    vi.mocked(late.props.matches).mockReturnValue(new Promise((resolve) => { answer = resolve }))
    openCheckpointPage()
    cleanup()
    await settle(async () => { answer(true) })
    expect(screen.queryByRole('button', { name: 'Current' })).toBeNull()
  })
})

describe('a Session start that cannot be reached', () => {
  const point = { seq: 5, turn: 1, kind: 'turn-start', restorable: true }
  const source = (running: boolean, cancel: () => Promise<{ ok: boolean }>) => {
    const listeners = new Set<() => void>()
    const state = { running }
    const value: StoppableSession = {
      getSnapshot: () => state,
      subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
      cancel: vi.fn(cancel),
    }
    return { value, state, listeners }
  }
  const service = (error: { code: string; message: string }) => ({
    restorePoints: () => Promise.resolve({ ok: true, value: { points: [point] } }),
    restore: () => Promise.resolve({ ok: false, error }),
  }) as never as SessionRestoreRemote
  const save = (): Promise<boolean> => Promise.resolve(true)

  it.each([['session/restore-refused', 'busy'], ['session/broken', 'failed']])('reports the refusal %s as %s', async (code, reason) => {
    const result = createSessionStart(() => service({ code, message: 'why' }), () => source(false, save as never).value)
    expect(await result.revert(PRODUCT, save)).toEqual({ ok: false, reason, detail: 'why' })
  })

  it('has no start without an open Session or a connection', async () => {
    const start = createSessionStart(() => undefined, () => source(false, save as never).value)
    expect(await start.revert(PRODUCT, save)).toMatchObject({ reason: 'no-start' })
    const closed = createSessionStart(() => service({ code: 'x', message: '' }), () => undefined)
    expect(await closed.revert(PRODUCT, save)).toMatchObject({ reason: 'no-start' })
  })

  it('goes on once a cancelled turn has ended, waiting past other changes', async () => {
    const quick = source(true, () => { quick.state.running = false; return Promise.resolve({ ok: true }) })
    const refused = service({ code: 'session/broken', message: 'why' })
    expect(await createSessionStart(() => refused, () => quick.value).revert(PRODUCT, save)).toMatchObject({ reason: 'failed' })
    const slow = source(true, () => Promise.resolve({ ok: true }))
    const pending = createSessionStart(() => refused, () => slow.value).revert(PRODUCT, save)
    await settle(async () => { await Promise.resolve() })
    for (const listener of slow.listeners) listener()
    expect(slow.listeners.size).toBe(1)
    slow.state.running = false
    for (const listener of [...slow.listeners]) listener()
    expect(await pending).toMatchObject({ reason: 'failed' })
  })
})

describe('the Undo of a finished revert', () => {
  const revert = async (undo: () => Promise<'done' | 'changed' | 'failed'>) => {
    const opened = open({ start: { revert: () => Promise.resolve(reverted(undo)) } })
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await screen.findByRole('dialog')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revert changes' }))
    await waitFor(() => { expect(opened.toasts).toHaveLength(1) })
    return opened
  }

  it('says that nothing was overwritten when files were edited after the revert', async () => {
    const { toasts } = await revert(() => Promise.resolve('changed'))
    await settle(async () => { toasts[0]!.onAction!() })
    expect(toasts.at(-1)).toEqual({ v: 'error', title: en.revertUndoChanged })
  })

  it('leaves the screen when the next restore starts', async () => {
    const { toasts } = await revert(() => Promise.resolve('done'))
    expect(toasts[0]!.signal!.aborted).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Revert all' }))
    await screen.findByRole('dialog')
    await settle(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Revert changes' })) })
    expect(toasts[0]!.signal!.aborted).toBe(true)
  })
})
