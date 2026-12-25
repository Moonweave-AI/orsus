// @vitest-environment jsdom
/**
 * Real schema-backed contract tests verifying that action payloads emitted by `client-ui-work`
 * pass the live `schemaKit` validators registered by `@moonweaveai/orsus-experimental-workspace-work`,
 * with `force` passed strictly as a top-level request option and never inside `input`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { schemaKit, type InputValidator, type WorkspaceDomainService } from '@moonweaveai/orsus-experimental-workspace-domain'
import { registerBlocks, registerProjects, registerTasks } from '@moonweaveai/orsus-experimental-workspace-work'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import { CalendarPage } from '../src/client/calendar/Calendar.tsx'
import { CancelTaskDialog, MergeTasksDialog, ProjectDialog } from '../src/client/projects/Dialogs.tsx'
import { WorkProvider, buildModel, toHostInput, useDo, type Call } from '../src/client/projects/model.tsx'
import { TODAY, block, project, stateOf, t, task } from './support.client.ts'

afterEach(() => { cleanup() })

const applied = (value: JsonValue = null): StoreResult => ({ ok: true, value, id: 'a1' as never, patches: [] })
const ready = (items: readonly unknown[]) => ({ items, status: 'ready' as const })
const sampleSnapshot = () => stateOf({
  project: ready([project(), project({ id: 'kb' as never, name: 'Knowledge' })]),
  task: ready([task(), task({ id: 'CAN-2' as never, title: 'Review draft' })]),
  block: ready([block()]),
  label: ready([]),
  milestone: ready([]),
  view: ready([]),
  person: ready([{ id: 'maya', rev: 1, name: 'Maya', kind: 'human', status: 'active', self: true }]),
})

/** Collect real `schemaKit` input validators registered by `workspace-work` for projects, tasks, and blocks. */
function collectWorkActionSchemas(): ReadonlyMap<string, InputValidator<unknown>> {
  const validators = new Map<string, InputValidator<unknown>>()
  const stubDomain: Pick<WorkspaceDomainService, 'schemaKit' | 'registerKind' | 'registerAction'> = {
    schemaKit,
    registerKind: () => () => {},
    registerAction: (name, def) => {
      validators.set(name, def.input)
      return () => {}
    },
  }
  const domain = stubDomain as WorkspaceDomainService
  const stubStorage = {} as Parameters<typeof registerTasks>[1]
  registerProjects(domain, stubStorage, () => TODAY, () => 0)
  registerTasks(domain, stubStorage, () => TODAY * 86_400_000)
  registerBlocks(domain, stubStorage)
  return validators
}

const workSchemas = collectWorkActionSchemas()

function assertValidSchema(action: string, input: JsonValue): void {
  const validator = workSchemas.get(action)
  expect(validator, `missing workspace-work validator for action "${action}"`).toBeDefined()
  const parsed = validator!.safeParse(input)
  expect(parsed.success, `schemaKit rejected ${action}(${JSON.stringify(input)}): ${parsed.success ? '' : parsed.error.message}`).toBe(true)
}

interface RecordedAct {
  readonly action: string
  readonly input: JsonValue
  readonly options: { readonly force?: boolean } | undefined
}

function makeValidatedModel(
  actQueue: Array<StoreResult | undefined> = [],
): {
  readonly model: ReturnType<typeof buildModel>
  readonly calls: RecordedAct[]
} {
  const calls: RecordedAct[] = []
  const run = vi.fn(async (call: Call, force: boolean) => {
    const options = force ? { force: true } : undefined
    const input = call.input as JsonValue
    calls.push({ action: call.action, input, options })
    assertValidSchema(call.action, input)
    const next = actQueue.shift()
    return next ?? applied()
  })
  const model = buildModel(sampleSnapshot(), TODAY, run, t, 'en-US', {
    activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    undo: async () => applied(),
  })
  return { model, calls }
}

describe('workspace-work schemaKit action contracts', () => {
  it('rejects force inside input and null milestone on createTask in the real workspace-work schemas', () => {
    for (const [action, badInput] of [
      ['deleteTask', { id: 'CAN-1', force: true }],
      ['cancelTask', { id: 'CAN-1', force: false }],
      ['mergeTasks', { from: 'CAN-2', into: 'CAN-1', force: true }],
      ['deleteProject', { id: 'launch', force: false }],
      ['deleteBlock', { id: 'b1', force: true }],
      ['createTask', { title: 'Draft', project: 'launch', milestone: null }],
    ] as const) {
      const validator = workSchemas.get(action)
      expect(validator).toBeDefined()
      expect(validator!.safeParse(badInput).success).toBe(false)
    }
  })

  it('validates deleteTask, cancelTask, createTask (including null milestone), and updateProject (goalId) with force strictly in options', async () => {
    const { model, calls } = makeValidatedModel([
      { ok: false, status: 'in-use', reason: { key: 'in-use' }, bindings: [{ kind: 'run', id: 'r1' as never, why: 'run', label: 'Active run' }] },
      applied(),
      applied(),
      applied('CAN-99'),
      applied(),
    ])
    let opsRef!: ReturnType<typeof useDo>
    const Harness = () => { opsRef = useDo(); return <>{opsRef.node}</> }
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <WorkProvider model={model}><Harness /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )

    // 1. deleteTask hits in-use, retries with { force: true } in options and NEVER in input.
    void opsRef.remove(['CAN-1'])
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and delete' }))
    await waitFor(() => { expect(calls.filter(c => c.action === 'deleteTask')).toHaveLength(2) })
    expect(calls[0]).toEqual({ action: 'deleteTask', input: { id: 'CAN-1' }, options: undefined })
    expect(calls[1]).toEqual({ action: 'deleteTask', input: { id: 'CAN-1' }, options: { force: true } })

    // 2. cancelTask via patch passes clean input without force.
    await opsRef.patch('CAN-1', { status: 'canceled' })
    expect(calls[2]).toEqual({ action: 'cancelTask', input: { id: 'CAN-1' }, options: undefined })

    // 3. createTask omits milestone when null so schemaKit accepts it.
    await opsRef.create('Ship schema check', { project: 'launch', milestone: null, due: 3 })
    expect(calls[3]?.action).toBe('createTask')
    expect(calls[3]?.input).toEqual({ title: 'Ship schema check', project: 'launch', due: TODAY + 3 })
    expect(calls[3]?.options).toBeUndefined()

    // 4. updateProject with goalId passes real schemaKit validation (set and clear).
    await opsRef.act(() => ({ action: 'updateProject', input: { id: 'launch', patch: { goalId: 'g-1', health: 'on' } } }))
    await opsRef.act(() => ({ action: 'updateProject', input: { id: 'launch', patch: { goalId: null } } }))
    expect(calls[4]).toEqual({ action: 'updateProject', input: { id: 'launch', patch: { goalId: 'g-1', health: 'on' } }, options: undefined })
    expect(calls[5]).toEqual({ action: 'updateProject', input: { id: 'launch', patch: { goalId: null } }, options: undefined })

    // 5. Direct remove(ids, true) sends force strictly in options.
    await opsRef.remove(['CAN-2'], true)
    expect(calls[6]).toEqual({ action: 'deleteTask', input: { id: 'CAN-2' }, options: { force: true } })
  })

  it('validates CancelTaskDialog, MergeTasksDialog, ProjectDialog deleteProject, and calendar deleteBlock against real schemas', async () => {
    const inUse: StoreResult = { ok: false, status: 'in-use', reason: { key: 'in-use' }, bindings: [{ kind: 'block', id: 'b1' as never, why: 'block', label: 'Block' }] }
    const { model, calls } = makeValidatedModel([inUse, applied(), inUse, applied(), inUse, applied(), inUse, applied()])
    const task1 = model.tasks[0]!
    const project1 = model.projects[0]!

    const Wrap = ({ children }: { children: React.ReactNode }) => (
      <kit.LabToastContext.Provider value={() => {}}>
        <WorkProvider model={model}>{children}</WorkProvider>
      </kit.LabToastContext.Provider>
    )

    // CancelTaskDialog -> in-use -> retry with force in options only.
    const cancelView = render(<Wrap><CancelTaskDialog tasks={[task1]} onClose={() => {}} /></Wrap>)
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Superseded' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel task' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and delete' }))
    await waitFor(() => { expect(calls.filter(c => c.action === 'cancelTask')).toHaveLength(2) })
    expect(calls[0]).toEqual({ action: 'cancelTask', input: { id: 'CAN-1', reason: 'Superseded' }, options: undefined })
    expect(calls[1]).toEqual({ action: 'cancelTask', input: { id: 'CAN-1', reason: 'Superseded' }, options: { force: true } })
    cancelView.unmount()

    // MergeTasksDialog -> in-use -> retry with force in options only.
    const mergeView = render(<Wrap><MergeTasksDialog ids={['CAN-1', 'CAN-2']} tasks={[...model.tasks]} onClose={() => {}} onDone={() => {}} /></Wrap>)
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and delete' }))
    await waitFor(() => { expect(calls.filter(c => c.action === 'mergeTasks')).toHaveLength(2) })
    expect(calls[2]).toEqual({ action: 'mergeTasks', input: { from: 'CAN-2', into: 'CAN-1' }, options: undefined })
    expect(calls[3]).toEqual({ action: 'mergeTasks', input: { from: 'CAN-2', into: 'CAN-1' }, options: { force: true } })
    mergeView.unmount()

    // ProjectDialog deleteProject -> in-use -> retry with force in options only.
    const projView = render(<Wrap><ProjectDialog project={project1} onClose={() => {}} /></Wrap>)
    fireEvent.click(screen.getByText('Delete…'))
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and delete' }))
    await waitFor(() => { expect(calls.filter(c => c.action === 'deleteProject')).toHaveLength(2) })
    expect(calls[4]).toEqual({ action: 'deleteProject', input: { id: 'launch' }, options: undefined })
    expect(calls[5]).toEqual({ action: 'deleteProject', input: { id: 'launch' }, options: { force: true } })
    projView.unmount()

    // calendar deleteBlock -> in-use -> retry with force in options only.
    const calModel = buildModel(
      stateOf({
        project: ready([project()]),
        task: ready([task()]),
        block: ready([block({ id: 'b1' as never, title: 'Focus', day: TODAY, from: 9, to: 10, who: 'maya', kind: 'focus' })]),
        label: ready([]),
        milestone: ready([]),
        view: ready([]),
        person: ready([{ id: 'maya', rev: 1, name: 'Maya', kind: 'human', status: 'active', self: true }]),
      }),
      TODAY,
      async (call, force) => {
        const input = toHostInput(call.input, TODAY)
        const options = force ? { force: true } : undefined
        calls.push({ action: call.action, input, options })
        assertValidSchema(call.action, input)
        return calls.filter(c => c.action === 'deleteBlock').length === 1 ? inUse : applied()
      },
      t,
      'en-US',
      {
        activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        undo: async () => applied(),
      },
    )
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <WorkProvider model={calModel}>
          <CalendarPage state="ready" onRetry={() => {}} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    fireEvent.click(screen.getByRole('button', { name: /^Focus · 09:00/ }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Focus' })).getByRole('button', { name: 'Time block actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop and delete' }))
    await waitFor(() => { expect(calls.filter(c => c.action === 'deleteBlock')).toHaveLength(2) })
    expect(calls[6]).toEqual({ action: 'deleteBlock', input: { id: 'b1' }, options: undefined })
    expect(calls[7]).toEqual({ action: 'deleteBlock', input: { id: 'b1' }, options: { force: true } })
  })
})

describe('Undo notices and the next change', () => {
  it('ends the shown Undo when another change starts, and offers none for a change already overtaken', async () => {
    const undoable = { ...applied(), undo: { undo: vi.fn() } } as never as StoreResult
    const { model } = makeValidatedModel([undoable, undoable, undoable])
    const toasts: { readonly action?: string | undefined; readonly signal?: AbortSignal | undefined }[] = []
    let ops!: ReturnType<typeof useDo>
    const Harness = () => { ops = useDo(); return null }
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}><Harness /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    const change = () => ops.act(() => ({ action: 'updateProject', input: { id: 'launch', patch: { health: 'on' } } }), { ok: 'Saved' })
    await change()
    expect(toasts[0]?.signal?.aborted).toBe(false)
    await Promise.all([change(), change()])
    expect(toasts[0]?.signal?.aborted).toBe(true)
    expect(toasts[1]?.action).toBeUndefined()
    expect(toasts[2]?.action).toBeDefined()
  })

  it('offers no shared Undo for a delete that another change overtook', async () => {
    const undoable = { ...applied(), undo: { undo: vi.fn() } } as never as StoreResult
    const { model } = makeValidatedModel([undoable, undoable])
    const toasts: { readonly title: string; readonly action?: string | undefined }[] = []
    let ops!: ReturnType<typeof useDo>
    const Harness = () => { ops = useDo(); return null }
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}><Harness /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    await Promise.all([
      ops.remove(['CAN-1']),
      ops.act(() => ({ action: 'updateProject', input: { id: 'launch', patch: { health: 'on' } } })),
    ])
    expect(toasts).toHaveLength(1)
    expect(toasts[0]?.action).toBeUndefined()
  })
})
