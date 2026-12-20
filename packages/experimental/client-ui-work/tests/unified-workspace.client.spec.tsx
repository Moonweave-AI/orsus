// @vitest-environment jsdom
/** Unified 4-tab workspace (`Tasks | Projects | Goals | Calendar`): order, nav, shared filters, embedded Goals, and agenda. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { CalendarContainer, ProjectsContainer } from '../src/client/containers.tsx'
import { containerProps, project, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    onchange: null,
    dispatchEvent: () => false,
  }),
})
afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const id = (value: string): never => value as never

function baseKinds() {
  return {
    project: ready([
      project({ id: id('launch'), name: 'Launch', status: 'active' }),
      project({ id: id('growth'), name: 'Growth', status: 'active' }),
    ]),
    task: ready([
      task({ id: id('CAN-1'), title: 'Launch copy', project: 'launch', assignee: 'atlas', status: 'todo', due: TODAY }),
      task({ id: id('CAN-2'), title: 'Growth deck', project: 'growth', assignee: 'chika', status: 'todo', due: TODAY }),
    ]),
    label: ready([]),
    view: ready([]),
    milestone: ready([]),
    block: ready([]),
  }
}

describe('Unified 4-tab ProjectWorkspace', () => {
  it('renders Tasks, Projects, Goals, and Calendar in exact order with roving arrow/Home/End navigation', () => {
    const props = containerProps(baseKinds())
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <ProjectsContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map(el => el.getAttribute('data-testid'))).toEqual([
      'pj-tab-tasks',
      'pj-tab-projects',
      'pj-tab-goals',
      'pj-tab-calendar',
    ])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' })
    expect(screen.getByTestId('pj-tab-projects').getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' })
    expect(screen.getByTestId('pj-tab-calendar').getAttribute('aria-selected')).toBe('true')

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'Home' })
    expect(screen.getByTestId('pj-tab-tasks').getAttribute('aria-selected')).toBe('true')
  })

  it('opens CalendarContainer directly on the Calendar tab inside the 4-tab workspace without Open in Projects', () => {
    const props = containerProps(baseKinds())
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <CalendarContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    expect(screen.getByTestId('pj-tab-calendar').getAttribute('aria-selected')).toBe('true')
    expect(screen.getAllByRole('tab')).toHaveLength(4)
    expect(screen.queryByRole('button', { name: 'Open in Projects' })).toBeNull()
    expect(document.querySelector('[aria-live="polite"] h3')).toBeTruthy()
    expect(document.querySelector('[aria-hidden="true"] i')).toBeTruthy()
  })

  it('shares project and assignee filters between Calendar and Tasks tabs', () => {
    const props = containerProps(baseKinds())
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <ProjectsContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    fireEvent.click(screen.getByTestId('pj-tab-calendar'))
    fireEvent.click(screen.getByTestId('cal-filter'))
    fireEvent.click(screen.getByLabelText('Launch'))
    fireEvent.click(screen.getByTestId('cal-filter'))
    expect(screen.getByTestId('cal-filter').textContent).toContain('1')

    fireEvent.click(screen.getByTestId('pj-tab-tasks'))
    expect(screen.getByText('Launch copy')).toBeTruthy()
    expect(screen.queryByText('Growth deck')).toBeNull()
  })

  it('mounts embedded Goals renderer with workspace toolbarHost portal', () => {
    let receivedHost: HTMLElement | null = null
    const EmbeddedGoals = ({ toolbarHost }: { readonly toolbarHost: HTMLElement | null }) => {
      receivedHost = toolbarHost
      return <div>Embedded goals body</div>
    }
    const props = {
      ...containerProps(baseKinds()),
      useGoalsEmbed: <R,>(selector: (value: { readonly component: typeof EmbeddedGoals | null }) => R): R => (
        selector({ component: EmbeddedGoals })
      ),
    }
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <ProjectsContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    fireEvent.click(screen.getByTestId('pj-tab-goals'))
    expect(screen.getByText('Embedded goals body')).toBeTruthy()
    expect(receivedHost).toBeInstanceOf(HTMLElement)
  })

  it('docks Task Detail Peek side-by-side at 440px when a task opens', () => {
    const props = containerProps(baseKinds())
    render(
      <kit.LabToastContext.Provider value={() => {}}>
        <ProjectsContainer {...props} />
      </kit.LabToastContext.Provider>,
    )

    fireEvent.click(screen.getByText('Launch copy'))
    const peek = screen.getByRole('complementary', { name: 'Task details' })
    expect(peek.getAttribute('data-docked')).toBe('true')
    expect(peek.style.width).toBe('440px')
  })
})
