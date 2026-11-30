// @vitest-environment jsdom
/** Projects and Calendar pages in Loading, Error, Empty, and Data states, with their handlers. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CalendarPage, type CalendarPageProps } from '../src/client/CalendarPage.tsx'
import { block, milestone, t, task, TODAY } from './support.client.ts'

afterEach(cleanup)

const noop = (): void => {}
function calendarProps(patch: Partial<CalendarPageProps> = {}): CalendarPageProps {
  return {
    state: 'ready', blocks: [block()], tasks: [task({ due: TODAY })], milestones: [milestone({ at: TODAY })], today: TODAY, cursor: TODAY,
    mode: 'week', locale: 'en', t, onMode: noop, onNavigate: noop, onRetry: noop, onCreateBlock: noop, onDeleteBlock: noop, ...patch,
  }
}

describe('CalendarPage', () => {
  it('renders loading, error, and empty states', () => {
    const retry = vi.fn()
    const { rerender } = render(<CalendarPage {...calendarProps({ state: 'loading' })} />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    rerender(<CalendarPage {...calendarProps({ state: 'error', onRetry: retry })} />)
    fireEvent.click(screen.getByText('Try again'))
    expect(retry).toHaveBeenCalled()
    rerender(<CalendarPage {...calendarProps({ blocks: [], tasks: [], milestones: [] })} />)
    expect(screen.getByText('Nothing scheduled')).toBeTruthy()
  })

  it('renders the week grid with blocks, due items, and milestones', () => {
    const del = vi.fn()
    render(<CalendarPage {...calendarProps({
      onDeleteBlock: del, sundayStart: true,
      blocks: [block(), block({ id: 'b2' as never, title: 'Early', from: 6, to: 7, kind: 'run' }), block({ id: 'b3' as never, title: 'Sync', kind: 'meeting', from: 18, to: 22 })],
    })} />)
    expect(screen.getByText('Milestone Beta')).toBeTruthy()
    expect(screen.getByText('Write copy')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Delete Focus time'))
    expect(del).toHaveBeenCalledWith('b1')
  })

  it('renders the month grid with outside days and due items', () => {
    render(<CalendarPage {...calendarProps({
      mode: 'month', blocks: [block(), block({ id: 'b2' as never, day: TODAY - 1 }), block({ id: 'b4' as never, day: TODAY, title: 'Third' }),
        block({ id: 'b5' as never, day: TODAY, title: 'Fourth' }), block({ id: 'b6' as never, day: TODAY, title: 'Fifth' })],
    })} />)
    expect(screen.getAllByText('Beta').length).toBe(1)
    expect(screen.queryByText('Fifth')).toBeNull()
  })

  it('navigates, switches mode, and creates blocks', () => {
    const nav = vi.fn(); const mode = vi.fn(); const create = vi.fn()
    render(<CalendarPage {...calendarProps({ onNavigate: nav, onMode: mode, onCreateBlock: create })} />)
    fireEvent.click(screen.getByLabelText('Previous'))
    fireEvent.click(screen.getByText('Today'))
    fireEvent.click(screen.getByLabelText('Next'))
    expect(nav.mock.calls).toEqual([[-1], [0], [1]])
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    expect(mode).toHaveBeenCalledWith('month')
    const title = screen.getByLabelText('Block title')
    const form = title.closest('form') as HTMLFormElement
    fireEvent.submit(form)
    expect(create).not.toHaveBeenCalled()
    fireEvent.change(title, { target: { value: 'Plan' } })
    for (const kind of ['meeting', 'run', 'focus']) fireEvent.change(screen.getByLabelText('Kind'), { target: { value: kind } })
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '9' } })
    expect(screen.getByRole('alert').textContent).toBe('The end must be after the start.')
    fireEvent.submit(form)
    expect(create).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Start'), { target: { value: '8' } })
    fireEvent.change(screen.getByLabelText('End'), { target: { value: '9.5' } })
    fireEvent.submit(form)
    expect(create).toHaveBeenCalledWith({ title: 'Plan', day: TODAY, from: 8, to: 9.5, kind: 'focus' })
  })

  it('renders notices', () => {
    const undo = vi.fn()
    const { rerender } = render(<CalendarPage {...calendarProps({ notice: { text: 'Block deleted', undo } })} />)
    fireEvent.click(screen.getByText('Undo'))
    expect(undo).toHaveBeenCalled()
    rerender(<CalendarPage {...calendarProps({ notice: { text: 'Block deleted' } })} />)
    expect(screen.queryByText('Undo')).toBeNull()
  })
})
