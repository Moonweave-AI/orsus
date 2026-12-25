// @vitest-environment jsdom
/** Keys that confirm or cancel an input-method candidate, which Safari reports only as key code 229. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BoardView } from '../src/client/projects/BoardView.tsx'
import { CommitField } from '../src/client/projects/Dialogs.tsx'
import { ListView } from '../src/client/projects/ListView.tsx'
import { ManageLabelsDialog } from '../src/client/projects/ManageLabels.tsx'
import { Subtasks, TaskAttachments, TaskComments } from '../src/client/projects/PeekParts.tsx'
import { WorkProvider, buildModel } from '../src/client/projects/model.tsx'
import { project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const ime = { keyCode: 229 }

function workModel() {
  const run = vi.fn(async () => ({ ok: true as const, value: 'v1', id: 'a1', patches: [] }))
  const state = stateOf({
    project: ready([project()]), task: ready([task()]), label: ready([{ id: 'bug' as never, rev: 1, name: 'Bug' }]),
  })
  const model = buildModel(state, TODAY, run as never, t, 'en', {
    activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never,
  })
  return { model, run }
}
const ops = () => ({ patch: vi.fn(), patchMany: vi.fn(), add: vi.fn(), open: vi.fn() })

describe('input-method keys', () => {
  it.each(['board', 'list'])('neither adds nor closes the new task row of the %s view', (view) => {
    const { model } = workModel()
    const calls = ops()
    const setComposing = vi.fn()
    render(
      <WorkProvider model={model}>
        {view === 'board'
          ? <BoardView tasks={model.tasks} ops={calls} peekId={null} composing="todo" setComposing={setComposing} />
          : <ListView tasks={model.tasks} by="status" ops={calls} peekId={null} sel={new Set()} setSel={vi.fn()}
            composing="todo" setComposing={setComposing} total={1} onManageLabels={vi.fn()} />}
      </WorkProvider>,
    )
    const field = screen.getByLabelText('New task title')
    fireEvent.change(field, { target: { value: 'にほん' } })
    fireEvent.keyDown(field, { key: 'Enter', ...ime })
    fireEvent.keyDown(field, { key: 'Escape', ...ime })
    expect(calls.add).not.toHaveBeenCalled()
    expect(setComposing).not.toHaveBeenCalled()
  })

  it.each(['View name', 'Label name'])('leaves the %s field as typed and focused', (name) => {
    const onCommit = vi.fn()
    const { model, run } = workModel()
    render(
      <WorkProvider model={model}>
        {name === 'View name'
          ? <CommitField value="Mine" label={name} onCommit={onCommit} />
          : <ManageLabelsDialog onClose={vi.fn()} onShow={vi.fn()} />}
      </WorkProvider>,
    )
    const field = screen.getByLabelText<HTMLInputElement>(name)
    field.focus()
    fireEvent.change(field, { target: { value: 'にほん' } })
    fireEvent.keyDown(field, { key: 'Enter', ...ime })
    fireEvent.keyDown(field, { key: 'Escape', ...ime })
    expect(field.value).toBe('にほん')
    expect(document.activeElement).toBe(field)
    expect(onCommit).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })

  it('leaves the sub-task, comment and link drafts open', async () => {
    const { model, run } = workModel()
    render(
      <WorkProvider model={model}>
        <Subtasks task={model.tasks[0]!} />
        <TaskComments task={model.tasks[0]!} />
        <TaskAttachments task={model.tasks[0]!} />
      </WorkProvider>,
    )
    const type = (name: string): void => { fireEvent.change(screen.getByLabelText(name), { target: { value: 'https://にほん' } }) }
    // Typed first: an empty sub-task draft closes when the link field takes focus.
    fireEvent.click(screen.getByRole('button', { name: 'Add sub-task' }))
    type('New sub-task')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
    type('Link')
    type('Comment')
    for (const name of ['New sub-task', 'Comment', 'Link']) {
      const field = screen.getByLabelText(name)
      fireEvent.keyDown(field, { key: 'Enter', metaKey: true, ...ime })
      fireEvent.keyDown(field, { key: 'Escape', ...ime })
      expect(screen.getByLabelText<HTMLInputElement>(name).value).toBe('https://にほん')
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('discards the link draft on Escape and adds the link on Enter', async () => {
    const { model, run } = workModel()
    render(
      <WorkProvider model={model}>
        <TaskAttachments task={model.tasks[0]!} />
      </WorkProvider>,
    )
    const open = async (): Promise<HTMLElement> => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Add link…' }))
      const field = screen.getByLabelText('Link')
      fireEvent.change(field, { target: { value: 'https://example.com/spec' } })
      return field
    }

    const draft = await open()
    fireEvent.keyDown(draft, { key: 'a' })
    expect(screen.getByLabelText<HTMLInputElement>('Link').value).toBe('https://example.com/spec')

    fireEvent.keyDown(draft, { key: 'Escape' })
    expect(screen.queryByLabelText('Link')).toBeNull()
    expect(run).not.toHaveBeenCalled()

    run.mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'offline' } } as never)
    fireEvent.keyDown(await open(), { key: 'Enter' })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>('Link').value).toBe('https://example.com/spec')

    fireEvent.keyDown(screen.getByLabelText('Link'), { key: 'Enter' })
    await waitFor(() => { expect(screen.queryByLabelText('Link')).toBeNull() })
    expect(run).toHaveBeenCalledTimes(2)
  })
})
