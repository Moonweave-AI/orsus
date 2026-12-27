// @vitest-environment jsdom
/** A list or board of 500 tasks draws only the tasks near the window, and keeps the focused and dragged ones. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps, project, task } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const tasks = Array.from({ length: 500 }, (_, i) => task({ id: `CAN-${i}` as never, title: `Job ${i}`, status: i % 2 === 0 ? 'todo' : 'progress' }))

function mount() {
  const props = containerProps({ project: ready([project()]), task: ready(tasks), label: ready([]), view: ready([]), milestone: ready([]) })
  return render(
    <kit.LabToastContext.Provider value={() => {}}><ProjectsContainer {...props} /></kit.LabToastContext.Provider>,
  )
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-row]')]

describe('500 tasks', () => {
  it('draws part of each group of the list and tells every row its place', () => {
    const { container } = mount()
    expect(rows().length).toBeGreaterThan(10)
    expect(rows().length).toBeLessThan(90)
    expect(container.getElementsByTagName('*').length).toBeLessThan(6000)
    const first = document.querySelector('[data-row="CAN-0"]') as HTMLElement
    expect(first.getAttribute('aria-setsize')).toBe('500')
    expect(first.getAttribute('aria-posinset')).toBe('1')
    // The headers still count every task.
    expect(screen.getAllByText('250').length).toBe(2)
  })

  it('walks the keyboard past the drawn rows, one task at a time', () => {
    mount()
    const list = screen.getByRole('listbox')
    for (let step = 0; step < 45; step++) fireEvent.keyDown(list, { key: 'j' })
    const focused = document.querySelector<HTMLElement>('[data-row][data-focus="true"]')
    expect(focused?.getAttribute('aria-posinset')).toBe('45')
  }, 30_000)

  it('draws part of each column of the board and keeps the dragged card', () => {
    const { container } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(rows().length).toBeGreaterThan(5)
    expect(rows().length).toBeLessThan(90)
    expect(container.getElementsByTagName('*').length).toBeLessThan(3000)
    const column = screen.getByRole('group', { name: 'Todo' })
    expect(column.querySelector('[role="list"] [role="listitem"]')?.getAttribute('aria-setsize')).toBe('250')
    fireEvent.dragStart(rows()[0] as HTMLElement, { dataTransfer: { effectAllowed: '' } })
    expect((rows()[0] as HTMLElement).dataset['dragging']).toBe('true')
  })
})
