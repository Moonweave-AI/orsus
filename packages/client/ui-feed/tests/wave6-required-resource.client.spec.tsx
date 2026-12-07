// @vitest-environment jsdom
/** Public Desktop metadata fixtures control resource labels and read submission in the feed panel. */
import { makeTranslate } from '@moonweaveai/cantilune-client-test-runtime'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FeedSource, FeedSourceId } from '@moonweaveai/cantilune-feed-collector/types'
import type { DesktopFeedBridge, DesktopFeedSource } from '@moonweaveai/cantilune-feed-collector/desktop-types'
import { FeedPage, type FeedPageProps } from '../src/client/FeedPage.tsx'
import { en } from '../src/client/locales.ts'

const stamp = '2026-11-07T00:00:00.000Z'
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it.each([
  ['Product Hunt', 'feed-bce879427eb35f36', 'url', 'https://www.producthunt.com/@fixture-maker'],
  ['ResearchGate', 'feed-543bff8b70f19bc8', 'channel', 'https://www.researchgate.net/profile/Fixture-Researcher'],
] as const)('requires the selected resource in the %s F2 UI before sending a read', async (name, sourceId, inputKind, resource) => {
  const flow = 'F2'
  const source: FeedSource = { id: sourceId as FeedSourceId, name, category: 'Discovery', flows: [flow], available: [] }
  const desktopSource: DesktopFeedSource = {
    id: source.id, flows: [flow], loginFlows: [flow], inputFlows: { F2: inputKind }, canConnect: true,
  }
  const read = vi.fn<DesktopFeedBridge['read']>(async () => ({ status: 'ok', fetchedAt: stamp, items: [] }))
  const desktop: DesktopFeedBridge = {
    catalog: async () => [desktopSource], read,
    connection: async () => 'saved-session', open: async () => {}, disconnect: async () => {},
  }
  const props: FeedPageProps = {
    t: makeTranslate(en), desktop, catalog: async () => [source],
    read: async () => ({ status: 'unavailable' }), readInput: async () => ({ status: 'unavailable' }),
    mastodonConnection: async () => null, beginMastodon: async () => null, finishMastodon: async () => null,
    finishMastodonResult: async () => ({ ok: false, code: 'pending' }), disconnectMastodon: async () => true,
  }
  render(createElement(FeedPage, props))
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
  const flowButton = screen.getByRole('button', { name: new RegExp(`^${en[flow]}`) })
  fireEvent.click(flowButton)
  const button = await screen.findByRole('button', { name: 'Read' })
  await waitFor(() => { expect(button).toHaveProperty('disabled', true) })
  const input = screen.getByRole('textbox')
  const before = { flowLabel: flowButton.getAttribute('aria-label'), resourceLabel: input.closest('label')?.textContent, readDisabled: button.hasAttribute('disabled') }
  fireEvent.click(button)
  expect(read).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: resource } })
  await waitFor(() => { expect(button).toHaveProperty('disabled', false) })
  fireEvent.click(button)
  await screen.findByText('No items found.')
  expect(read).toHaveBeenCalledWith(source.id, flow, resource)
  await expect(JSON.stringify({ source: name, flow, before, submitted: { source: source.id, flow, resource } }, null, 2) + '\n')
    .toMatchFileSnapshot(`./expected/wave6-required-resource-${name === 'Product Hunt' ? 'product-hunt' : 'researchgate'}.json`)
})
