// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { bindSnapshotSelector } from '@moonweaveai/dsh-client-test-runtime'
import type { LocaleKeysOf, PropsRenderFactories } from '@moonweaveai/dsh-client-ui-slots'
import { SpaceFiles, type SpaceFilesSelection } from '../src/client/SpaceFiles.tsx'
import type { SpaceFilesScope, SpaceFilesSource } from '../src/client/space-files-source.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const messages: Readonly<Partial<Record<LocaleKeysOf<'sidebarFiles'>, string>>> = en

async function mount() {
  const scope = createSnapshotStore<SpaceFilesScope>({
    kind: 'ready', spaceId: 'alpha', actorId: 'owner', spaceName: 'Space Alpha',
    mounts: [{ id: 'first', label: 'First folder' }, { id: 'second', label: 'Second folder' }],
  })
  const selection = createSnapshotStore<SpaceFilesSelection | undefined>(undefined)
  const browse = vi.fn<SpaceFilesSource['browse']>(async (_space, _mount, relativePath) => ({
    relativePath,
    entries: relativePath === ''
      ? [{ name: 'docs', relativePath: 'docs', kind: 'directory', byteSize: null, mediaType: null }]
      : [{ name: 'intro.md', relativePath: 'docs/intro.md', kind: 'file', byteSize: 5, mediaType: 'text/markdown' }],
    truncated: false,
  }))
  const read = vi.fn<SpaceFilesSource['read']>(async (_space, _mount, relativePath) => ({
    relativePath, body: { kind: 'text', text: 'Hello', mediaType: 'text/markdown' },
    byteSize: 5, mediaType: 'text/markdown', digest: 'loaded', writable: true, desktopAvailable: false,
  }))
  const preview = vi.fn<PropsRenderFactories['renderFactorySlot']>(() => <span data-testid="preview" />)
  const discuss = vi.fn<NonNullable<SpaceFilesSource['discuss']>>()
  await act(async () => {
    render(<SpaceFiles useScope={bindSnapshotSelector(scope)} useSelection={bindSnapshotSelector(selection)}
      openSelection={(value) => { selection.set(value) }} browse={browse} read={read} discuss={discuss}
      renderFactorySlot={preview} t={key => messages[key] ?? key} />)
  })
  return { scope, browse, read, discuss, preview }
}

async function open(name: string | RegExp): Promise<void> {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
}

it('browses mounted folders and reads identically named files through the selected mount', async () => {
  const { browse, read, discuss, preview } = await mount()
  await open('Second folder')
  await open('docs')
  await open(/^intro\.md/)
  expect(browse).toHaveBeenCalledWith('alpha', 'second', 'docs', expect.any(AbortSignal))
  expect(read).toHaveBeenCalledWith('alpha', 'second', 'docs/intro.md', expect.any(AbortSignal))
  expect(screen.getByTestId('preview')).toBeDefined()
  expect(preview).toHaveBeenCalledWith('document.loaded', expect.objectContaining({
    path: 'docs/intro.md', file: { kind: 'text', text: 'Hello', mediaType: 'text/markdown' },
  }), expect.anything())
  await open('Discuss in Conversation')
  expect(discuss).toHaveBeenCalledWith('alpha', 'second', 'docs/intro.md')
})

it('retires file reads when the active Space becomes unavailable', async () => {
  const { scope, read, preview } = await mount()
  const pending = Promise.withResolvers<Awaited<ReturnType<SpaceFilesSource['read']>>>()
  read.mockReturnValueOnce(pending.promise)
  await open('docs')
  await open(/^intro\.md/)
  const signal = read.mock.calls[0]?.[3]
  expect(signal?.aborted).toBe(false)
  act(() => { scope.set({ kind: 'unavailable' }) })
  expect(signal?.aborted).toBe(true)
  await act(async () => {
    pending.resolve({
      relativePath: 'docs/intro.md', body: { kind: 'text', text: 'Hello', mediaType: 'text/markdown' },
      byteSize: 5, mediaType: 'text/markdown', digest: 'loaded', writable: true, desktopAvailable: false,
    })
  })
  expect(screen.getByRole('status').textContent).toBe('The current Space is unavailable')
  expect(preview).not.toHaveBeenCalled()
})

it('filters the loaded mount tree by relative path and keeps the selected file visible', async () => {
  const { browse, read } = await mount()
  await open('docs')
  await open(/^intro\.md/)
  await open('docs')
  expect(screen.queryByRole('button', { name: /^intro\.md/ })).toBeNull()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'DOCS/INTRO' } })
  expect(screen.getByRole('button', { name: /^docs\/intro\.md/ }).getAttribute('aria-current')).toBe('true')
  expect(screen.getByTestId('preview')).toBeDefined()
  expect(browse).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(1)
})
