// @vitest-environment jsdom
/** Page activity keeps outcomes scoped to the selected page and expands retained history. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { SpacePageActivity } from '../src/client/SpaceTeamActivity.tsx'
import { teamActivityText } from '../src/client/team-presentation.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import { api } from './space-api.ts'

afterEach(cleanup)

it('shows only the open page outcomes, then expands the older entries with localized actors and actions', async () => {
  const host = await api()
  try {
    const store = new SpaceScreenStore(host.api)
    await store.createSpace('Activity timeline')
    await store.createPage('content', 'Source page')
    const pageId = store.getSnapshot().pageId!
    for (let index = 0; index < 7; index++) await store.save(`Evidence ${index}`)
    await store.createPage('content', 'Other page')
    await store.save('Other page content')
    const current = store.getSnapshot().snapshot!
    const snapshot = { ...current, receipts: current.receipts.map(receipt => ({ ...receipt, createdAt: '2026-10-25T12:00:00Z' })) }
    const receipts = snapshot.receipts.filter(receipt => receipt.items.some(item => item.targetId === pageId))
    expect(receipts.length).toBeGreaterThan(5)
    const view = render(<SpacePageActivity snapshot={snapshot} pageId={pageId} avatars={{}} t={key => en[key]}
      openPage={() => { throw new Error('No page navigation requested') }} />)
    expect(view.container.querySelectorAll('article')).toHaveLength(5)
    expect(screen.getAllByText(en['comment.you'])).toHaveLength(5)
    expect(view.container.textContent).not.toContain('Other page')
    expect(view.container.textContent).not.toContain('append-revision')
    expect(view.container.textContent).not.toContain('succeeded:')
    while (screen.queryByRole('button', { name: en['teams.more'] }) !== null) {
      fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
    }
    expect(view.container.querySelectorAll('article')).toHaveLength(receipts.length)
    expect(view.container.querySelectorAll('h3')).toHaveLength(1)
  } finally { await host.dispose() }
})

it('presents unfamiliar activity as a localized update while retaining its failure detail', async () => {
  const item = { id: 'event', actorId: 'owner', actorName: 'owner', action: 'unfamiliar-operation',
    at: '2026-10-25T12:00:00Z', detail: 'failed: Original failure detail', target: null }
  const labels = [zh, en].map(dictionary => teamActivityText(item, key => dictionary[key]))
  expect(labels.every(label => label.detail.includes('Original failure detail'))).toBe(true)
  await expect(JSON.stringify(labels, null, 2) + '\n').toMatchFileSnapshot('./expected/activity-fallback.txt')
})
