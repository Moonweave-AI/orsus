// @vitest-environment jsdom
/** Deep branch coverage for ManageLabels, Labels, Flows, ImportExport, and Dialogs. */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import {
  CancelTaskDialog, CommitField, DateField, ManageViewsDialog, MilestonesDialog, ProjectDialog, SaveViewDialog, TrashDialog,
} from '../src/client/projects/Dialogs.tsx'
import { DeleteTaskDialog, NewProjectDialog, NewTaskDialog, taskMenuItems } from '../src/client/projects/Flows.tsx'
import { ExportDialog, ImportDialog, MAX_IMPORT, parseCsv } from '../src/client/projects/ImportExport.tsx'
import { LABEL_MAX, LabelPicker } from '../src/client/projects/Labels.tsx'
import { LabelChip, ManageLabelsDialog } from '../src/client/projects/ManageLabels.tsx'
import { WorkProvider, buildModel, type WorkModel } from '../src/client/projects/model.tsx'
import { milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never
const okRes = (value: unknown = 'id-1') => ({ ok: true as const, value, id: 'a1', patches: [] })

function makeModel<R = Mock<() => Promise<ReturnType<typeof okRes>>>>(
  extraKinds: Record<string, { items: readonly unknown[]; status: 'ready' }> = {},
  run: R = vi.fn(async () => okRes()) as R,
): { model: WorkModel; run: R } {
  const state = stateOf({
    project: ready([project({ lead: 'alice', members: ['alice'] }), project({ id: id('p2'), name: 'Docs', lead: null, members: [] })]),
    task: ready([
      task({ id: id('CAN-1'), title: 'Existing', labels: ['bug'], assignee: 'atlas', subs: [{ title: 's1', done: false }] }),
      task({ id: id('CAN-2'), title: 'Blocked', blockedBy: ['CAN-1'], status: 'done', labels: ['unknown-lbl'], due: null }),
    ]),
    label: ready([{ id: id('bug'), rev: 1, name: 'Bug', color: 'var(--dsw-cat-rose)' }, { id: id('ui'), rev: 1, name: 'UI', color: 'var(--dsw-cat-sky)' }]),
    milestone: ready([milestone({ id: id('m1'), at: TODAY + 5 }), milestone({ id: id('m2'), title: 'Early', at: TODAY + 1 })]),
    view: ready([
      { id: id('v1'), rev: 1, name: 'Mine', owner: 'alice', filters: { label: ['bug'] } },
      { id: id('v2'), rev: 1, name: 'Other', owner: 'alice' },
    ]),
    person: ready([
      { id: 'alice', kind: 'human', name: 'Alice', status: 'active', self: true },
      { id: 'bob', kind: 'human', name: 'Bob', status: 'active' },
      { id: 'atlas', kind: 'agent', name: 'Atlas', status: 'active' },
    ]),
    ...extraKinds,
  })
  const model = buildModel(state, TODAY, run as never, t, 'en', { activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never })
  return { model, run }
}

describe('ManageLabels & LabelPicker', () => {
  it('covers LabelChip and ManageLabelsDialog validation, search, rename errors, and delete counts', async () => {
    const run = vi.fn(async () => okRes())
    const { model } = makeModel({}, run)
    const onShow = vi.fn(); const onClose = vi.fn()
    const view = render(
      <WorkProvider model={model}>
        <LabelChip id="bug" />
        <LabelChip id="missing" />
        <ManageLabelsDialog onClose={onClose} onShow={onShow} />
      </WorkProvider>,
    )
    // Too long label name -> local error (also non-Enter key in input)
    const newInput = screen.getByLabelText('New label name')
    fireEvent.keyDown(newInput, { key: 'a' })
    fireEvent.change(newInput, { target: { value: 'a'.repeat(LABEL_MAX + 1) } })
    fireEvent.keyDown(newInput, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    // Invalid label.create response
    run.mockResolvedValueOnce({ ok: false, status: 'invalid' } as never)
    fireEvent.change(newInput, { target: { value: 'Bad' } })
    fireEvent.keyDown(newInput, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toBeTruthy()
    // Color popover close via Escape
    fireEvent.click(screen.getAllByLabelText('Change color')[0] as HTMLElement)
    fireEvent.keyDown(document, { key: 'Escape' })
    // Rename: unchanged blur, Escape revert, Enter blur with invalid & refused responses
    const rowInput = screen.getAllByLabelText('Label name')[0] as HTMLElement
    fireEvent.blur(rowInput)
    fireEvent.change(rowInput, { target: { value: 'Temp' } })
    fireEvent.keyDown(rowInput, { key: 'Escape' })
    expect((rowInput as HTMLInputElement).value).toBe('Bug')
    run.mockResolvedValueOnce({ ok: false, status: 'invalid' } as never)
    fireEvent.change(rowInput, { target: { value: 'BadRename' } })
    fireEvent.keyDown(rowInput, { key: 'Enter' })
    fireEvent.blur(rowInput)
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0)
    run.mockResolvedValueOnce({ ok: false, status: 'refused' } as never)
    fireEvent.change(rowInput, { target: { value: 'RefusedRename' } })
    fireEvent.blur(rowInput)
    await waitFor(() => { expect((rowInput as HTMLInputElement).value).toBe('Bug') })
    // Show tasks using label
    fireEvent.click(screen.getByRole('button', { name: '1 task' }))
    expect(onShow).toHaveBeenCalledWith('bug')
    // Toggle merge open & closed, delete confirm open & cancel for uses>0+views>0 and uses===0
    const mergeBtns = screen.getAllByLabelText('Merge into another label')
    fireEvent.click(mergeBtns[0] as HTMLElement)
    fireEvent.click(mergeBtns[0] as HTMLElement)
    const delBtns = screen.getAllByLabelText('Delete label')
    fireEvent.click(delBtns[0] as HTMLElement)
    expect(screen.getByText(/1 tasks and 1/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(delBtns[1] as HTMLElement)
    expect(screen.getByText(/Not used by any task/i)).toBeTruthy()
    // Click delete button again while confirming (closes confirming)
    fireEvent.click(delBtns[1] as HTMLElement)
    // Search with no matches
    fireEvent.change(screen.getByLabelText('Search labels'), { target: { value: 'zzzz' } })
    expect(screen.getByText(/No labels match/i)).toBeTruthy()
    // Merge label on task+view that ALSO has another label (covers k !== x.id), and delete label with uses>0, views===0
    const { model: multiM } = makeModel({
      task: ready([task({ id: id('CAN-1'), labels: ['bug', 'ui'] })]),
      view: ready([
        { id: id('v1'), rev: 1, name: 'V1', owner: 'alice', filters: { label: ['bug', 'ui'] } },
        { id: id('v2'), rev: 1, name: 'V2', owner: 'alice' },
      ]),
    }, run)
    view.rerender(<WorkProvider model={multiM}><ManageLabelsDialog key="multi" onClose={onClose} onShow={onShow} /></WorkProvider>)
    fireEvent.click(screen.getAllByLabelText('Merge into another label')[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'UI' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'label.delete' }), false) })
    const { model: noViewM } = makeModel({ view: ready([]) }, run)
    view.rerender(<WorkProvider model={noViewM}><ManageLabelsDialog key="noview" onClose={onClose} onShow={onShow} /></WorkProvider>)
    fireEvent.click(screen.getAllByLabelText('Delete label')[0] as HTMLElement)
    expect(screen.getByText(/Used by 1 task/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // Render with 0 labels
    const { model: emptyM } = makeModel({ label: ready([]) })
    view.rerender(<WorkProvider model={emptyM}><ManageLabelsDialog key="empty" onClose={onClose} onShow={onShow} /></WorkProvider>)
    expect(screen.getByText(/No labels yet/i)).toBeTruthy()
  })

  it('covers LabelPicker search, Enter shortcuts, create error, too-long, onManage, and readOnly', async () => {
    const run = vi.fn(async () => okRes('lbl-new'))
    const { model } = makeModel({}, run)
    const onChange = vi.fn(); const onManage = vi.fn()
    const view = render(
      <WorkProvider model={model}>
        <LabelPicker value={['bug']} onChange={onChange} onManage={onManage}
          trigger={({ ref, onClick }) => <button ref={ref} type="button" onClick={onClick}>PickLabels</button>} />
      </WorkProvider>,
    )
    // Open and close via trigger
    fireEvent.click(screen.getByRole('button', { name: 'PickLabels' }))
    fireEvent.click(screen.getByRole('button', { name: 'PickLabels' }))
    fireEvent.click(screen.getByRole('button', { name: 'PickLabels' }))
    const input = screen.getByLabelText('Search or create a label')
    // Non-Enter key ignored, and Enter with empty q + 2 labels (only === undefined)
    fireEvent.keyDown(input, { key: 'a' })
    fireEvent.keyDown(input, { key: 'Enter' })
    // Exact match + Enter toggles it off
    fireEvent.change(input, { target: { value: 'Bug' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith([])
    // Single partial match + Enter toggles it
    fireEvent.change(input, { target: { value: 'I' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['bug', 'ui'])
    // Too-long text shows alert
    fireEvent.change(input, { target: { value: 'x'.repeat(LABEL_MAX + 1) } })
    expect(screen.getByRole('alert')).toBeTruthy()
    // Create via Enter (success)
    fireEvent.change(input, { target: { value: 'Fresh' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => { expect(onChange).toHaveBeenCalledWith(['bug', 'lbl-new']) })
    // Create via click (invalid error, refused error, and ok with non-string value)
    run.mockResolvedValueOnce({ ok: false, status: 'invalid' } as never)
    fireEvent.change(input, { target: { value: 'InvalidLbl' } })
    fireEvent.click(screen.getByRole('option', { name: /Create label/ }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    run.mockResolvedValueOnce({ ok: false, status: 'refused' } as never)
    fireEvent.click(screen.getByRole('option', { name: /Create label/ }))
    run.mockResolvedValueOnce(okRes(123))
    fireEvent.click(screen.getByRole('option', { name: /Create label/ }))
    // Click option directly & click Manage labels
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('option', { name: /UI/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage labels…' }))
    expect(onManage).toHaveBeenCalled()
    // Empty labels + readOnly
    const { model: emptyM } = makeModel({ label: ready([]) })
    view.rerender(
      <WorkProvider model={emptyM}>
        <LabelPicker value={[]} onChange={onChange} readOnly
          trigger={({ ref, onClick }) => <button ref={ref} type="button" onClick={onClick}>PickRO</button>} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'PickRO' }))
    expect(screen.getByText(/No labels yet/i)).toBeTruthy()
  })
})

describe('Flows: NewTaskDialog, NewProjectDialog, taskMenuItems, DeleteTaskDialog', () => {
  it('covers NewTaskDialog duplicate confirm, createMore, desc, pills, and agent hint', () => {
    const { model } = makeModel()
    const onCreate = vi.fn(); const onClose = vi.fn()
    render(<WorkProvider model={model}><NewTaskDialog onCreate={onCreate} onClose={onClose} preset={{ prio: 1, labels: ['bug'] }} /></WorkProvider>)
    const dialog = screen.getByRole('dialog')
    const [titleBox, descBox] = within(dialog).getAllByRole('textbox')
    // Duplicate title: first click warns, second creates
    fireEvent.change(titleBox as HTMLElement, { target: { value: 'Existing' } })
    fireEvent.change(descBox as HTMLElement, { target: { value: 'Some desc' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create task/ }))
    expect(onCreate).not.toHaveBeenCalled()
    // Toggle Create more and pick agent assignee + labels
    fireEvent.click(within(dialog).getByRole('switch'))
    fireEvent.click(within(dialog).getByRole('button', { name: /Assignee/ }))
    fireEvent.click(screen.getByRole('option', { name: /Atlas/ }))
    expect(within(dialog).getByText(/starts only after/i)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /Labels/ }))
    fireEvent.click(screen.getByRole('option', { name: /UI/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create task/ }))
    expect(onCreate).toHaveBeenCalledWith('Existing', expect.objectContaining({ desc: ['Some desc', 'Some desc'], assignee: 'atlas' }), true)
    expect(onClose).not.toHaveBeenCalled()
    // Render NewTaskDialog with 0 active projects
    const { model: noProjM } = makeModel({ project: ready([]) })
    cleanup()
    render(<WorkProvider model={noProjM}><NewTaskDialog onCreate={onCreate} onClose={onClose} /></WorkProvider>)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('selects the first project once the projects load behind an open dialog', async () => {
    const run = vi.fn(async () => okRes())
    const before = makeModel({ project: ready([]), milestone: ready([]) }, run).model
    const after = makeModel({}, run).model
    const onCreate = vi.fn(); const onClose = vi.fn()
    const task = render(<WorkProvider model={before}><NewTaskDialog onCreate={onCreate} onClose={onClose} /></WorkProvider>)
    task.rerender(<WorkProvider model={after}><NewTaskDialog onCreate={onCreate} onClose={onClose} /></WorkProvider>)
    const [title] = within(screen.getByRole('dialog')).getAllByRole('textbox')
    fireEvent.change(title as HTMLElement, { target: { value: 'Opened early' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create task/ }))
    expect(onCreate).toHaveBeenCalledWith('Opened early', expect.objectContaining({ project: 'launch' }), false)
    cleanup()
    const dates = render(<WorkProvider model={before}><MilestonesDialog project="" onClose={onClose} /></WorkProvider>)
    dates.rerender(<WorkProvider model={after}><MilestonesDialog project="" onClose={onClose} /></WorkProvider>)
    expect(screen.getAllByLabelText('Milestone name')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('New milestone name'), { target: { value: 'GA' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => { expect(run).toHaveBeenCalled() })
    expect(run.mock.calls[0]).toMatchObject([{ action: 'createMilestone', input: { project: 'launch', title: 'GA' } }, false])
  })

  it('covers NewProjectDialog fallback actor, validation, lead/team pickers, and submit', () => {
    const { model } = makeModel({ person: ready([]), project: ready([project({ lead: null, members: [] })]), task: ready([]) })
    const onCreate = vi.fn(); const onClose = vi.fn()
    render(<WorkProvider model={model}><NewProjectDialog onCreate={onCreate} onClose={onClose} /></WorkProvider>)
    const dialog = screen.getByRole('dialog')
    const [titleBox, descBox] = within(dialog).getAllByRole('textbox')
    // Duplicate name error
    fireEvent.change(titleBox as HTMLElement, { target: { value: 'Launch' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create project/ }))
    expect(onCreate).not.toHaveBeenCalled()
    // Empty name error
    fireEvent.change(titleBox as HTMLElement, { target: { value: '' } })
    expect(within(dialog).getByText(/needs a name/i)).toBeTruthy()
    // Pick lead & team & submit with description
    fireEvent.click(within(dialog).getByRole('button', { name: /Lead/ }))
    fireEvent.click(screen.getByRole('option', { name: /You/i }))
    fireEvent.click(within(dialog).getByRole('button', { name: /Team/ }))
    fireEvent.click(screen.getByRole('option', { name: /You/i }))
    fireEvent.change(titleBox as HTMLElement, { target: { value: 'Alpha' } })
    fireEvent.change(descBox as HTMLElement, { target: { value: 'Desc' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create project/ }))
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ name: 'Alpha', description: 'Desc' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('covers taskMenuItems callbacks and DeleteTaskDialog empty & multi-task cases', () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const { model } = makeModel()
    const patch = vi.fn(); const archive = vi.fn(); const cancel = vi.fn()
    const ctx = { t, fmt: (n: number) => `D${n}`, people: model.people, projects: model.projects, name: (p?: { name: [string, string] }) => p?.name[0] ?? '', labels: model.labels, personOf: (x: string | null) => model.people.find(p => p.id === x) }
    const menuOps = { patch, open: vi.fn(), run: vi.fn(), del: vi.fn(), dup: vi.fn(), cancel, manageLabels: vi.fn() }
    const entries = taskMenuItems(model.tasks[0]!, menuOps, ctx)
    const statusSub = entries.find(e => e.type === 'submenu' && e.id === 'status')
    if (statusSub?.type === 'submenu') {
      const first = statusSub.items[0]
      if (first && 'onSelect' in first) first.onSelect?.()
    }
    const labelSub = entries.find(e => e.type === 'submenu' && e.id === 'labels')
    if (labelSub?.type === 'submenu') {
      for (const item of labelSub.items) if ('onSelect' in item) item.onSelect?.()
    }
    const linkItem = entries.find(e => 'id' in e && e.id === 'link')
    if (linkItem && 'onSelect' in linkItem) linkItem.onSelect?.()
    expect(writeText).toHaveBeenCalledWith('CAN-1')
    expect(patch).toHaveBeenCalled()
    const doneEntries = taskMenuItems(model.tasks[1]!, { patch, open: vi.fn(), run: vi.fn(), del: vi.fn(), dup: vi.fn(), archive }, ctx)
    expect(doneEntries.some(e => 'id' in e && e.id === 'archive')).toBe(true)
    // DeleteTaskDialog empty and multi-task
    const onConfirm = vi.fn(); const onClose = vi.fn()
    const view = render(<WorkProvider model={model}><DeleteTaskDialog tasks={[]} onConfirm={onConfirm} onClose={onClose} /></WorkProvider>)
    expect(view.container.innerHTML).toBe('')
    view.rerender(<WorkProvider model={model}><DeleteTaskDialog tasks={[model.tasks[0]!, { ...model.tasks[0]!, id: 'CAN-9' }]} onConfirm={onConfirm} onClose={onClose} /></WorkProvider>)
    expect(screen.getByText(/CAN-2/)).toBeTruthy()
    expect(screen.getByText(/sub-task/i)).toBeTruthy()
  })
})

describe('ImportExport & Dialogs', () => {
  it('covers parseCsv edge cases, ExportDialog empty/copy/download/toggle, and ImportDialog file/limit/toggles', async () => {
    expect(parseCsv('a,b\r\n"c""d","e,f"\r\n\r\n')).toEqual([['a', 'b'], ['c"d', 'e,f']])
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      const { model, run } = makeModel()
      const many = Array.from({ length: 6 }, (_, i) => ({ ...model.tasks[i % 2]!, id: `T-${i}`, title: [i === 0 ? 'Fix, "now"' : `Task ${i}`, ''] as [string, string] }))
      const onClose = vi.fn()
      const view = render(<WorkProvider model={model}><ExportDialog tasks={[]} onClose={onClose} /></WorkProvider>)
      expect(screen.getByText(/No tasks in the current/i)).toBeTruthy()
      // Cmd+Enter with 0 tasks -> no-op
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
      view.rerender(<WorkProvider model={model}><ExportDialog tasks={many} onClose={onClose} /></WorkProvider>)
      expect(screen.getByLabelText('Preview').textContent).toContain('…')
      // Toggle column off & back on, copy (success + rejected), Cmd+Enter submit, download
      fireEvent.click(screen.getByRole('button', { name: 'id' }))
      fireEvent.click(screen.getByRole('button', { name: 'id' }))
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      writeText.mockRejectedValueOnce(new Error('denied'))
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(writeText).toHaveBeenCalled()
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
      fireEvent.click(screen.getByRole('button', { name: 'Download' }))
      expect(onClose).toHaveBeenCalled()
      // ImportDialog: Cmd+Enter when empty, commas-only CSV, short row, non-string label.create, Cmd+Enter when valid
      view.rerender(<WorkProvider model={model}><ImportDialog onClose={vi.fn()} /></WorkProvider>)
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
      fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: ',,,' } })
      fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: 'a,title,status\nx' } })
      fireEvent.click(screen.getByRole('button', { name: /Choose a CSV file/ }))
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
      fireEvent.change(fileInput, { target: { files: [] } })
      const big = { size: 3_000_000, text: async () => '' }
      fireEvent.change(fileInput, { target: { files: [big] } })
      expect(screen.getByRole('alert')).toBeTruthy()
      const small = { size: 50, text: async () => 'title,status,due,labels\nFromFile,In progress,2026-99-99,NewLbl\nGoodOne,todo,2026-12-10,NewLbl' }
      fireEvent.change(fileInput, { target: { files: [small] } })
      expect(await screen.findByText(/Row 2:/)).toBeTruthy()
      run.mockResolvedValueOnce(okRes(999))
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
      await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'label.create' }), false) })
      // Toggle switches off and import
      const switches = screen.getAllByRole('switch')
      for (const sw of switches) fireEvent.click(sw)
      fireEvent.click(screen.getByRole('button', { name: /Import 1 tasks/ }))
      // Too many rows
      const manyCsv = ['title', ...Array.from({ length: MAX_IMPORT + 1 }, (_, i) => `R${i}`)].join('\n')
      fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: manyCsv } })
      expect(screen.getByText(/At most 500 rows/i)).toBeTruthy()
    } finally {
      createObjectURL.mockRestore()
      clickSpy.mockRestore()
    }
  })

  it('covers CommitField, DateField, SaveView, ManageViews, Milestones, Trash, Cancel, and ProjectDialog branches', async () => {
    const run = vi.fn(async () => okRes(123))
    const { model } = makeModel({}, run)
    const onCommit = vi.fn(); const onDate = vi.fn()
    const view = render(
      <WorkProvider model={model}>
        <CommitField value="A" label="CF" onCommit={onCommit} />
        <DateField days={0} label="DF" onChange={onDate} />
      </WorkProvider>,
    )
    const cf = screen.getByLabelText('CF')
    fireEvent.blur(cf)
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(cf, { target: { value: 'B' } })
    fireEvent.keyDown(cf, { key: 'Escape' })
    expect((cf as HTMLInputElement).value).toBe('A')
    fireEvent.change(cf, { target: { value: 'C' } })
    fireEvent.keyDown(cf, { key: 'Enter' })
    fireEvent.blur(cf)
    expect(onCommit).toHaveBeenCalledWith('C')
    view.rerender(<WorkProvider model={model}><CommitField value="D" label="CF" onCommit={onCommit} /><DateField days={0} label="DF" onChange={onDate} /></WorkProvider>)
    expect(screen.getByLabelText<HTMLInputElement>('CF').value).toBe('D')
    const date = screen.getByLabelText<HTMLInputElement>('DF')
    fireEvent.change(date, { target: { value: '' } })
    expect(onDate).not.toHaveBeenCalled()
    fireEvent.change(date, { target: { value: date.value.replace(/\d\d$/, '28') } })
    expect(onDate).toHaveBeenCalledOnce()
    // SaveViewDialog duplicate error + Cmd+Enter (empty and non-empty) + non-string value
    view.rerender(<WorkProvider model={model}><SaveViewDialog draft={{ view: 'list', by: 'status', filters: {}, q: '' }} onClose={vi.fn()} onSaved={vi.fn()} /></WorkProvider>)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'FreshView' } })
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Enter', metaKey: true })
    // ManageViewsDialog empty + duplicate rename + view with group duplicate + minimal view duplicate
    const { model: noViews } = makeModel({ view: ready([]) })
    view.rerender(<WorkProvider model={noViews}><ManageViewsDialog onClose={vi.fn()} /></WorkProvider>)
    expect(screen.getByText(/No saved views yet/i)).toBeTruthy()
    const { model: groupViews } = makeModel({
      view: ready([
        { id: id('v1'), rev: 1, name: 'Mine', owner: 'alice', group: 'status', filters: { label: ['bug'] } },
        { id: id('v2'), rev: 1, name: 'Other', owner: 'alice' },
      ]),
    }, run)
    view.rerender(<WorkProvider model={groupViews}><ManageViewsDialog onClose={vi.fn()} /></WorkProvider>)
    const vFields = screen.getAllByLabelText('View name')
    fireEvent.change(vFields[0] as HTMLElement, { target: { value: 'Other' } })
    fireEvent.blur(vFields[0] as HTMLElement)
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(vFields[0] as HTMLElement, { target: { value: 'Mine ' } })
    fireEvent.blur(vFields[0] as HTMLElement)
    fireEvent.click(screen.getAllByLabelText('Duplicate view')[0] as HTMLElement)
    fireEvent.click(screen.getAllByLabelText('Duplicate view')[1] as HTMLElement)
    // MilestonesDialog empty name error, non-Enter key, Enter key, empty milestone rename blur, switch to empty project
    view.rerender(<WorkProvider model={model}><MilestonesDialog project="launch" onClose={vi.fn()} /></WorkProvider>)
    const msInput = screen.getByLabelText('New milestone name')
    fireEvent.keyDown(msInput, { key: 'a' })
    fireEvent.keyDown(msInput, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    const msName = screen.getAllByLabelText('Milestone name')[0] as HTMLElement
    fireEvent.change(msName, { target: { value: '   ' } })
    fireEvent.blur(msName)
    fireEvent.click(screen.getByRole('button', { name: 'Docs' }))
    expect(screen.getByText(/no milestones/i)).toBeTruthy()
    // TrashDialog empty + cancel empty-trash confirm
    view.rerender(<WorkProvider model={model}><TrashDialog onClose={vi.fn()} /></WorkProvider>)
    expect(screen.getByText(/trash is empty/i)).toBeTruthy()
    const { model: trashM } = makeModel({ task: ready([task({ id: id('T-1'), trashed: true })]) })
    view.rerender(<WorkProvider model={trashM}><TrashDialog onClose={vi.fn()} /></WorkProvider>)
    fireEvent.click(screen.getByText('Empty trash…'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // CancelTaskDialog multi-task
    view.rerender(
      <WorkProvider model={model}>
        <CancelTaskDialog tasks={[model.tasks[0]!, model.tasks[1]!]} onClose={vi.fn()} />
      </WorkProvider>,
    )
    expect(screen.getByText(/CAN-1, CAN-2/)).toBeTruthy()
    // ProjectDialog: save unchanged (Cmd+Enter & Ctrl+Enter), lead/members, invalid & refused rename, unarchive, cancel delete
    const onCloseProj = vi.fn()
    view.rerender(<WorkProvider model={model}><ProjectDialog project={model.projects[0]!} onClose={onCloseProj} /></WorkProvider>)
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    expect(onCloseProj).toHaveBeenCalledTimes(2)
    // Change lead to No lead and toggle member, then save
    fireEvent.click(screen.getByLabelText('Lead'))
    fireEvent.click(screen.getByRole('option', { name: 'No lead' }))
    fireEvent.click(screen.getByRole('button', { name: /Members/i }))
    fireEvent.click(screen.getByRole('option', { name: /Bob/ }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /Save/ }))
    await waitFor(() => { expect(onCloseProj).toHaveBeenCalledTimes(3) })
    // Change lead to Bob and test invalid + refused rename
    fireEvent.click(screen.getByLabelText('Lead'))
    fireEvent.click(screen.getAllByRole('option', { name: /Bob/ }).at(-1) as HTMLElement)
    run.mockResolvedValueOnce({ ok: false, status: 'invalid' } as never)
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Docs' } })
    fireEvent.click(screen.getByRole('button', { name: /Save/ }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    run.mockResolvedValueOnce({ ok: false, status: 'refused' } as never)
    fireEvent.click(screen.getByRole('button', { name: /Save/ }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'renameProject' }), false) })
    fireEvent.click(screen.getByText('Delete…'))
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' }).at(-1) as HTMLElement)
    // Archived project -> Unarchive
    const archProj = { ...model.projects[0]!, status: 'archived' as const }
    view.rerender(<WorkProvider model={model}><ProjectDialog key="arch" project={archProj} onClose={vi.fn()} /></WorkProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'restoreProject' }), false) })
  })
})

describe('dialog goal link and Done footers', () => {
  it('saves the linked goal chosen in the project dialog', async () => {
    const { model, run } = makeModel({ goal: ready([{ id: id('g1'), rev: 1, title: 'Ship v1', projects: [] }]) })
    render(<WorkProvider model={model}><ProjectDialog project={model.projects[0]!} onClose={vi.fn()} /></WorkProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Linked goal' }))
    fireEvent.click(screen.getByRole('option', { name: 'Ship v1' }))
    fireEvent.click(screen.getByRole('button', { name: /Save/ }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith(expect.objectContaining({
        action: 'updateProject', input: { id: model.projects[0]!.id, patch: { goalId: 'g1' } },
      }), false)
    })
  })

  it('closes ManageViews and Milestones from their Done button', () => {
    const { model } = makeModel()
    const onViews = vi.fn(); const onMilestones = vi.fn()
    const view = render(<WorkProvider model={model}><ManageViewsDialog onClose={onViews} /></WorkProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onViews).toHaveBeenCalledOnce()
    view.rerender(<WorkProvider model={model}><MilestonesDialog project="launch" onClose={onMilestones} /></WorkProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onMilestones).toHaveBeenCalledOnce()
  })
})

describe('CSV export round trip', () => {
  it('writes member and project ids and imports them back with owner, labels and date', async () => {
    const run = vi.fn(async () => okRes('made'))
    const { model } = makeModel({}, run)
    const source = model.tasks[0]!
    const task = { ...source, title: ['Round trip', 'Round trip'] as typeof source.title, status: 'todo' as const, assignee: model.people[0]!.id, project: model.projects[0]!.id, labels: [model.labels[0]!.id], due: 3 }
    render(<WorkProvider model={model}><ExportDialog tasks={[task]} onClose={vi.fn()} /></WorkProvider>)
    const csv = screen.getByLabelText('Preview').textContent
    expect(csv).toContain(`,${model.people[0]!.id},${model.projects[0]!.id},${model.labels[0]!.name[0]},`)
    cleanup()
    render(<WorkProvider model={model}><ImportDialog onClose={vi.fn()} /></WorkProvider>)
    fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: csv } })
    fireEvent.click(screen.getByRole('button', { name: /^Import 1/ }))
    await waitFor(() => { expect(run).toHaveBeenCalled() })
    expect(JSON.stringify(run.mock.calls)).toContain(`"assignee":"${model.people[0]!.id}"`)
    expect(JSON.stringify(run.mock.calls)).toContain(`"labels":["${model.labels[0]!.id}"]`)
    expect(JSON.stringify(run.mock.calls)).toContain('"due":')
    cleanup()
    render(<WorkProvider model={model}><ExportDialog tasks={[{ ...model.tasks[0]!, assignee: 'departed', project: 'removed' }]} onClose={vi.fn()} /></WorkProvider>)
    expect(screen.getByLabelText('Preview').textContent).not.toContain('departed')
  })
})

describe('CommitField closed without a blur', () => {
  it('stores the typed text once, and nothing after it was typed back or escaped', () => {
    const onCommit = vi.fn()
    const open = () => render(<CommitField value="Mine" label="Name" onCommit={onCommit} />)
    const type = (value: string): void => { fireEvent.change(screen.getByLabelText('Name'), { target: { value } }) }
    const first = open()
    type('Theirs')
    first.unmount()
    expect(onCommit.mock.calls).toEqual([['Theirs']])
    onCommit.mockClear()
    const reverted = open()
    type('Theirs')
    type('Mine')
    reverted.unmount()
    const escaped = open()
    type('Theirs')
    fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' })
    escaped.unmount()
    const replaced = open()
    type('Theirs')
    replaced.rerender(<CommitField value="Renamed" label="Name" onCommit={onCommit} />)
    replaced.unmount()
    expect(onCommit).not.toHaveBeenCalled()
  })
})

describe('formula-like text in CSV', () => {
  it('is written guarded and imported as it was', async () => {
    const { model, run } = makeModel()
    const tasks = [{ ...model.tasks[0]!, title: ['=1+1', '=1+1'] as [string, string] }]
    const view = render(<WorkProvider model={model}><ExportDialog tasks={tasks} onClose={vi.fn()} /></WorkProvider>)
    expect(screen.getByLabelText('Preview').textContent).toContain("'=1+1")
    view.rerender(<WorkProvider model={model}><ImportDialog onClose={vi.fn()} /></WorkProvider>)
    fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: "title\n'=1+1" } })
    fireEvent.click(screen.getByRole('button', { name: /Import 1 tasks/ }))
    const input: unknown = expect.objectContaining({ title: '=1+1' })
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'createTask', input }), false) })
  })
})

describe('ProjectDialog delete task-move guard and CSV import truthfulness', () => {
  it('aborts deleteProject and displays an error when moving tasks to another project fails', async () => {
    const run = vi.fn(async (call: { action: string }) => {
      if (call.action === 'moveTask') {
        return { ok: false as const, status: 'forbidden' as const, reason: { key: 'act.viewer' } }
      }
      return okRes()
    })
    const { model } = makeModel({}, run)
    const targetProject = model.projects[0]!
    const secondProject = { ...targetProject, id: 'p-dest', name: ['Destination', 'Destination'] as [string, string], status: 'active' as const }
    const richerModel = { ...model, projects: [targetProject, secondProject] }
    const onClose = vi.fn()
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={richerModel}>
          <ProjectDialog project={targetProject} onClose={onClose} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    fireEvent.click(screen.getByRole('button', { name: 'Where tasks go' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Move to "Destination"' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }))

    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'moveTask' }), false) })
    expect(run).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'deleteProject' }), expect.anything())
    expect(onClose).not.toHaveBeenCalled()
    expect((await screen.findByRole('alert')).textContent).toContain('permission')
  })

  it('keeps ImportDialog open when all CSV rows fail and toasts only the succeeded count on partial failure', async () => {
    const toasts: { v?: string; title: string }[] = []
    let attempt = 0
    const run = vi.fn(async (call: { action: string }) => {
      if (call.action === 'createTask') {
        attempt += 1
        if (attempt <= 2) return { ok: false as const, status: 'unavailable' as const, reason: { key: 'workspace.unavailable' }, error: { code: 'offline', message: 'offline' } }
        if (attempt === 3) return okRes('CAN-10')
        return { ok: false as const, status: 'forbidden' as const, reason: { key: 'act.viewer' } }
      }
      return okRes()
    })
    const { model } = makeModel({}, run)
    const onClose = vi.fn()
    render(
      <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
        <WorkProvider model={model}>
          <ImportDialog onClose={onClose} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.change(screen.getByLabelText('CSV content'), { target: { value: 'title\nRow One\nRow Two' } })
    fireEvent.click(screen.getByRole('button', { name: /Import 2 tasks/ }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Cannot reach the workspace') })
    expect(onClose).not.toHaveBeenCalled()
    expect(toasts.some(item => item.title.startsWith('Imported'))).toBe(false)

    // Retry with 1 success + 1 failure -> toasts exact partial counts and closes.
    fireEvent.click(screen.getByRole('button', { name: /Import 2 tasks/ }))
    await waitFor(() => { expect(onClose).toHaveBeenCalledTimes(1) })
    expect(toasts.some(item => item.title === 'Imported 1 tasks, 1 failed')).toBe(true)
  })
})
