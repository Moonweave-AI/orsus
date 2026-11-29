// @vitest-environment jsdom
/** Upload placement and the hidden file picker of the Files panel, driven by stub project state. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceFilesPage, type SpaceFilesPageProps } from '../src/client/SpaceFilesPage.tsx'
import { projectScope, projectTabKey, type ProjectTab } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: () => null }))

afterEach(cleanup)

const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

function tab(mountId: string, relativePath: string): ProjectTab {
  return { mountId, relativePath, body: { kind: 'text', text: 'x', mediaType: 'text/plain' }, digest: 'a'.repeat(64), writable: true,
    reset: 0, editVersion: 0, draft: null, saving: false, error: null }
}

function page(options: {
  readonly mounts: readonly string[]
  readonly tabs?: readonly ProjectTab[]
  readonly upload?: ReturnType<typeof vi.fn>
}) {
  const tabs = Object.fromEntries((options.tabs ?? []).map(item => [projectTabKey(item.mountId, item.relativePath), item]))
  const snapshot = { space: { id: 'space', archived: false, mountWorkspaceId: null },
    mounts: options.mounts.map(id => ({ id, status: 'active', label: id, directoryWorkspaceId: id })) }
  const current = { spaceId: 'space', actorId: 'owner', status: 'ready', snapshot,
    projectWorkspaces: { [projectScope('space', 'owner')]: { selected: Object.keys(tabs)[0] ?? null, tabs, directories: {}, closeRequest: null } } }
  const uploadProjectFile = options.upload ?? vi.fn(async () => ({ status: 'done' }))
  const actions = new Proxy({ uploadProjectFile }, { get: (target,
    name) => name in target ? target[name as keyof typeof target] : vi.fn(async () => true) })
  render(<SpaceFilesPage {...{ useSpace: (select: (value: object) => unknown) => select(current), actions, t, renderFactorySlot: () => null,
    openContentReference: async () => {}, loadContentReferences: async () => ({ candidates: [], truncated: false }),
    manageFolders: () => {}, openInSession: () => {} } as object as SpaceFilesPageProps} />)
  return { uploadProjectFile }
}

const picker = (): HTMLInputElement => document.querySelector<HTMLInputElement>('input[type=file]') as HTMLInputElement
const choose = (input: HTMLInputElement, files: File[] | null): void => {
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  fireEvent.change(input)
}

it('opens the file picker from the upload button and tolerates an input without a file list', () => {
  const f = page({ mounts: ['m'] })
  const click = vi.spyOn(picker(), 'click')
  fireEvent.click(screen.getByRole('button', { name: en['files.upload'] }))
  expect(click).toHaveBeenCalledOnce()
  choose(picker(), null)
  expect(f.uploadProjectFile).not.toHaveBeenCalled()
})

it('uploads nothing without a linked folder', () => {
  const f = page({ mounts: [] })
  choose(picker(), [new File(['a'], 'a.txt')])
  expect(f.uploadProjectFile).not.toHaveBeenCalled()
})

it('places files beside the focused file, at the folder root when the focused file is in an unlinked folder, and at the root without a focused file', async () => {
  const beside = page({ mounts: ['m'], tabs: [tab('m', 'dir/open.txt')] })
  choose(picker(), [new File(['a'], 'a.txt')])
  await waitFor(() => { expect(beside.uploadProjectFile).toHaveBeenCalledWith('m', 'dir/a.txt', 'YQ==') })
  expect((await screen.findByText(t('files.uploaded', { count: 1 }))).textContent).toBeTruthy()
  cleanup()
  const elsewhere = page({ mounts: ['m'], tabs: [tab('unlinked', 'dir/open.txt')] })
  choose(picker(), [new File(['a'], 'b.txt')])
  await waitFor(() => { expect(elsewhere.uploadProjectFile).toHaveBeenCalledWith('m', 'b.txt', 'YQ==') })
  cleanup()
  const bare = page({ mounts: ['m'] })
  choose(picker(), [new File(['a'], 'c.txt')])
  await waitFor(() => { expect(bare.uploadProjectFile).toHaveBeenCalledWith('m', 'c.txt', 'YQ==') })
})
