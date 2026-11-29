// @vitest-environment jsdom
/** Workbench and compare behavior that needs a stylesheet without class names, a text-node click or a download from an unavailable body. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { ProjectCompare } from '../src/client/ProjectCompare.tsx'
import { SpaceProjectWorkbench, type SpaceProjectWorkbenchProps } from '../src/client/SpaceProjectWorkbench.tsx'
import type { SpaceSourceEditorProps } from '../src/client/SpaceSourceEditor.tsx'
import { projectScope, projectTabKey, type ProjectTab } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: (props: SpaceSourceEditorProps) =>
  <textarea aria-label={props.title} value={props.text} readOnly /> }))
// A stylesheet that exports no class names leaves every optional class unset.
vi.mock('../src/client/SpaceProjectWorkbench.module.css', () => ({ default: {} }))

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

function tab(relativePath: string, extra: Partial<ProjectTab> = {}, text = 'saved', mediaType = 'text/plain'): ProjectTab {
  return { mountId: 'mount', relativePath, body: { kind: 'text', text, mediaType }, digest: 'a'.repeat(64), writable: true,
    reset: 0, editVersion: 0, draft: null, saving: false, error: null, ...extra }
}

function mount(tabs: readonly ProjectTab[], closeKey: string | null = null) {
  const names = ['saveProjectFile', 'selectProjectTab', 'focusProjectPane', 'closeProjectFile', 'cancelProjectClose',
    'confirmProjectClose', 'overwriteProjectFile', 'discardProjectFile', 'setProjectViewMode', 'editProjectFile',
    'moveProjectTab', 'openProjectPath', 'checkpointProjectFile', 'loadProjectHistory', 'downloadProjectFile'] as const
  const actions = Object.fromEntries(names.map(name => [name,
    vi.fn(async () => true)])) as Record<typeof names[number], ReturnType<typeof vi.fn>>
  const record = Object.fromEntries(tabs.map(item => [projectTabKey(item.mountId, item.relativePath), item]))
  const snapshot = { space: { id: 'space', mountWorkspaceId: 'dir' }, mounts: [{ id: 'mount', status: 'active', label: 'Notes', directoryWorkspaceId: 'other' }] }
  const workbench = { mountId: 'mount', relativePath: '', entries: [], truncated: false, loading: false, error: null,
    selected: Object.keys(record)[0] ?? null, tabs: record, directories: {}, closeRequest: closeKey === null ? null : { key: closeKey } }
  const onOpenReference = vi.fn(async () => {})
  render(<SpaceProjectWorkbench {...{ screen: { spaceId: 'space', actorId: null, snapshot, projectWorkspaces: { [projectScope('space', null)]: workbench } },
    actions, t, renderFactorySlot: () => null, onOpenReference, loadContentReferences: async () => ({ candidates: [],
      truncated: false }) } as object as SpaceProjectWorkbenchProps} />)
  return { actions, onOpenReference }
}

it('ignores a click on plain text beside a reference link and still opens the link', async () => {
  const link = contentReferenceLink({ type: 'session', sessionId: 'session-1' })
  const f = mount([tab('a.md', {}, `[Source](${link}) plain words`, 'text/markdown')])
  const anchor = await screen.findByRole('link', { name: 'Source' })
  const words = [...(anchor.closest('p') as HTMLElement).childNodes].find(node => node.nodeType === Node.TEXT_NODE) as Node
  fireEvent.click(words)
  expect(f.onOpenReference).not.toHaveBeenCalled()
  fireEvent.click(anchor)
  expect(f.onOpenReference).toHaveBeenCalledWith(link)
})

it('downloads the original of a file with no preview', async () => {
  const f = mount([tab('a.bin', { body: { kind: 'unavailable', reason: 'binary' } as ProjectTab['body'] })])
  fireEvent.click(screen.getByRole('button', { name: en['file.download'] }))
  await waitFor(() => { expect(f.actions.downloadProjectFile).toHaveBeenCalledWith(projectTabKey('mount', 'a.bin'), expect.anything()) })
})

it('titles the close and compare dialogs without stylesheet classes', () => {
  const dirty = tab('dir/a.ts', { draft: 'mine' })
  mount([dirty], projectTabKey('mount', 'dir/a.ts'))
  expect(screen.getByRole('dialog', { name: t('project.closeTitle', { name: 'a.ts' }) })).toBeTruthy()
  cleanup()
  const file = tab('a.txt', { draft: 'x' })
  const noText: ProjectTab = { ...tab('b.png', {}), body: { kind: 'bytes', data: '', mediaType: 'image/png' } }
  const view = render(<ProjectCompare tab={noText} others={{ a: file, b: noText }} t={t} onClose={() => {}} />)
  expect(screen.getByRole('dialog')).toBeTruthy()
  view.rerender(<ProjectCompare tab={file} others={{ a: file }} t={t} onClose={() => {}} />)
})

it('compares against a file that stopped being text after it was chosen', () => {
  const file = tab('a.txt', {}, 'one')
  const other = tab('b.txt', {}, 'two')
  const view = render(<ProjectCompare tab={file} others={{ a: file, b: other }} t={t} onClose={() => {}} />)
  const select = screen.getByLabelText<HTMLSelectElement>(t('files.compare.against'))
  expect(select.value).toBe('b')
  const binary: ProjectTab = { ...other, body: { kind: 'bytes', data: '', mediaType: 'image/png' } }
  view.rerender(<ProjectCompare tab={file} others={{ a: file, b: binary }} t={t} onClose={() => {}} />)
  expect(screen.getByLabelText(t('files.compare.diff')).textContent).toContain('one')
})
