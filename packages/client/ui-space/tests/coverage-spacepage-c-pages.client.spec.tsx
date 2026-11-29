// @vitest-environment jsdom
/** SpacePage wiki indexes and database automation triggers driven through the real Store. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { disposeFixtures, fixture, patched, t } from './coverage-spacepage-c-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

it('opens the wiki home, every child and the pages the viewer created, and shows verification', async () => {
  const f = await fixture()
  const wiki = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Wiki', kind: 'organization', organizationRole: 'wiki', bodyKind: 'prose', mediaType: 'text/plain', text: '' })
  const mine = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Mine', kind: 'content', parentId: wiki.page.id, authorId: 'owner' } as never)
  const theirs = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Theirs', kind: 'content', parentId: wiki.page.id, authorId: 'someone' } as never)
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(wiki.page.id); f.store.show('page') })
  let verified = false
  const props = patched(f.props, screen => screen.snapshot === null ? screen : ({ ...screen, actorId: 'owner', snapshot: { ...screen.snapshot,
    pages: screen.snapshot.pages.map(page => page.id === mine.page.id ? { ...page, createdBy: 'owner' } : page.id === theirs.page.id ? { ...page, createdBy: 'someone' } : page),
    pageMeta: verified ? [{ pageId: wiki.page.id, verified: true }] as never : [] } }))
  const view = render(<SpacePage {...props} />)
  expect((await screen.findAllByText(t('wiki.mine'))).length).toBeGreaterThan(0)
  const visit = async (name: RegExp | string, index: number, expected: string) => {
    fireEvent.click(screen.getAllByRole('button', { name })[index]!)
    await waitFor(() => { expect(f.store.getSnapshot().pageId).toBe(expected) })
    await act(async () => { await f.store.selectPage(wiki.page.id) })
  }
  await visit(new RegExp(`^${t('wiki.home')} `, 'u'), 0, wiki.page.id)
  const all = new RegExp(`^${t('wiki.all')} `, 'u')
  expect(screen.getAllByRole('button', { name: all })).toHaveLength(2)
  const first = f.store.getSnapshot().snapshot!.pages.filter(page => page.parentId === wiki.page.id).map(page => page.id)
  await visit(all, 0, first[0]!)
  await visit(all, 1, first[1]!)
  await visit('Mine', 0, mine.page.id)
  verified = true
  view.rerender(<SpacePage {...props} />)
  expect(await screen.findByText(t('wiki.verified'))).toBeTruthy()
})

it('adds a database trigger only when a column and an agent are chosen', async () => {
  const f = await fixture()
  const empty = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Bare', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: 'owner', databaseDefinition: { requestId: 'bare', viewName: 'Table', properties: [] } })
  const full = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Readings', kind: 'organization', bodyKind: 'prose',
    mediaType: 'text/plain', text: '', actorId: 'owner', databaseDefinition: { requestId: 'full', viewName: 'Table', properties: [{ name: 'Reading', type: 'number' }, { name: 'Unit', type: 'text' }] } })
  await f.store.saveAgent({ name: 'Worker', modelId: 'p/m', instructions: '', duty: '', avatar: { kind: 'monogram' } })
  await f.store.saveAgent({ name: 'Second', modelId: 'p/m', instructions: '', duty: '', avatar: { kind: 'monogram' } })
  await f.store.refresh()
  const add = vi.spyOn(f.actions, 'addAutomation').mockResolvedValue(undefined)
  const openTriggers = async (id: string, properties: number) => {
    await act(async () => { await f.store.selectPage(id) })
    fireEvent.click(await screen.findByRole('button', { name: t('space.propertyCount', { count: properties }) }))
    const sheet = within(await screen.findByRole('dialog', { name: t('page.properties') }))
    fireEvent.click(sheet.getByText(t('database.schemaAdvanced')))
    return sheet
  }
  render(<SpacePage {...f.props} />)
  const bare = await openTriggers(empty.page.id, 0)
  expect((bare.getAllByRole('button', { name: t('db.trigger') }).at(-1) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(bare.getByRole('button', { name: t('confirm.cancel') }))
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: t('page.properties') })).toBeNull() })
  const sheet = await openTriggers(full.page.id, 2)
  const trigger = sheet.getAllByRole('button', { name: t('db.trigger') }).at(-1) as HTMLButtonElement
  fireEvent.click(sheet.getByRole('button', { name: t('db.trigger'), expanded: false }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Unit' }))
  fireEvent.click(sheet.getByRole('button', { name: t('agent.new') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Second' }))
  fireEvent.click(trigger)
  expect(add).toHaveBeenCalledWith(expect.any(String), expect.any(String))
})

it('offers no trigger when the Space has no agents', async () => {
  const f = await fixture()
  const created = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Solo', kind: 'organization', bodyKind: 'prose', mediaType: 'text/plain', text: '',
    actorId: 'owner', databaseDefinition: { requestId: 'solo', viewName: 'Table', properties: [{ name: 'Reading', type: 'number' }] } })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(created.page.id) })
  render(<SpacePage {...f.props} />)
  fireEvent.click(await screen.findByRole('button', { name: t('space.propertyCount', { count: 1 }) }))
  const sheet = within(await screen.findByRole('dialog', { name: t('page.properties') }))
  fireEvent.click(sheet.getByText(t('database.schemaAdvanced')))
  expect((sheet.getAllByRole('button', { name: t('db.trigger') }).at(-1) as HTMLButtonElement).disabled).toBe(true)
})
