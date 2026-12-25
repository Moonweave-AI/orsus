// @vitest-environment jsdom
/** Tasks and Calendar keep their loaded content when the connection is lost. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { connected } from '../../client-workspace-store/tests/dropped-connection.client.ts'
import { CalendarContainer, ProjectsContainer, type ContainerProps } from '../src/client/containers.tsx'
import { block, middayOf, project, t, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }) })
afterEach(() => { cleanup(); localStorage.clear(); window.location.hash = '' })

async function mount(Page: typeof CalendarContainer, extra: Partial<ContainerProps> = {}) {
  const link = await connected({
    project: [project()], task: [task({ id: 'CAN-1' as never, title: 'Kept task', due: TODAY })], block: [block({ title: 'Kept block' })],
    label: [], view: [], milestone: [], comment: [], attachment: [], run: [], inbox: [], doc: [], goal: [],
  })
  const { store } = link
  const props = {
    useSnapshot: bindSnapshotSelector(store), load: store.load.bind(store), act: store.act.bind(store),
    activity: store.activity.bind(store), undo: store.undo.bind(store), refetch: store.refetch.bind(store), t, locale: 'en', now: () => middayOf(TODAY), ...extra,
  } as never as ContainerProps
  render(<kit.LabToastContext.Provider value={() => undefined}><Page {...props} /></kit.LabToastContext.Provider>)
  return link
}

describe('lost connection', () => {
  it('keeps the loaded tasks on screen', async () => {
    window.location.hash = '#/projects/tasks'
    const link = await mount(ProjectsContainer)
    await vi.waitFor(() => { expect(screen.getAllByText('Kept task').length).toBeGreaterThan(0) })
    await act(async () => { link.drop(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getAllByText('Kept task').length).toBeGreaterThan(0)
    await link.dispose()
  })

  it('keeps the loaded calendar blocks on screen', async () => {
    const link = await mount(CalendarContainer)
    await vi.waitFor(() => { expect(screen.getAllByText('Kept block').length).toBeGreaterThan(0) })
    await act(async () => { link.drop(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getAllByText('Kept block').length).toBeGreaterThan(0)
    await link.dispose()
  })

  it.each([
    ['Tasks', ProjectsContainer], ['Calendar', CalendarContainer],
  ])('leaves the %s offline bar to the shell while the shell shows its connection bar', async (_name, Page) => {
    window.location.hash = '#/projects/tasks'
    const shell = createSnapshotStore(true)
    const link = await mount(Page, { useHostBanner: bindSnapshotSelector(shell) })
    await act(async () => { link.drop(); await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.queryByText(t('offlineBanner'))).toBeNull()
    act(() => { shell.set(false) })
    expect(screen.getByText(t('offlineBanner'))).toBeTruthy()
    await link.dispose()
  })
})
