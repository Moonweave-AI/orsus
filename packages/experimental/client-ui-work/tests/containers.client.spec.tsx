// @vitest-environment jsdom
/** Containers request kinds, run actions, and turn results into notices with undo. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CalendarContainer, ProjectsContainer } from '../src/client/containers.tsx'
import { block, containerProps, milestone, project, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (undo?: () => Promise<{ ok: boolean }>) => ({ ok: true, value: null, id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }) })

function projects() {
  const props = containerProps({ project: ready([project()]), task: ready([task()]) })
  const view = render(<ProjectsContainer {...props} />)
  return { props, view }
}

describe('ProjectsContainer', () => {
  it('requests the kinds and shows the tasks', () => {
    const { props } = projects()
    expect(props.load).toHaveBeenCalledWith('project')
    expect(props.load).toHaveBeenCalledWith('task')
    expect(screen.getByText('Write copy')).toBeTruthy()
  })

  it('shows loading while a kind loads and error with a retry when one fails', () => {
    const loading = containerProps({ project: { items: [], status: 'loading' }, task: ready([]) })
    const view = render(<ProjectsContainer {...loading} />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    const failed = containerProps({ project: { items: [], status: 'error' }, task: ready([]) })
    view.rerender(<ProjectsContainer {...failed} />)
    fireEvent.click(screen.getByText('Try again'))
    expect(failed.refetch).toHaveBeenCalled()
  })

  it('deletes with an undo that reports its outcome', async () => {
    const { props } = projects()
    const undo = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false })
    props.act.mockResolvedValue(applied(undo))
    fireEvent.click(screen.getByLabelText('Delete Write copy'))
    await waitFor(() => { expect(screen.getByText('Task deleted')).toBeTruthy() })
    expect(props.act).toHaveBeenCalledWith('deleteTask', { id: 'CAN-1' })
    fireEvent.click(screen.getByText('Undo'))
    await waitFor(() => { expect(screen.getByText('Change undone')).toBeTruthy() })
    fireEvent.click(screen.getByLabelText('Delete Write copy'))
    await waitFor(() => { expect(screen.getByText('Task deleted')).toBeTruthy() })
    fireEvent.click(screen.getByText('Undo'))
    await waitFor(() => { expect(screen.getByText('The change was not applied.')).toBeTruthy() })
  })

  it('reports refusals and bindings, and creates through actions', async () => {
    const { props } = projects()
    props.act.mockResolvedValueOnce({ ok: false, status: 'in-use', bindings: [{}, {}] }).mockResolvedValueOnce({ ok: false, status: 'refused' })
      .mockResolvedValue(applied())
    fireEvent.click(screen.getByLabelText('Delete Write copy'))
    await waitFor(() => { expect(screen.getByText('2 linked items would be affected.')).toBeTruthy() })
    fireEvent.click(screen.getByLabelText('Delete Write copy'))
    await waitFor(() => { expect(screen.getByText('The change was not applied.')).toBeTruthy() })
    const input = screen.getByLabelText('Task title')
    fireEvent.change(input, { target: { value: 'Ship' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createTask', { title: 'Ship', project: 'launch' }) })
    await waitFor(() => { expect(screen.queryByText('Undo')).toBeNull() })
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))
    fireEvent.click(screen.getByLabelText('Delete Launch'))
    expect(props.act).toHaveBeenCalledWith('deleteProject', { id: 'launch' })
    const name = screen.getByLabelText('Project name')
    fireEvent.change(name, { target: { value: 'Next' } })
    fireEvent.submit(name.closest('form') as HTMLFormElement)
    expect(props.act).toHaveBeenCalledWith('createProject', { name: 'Next' })
  })
})

describe('CalendarContainer', () => {
  const kinds = { block: ready([block()]), task: ready([task({ due: TODAY })]), milestone: ready([milestone()]) }

  it('shows the week and navigates by week and month', () => {
    render(<CalendarContainer {...containerProps(kinds)} />)
    const heading = (): string => screen.getByRole('heading', { level: 2 }).textContent ?? ''
    expect(heading()).toBe('December 14, 2026')
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('December 21, 2026')
    fireEvent.click(screen.getByText('Today'))
    expect(heading()).toBe('December 14, 2026')
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('January 2027')
  })

  it('creates and deletes blocks and retries a failed load', async () => {
    const props = containerProps(kinds)
    const view = render(<CalendarContainer {...props} />)
    props.act.mockResolvedValue(applied())
    fireEvent.click(screen.getByLabelText('Delete Focus time'))
    await waitFor(() => { expect(screen.getByText('Block deleted')).toBeTruthy() })
    expect(props.act).toHaveBeenCalledWith('deleteBlock', { id: 'b1' })
    const title = screen.getByLabelText('Block title')
    fireEvent.change(title, { target: { value: 'Plan' } })
    fireEvent.submit(title.closest('form') as HTMLFormElement)
    expect(props.act).toHaveBeenCalledWith('createBlock', { title: 'Plan', day: TODAY, from: 9, to: 10, kind: 'focus' })
    const failed = containerProps({ block: { items: [], status: 'error' } })
    view.rerender(<CalendarContainer {...failed} />)
    fireEvent.click(screen.getByText('Try again'))
    expect(failed.refetch).toHaveBeenCalled()
  })
})

describe('containers before any kind is cached', () => {
  it('render the loading state', () => {
    for (const Container of [ProjectsContainer, CalendarContainer]) {
      render(<Container {...containerProps({})} />)
      expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
      cleanup()
    }
  })
})
