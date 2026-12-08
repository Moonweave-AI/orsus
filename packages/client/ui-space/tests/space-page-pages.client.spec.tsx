// @vitest-environment jsdom
/** SpacePage wiki indexes and database automation triggers driven through the real Store. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { disposeFixtures, fixture, patched, t } from './space-page-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

it('routes organization wiki pages to the editable page view instead of the non-editable wiki index', async () => {
  const f = await fixture()
  const wiki = await f.host.space.createPage({ spaceId: f.spaceId, title: 'Wiki', kind: 'organization', organizationRole: 'wiki', bodyKind: 'prose', mediaType: 'text/plain', text: 'Initial wiki notes' })
  await f.store.refresh()
  await act(async () => { await f.store.selectPage(wiki.page.id); f.store.show('page') })
  const props = patched(f.props, screen => screen.snapshot === null ? screen : ({ ...screen, actorId: 'owner' }))
  render(<SpacePage {...props} />)
  expect(await screen.findByRole('textbox', { name: t('title.placeholder') })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: t('wiki.home') })).toBeNull()
  expect(screen.queryByRole('heading', { name: t('wiki.all') })).toBeNull()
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
