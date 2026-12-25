// @vitest-environment jsdom
/** Page activity keeps outcomes scoped to the selected page and expands retained history. */
import { within, act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpaceActivityFilters } from '../src/client/SpaceActivityFilters.tsx'
import { SpacePageActivity, SpaceTeamActivity } from '../src/client/SpaceTeamActivity.tsx'
import { teamActivityText } from '../src/client/team-presentation.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en, zh } from '../src/client/locales.ts'
import type { ResourceSnapshot } from '@moonweaveai/orsus-client-resources/client'
import type { ActivityViewConfig, TeamActivity, TeamActivityPage, TeamMember } from '@moonweaveai/orsus-space/types'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { api } from './space-api.ts'

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

/** Open the listbox select whose accessible name ends with `name` and pick `option`. */
function choose(name: string, option: string): void {
  fireEvent.click(screen.getByRole('button', { name: label => label.endsWith(name) }))
  fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: option }))
}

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
    at: '2026-10-25T12:00:00Z', detail: 'failed: Original failure detail', target: null, result: 'applied' as const, undoable: false }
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
    target: { pageId: id, title: id, kind: 'page', relativePath: null }, result: 'applied', undoable: false,
  })
  const items = [item('older-agent', 'agent'), item('older-human', 'person'), item('older-unknown', 'unknown')]
  const newer = [item('newer-update', 'agent', 'update-page'),
    ...Array.from({ length: 7 }, (_value, index) => item(`newer-human-${index}`, 'person'))]
  const useResource = vi.fn<(address: string) => ResourceSnapshot<{ kind: 'activity'; value: TeamActivityPage }>>((address) => {
    const cursor = new URL(address).searchParams.get('cursor')
    return { status: 'live', failure: undefined, value: { kind: 'activity',
      value: cursor === null ? { items: newer, nextCursor: 'older' }
        : { items, nextCursor: null } } }
  })
  const readResource = vi.fn().mockImplementation(useResource)
  const openPage = vi.fn()
  const onRetry = vi.fn()
  const members = [member('agent', 'ai')]
  const actorKinds = { agent: 'agent', person: 'human' } as const
  const view = (actors: ActivityViewConfig['actors']) => <SpaceTeamActivity spaceId="space" actorId="viewer" memberId={undefined}
    members={members} actorKinds={actorKinds} avatars={{}} t={key => en[key]} filters={{ actions: ['create-page'], actors }} useResource={readResource}
    openPage={openPage} onRetry={onRetry} />
  const rendered = render(view({ kind: 'agents' }))
  expect(screen.queryByText(en['teams.noActivity'])).toBeNull()
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  fireEvent.click(screen.getByRole('button', { name: 'older-agent' }))
  expect(openPage).toHaveBeenCalledExactlyOnceWith('older-agent')
  expect(screen.queryByRole('button', { name: 'older-human' })).toBeNull()

  rendered.rerender(view({ kind: 'humans' }))
  expect(screen.getAllByRole('article')).toHaveLength(5)
  expect(screen.queryByRole('button', { name: 'older-human' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  expect(screen.getAllByRole('article')).toHaveLength(7)
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  expect(screen.getByRole('button', { name: 'older-human' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'older-unknown' })).toBeNull()

  rendered.rerender(view({ kind: 'selected', memberIds: ['agent:agent', 'unknown'] }))
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  expect(screen.getByRole('button', { name: 'older-agent' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'older-unknown' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'older-human' })).toBeNull()

  rendered.rerender(view({ kind: 'selected', memberIds: ['absent'] }))
  fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  expect(screen.getByText(en['teams.noActivity'])).toBeTruthy()

  useResource.mockReturnValue({ status: 'failed', failure: new RemoteError('teams/forbidden', 'Access removed', {}),
    value: { kind: 'activity', value: { items, nextCursor: null } } })
  rendered.rerender(view({ kind: 'all' }))
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('Access removed')
  fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
  expect(onRetry).toHaveBeenCalledOnce()
})

it('keeps a filter edit after a failed save and saves the selected members and actions on retry', async () => {
  const person: TeamMember = {
    id: 'person', kind: 'human', name: 'Space reviewer', avatar: { kind: 'monogram' }, responsibility: '', roleDescription: '',
    instructions: null, modelId: null, status: 'active', collaboratorIds: [],
    permissions: { readableScope: 'space', writableScope: 'selected', toolPreset: null, role: null },
  }
  const save = vi.fn<(filters: ActivityViewConfig) => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const agent: TeamMember = { ...person, id: 'resident', name: 'Resident reviewer', kind: 'ai' }
  const view = (filters: ActivityViewConfig) => <SpaceActivityFilters filters={filters} members={[person, agent]} save={save}
    t={key => en[key]} />
  const initial: ActivityViewConfig = { actions: ['extension-action'], actors: { kind: 'all' } }
  const rendered = render(view(initial))
  fireEvent.click(screen.getByText(en['activity.filters.label']))
  choose(en['activity.filters.actors'], en['activity.filters.selected'])
  const member = screen.getByRole('checkbox', { name: 'Space reviewer' })
  fireEvent.click(member)
  fireEvent.click(member)
  fireEvent.click(member)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Resident reviewer' }))
  const action = screen.getByRole('checkbox', { name: en['teams.action.createPage'] })
  fireEvent.click(action)
  fireEvent.click(action)
  fireEvent.click(action)
  const submit = screen.getByRole('button', { name: en['teams.save'] })
  fireEvent.click(submit)
  expect((await screen.findByRole('alert')).textContent).toBe(en['activity.filters.saveFailed'])
  expect(save).toHaveBeenLastCalledWith({
    actions: ['extension-action', 'create-page'], actors: { kind: 'selected', memberIds: ['human:person', 'agent:resident'] },
  })
  fireEvent.click(screen.getByRole('button', { name: en['activity.filters.clearActions'] }))
  fireEvent.click(submit)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  const saved: ActivityViewConfig = { actions: [], actors: { kind: 'selected', memberIds: ['human:person', 'agent:resident'] } }
  expect(save).toHaveBeenLastCalledWith(saved)
  rendered.rerender(view(saved))
  expect(member).toHaveProperty('checked', true)
  choose(en['activity.filters.actors'], en['activity.filters.all'])
  expect(screen.queryByRole('checkbox', { name: 'Space reviewer' })).toBeNull()
})

it('retains an unsaved edit on collapse and discards it explicitly', async () => {
  const result = Promise.withResolvers<boolean>()
  const save = vi.fn(() => result.promise)
  render(<SpaceActivityFilters filters={{ actions: [], actors: { kind: 'all' } }} members={[]} save={save} t={key => en[key]} />)
  const toggle = screen.getByText(en['activity.filters.label'])
  const disclosure = toggle.closest('details')!
  const form = disclosure.querySelector('form')!
  fireEvent.click(toggle)
  const actor = screen.getByRole('button', { name: label => label.endsWith(en['activity.filters.actors']) })
  fireEvent.submit(form)
  expect(save).not.toHaveBeenCalled()
  choose(en['activity.filters.actors'], en['activity.filters.humans'])
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  expect(actor.textContent).toContain(en['activity.filters.humans'])
  fireEvent.click(screen.getByRole('button', { name: en['activity.filters.discard'] }))
  expect(actor.textContent).toContain(en['activity.filters.all'])
  choose(en['activity.filters.actors'], en['activity.filters.agents'])
  fireEvent.submit(form)
  expect(screen.getByRole('button', { name: en['editor.saving'] })).toHaveProperty('disabled', true)
  fireEvent.submit(form)
  expect(save).toHaveBeenCalledExactlyOnceWith({ actions: [], actors: { kind: 'agents' } })
  fireEvent.click(toggle)
  await act(async () => { result.reject(new Error('connection closed')) })
  fireEvent.click(toggle)
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(actor.textContent).toContain(en['activity.filters.agents'])
})

it('shows the why item only for rows carrying an origin and opens it only when the host provides a handler', () => {
  const origin = { kind: 'resident-ledger', entryId: 'entry-1', sessionId: 'session-1', eventId: null } as const
  const row = (id: string, extra: Partial<TeamActivity>): TeamActivity => ({
    id, actorId: 'agent', actorName: 'agent', action: 'update-page', at: '2026-10-25T12:00:00Z',
    detail: 'resident ledger entry-9', target: null, result: 'applied', undoable: false, ...extra })
  const items = [row('with-origin', { origin }), row('without-origin', {})]
  const useResource = (): ResourceSnapshot<{ kind: 'activity'; value: TeamActivityPage }> =>
    ({ status: 'live', failure: undefined, value: { kind: 'activity', value: { items, nextCursor: null } } })
  const openOrigin = vi.fn()
  const view = (handler: typeof openOrigin | undefined) => <SpaceTeamActivity spaceId="space" actorId="viewer" memberId={undefined}
    members={[]} avatars={{}} t={key => en[key]} useResource={useResource as never} openPage={vi.fn()} onRetry={vi.fn()}
    openOrigin={handler} />
  const rendered = render(view(undefined))
  expect(screen.getAllByText(en['teams.activity.whyOrigin'])).toHaveLength(1)
  expect(screen.queryByRole('button', { name: en['teams.activity.why'] })).toBeNull()
  rendered.rerender(view(openOrigin))
  expect(screen.queryByText(en['teams.activity.whyOrigin'])).toBeNull()
  expect(screen.getAllByRole('button', { name: en['teams.activity.why'] })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: en['teams.activity.why'] }))
  expect(openOrigin).toHaveBeenCalledExactlyOnceWith(origin)
})
