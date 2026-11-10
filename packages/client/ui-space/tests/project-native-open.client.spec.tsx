// @vitest-environment jsdom
/** Project-native operations require explicit gestures and report through the shared Toast. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectFileOpen } from '../src/client/ProjectFileOpen.tsx'
import { ProjectFileOpenNotice } from '../src/client/ProjectFileOpenNotice.tsx'
import { ProjectFilePreview } from '../src/client/ProjectFilePreview.tsx'
import { SpaceScreenStore, type SpaceScreen } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'

const hosts: Awaited<ReturnType<typeof api>>[] = []
afterEach(async () => { cleanup(); vi.restoreAllMocks(); for (const host of hosts.splice(0)) await host.dispose() })
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

it('only opens or reveals after the corresponding explicit click', async () => {
  const open = vi.fn(async (_action: 'open' | 'reveal', _signal: AbortSignal) => {})
  const view = render(<ProjectFileOpen available open={open} t={t} />)
  expect(open).not.toHaveBeenCalled()
  view.rerender(<ProjectFileOpen available open={open} t={t} />)
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en['project.fileSystemOpen'] }))
  await waitFor(() => { expect(screen.getByRole('button', { name: en['project.fileSystemOpen'] }).hasAttribute('disabled')).toBe(false) })
  expect(open.mock.calls[0]?.[0]).toBe('open')
  fireEvent.click(screen.getByRole('button', { name: en['project.fileSystemReveal'] }))
  await waitFor(() => { expect(open).toHaveBeenCalledTimes(2) })
  expect(open.mock.calls[1]?.[0]).toBe('reveal')
})

it('keeps unknown binary downloads visible when the serving Host has no desktop', () => {
  const open = vi.fn(async (_action: 'open' | 'reveal', _signal: AbortSignal) => {})
  render(<><ProjectFileOpen available={false} open={open} t={t} />
    <ProjectFilePreview name="opaque.custom" body={{ kind: 'bytes', mediaType: 'application/octet-stream', data: btoa('\0opaque') }}
      t={t} renderFactorySlot={() => null} /></>)
  expect(screen.queryByRole('button', { name: en['project.fileSystemOpen'] })).toBeNull()
  expect(screen.getByText(en['project.fileSystemUnavailable'])).toBeTruthy()
  expect(screen.getByRole('link', { name: en['file.download'] }).getAttribute('download')).toBe('opaque.custom')
  expect(open).not.toHaveBeenCalled()
})

it('announces successful native handoff and hides feedback belonging to another person', async () => {
  const host = await api(); hosts.push(host)
  const store = new SpaceScreenStore(host.api)
  let state: SpaceScreen = { ...store.getSnapshot(), spaceId: 'space', actorId: 'owner', projectFileNotice: {
    seq: 1, spaceId: 'space', actorId: 'owner', name: 'opaque.custom', kind: 'opened',
  } }
  const useSpace: Parameters<typeof ProjectFileOpenNotice>[0]['useSpace'] = selector => selector(state)
  const props = { useSpace, actions: createSpaceActions(store), t }
  const view = render(<ProjectFileOpenNotice {...props} />)
  expect(screen.getByRole('alert').textContent).toMatchInlineSnapshot('"Sent opaque.custom to the system application."')
  state = { ...state, actorId: 'another-person' }
  view.rerender(<ProjectFileOpenNotice {...props} />)
  expect(screen.queryByRole('alert')).toBeNull()
})
