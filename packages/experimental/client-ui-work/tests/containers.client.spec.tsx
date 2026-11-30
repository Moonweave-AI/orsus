// @vitest-environment jsdom
/** Containers request kinds, run actions, and turn results into notices with undo. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CalendarContainer, ProjectsContainer } from '../src/client/containers.tsx'
import { block, containerProps, milestone, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (undo?: () => Promise<{ ok: boolean }>) => ({ ok: true, value: null, id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }) })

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
