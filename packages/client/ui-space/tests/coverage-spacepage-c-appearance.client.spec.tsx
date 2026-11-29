// @vitest-environment jsdom
/** SpacePage appearance popover: icon, cover and page settings write through the Store. */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { disposeFixtures, fixture, t } from './coverage-spacepage-c-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

const head = async (f: Awaited<ReturnType<typeof fixture>>) => {
  const created = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Styled', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(created.page.id); f.store.show('page') })
  return created.page.id
}
const current = (f: Awaited<ReturnType<typeof fixture>>, id: string) => f.store.getSnapshot().snapshot?.pages.find(page => page.id === id)

it('picks a glyph icon, then sets, uploads and removes a cover', async () => {
  const f = await fixture()
  const id = await head(f)
  f.mount()
  fireEvent.click(await screen.findByRole('button', { name: t('page.icon') }))
  fireEvent.click(await screen.findByRole('button', { name: t('icon.named', { name: 'Check' }) }))
  await waitFor(() => { expect(current(f, id)?.icon).toBe('icon:IconCheckOutlineRegular') })
  fireEvent.click(await screen.findByRole('button', { name: t('page.cover') }))
  const url = await screen.findByRole('textbox', { name: t('page.cover') })
  fireEvent.change(url, { target: { value: 'https://example.com/cover.png' } })
  fireEvent.blur(url)
  await waitFor(() => { expect(current(f, id)?.cover).toBe('https://example.com/cover.png') })
  const input = screen.getByLabelText<HTMLInputElement>(t('cover.upload'))
  fireEvent.change(input, { target: { files: [] } })
  fireEvent.change(input, { target: { files: [new File(['img'], 'c.png', { type: 'image/png' })] } })
  await waitFor(() => { expect(current(f, id)?.cover).toMatch(/^data:image\/png/u) })
  fireEvent.click(screen.getByRole('button', { name: t('page.removeCover') }))
  await waitFor(() => { expect(current(f, id)?.cover).toBeNull() })
  const emptied = screen.getByRole('textbox', { name: t('page.cover') })
  fireEvent.change(emptied, { target: { value: '' } })
  fireEvent.blur(emptied)
  await waitFor(() => { expect(current(f, id)?.cover).toBeNull() })
  const picker = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  fireEvent.click(screen.getByRole('button', { name: t('cover.upload') }))
  expect(picker).toHaveBeenCalledOnce()
  picker.mockRestore()
})

it('toggles page width, text size and lock and rewrites tags', async () => {
  const f = await fixture()
  const id = await head(f)
  f.mount()
  fireEvent.click((await screen.findAllByRole('button', { name: t('page.menu') })).at(-1)!)
  fireEvent.click(await screen.findByRole('menuitem', { name: t('page.appearance') }))
  fireEvent.click(await screen.findByRole('switch', { name: t('page.full') }))
  fireEvent.click(screen.getByRole('switch', { name: t('page.small') }))
  await waitFor(() => { expect(current(f, id)).toMatchObject({ fullWidth: true, smallText: true }) })
  fireEvent.click(screen.getByRole('switch', { name: t('page.lock') }))
  await waitFor(() => { expect(current(f, id)?.locked).toBe(true) })
  const tags = screen.getByRole('textbox', { name: t('tags') })
  fireEvent.change(tags, { target: { value: 'alpha, beta  gamma' } })
  fireEvent.blur(tags)
  await waitFor(() => { expect(current(f, id)?.tags).toEqual(['alpha', 'beta', 'gamma']) })
})
