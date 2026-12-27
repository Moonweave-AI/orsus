// @vitest-environment jsdom
/** Catalog navigation and source panels preserve the existing provider actions. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { FeedCatalogFixture } from './fixtures/feed-catalog.fixture.tsx'
import { FeedItem, formatFeedTime } from '../src/client/FeedItems.tsx'
import { en, zh } from '../src/client/locales.ts'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'

afterEach(cleanup)

it('filters real cards without treating public access or unchecked browser sessions as connected accounts', async () => {
  render(<FeedCatalogFixture />)
  const catalog = await screen.findByRole('region', { name: en.catalogAll })
  const statuses = within(catalog).getByRole('group', { name: en.catalogConnectionFilter })
  fireEvent.click(within(statuses).getByRole('button', { name: /^Public access/ }))
  expect(within(catalog).getByRole('button', { name: '知乎' })).toBeTruthy()
  expect(within(catalog).queryByRole('button', { name: '小红书' })).toBeNull()
  fireEvent.click(within(statuses).getByRole('button', { name: /^Connected/ }))
  expect(within(catalog).getByRole('button', { name: 'GitHub' })).toBeTruthy()
  expect(within(catalog).queryByRole('button', { name: 'Bilibili' })).toBeNull()
  fireEvent.click(within(statuses).getByRole('button', { name: /^All sources/ }))
  // FeedDiscoveryBar provides the single unified searchbox on the catalog view (no duplicate catalog searchbox).
  expect(within(catalog).queryByRole('searchbox')).toBeNull()
  fireEvent.change(screen.getByRole('searchbox', { name: en.crossSearchLabel }), { target: { value: '不存在' } })
  expect(within(catalog).getByRole('status').textContent).toContain(en.catalogNoMatches)
  fireEvent.click(within(catalog).getByRole('button', { name: en.catalogReset }))
  const sourceButton = within(catalog).getByRole('button', { name: 'Bilibili' })
  fireEvent.click(sourceButton)
  fireEvent.click(screen.getByRole('button', { name: en.sourceBack }))
  expect(document.activeElement).toBe(sourceButton)
})

it('switches actual panels from segmented tabs and keyboard navigation without changing the URL', async () => {
  render(<FeedCatalogFixture />)
  fireEvent.click(await screen.findByRole('button', { name: 'Bilibili' }))
  fireEvent.click(screen.getByRole('button', { name: /^Trending/ }))
  const before = window.location.href
  expect(screen.getByRole('tabpanel', { name: en.sourceReadTab })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: en.sourceSearchTab }))
  expect(screen.getByRole('tab', { name: en.sourceSearchTab }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('button', { name: en.read })).toBeNull()
  expect(screen.getByRole('tabpanel', { name: en.sourceSearchTab })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('tab', { name: en.sourceSearchTab }), { key: 'End' })
  expect(screen.getByRole('tabpanel', { name: en.sourceAboutTab })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: en.sourceAboutTab }))
  expect(window.location.href).toBe(before)
})

it('propagates checked browser status to the catalog, and clears the saved badge after explicit sign-out', async () => {
  render(<FeedCatalogFixture />)
  fireEvent.click(await screen.findByRole('button', { name: 'Bilibili' }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  fireEvent.click(await screen.findByRole('button', { name: en.desktopLogin }))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(en.savedSession) })
  fireEvent.click(screen.getByRole('button', { name: en.sourceBack }))
  const card = screen.getByRole('button', { name: 'Bilibili' })
  expect(card.textContent).toContain(en.savedSession + ' · Following')
  expect(card.textContent).not.toContain(en.catalogConnected)
  fireEvent.click(card)
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  fireEvent.click(await screen.findByRole('button', { name: en.desktopLogout }))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(en.signedOut) })
  fireEvent.click(screen.getByRole('button', { name: en.sourceBack }))
  expect(screen.getByRole('button', { name: 'Bilibili' }).textContent).toContain(en.catalogSignIn)
})

it('removes cached browser-session evidence when a read reports an expired session', async () => {
  const view = render(<FeedCatalogFixture />)
  fireEvent.click(await screen.findByRole('button', { name: 'Bilibili' }))
  fireEvent.click(screen.getByRole('button', { name: /^Following/ }))
  fireEvent.click(await screen.findByRole('button', { name: en.desktopLogin }))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(en.savedSession) })
  view.rerender(<FeedCatalogFixture expired />)
  fireEvent.click(screen.getByRole('button', { name: en.read }))
  await waitFor(() => { expect(screen.getByRole('status').textContent).toBe(en.signedOut) })
  fireEvent.click(screen.getByRole('button', { name: en.sourceBack }))
  expect(screen.getByRole('button', { name: 'Bilibili' }).textContent).toContain(en.catalogSignIn)
})

it('records the localized catalog and selected capability panel', async () => {
  render(<FeedCatalogFixture chinese />)
  const catalog = await screen.findByRole('region', { name: '全部来源' })
  await waitFor(() => { expect(within(catalog).getByRole('button', { name: 'GitHub' }).textContent).toContain('已连接') })
  const catalogText = catalog.textContent
  fireEvent.click(within(catalog).getByRole('button', { name: 'Bilibili' }))
  fireEvent.click(screen.getByRole('button', { name: /^热门与榜单/ }))
  fireEvent.click(screen.getByRole('tab', { name: '详情' }))
  const detail = screen.getByRole('tabpanel')
  expect({ catalog: catalogText, capabilityPanel: detail.textContent }).toMatchSnapshot()
})

it('formats ISO feed timestamps into localized readable labels while preserving machine-readable dateTime', () => {
  expect(formatFeedTime('2026-12-01T10:00:00.000Z', 'en')).toBe('Dec 1, 2026 · 10:00')
  expect(formatFeedTime('2026-12-01T10:00:00.000Z', 'zh')).toBe('2026年12月1日 · 10:00')
  expect(formatFeedTime('2026-01-02', 'en')).toBe('Jan 2, 2026')
  expect(formatFeedTime('now', 'en')).toBe('now')
  const { container } = render(
    <FeedItem
      item={{ id: 't1', title: 'Modern Card', url: 'https://example.com/a', publishedAt: '2026-12-01T10:00:00.000Z', summary: 'Clean summary' }}
      origin="GitHub"
      t={makeTranslate(en)}
    />,
  )
  const timeEl = container.querySelector('time')
  expect(timeEl?.getAttribute('datetime')).toBe('2026-12-01T10:00:00.000Z')
  expect(timeEl?.textContent).toBe('Dec 1, 2026 · 10:00')
  cleanup()
  const zhView = render(
    <FeedItem
      item={{ id: 't2', title: '中文卡片', publishedAt: '2026-12-01T10:00:00.000Z' }}
      t={makeTranslate(zh)}
    />,
  )
  expect(zhView.container.querySelector('time')?.textContent).toBe('2026年12月1日 · 10:00')
})
