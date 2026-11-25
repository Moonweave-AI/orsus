// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ChatAttachmentId } from '@moonweaveai/dsh-experimental-space-chat/ids'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { en } from '../src/chat/locales.ts'
import { SpaceChat } from '../src/chat/SpaceChat.tsx'
import { invalid, message, ok, port, timeline } from './support.client.ts'

afterEach(cleanup)

it('keeps selected files and references on failure and posts their encoded bytes and canonical link', async () => {
  const reference = { url: '#cantilune-content=%7B%22type%22%3A%22session%22%2C%22sessionId%22%3A%22source%22%7D',
    label: 'Permitted session', kind: 'session' as const }
  const remote = port({ listReferences: async () => ok({ items: [reference] }) })
  remote.post.mockResolvedValueOnce(invalid())
  let container: HTMLElement | undefined
  await act(async () => { container = render(<SpaceChat port={remote} t={makeTranslate(en)} />).container })
  const add = screen.getByRole('button', { name: en['composer.add'] })
  fireEvent.click(add)
  fireEvent.click(screen.getByRole('menuitem', { name: en['composer.uploadFile'] }))
  const picker = container?.querySelector('input[type="file"]:not([accept])')
  expect(picker).toBeTruthy()
  if (picker == null) throw new Error('Expected the native file input')
  fireEvent.change(picker, { target: { files: [new File(['hello'], 'note.txt', { type: 'text/plain' })] } })
  expect(screen.getByText('note.txt')).toBeTruthy()

  fireEvent.click(add)
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: en['composer.reference'] }))
  })
  const references = screen.getByRole('dialog', { name: en['composer.pickReference'] })
  expect(remote.listReferences).toHaveBeenCalledWith({ channelId: 'chan-1', query: '' }, expect.any(AbortSignal))
  await act(async () => {
    fireEvent.change(within(references).getByRole('searchbox'), { target: { value: 'Permitted' } })
  })
  fireEvent.click(within(references).getByRole('button', { name: reference.label }))
  expect(remote.listReferences).toHaveBeenLastCalledWith({ channelId: 'chan-1', query: 'Permitted' }, expect.any(AbortSignal))
  expect(screen.getByText(reference.label)).toBeTruthy()

  const send = screen.getByRole('button', { name: en['composer.send'] })
  await act(async () => { fireEvent.click(send) })
  expect(screen.getByText('note.txt')).toBeTruthy()
  expect(screen.getByText(reference.label)).toBeTruthy()
  await act(async () => { fireEvent.click(send) })
  expect(remote.post).toHaveBeenCalledTimes(2)
  expect(remote.post).toHaveBeenLastCalledWith({
    channelId: 'chan-1', content: '',
    attachments: [{ fileName: 'note.txt', mediaType: 'text/plain', data: 'aGVsbG8=' }],
    references: [reference.url],
  })
  expect(screen.queryByText('note.txt')).toBeNull()
  expect(screen.queryByText(reference.label)).toBeNull()
})

it('loads a stored attachment on demand and shows the reader’s authorization failure', async () => {
  const url = '#cantilune-content=%7B%22type%22%3A%22session%22%2C%22sessionId%22%3A%22source%22%7D'
  const attachmentId = ChatAttachmentId('note')
  const item = message({ id: 'stored', content: '', refs: [{ kind: 'reference', id: url, label: 'Shared session' }],
    attachments: [{ id: attachmentId, fileName: 'note.txt', mediaType: 'text/plain', byteSize: 5 }] })
  const remote = port({ getTimeline: async () => ok(timeline({ messages: [item] })) })
  const openReference = vi.fn(async () => { throw new Error('Current viewer lacks source access') })
  await act(async () => { render(<SpaceChat port={remote} t={makeTranslate(en)} openReference={openReference} />) })
  expect(remote.getAttachment).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Shared session' })) })
  expect(screen.getByRole('alert').textContent).toBe(en['composer.openReferenceFailed'])
  expect(openReference).toHaveBeenCalledWith(url, undefined)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open note.txt' })) })
  const preview = screen.getByRole('dialog', { name: 'note.txt' })
  expect(remote.getAttachment).toHaveBeenCalledWith({
    channelId: 'chan-1', messageId: 'stored', attachmentId,
  }, expect.any(AbortSignal))
  expect(within(preview).getByRole('alert')).toBeTruthy()
  expect(within(preview).queryByRole('link')).toBeNull()
})
