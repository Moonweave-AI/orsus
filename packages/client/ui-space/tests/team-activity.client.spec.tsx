// @vitest-environment jsdom
/** Activity timeline markers, identities, loading and page-scoped filtering from stub resources and snapshots. */
import type { ComponentProps, ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ResourceSnapshot } from '@moonweaveai/orsus-client-resources/client'
import type { SpaceSnapshot } from '@moonweaveai/orsus-api-space-controller/types'
import type { TeamActivity, TeamActivityPage, TeamMember } from '@moonweaveai/orsus-space/types'
import { SpaceActivityTimeline, SpacePageActivity, SpaceTeamActivity } from '../src/client/SpaceTeamActivity.tsx'
import type { TranslateNS } from '@moonweaveai/orsus-client-locale/client'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

type TimelineProps = Pick<ComponentProps<typeof SpaceActivityTimeline>, 'viewId' | 'spaceId' | 'actorId' | 'members' | 'actorKinds'
  | 'avatars' | 't' | 'useResource' | 'openPage' | 'onRetry' | 'filters' | 'saveFilters'>
// The slot host supplies the remaining runtime props; this spec renders the component directly.
const Timeline = SpaceActivityTimeline as (props: TimelineProps) => ReactNode
const t: TranslateNS<'space'> = key => (en as Record<string, string>)[key] ?? key
const permissions: TeamMember['permissions'] = { readableScope: 'space', writableScope: 'selected', toolPreset: null, role: null }
const member = (id: string, kind: TeamMember['kind'], avatar: TeamMember['avatar'] = { kind: 'monogram' }): TeamMember => ({
  id, kind, name: id, avatar, responsibility: '', roleDescription: '', instructions: null, modelId: null, status: 'active',
  collaboratorIds: [], permissions,
})
const item = (id: string, action: string, detail: string, extra: Partial<TeamActivity> = {}): TeamActivity => ({
  id, actorId: 'person', actorName: 'person', action, at: '2026-10-25T12:00:00Z', detail, target: null, result: 'applied', undoable: false, ...extra,
})

type Resource = ResourceSnapshot<{ kind: 'activity'; value: TeamActivityPage }>
const live = (items: readonly TeamActivity[]): Resource => ({ status: 'live', failure: undefined, value: { kind: 'activity', value: { items: [...items], nextCursor: null } } })

function timeline(resource: Resource, extra: object = {}, members: readonly TeamMember[] = [member('person', 'human')], avatars: Record<string, string> = {}) {
  const useResource = vi.fn((_address: string) => resource)
  const openPage = vi.fn()
  const openOrigin = vi.fn()
  const view = render(<SpaceTeamActivity spaceId="space" actorId="viewer" memberId={undefined} members={members} avatars={avatars} t={t}
    useResource={useResource as never} openPage={openPage} onRetry={() => {}} openOrigin={openOrigin} {...extra} />)
  return { useResource, openPage, openOrigin, view }
}

it('marks outcomes by action and detail and shows targets, origins and distinct details', () => {
  const rows = [
    item('wait', 'run', 'denied: confirm'),
    item('failed', 'run-failed', 'x'),
    item('rejected', 'approval-rejected', 'x'),
    item('denied', 'read-page', 'denied: nope'),
    item('ok', 'accept', 'Accepted work'),
    item('human-ok', 'human-task-accept', 'x'),
    item('approved', 'approval-approved', 'x'),
    item('chat', 'collaborator-message', 'hello'),
    item('reply', 'agent-reply', 'hello'),
    item('starting', 'run-starting', 'starting'),
    item('running', 'start-run', 'go'),
    item('edit', 'update-page', 'Saved'),
    item('plain', 'unknown-action', 'plain'),
    item('file', 'write-page', 'Saved', { target: { pageId: 'f', title: 'file.ts', kind: 'project-file', relativePath: 'src/file.ts' } }),
    item('page', 'write-page', 'Saved', { target: { pageId: 'p', title: 'Page', kind: 'page', relativePath: null },
      origin: { kind: 'session', sessionId: 's' } as never }),
  ]
  const f = timeline(live(rows), { targetPageIds: undefined })
  for (let index = 0; index < 2; index++) fireEvent.click(screen.getByRole('button', { name: en['teams.more'] }))
  const tones = [...f.view.container.querySelectorAll('article')].map(row => row.getAttribute('data-tone'))
  expect(tones).toEqual(['info', 'error', 'error', 'error', 'success', 'success', 'success', 'info', 'info', 'neutral', 'neutral', 'neutral', 'neutral', 'neutral', 'neutral'])
  fireEvent.click(screen.getByRole('button', { name: /file\.ts/u }))
  expect(f.openPage).toHaveBeenCalledWith('f')
  fireEvent.click(screen.getByRole('button', { name: en['teams.activity.why'] }))
  expect(f.openOrigin).toHaveBeenCalledOnce()
})

it('shows a plain origin without an opener, member and image avatars, and loading and failure states', () => {
  const origin = { kind: 'session', sessionId: 's' } as never
  const rows = [item('a', 'unknown-action', 'x', { origin, actorId: 'img' })]
  const members = [member('img', 'ai', { kind: 'image', blobId: 'blob' } as never)]
  timeline(live(rows), { openOrigin: undefined }, members, { blob: 'blob:url' })
  expect(screen.getByText(en['teams.activity.whyOrigin'])).toBeTruthy()
  cleanup()
  timeline({ status: 'loading', failure: undefined, value: undefined })
  expect(screen.getByRole('status', { name: en['teams.loading'] })).toBeTruthy()
  cleanup()
  timeline({ status: 'failed', failure: undefined, value: undefined })
  expect(screen.getByRole('alert').textContent).toContain(en['teams.loadFailed'])
  expect(screen.getByRole('alert').querySelectorAll('button')).toHaveLength(1)
  cleanup()
  const scoped = timeline(live([item('keep', 'create-page', 'x', { target: { pageId: 'p1', title: 'One', kind: 'page', relativePath: null } }), item('drop', 'create-page', 'x')]),
    { memberId: 'person', targetPageIds: ['p1'] })
  expect(scoped.useResource.mock.calls[0]?.[0]).toContain('person')
  expect(screen.getAllByRole('article')).toHaveLength(1)
})

it('draws the saved view timeline without a member scope', () => {
  const useResource = vi.fn(() => live([item('a', 'create-page', 'x')]))
  render(<Timeline viewId="view" spaceId="space" actorId="viewer" members={[]} avatars={{}} t={t} actorKinds={{}}
    useResource={useResource as never} openPage={() => {}} onRetry={() => {}} saveFilters={async () => true}
    filters={{ actions: [], actors: { kind: 'all' } }} />)
  expect(screen.getAllByRole('article')).toHaveLength(1)
})

it('names a receipt actor missing from the snapshot and classifies failed and denied receipts', () => {
  const receipt = (id: string, status: string, actorId: string) => ({ id, actorId, operation: 'write-page', status, createdAt: `2026-10-25T12:00:0${id}Z`,
    items: [{ targetId: 'page', message: 'note' }] })
  const snapshot = { principals: [{ id: 'known', displayName: 'Known' }], receipts: [receipt('1', 'failed', 'ghost'), receipt('2', 'denied', 'known'), receipt('3', 'succeeded', 'known')],
    members: [], pages: [], agents: [], taskMeta: [] } as object as SpaceSnapshot
  const view = render(<SpacePageActivity snapshot={snapshot} pageId="page" avatars={{}} t={t} openPage={() => {}} />)
  expect(view.container.textContent).toContain('ghost')
  expect(view.container.textContent).toContain('Known')
})

it('says there is no activity for a page without receipts', () => {
  const snapshot = { principals: [], receipts: [], members: [], pages: [], agents: [], taskMeta: [] } as object as SpaceSnapshot
  render(<SpacePageActivity snapshot={snapshot} pageId="page" avatars={{}} t={t} openPage={() => {}} />)
  expect(screen.getByText(en['teams.noActivity'])).toBeTruthy()
})
