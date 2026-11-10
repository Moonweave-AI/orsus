// @vitest-environment jsdom
/** Page activity keeps outcomes scoped to the selected page and expands retained history. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePageActivity, SpaceTeamActivity } from '../src/client/SpaceTeamActivity.tsx'
import { teamActivityText } from '../src/client/team-presentation.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import type { ResourceSnapshot } from '@moonweaveai/dsh-client-resources/client'
import type { ActivityViewConfig, TeamActivity, TeamActivityPage, TeamMember } from '@moonweaveai/dsh-space/types'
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

it('filters action and actor across older pages and hides retained rows when access is denied', () => {
  const permissions: TeamMember['permissions'] = { readableScope: 'space', writableScope: 'selected', toolPreset: null, role: null }
  const member = (id: string, kind: TeamMember['kind']): TeamMember => ({
    id, kind, name: id, avatar: { kind: 'monogram' }, responsibility: '', roleDescription: '', instructions: null,
    modelId: null, status: 'active', collaboratorIds: [], permissions,
  })
  const item = (id: string, actorId: string, action = 'create-page'): TeamActivity => ({
    id, actorId, actorName: actorId, action, at: '2026-10-25T12:00:00Z', detail: id,
    target: { pageId: id, title: id, kind: 'page', relativePath: null },
  })
  const items = [item('older-agent', 'agent'), item('older-human', 'person'), item('older-unknown', 'unknown')]
  const useResource = vi.fn<(address: string) => ResourceSnapshot<{ kind: 'activity'; value: TeamActivityPage }>>((address) => {
    const cursor = new URL(address).searchParams.get('cursor')
    return { status: 'live', failure: undefined, value: { kind: 'activity',
      value: cursor === null ? { items: [item('newer-update', 'agent', 'update-page')], nextCursor: 'older' }
        : { items, nextCursor: null } } }
  })
  const readResource = vi.fn().mockImplementation(useResource)
  const openPage = vi.fn()
  const onRetry = vi.fn()
  const members = [member('agent', 'ai'), member('person', 'human')]
  const view = (actors: ActivityViewConfig['actors']) => <SpaceTeamActivity spaceId="space" actorId="viewer" memberId={undefined}
    members={members} avatars={{}} t={key => en[key]} filters={{ actions: ['create-page'], actors }} useResource={readResource}
    openPage={openPage} onRetry={onRetry} />
  const rendered = render(view({ kind: 'agents' }))
  expect(screen.queryByText(en['teams.noActivity'])).toBeNull()
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  fireEvent.click(screen.getByRole('button', { name: 'older-agent' }))
  expect(openPage).toHaveBeenCalledExactlyOnceWith('older-agent')
  expect(screen.queryByRole('button', { name: 'older-human' })).toBeNull()

  rendered.rerender(view({ kind: 'humans' }))
  expect(screen.getByRole('button', { name: 'older-human' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'older-unknown' })).toBeNull()

  rendered.rerender(view({ kind: 'selected', memberIds: ['agent:agent', 'unknown'] }))
  expect(screen.getByRole('button', { name: 'older-agent' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'older-unknown' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'older-human' })).toBeNull()

  rendered.rerender(view({ kind: 'selected', memberIds: ['absent'] }))
  expect(screen.getByText(en['teams.noActivity'])).toBeTruthy()

  useResource.mockReturnValue({ status: 'failed', failure: { code: 'teams/forbidden', message: 'Access removed', details: {} },
    value: { kind: 'activity', value: { items, nextCursor: null } } })
  rendered.rerender(view({ kind: 'all' }))
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('Access removed')
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(onRetry).toHaveBeenCalledOnce()
})
