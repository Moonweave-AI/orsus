// @vitest-environment jsdom
/** Panes, tabs, save failures, file views and the close decision of the linked-file workbench. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DataObject } from '@moonweaveai/dsh-data-tree/types'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { SpaceProjectWorkbench, isLinkedMount, projectViewMode, type SpaceProjectWorkbenchProps } from '../src/client/SpaceProjectWorkbench.tsx'
import type { SpaceSourceEditorProps } from '../src/client/SpaceSourceEditor.tsx'
import { projectScope, projectTabKey, type ProjectTab, type ProjectWorkbenchState } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

// The syntax editor has independent editing suites; this stand-in exposes the commands the workbench wires into it.
vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: (props: SpaceSourceEditorProps) =>
  <div data-testid="source" data-locked={props.locked} data-reference={props.reference === undefined ? 'draft' : 'saved'}>
    <textarea aria-label={props.title} value={props.text} onChange={(event) => { props.onChange(event.target.value, props.revisionId) }} />
    <button type="button" onClick={props.onRetry}>source-retry</button>
    <button type="button" onClick={() => { void props.onDiscard() }}>source-discard</button>
  </div> }))

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const key = (path: string) => projectTabKey('mount', path)

function tab(relativePath: string, extra: Partial<ProjectTab> = {}, text = 'saved', mediaType = 'text/plain'): ProjectTab {
  return { mountId: 'mount', relativePath, body: { kind: 'text', text, mediaType }, digest: 'a'.repeat(64), writable: true,
    reset: 0, editVersion: 0, draft: null, saving: false, error: null, ...extra }
}

function actionsStub() {
  const names = ['saveProjectFile', 'selectProjectTab', 'focusProjectPane', 'closeProjectFile', 'cancelProjectClose',
    'confirmProjectClose', 'overwriteProjectFile', 'discardProjectFile', 'setProjectViewMode', 'editProjectFile',
    'moveProjectTab', 'openProjectPath', 'checkpointProjectFile', 'loadProjectHistory', 'downloadProjectFile'] as const
  return Object.fromEntries(names.map(name => [name, vi.fn(async () => true)])) as Record<typeof names[number], ReturnType<typeof vi.fn>>
}

function mountView(tabs: readonly ProjectTab[], state: Partial<ProjectWorkbenchState> = {},
  extra: Partial<SpaceProjectWorkbenchProps> = {}, spaceId: string | null = 'space') {
  const actions = actionsStub()
  const record = Object.fromEntries(tabs.map(item => [projectTabKey(item.mountId, item.relativePath), item]))
  const workbench = { mountId: 'mount', relativePath: '', entries: [], truncated: false, loading: false, error: null,
    selected: Object.keys(record)[0] ?? null, tabs: record, directories: {}, closeRequest: null, ...state }
  const snapshot = { space: { id: 'space', mountWorkspaceId: 'dir' }, mounts: [
    { id: 'mount', status: 'active', label: 'Notes', directoryWorkspaceId: 'other' },
    { id: 'primary', status: 'active', label: null, directoryWorkspaceId: 'dir' }] }
  const onOpenReference = vi.fn(async () => {})
  const slots = vi.fn((name: string) => <div data-slot={name} />)
  const props = (next: Partial<ProjectWorkbenchState> = {}) => ({
    screen: { spaceId, actorId: null, snapshot, projectWorkspaces: { [projectScope(spaceId, null)]: { ...workbench, ...next } } },
    actions, t, renderFactorySlot: slots, onOpenReference,
    loadContentReferences: async () => ({ candidates: [], truncated: false }), ...extra }) as object as SpaceProjectWorkbenchProps
  const view = render(<SpaceProjectWorkbench {...props()} />)
  return { view, actions, slots, onOpenReference, update: (next: Partial<ProjectWorkbenchState>) => {
    view.rerender(<SpaceProjectWorkbench {...props(next)} />)
  } }
}

const click = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }

it('recognizes folders that are still linked, including the Space folder', () => {
  const snapshot = { snapshot: { space: { mountWorkspaceId: 'dir' }, mounts: [
    { id: 'a', status: 'active', directoryWorkspaceId: 'dir' }, { id: 'b', status: 'detached', directoryWorkspaceId: 'x' }] } } as object as Parameters<typeof isLinkedMount>[0]
  expect(['a', 'b', null, 'c'].map(id => isLinkedMount(snapshot, id))).toEqual([true, false, true, false])
  expect(isLinkedMount({ snapshot: null }, 'a')).toBe(false)
})

it('chooses live views for previewable files and the editor for other text', () => {
  expect([tab('a.md', {}, '', 'text/markdown'), tab('a.HTML'), tab('a.htm'), tab('a.csv'), tab('a.tsv'), tab('a.ts')]
    .map(projectViewMode)).toEqual(['live', 'live', 'live', 'live', 'live', 'edit'])
  expect(projectViewMode(tab('a.ts', { mode: 'live' }))).toBe('edit')
  expect(projectViewMode(tab('a.ts', { mode: 'preview' }))).toBe('preview')
  expect(projectViewMode(tab('a.bin', { body: { kind: 'unavailable', reason: 'binary' } as ProjectTab['body'] }))).toBe('edit')
})

it('explains an empty workbench and reports the workspace error', () => {
  const f = mountView([], { error: 'Folder unavailable', selected: null })
  expect(screen.getByRole('alert').textContent).toBe('Folder unavailable')
  expect(screen.getByText(en['project.openHint'])).toBeTruthy()
  f.update({ split: { endKeys: [], focus: 'end', other: null } })
  expect(screen.getAllByText(en['files.paneEmpty'])).toHaveLength(2)
})

it('walks tabs by keyboard, closes them and marks unsaved buffers', () => {
  const f = mountView([tab('src/a.ts', { draft: 'x' }), tab('src/b.ts', { mountId: 'unnamed' }), tab('src/c.ts')])
  const tabs = within(screen.getByRole('tablist', { name: en['project.tabs'] })).getAllByRole('tab')
  expect(tabs[0]!.getAttribute('aria-label')).toBe(`Notes / src/a.ts · ${en['project.unsaved']}`)
  expect(tabs[1]!.getAttribute('aria-label')).toBe(`${en['project.root']} / src/b.ts`)
  fireEvent.click(tabs[1]!)
  fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' })
  fireEvent.keyDown(tabs[2]!, { key: 'ArrowRight' })
  fireEvent.keyDown(tabs[1]!, { key: 'ArrowRight' })
  fireEvent.keyDown(tabs[1]!, { key: 'ArrowLeft' })
  fireEvent.keyDown(tabs[1]!, { key: 'Home' })
  fireEvent.keyDown(tabs[1]!, { key: 'End' })
  fireEvent.keyDown(tabs[1]!, { key: 'x' })
  expect(f.actions.selectProjectTab.mock.calls.map(call => call[0] as string)).toEqual([
    projectTabKey('unnamed', 'src/b.ts'), key('src/c.ts'), key('src/a.ts'), key('src/c.ts'), key('src/a.ts'), key('src/a.ts'),
    key('src/c.ts')])
  click(t('project.close', { name: 'src/c.ts' }))
  expect(f.actions.closeProjectFile).toHaveBeenCalledWith(key('src/c.ts'))
})

it('saves the file of the pane that holds the keyboard and leaves other inputs and dialogs alone', () => {
  const first = tab('a.ts'), second = tab('b.ts')
  const f = mountView([first, second], { split: { endKeys: [key('b.ts')], focus: 'start', other: key('b.ts') } })
  const press = (target: Element | Window, init: object = {}) => fireEvent.keyDown(target, { key: 's', ctrlKey: true, ...init })
  const panes = screen.getAllByRole('group')
  expect(panes).toHaveLength(2)
  fireEvent.pointerDown(panes[1]!)
  expect(f.actions.focusProjectPane).toHaveBeenCalledWith('end')
  f.actions.focusProjectPane.mockClear()
  fireEvent.focus(within(panes[0]!).getAllByRole('tab')[0]!)
  expect(f.actions.focusProjectPane).not.toHaveBeenCalled()

  press(within(panes[1]!).getByRole('textbox'))
  press(window)
  press(document.body, { ctrlKey: false, metaKey: true })
  expect(f.actions.saveProjectFile.mock.calls.map(call => call[0] as string)).toEqual([key('b.ts'), key('a.ts'), key('a.ts')])
  f.actions.saveProjectFile.mockClear()
  const input = document.body.appendChild(document.createElement('input'))
  const dialog = document.body.appendChild(document.createElement('div'))
  dialog.setAttribute('role', 'dialog')
  press(input)
  press(dialog)
  for (const init of [{ shiftKey: true }, { altKey: true }, { repeat: true }, { isComposing: true }, { ctrlKey: false }, { key: 'a' }]) {
    press(window, init)
  }
  input.remove()
  dialog.remove()
  expect(f.actions.saveProjectFile).not.toHaveBeenCalled()
  f.view.unmount()
  press(window)
  expect(f.actions.saveProjectFile).not.toHaveBeenCalled()
})

it('ignores the save shortcut while no file is selected', () => {
  const f = mountView([], { selected: null })
  const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(false)
  expect(f.actions.saveProjectFile).not.toHaveBeenCalled()
})

it('keeps an unlinked file closed to reading and writing', () => {
  mountView([tab('a.ts', { mountId: 'gone' })])
  expect(screen.getByRole('status').textContent).toBe(en['files.unlinked'])
  expect(screen.queryByTestId('source')).toBeNull()
})

it('shows no document without a selected Space', () => {
  mountView([tab('a.ts')], {}, {}, null)
  expect(screen.getByText(en['project.openHint'])).toBeTruthy()
})

it('wires editing, saving, moving, work sessions and native opening for one file', async () => {
  const onOpenSession = vi.fn()
  const f = mountView([tab('a.ts', { desktopAvailable: true })], {}, { onOpenSession })
  const saved = screen.getByRole<HTMLButtonElement>('button', { name: en['files.saved'] })
  expect(saved.disabled).toBe(true)
  expect(screen.getByTestId('source').getAttribute('data-reference')).toBe('saved')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'next' } })
  click('source-retry')
  click('source-discard')
  click(en['files.movePane'])
  click(en['files.openSession'])
  await act(async () => { click(en['project.fileSystemOpen']) })
  expect(f.actions.editProjectFile).toHaveBeenCalledWith(key('a.ts'), 'next')
  expect(f.actions.saveProjectFile).toHaveBeenCalledWith(key('a.ts'))
  expect(f.actions.discardProjectFile).toHaveBeenCalledWith(key('a.ts'))
  expect(f.actions.moveProjectTab).toHaveBeenCalledWith(key('a.ts'))
  expect(f.actions.openProjectPath.mock.calls[0]?.slice(0, 2)).toEqual([key('a.ts'), 'open'])
  expect(onOpenSession).toHaveBeenCalledWith('mount', 'a.ts')
  expect(screen.queryByText(en['files.openSessionDraft'])).toBeNull()

  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { draft: 'next' }) } })
  expect(screen.getByTestId('source').getAttribute('data-reference')).toBe('draft')
  expect(screen.getByText(en['files.openSessionDraft'])).toBeTruthy()
  click(en['files.save'])
  expect(f.actions.saveProjectFile).toHaveBeenCalledTimes(2)
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { draft: 'next', saving: true, error: 'Disk is busy' }) } })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en['editor.saving'] }).disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toBe('Disk is busy')
  fireEvent.click(screen.getByRole('tab', { name: en['files.mode.preview'] }))
  expect(f.actions.setProjectViewMode).toHaveBeenCalledWith(key('a.ts'), 'preview')
})

it('names each save failure and resolves a conflict only after a second confirmation', () => {
  const draft = { draft: 'mine', error: 'disk detail' }
  const f = mountView([tab('a.ts', { ...draft, saveFailure: 'conflict' })])
  click(en['files.overwrite'])
  expect(f.actions.overwriteProjectFile).not.toHaveBeenCalled()
  click(en['files.reload'])
  expect(screen.getByRole('button', { name: en['files.overwrite'] })).toBeTruthy()
  click(en['files.overwrite'])
  click(en['files.overwriteConfirm'])
  expect(f.actions.overwriteProjectFile).toHaveBeenCalledWith(key('a.ts'))
  click(en['files.reload'])
  click(en['files.reloadConfirm'])
  expect(f.actions.discardProjectFile).toHaveBeenCalledWith(key('a.ts'))
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { ...draft, saveFailure: 'too-large', saveLimit: 2048 }) } })
  expect(screen.getByRole('alert').textContent).toBe(t('files.save.too-large-limit', { limit: (2048).toLocaleString() }))
  expect(screen.queryByRole('button', { name: en['files.overwrite'] })).toBeNull()
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { ...draft, saveFailure: 'failed' }) } })
  expect(screen.getByRole('alert').textContent).toBe(t('files.save.failed', { message: 'disk detail' }))
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { draft: 'mine', saveFailure: 'forbidden' }) } })
  expect(screen.getByRole('alert').textContent).toBe(t('files.save.forbidden', { message: '' }))
})

it('asks before closing unsaved text and reports why the file stayed open', async () => {
  const dirty = tab('dir/a.ts', { draft: 'mine' })
  const f = mountView([dirty], { closeRequest: { key: key('dir/a.ts') } })
  const dialog = () => screen.getByRole('dialog', { name: t('project.closeTitle', { name: 'a.ts' }) })
  expect(within(dialog()).queryByRole('status')).toBeNull()
  fireEvent.click(within(dialog()).getByRole('button', { name: en['project.closeDiscard'] }))
  await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: en['project.closeSave'] })) })
  expect(f.actions.confirmProjectClose.mock.calls).toEqual([['discard'], ['save']])
  expect(within(dialog()).getByRole('status').textContent).toBe(en['project.closeChanged'])
  f.update({ closeRequest: { key: key('dir/a.ts') }, tabs: { [key('dir/a.ts')]: { ...dirty, saving: true } } })
  expect(within(dialog()).getByRole('status').textContent).toBe(en['editor.saving'])
  expect(within(dialog()).getByRole<HTMLButtonElement>('button', { name: en['project.closeDiscard'] }).disabled).toBe(true)
  f.update({ closeRequest: { key: key('dir/a.ts') }, tabs: { [key('dir/a.ts')]: { ...dirty, error: 'Write refused' } } })
  expect(within(dialog()).getByRole('alert').textContent).toBe('Write refused')
  f.update({ closeRequest: { key: key('dir/a.ts') }, tabs: { [key('dir/a.ts')]: { ...dirty, saveFailure: 'forbidden' } } })
  expect(within(dialog()).getByRole('alert').textContent).toBe(t('files.save.forbidden', { message: '' }))
  fireEvent.click(within(dialog()).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  expect(f.actions.cancelProjectClose).toHaveBeenCalledTimes(1)
  f.update({ closeRequest: { key: 'missing' } })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('lists saved versions on demand and reports history problems', () => {
  const target = { sourceKind: 'files', scopeId: 'mount', objectId: 'a' }
  const dataObject: DataObject = { target, name: 'a.ts', kind: 'file',
    version: { target, versionId: 'v1', createdAt: 5, retention: 'source', availability: 'readable' } }
  const f = mountView([tab('a.ts', { dataObject })])
  const details = screen.getByText(en['project.versionHistory']).closest('details')!
  const toggle = (open: boolean) => { details.open = open; fireEvent(details, new Event('toggle')) }
  toggle(true)
  toggle(false)
  expect(f.actions.loadProjectHistory).toHaveBeenCalledTimes(1)
  click(en['project.checkpoint'])
  expect(details.open).toBe(true)
  expect(f.actions.checkpointProjectFile).toHaveBeenCalledWith(key('a.ts'))
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { dataObject, dataHistoryLoading: true }) } })
  expect(screen.getByRole('status').textContent).toBe(en['project.historyLoading'])
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { dataObject, dataHistoryError: 'History refused', dataHistoryPartial: true,
    dataHistory: [dataObject.version], checkpoint: { coverage: 'complete', recoverability: 'complete' } }) } })
  expect(screen.getByRole('alert').textContent).toBe('History refused')
  expect(screen.getByText(en['project.checkpointRetained'])).toBeTruthy()
  expect(screen.getByText(en['project.versionCurrent'])).toBeTruthy()
  expect(screen.getByText(en['project.historyPartial'])).toBeTruthy()
  f.update({ tabs: { [key('a.ts')]: tab('a.ts', { dataObject, checkpoint: { coverage: 'partial', recoverability: 'complete' } }) } })
  expect(screen.getByText(en['project.checkpointPartial'])).toBeTruthy()
})

it('previews Markdown and opens its content references inside the app', async () => {
  const link = contentReferenceLink({ type: 'session', sessionId: 'session-1' as never })
  const body = `[Source](${link}) and [Web](https://example.test/x)`
  const f = mountView([tab('a.md', {}, body, 'text/markdown')])
  const source = await screen.findByRole('link', { name: 'Source' })
  expect(fireEvent.click(source)).toBe(false)
  expect(f.onOpenReference).toHaveBeenCalledWith(link)
  f.onOpenReference.mockClear()
  fireEvent.click(screen.getByRole('link', { name: 'Web' }))
  fireEvent.click(source.closest('div')!)
  expect(f.onOpenReference).not.toHaveBeenCalled()
  f.onOpenReference.mockRejectedValueOnce(new Error('Reference gone'))
  await act(async () => { fireEvent.click(source) })
  expect(screen.getByRole('alert').textContent).toBe('Reference gone')
  f.onOpenReference.mockRejectedValueOnce('plain failure')
  await act(async () => { fireEvent.click(source) })
  expect(screen.getByRole('alert').textContent).toBe('plain failure')
})

it('renders spreadsheets and static HTML through the shared viewers and other text as code', () => {
  const csv = mountView([tab('a.csv', {}, 'a,b')])
  expect(csv.slots).toHaveBeenCalledWith('document.spreadsheet', { data: new TextEncoder().encode('a,b'), format: 'csv' })
  csv.view.unmount()
  const tsv = mountView([tab('a.TSV', {}, 'a\tb')])
  expect(tsv.slots).toHaveBeenCalledWith('document.spreadsheet', { data: new TextEncoder().encode('a\tb'), format: 'tsv' })
  tsv.view.unmount()
  const html = mountView([tab('page.html', {}, '<p>x</p>')])
  expect(screen.getByRole('region', { name: en['files.htmlPreview'] })).toBeTruthy()
  expect(html.slots).toHaveBeenCalledWith('document.loaded', expect.objectContaining({ path: 'page.html',
    file: { kind: 'text', text: '<p>x</p>', mediaType: 'text/html' } }))
  html.view.unmount()
  const code = mountView([tab('a.ts', { mode: 'preview' }, 'const a = 1')])
  expect(code.view.container.textContent).toContain('const a = 1')
})

it('previews an opaque binary file through its download link', () => {
  mountView([tab('a.custom', { body: { kind: 'bytes', mediaType: 'application/octet-stream', data: btoa('\0opaque') } as ProjectTab['body'] })])
  expect(screen.getByRole('link', { name: en['file.download'] }).getAttribute('download')).toBe('a.custom')
})

it.each([
  ['too-large', true, 'project.filePreviewLimitNative'], ['too-large', false, 'project.filePreviewLimit'],
  ['binary', true, 'project.fileNoPreviewNative'], ['binary', false, 'project.fileNoPreview'],
] as const)('offers the original file when a %s body has no preview (desktop %s)', (reason, desktopAvailable, message) => {
  mountView([tab('a.bin', { body: { kind: 'unavailable', reason } as ProjectTab['body'], desktopAvailable })])
  expect(screen.getByText(en[message])).toBeTruthy()
  expect(screen.getByRole('button', { name: en['file.download'] })).toBeTruthy()
  expect(screen.queryByRole('tab', { name: en['files.mode.edit'] })).toBeNull()
})

it('opens the compare dialog from a text file', () => {
  mountView([tab('a.txt', { draft: 'saved\nchanged' })])
  click(en['files.compare'])
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['files.compare.close'] }))
  expect(screen.queryByRole('dialog')).toBeNull()
})
