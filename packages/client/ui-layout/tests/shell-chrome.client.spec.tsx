// @vitest-environment jsdom
/** The hierarchy bar and the side-peek panel over real registries and real sheets. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import { RightPanelContext, Sheet, type RightPanelHost } from '@moonweaveai/orsus-client-ui-primitives'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Crumb } from '../src/client/breadcrumbs.ts'
import { HierarchyBar } from '../src/client/HierarchyBar.tsx'
import { RightPanelCoordinator } from '../src/client/right-panel.ts'
import { SidePeekController, type PeekDefinition, type PeekId, type PeekKind, type PeekTarget } from '../src/client/side-peek.ts'
import { SidePeekHost } from '../src/client/SidePeekHost.tsx'

afterEach(cleanup)

const task = 'task' as PeekKind
const target = (id: string) => ({ kind: task, id: id as PeekId })

it('links ancestors with a command and leaves groups and the current crumb inert', async () => {
  const back = vi.fn()
  const ignored = vi.fn()
  const path = createSnapshotStore<readonly Crumb[]>([
    { id: 'group', label: 'Team features' },
    { id: 'work', label: 'Projects', select: back },
    { id: 'task', label: 'Review', select: ignored },
  ])
  render(<HierarchyBar useBreadcrumbs={bindSnapshotSelector(path)} trailText={key => key} />)
  const nav = screen.getByRole('navigation', { name: 'breadcrumbs.label' })
  expect(within(nav).getAllByRole('button').map(button => button.textContent)).toEqual(['Projects'])
  expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Review')
  await act(async () => { fireEvent.click(within(nav).getByRole('button', { name: 'Projects' })) })
  expect(back).toHaveBeenCalledOnce()
  expect(ignored).not.toHaveBeenCalled()
})

it('disables ancestors while pending and reports a failure until the path changes', async () => {
  let fail: ((reason: Error) => void) | undefined
  const select = () => new Promise<void>((_resolve, reject) => { fail = reject })
  const path = createSnapshotStore<readonly Crumb[]>([
    { id: 'work', label: 'Projects', select }, { id: 'task', label: 'Review' },
  ])
  render(<HierarchyBar useBreadcrumbs={bindSnapshotSelector(path)} trailText={key => key} />)
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Projects' })
  fireEvent.click(button)
  expect(button.disabled).toBe(true)
  await act(async () => { fail!(new Error('gone')) })
  expect(button.disabled).toBe(false)
  expect(screen.getByRole('alert').textContent).toBe('trail.unavailable')
  act(() => { path.set([{ id: 'work', label: 'Projects', select }]) })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows the Space root before the breadcrumb path and omits it for Space-global or self-rooted paths', () => {
  const path = createSnapshotStore<readonly Crumb[]>([{ id: 'task', label: 'Review' }])
  const { container } = render(
    <HierarchyBar useBreadcrumbs={bindSnapshotSelector(path)} trailText={key => key} spaceRoot={<span>Field notes</span>} />,
  )
  const root = container.querySelector('[data-shell-space-root]')
  expect(root?.textContent).toBe('Field notes')
  expect(root?.nextElementSibling?.textContent).toBe('Review')
  expect(root?.getAttribute('data-shell-space-root')).toBe('always')
  act(() => { path.set([{ id: 'page', label: 'Plan', omitSpaceRoot: 'phone' }]) })
  expect(container.querySelector('[data-shell-space-root]')?.getAttribute('data-shell-space-root')).toBe('wide')
  act(() => { path.set([{ id: 'space:all', label: 'All Spaces' }]) })
  expect(container.querySelector('[data-shell-space-root]')).toBeNull()
  expect(container.querySelector('[aria-current="page"]')?.textContent).toBe('All Spaces')
  act(() => { path.set([{ id: 'space:s1', label: 'Field notes', omitSpaceRoot: true }, { id: 'space:settings', label: 'Settings' }]) })
  expect(container.querySelector('[data-shell-space-root]')).toBeNull()
  expect(Array.from(container.querySelectorAll('li')).map(li => li.textContent)).toEqual(['Field notes', 'Settings'])
})

function EditSheet({ locked }: { readonly locked: boolean }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" onClick={() => { setOpen(true) }}>Edit</button>
    <Sheet open={open} title="Edit task" closeLabel="Close editor" onClose={() => { if (!locked) setOpen(false) }}>
      <input data-modal-autofocus aria-label="Draft" />
    </Sheet>
  </>
}

function mountPeek(options: { locked?: boolean; expand?: PeekDefinition['expand'] } = {}) {
  const rightPanel = new RightPanelCoordinator()
  const peek = new SidePeekController(rightPanel, () => true)
  peek.register(task, {
    crumbs: id => createSnapshotStore<readonly Crumb[]>(id === ('untitled' as PeekId)
      ? []
      : [{ id: 'group', label: 'Team features' }, { id, label: `Task ${id}` }]),
    expand: options.expand ?? (() => {}),
  })
  const host: RightPanelHost = {
    occupied: () => rightPanel.holder() !== undefined,
    claim: requestClose => rightPanel.claim('sheet', requestClose),
  }
  const useSidePeek = bindSnapshotSelector(peek.view)
  render(<RightPanelContext.Provider value={host}>
    <div data-page-scroll="">
      <button type="button" onClick={() => { peek.open(target('a')) }}>Opener</button>
    </div>
    <SidePeekHost useSidePeek={useSidePeek} backPeek={() => peek.back()} closePeek={() => peek.close()}
      expandPeek={() => peek.expand()} guardPeek={requestClose => peek.guard(requestClose)} trailText={key => key}
      renderPeek={(shownTarget: PeekTarget) => <>
        <p>Body {shownTarget.id}</p>
        <EditSheet locked={options.locked ?? false} />
      </>} />
  </RightPanelContext.Provider>)
  const opener = screen.getByRole('button', { name: 'Opener' })
  opener.focus()
  fireEvent.click(opener)
  return { peek, rightPanel, opener }
}

const escape = () => { fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' }) }

it('shows the stack with inert crumbs, offers Back above one entry, and restores focus on close', () => {
  const { peek, opener } = mountPeek()
  const dialog = screen.getByRole('dialog', { name: 'Task a' })
  expect(dialog.closest('[role="complementary"]')?.getAttribute('data-docked')).toBe('false')
  const crumbs = within(dialog).getByRole('list', { name: 'breadcrumbs.label' })
  expect(within(crumbs).queryByRole('button')).toBeNull()
  expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe('Task a')
  expect(within(dialog).queryByRole('button', { name: 'trail.back' })).toBeNull()
  act(() => { peek.open(target('b')) })
  expect(screen.getByText('Body b')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'trail.back' }))
  expect(screen.getByText('Body a')).toBeTruthy()
  act(() => { peek.open(target('untitled')) })
  expect(screen.getByRole('dialog', { name: 'peek.label' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'peek.close' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(opener)
})

it('omits Pin and Fullscreen chrome and closes overlay on empty page click', () => {
  mountPeek()
  expect(screen.queryByRole('button', { name: 'Pin beside page' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Unpin (float over page)' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'peek.expand' })).toBeNull()
  const scrollArea = document.querySelector('[data-page-scroll]')!
  fireEvent.pointerDown(scrollArea)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('renders a sheet inside the peek in place and gives Escape to it first', () => {
  const { rightPanel } = mountPeek()
  const edit = screen.getByRole('button', { name: 'Edit' })
  edit.focus()
  fireEvent.click(edit)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  const region = within(screen.getByRole('dialog')).getByRole('region', { name: 'Edit task' })
  expect(document.activeElement).toBe(within(region).getByRole('textbox', { name: 'Draft' }))
  expect(rightPanel.holder()).toBe('peek')
  escape()
  expect(screen.queryByRole('region', { name: 'Edit task' })).toBeNull()
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(document.activeElement).toBe(edit)
  escape()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the peek and its sheet while the sheet refuses to close', () => {
  const { peek } = mountPeek({ locked: true })
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.click(screen.getByRole('button', { name: 'peek.close' }))
  let opened: boolean | undefined
  act(() => { opened = peek.open(target('b')) })
  expect(opened).toBe(false)
  expect(screen.getByRole('region', { name: 'Edit task' })).toBeTruthy()
  expect(screen.getByText('Body a')).toBeTruthy()
})

it('renders optional header actions in the peek top chrome without Pin or Fullscreen', () => {
  const onAction = vi.fn()
  const rightPanel = new RightPanelCoordinator()
  const peek = new SidePeekController(rightPanel, () => true)
  peek.register(task, {
    crumbs: id => createSnapshotStore<readonly Crumb[]>([{ id: 'group', label: 'Team features' }, { id, label: `Task ${id}` }]),
    expand: () => {},
  })
  const useSidePeek = bindSnapshotSelector(peek.view)
  render(
    <SidePeekHost
      useSidePeek={useSidePeek}
      backPeek={() => peek.back()}
      closePeek={() => peek.close()}
      guardPeek={requestClose => peek.guard(requestClose)}
      trailText={key => key}
      actions={<button type="button" onClick={onAction}>More</button>}
      renderPeek={() => <p>Action body</p>}
    />,
  )
  act(() => { peek.open(target('a')) })
  expect(screen.queryByRole('button', { name: 'peek.expand' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Pin beside page' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'More' }))
  expect(onAction).toHaveBeenCalledOnce()
})

it('closes the side peek on navigation when switching main panels', () => {
  const { peek } = mountPeek()
  expect(screen.getByRole('dialog', { name: 'Task a' })).toBeTruthy()
  act(() => { peek.navigated() })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the shown body mounted when an entry below it is dropped', () => {
  const { peek } = mountPeek()
  const other = 'other' as PeekKind
  const dispose = peek.register(other, { crumbs: () => createSnapshotStore<readonly Crumb[]>([]), expand: () => {} })
  act(() => { peek.close() })
  act(() => { peek.open({ kind: other, id: 'below' as PeekId }) })
  act(() => { peek.open(target('a')) })
  const body = screen.getByText('Body a')
  act(() => { dispose() })
  expect(screen.getByText('Body a')).toBe(body)
})

it('hides ancestor crumbs but not the Space root and clips segments inside narrow center columns', () => {
  const styles = readFileSync(join(process.cwd(), 'packages/client/ui-layout/src/client/AppFrame.module.css'), 'utf8')
  expect(styles).toContain('container: center-main / inline-size;')
  expect(styles).toMatch(/\.trailCrumbs\s*\{[^}]*overflow:\s*hidden;/s)
  expect(styles).toMatch(/\.trailSegment\s*\{[^}]*overflow:\s*hidden;/s)
  expect(styles).toMatch(/\.trailCurrent\s*\{[^}]*flex:\s*1 1 4rem;[^}]*min-inline-size:\s*0;/s)
  const narrow = new RegExp([
    '@container center-main \\(max-width: 654px\\)\\s*\\{',
    '\\s*\\.trailBar:not\\(\\[data-dialog-trail\\]\\) \\.trailSegment:not\\(\\[data-shell-space-root\\]\\)\\s*\\{\\s*display:\\s*none;',
  ].join(''), 's')
  expect(styles).toMatch(narrow)
})
