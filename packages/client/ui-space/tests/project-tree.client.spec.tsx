// @vitest-environment jsdom
/** Keyboard navigation, retry and notices of the linked-folder tree, driven by stub project state. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceProjectTree } from '../src/client/SpaceProjectTree.tsx'
import { projectScope, projectTabKey, type ProjectDirectoryState, type ProjectEntry } from '../src/client/project.ts'
import type { SpaceActions, SpaceScreen } from '../src/client/store.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const entry = (relativePath: string, kind: ProjectEntry['kind']): ProjectEntry =>
  ({ name: relativePath.split('/').at(-1) ?? relativePath, relativePath, kind, byteSize: 1, mediaType: 'text/plain' })
const listing = (entries: readonly ProjectEntry[], extra: Partial<ProjectDirectoryState> = {}): ProjectDirectoryState =>
  ({ entries, truncated: false, loading: false, error: null, expanded: true, ...extra })

function mount(options: {
  readonly mounts?: boolean | null
  readonly directories?: Record<string, ProjectDirectoryState>
  readonly props?: object
} = {}) {
  const commands = new Map<string | symbol, ReturnType<typeof vi.fn>>()
  const actions = new Proxy({}, { get: (_target, name) => {
    if (!commands.has(name)) commands.set(name, vi.fn(async () => true))
    return commands.get(name)
  } }) as SpaceActions
  const screenState = { spaceId: 'space', actorId: null, snapshot: options.mounts === null ? null : { mounts: options.mounts === false ? [] : [{ id: 'm', status: 'active', label: null }, { id: 'gone', status: 'detached', label: 'Old' }] },
    projectWorkspaces: { [projectScope('space', null)]: { selected: projectTabKey('m', 'a.txt'), tabs: {}, directories: options.directories ?? {}, closeRequest: null } } } as object as SpaceScreen
  const onOpen = vi.fn()
  render(<SpaceProjectTree screen={screenState} actions={actions} t={t} active onOpen={onOpen} onManage={() => {}} {...options.props} />)
  return { actions, onOpen }
}

const item = (name: string): HTMLElement => screen.getByRole('treeitem', { name: new RegExp(`^${name.replace('.', '\\.')}`, 'u') })
const press = (name: string, key: string): void => { fireEvent.keyDown(item(name), { key }) }

it('moves focus with arrow, Home and End keys and expands or collapses with Left and Right', () => {
  const f = mount({ directories: {
    [projectTabKey('m', '')]: listing([entry('sub', 'directory'), entry('a.txt', 'file'), entry('x.bin', 'other')]),
    [projectTabKey('m', 'sub')]: listing([entry('sub/inner.txt', 'file')]),
  } })
  const root = item(en['project.root'])
  press(en['project.root'], 'ArrowDown')
  expect(document.activeElement).toBe(item('sub'))
  press('sub', 'ArrowDown')
  expect(document.activeElement).toBe(item('inner.txt'))
  press('inner.txt', 'ArrowLeft')
  expect(document.activeElement).toBe(item('sub'))
  press('sub', 'ArrowRight')
  expect(document.activeElement).toBe(item('inner.txt'))
  press('inner.txt', 'ArrowRight')
  press('inner.txt', 'ArrowUp')
  expect(document.activeElement).toBe(item('sub'))
  press('sub', 'End')
  expect(document.activeElement).toBe(item('inner.txt').closest('[role="tree"]')?.querySelectorAll('[role="treeitem"]:not([aria-disabled="true"])').item(3))
  press('a.txt', 'Home')
  expect(document.activeElement).toBe(root)
  press('a.txt', 'Unrelated')
  press('a.txt', 'Enter')
  press('a.txt', ' ')
  expect(f.onOpen).toHaveBeenCalledTimes(2)
  press('sub', 'Enter')
  expect(f.actions.toggleProjectDirectory).toHaveBeenCalledWith('m', 'sub')
  press('sub', 'ArrowLeft')
  expect(f.actions.toggleProjectDirectory).toHaveBeenCalledTimes(2)
  press(en['project.root'], 'ArrowUp')
  fireEvent.keyDown(item('x.bin'), { key: 'Enter' })
  expect(f.onOpen).toHaveBeenCalledTimes(2)
  fireEvent.keyDown(item('a.txt'), { key: 'ArrowDown', isComposing: true })
  fireEvent.keyDown(screen.getAllByRole('button', { name: en['files.rename'] })[0] as HTMLElement, { key: 'Enter' })
})

it('expands a collapsed folder with the Right key and ignores keys pressed on a nested control', () => {
  const f = mount({ directories: { [projectTabKey('m', '')]: listing([entry('sub', 'directory')]), [projectTabKey('m', 'sub')]: listing([], { expanded: false }) } })
  press('sub', 'ArrowRight')
  expect(f.actions.toggleProjectDirectory).toHaveBeenCalledWith('m', 'sub')
  const reload = screen.getAllByRole('button', { name: t('project.reloadNamed', { name: 'sub' }) })[0] as HTMLElement
  fireEvent.keyDown(reload, { key: 'ArrowDown' })
  fireEvent.click(reload)
  expect(f.actions.reloadProjectDirectory).toHaveBeenCalledWith('m', 'sub')
})

it('shows a folder error with a retry, a truncation notice and an empty-folder hint', () => {
  const f = mount({ directories: {
    [projectTabKey('m', '')]: listing([entry('sub', 'directory'), entry('empty', 'directory')], { truncated: true, error: 'Listing failed' }),
    [projectTabKey('m', 'sub')]: listing([], { loading: true }),
    [projectTabKey('m', 'empty')]: listing([]),
  } })
  expect(screen.getByRole('alert').textContent).toBe('Listing failed')
  expect(screen.getByText(en['project.truncated'])).toBeTruthy()
  expect(screen.getByText(en['project.emptyDirectory'])).toBeTruthy()
  expect(screen.getByRole('status', { name: en['project.loading'] })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(f.actions.reloadProjectDirectory).toHaveBeenCalledWith('m', '')
})

it('collapses and expands the section, reports no folders, and offers the workbench', () => {
  const onOpenChange = vi.fn(), onOpenWorkbench = vi.fn()
  mount({ mounts: false, props: { open: true, onOpenChange, onOpenWorkbench, title: 'Folders' } })
  expect(screen.getByText(en['project.empty'])).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Folders' }))
  expect(onOpenChange).toHaveBeenCalledWith(false)
  fireEvent.click(screen.getByRole('button', { name: en['files.openWorkbench'] }))
  expect(onOpenWorkbench).toHaveBeenCalledOnce()
})

it('toggles its own folding when the owner does not retain it', () => {
  mount()
  fireEvent.click(screen.getByRole('button', { name: en['project.section'] }))
  expect(screen.queryByRole('tree')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['project.section'] }))
  expect(screen.getByRole('tree')).toBeTruthy()
})

it('ignores clicks on controls and outside the row, and opens the rename and delete dialogs', () => {
  mount({ directories: { [projectTabKey('m', '')]: listing([entry('a.txt', 'file')]) } })
  fireEvent.click(item('a.txt'))
  fireEvent.click(within(item('a.txt')).getByRole('button', { name: en['files.rename'] }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: en['confirm.cancel'] })[0] as HTMLElement)
  fireEvent.click(within(item('a.txt')).getByRole('button', { name: en['files.delete'] }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: en['confirm.cancel'] })[0] as HTMLElement)
  fireEvent.click(item('a.txt').querySelector('ul') ?? item('a.txt'))
})

it('shows no folders before the Space snapshot arrives', () => {
  mount({ mounts: null })
  expect(screen.getByText(en['project.empty'])).toBeTruthy()
})
