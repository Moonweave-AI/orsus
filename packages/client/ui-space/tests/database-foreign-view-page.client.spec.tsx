// @vitest-environment jsdom
/** The database page hands a saved view of a kind it cannot draw to the `space.database.view` slot. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { SlotCore, type HostObservable, type PropsRenderSlots } from '@moonweaveai/orsus-client-ui-slots'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from './space-api.ts'
import { zh, type SpaceKey } from '../src/client/locales.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { SpaceTeamActivity } from '../src/client/SpaceTeamActivity.tsx'
import { SpacePage, type SpacePageProps } from '../src/client/SpacePage.tsx'
import type { SpaceViewOwnerProps } from '../src/client/SpaceViewSlot.ts'
import { viewRendererKindsSource } from '../src/client/view-renderer-kinds.ts'

afterEach(cleanup)

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = zh[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

function isOwner(value: unknown): value is SpaceViewOwnerProps {
  return typeof value === 'object' && value !== null && 'view' in value && 'rows' in value
}

function declareViewSlot(slots: SlotCore): void {
  slots.register({
    name: 'root', children: { 'space.view': { kind: 'keyed', scope: 'root' } },
  }, (_props: PropsRenderSlots<'space.view'>) => null)
}

async function mounted(renderView: (owner: SpaceViewOwnerProps, fallback: ReactNode, useResource: SpacePageProps['useResource']) => ReactNode,
  kind = 'mind-map',
  renderers: HostObservable<readonly string[]> = viewRendererKindsSource(new SlotCore()),
  resource?: (host: Awaited<ReturnType<typeof api>>) => SpacePageProps['useResource'],
  peekCard: SpacePageProps['peekCard'] = () => { throw new Error('No card preview requested') }) {
  const host = await api()
  host.space.registerViewKind('mind-map', { validate: () => null })
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Views')
  await store.createDatabase('Tasks', 'Stage', 'Due')
  await store.addRow('First row')
  await store.saveDatabaseView({
    name: 'Map', kind, filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  })
  const useResource: SpacePageProps['useResource'] = resource?.(host) ?? (() => ({ status: 'loading', value: undefined, failure: undefined }))
  const missing = (what: string) => async () => { throw new Error(`No ${what} expected in this scenario`) }
  render(
    <SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={peekCard}
      useResource={useResource}
      requestNativeReview={missing('independent review')}
      controlNativeProject={missing('project execution')}
      openTeamCollaboration={missing('Teams conversation')}
      resolveContentReference={missing('content reference')}
      loadContentReferences={missing('content references')}
      openGraphDataReference={missing('graph reference')}
      openContentReference={missing('content navigation')}
      loadDirectories={missing('directory catalog')}
      pickDirectory={missing('folder picker')}
      loadPermissionPresets={host.loadPermissionPresets}
      useViewRendererKinds={selector => selector(useSyncExternalStore(
        listener => renderers.subscribe(listener), () => renderers.getSnapshot()))}
      renderSlot={(name: string, owner: unknown, options?: { fallback?: ReactNode }): ReactNode => {
        if (name !== 'space.database.view' || !isOwner(owner)) throw new Error(`Unexpected slot ${name}`)
        return renderView(owner, options?.fallback, useResource)
      }}
      renderFactorySlot={() => { throw new Error('No document factory expected in this scenario') }}
      loadModels={missing('model catalog')}
      actions={createSpaceActions(store)}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      t={translate}
      openPage={(id) => { void store.selectPage(id) }}
      openSession={() => { throw new Error('No session navigation expected in this scenario') }}
      startChat={() => { throw new Error('No new chat expected in this scenario') }}
    />,
  )
  return { host, store }
}

it('hands the renderer the rows with their descendants and only their values, for a drawable kind with a registered renderer', async () => {
  const seen: SpaceViewOwnerProps[] = []
  const slots = new SlotCore()
  declareViewSlot(slots)
  slots.register({ name: 'space.view', key: 'board' }, () => null)
  const { host, store } = await mounted((owner) => {
    seen.push(owner)
    return <p>drawn board</p>
  }, 'board', viewRendererKindsSource(slots))
  try {
    await screen.findByText('drawn board')
    const first = store.getSnapshot().snapshot!.pages.find(page => page.title === 'First row')!
    const state = store.getSnapshot().snapshot!
    const spaceId = state.space.id
    await host.space.createPage({ spaceId, title: 'Subtask', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', parentId: first.id })
    await host.space.createPage({ spaceId, title: 'Elsewhere', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await act(async () => { await store.refresh() })
    const latest = seen.at(-1)!
    expect(latest.rows.map(row => row.title)).toEqual(['First row', 'Subtask'])
    await act(async () => { await store.setCell(first.id, latest.properties[0]!.id, 'Doing', null) })
    expect(seen.at(-1)!.values).toEqual([expect.objectContaining({ pageId: first.id, text: 'Doing' })])
  } finally {
    await host.dispose()
  }
})

it('shows the slot fallback notice for a saved view of a kind no plugin draws', async () => {
  const { host } = await mounted((_owner, fallback) => fallback)
  try {
    const tab = await screen.findByRole('tab', { name: 'Map' })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe(`${zh['view.unavailableTitle']}${zh['view.unavailable']}`)
  } finally {
    await host.dispose()
  }
})

it('passes database rows to the slot occupant and previews a row beside the database', async () => {
  const peekCard = vi.fn<SpacePageProps['peekCard']>()
  const { host, store } = await mounted(owner => (
    <button type="button" onClick={() => { owner.onOpen(owner.rows[0]!.id) }}>
      {`${owner.view.kind}:${owner.rows.length}:${owner.properties.length}`}
    </button>
  ), undefined, undefined, undefined, peekCard)
  try {
    const button = await screen.findByRole('button', { name: 'mind-map:1:2' })
    const databaseId = store.getSnapshot().pageId
    fireEvent.click(button)
    const row = store.getSnapshot().snapshot!.pages.find(page => page.title === 'First row')!
    expect(peekCard.mock.calls).toEqual([[row.id]])
    expect(store.getSnapshot().pageId).toBe(databaseId)
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    await host.dispose()
  }
})

it('opens a page the view hands back that is not one of its rows', async () => {
  const seen: SpaceViewOwnerProps[] = []
  const { host, store } = await mounted((owner) => { seen.push(owner); return <p>drawn</p> })
  try {
    await screen.findByText('drawn')
    const spaceId = store.getSnapshot().snapshot!.space.id
    const elsewhere = await host.space.createPage({ spaceId, title: 'Elsewhere', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain' })
    await act(async () => { await store.refresh() })
    await act(async () => { seen.at(-1)!.onOpen(elsewhere.page.id) })
    await waitFor(() => { expect(store.getSnapshot().pageId).toBe(elsewhere.page.id) })
  } finally {
    await host.dispose()
  }
})

it('switches an open board to an installed renderer and restores the built-in view when it is removed', async () => {
  const slots = new SlotCore()
  const renderers = viewRendererKindsSource(slots)
  const { host } = await mounted(() => <p>drawn board</p>, 'board', renderers)
  try {
    expect(screen.getByLabelText(zh['db.search'])).toBeTruthy()
    const original = renderers.getSnapshot()
    expect(renderers.getSnapshot()).toBe(original)
    let remove = () => {}
    await act(async () => {
      declareViewSlot(slots)
      remove = slots.register({ name: 'space.view', key: 'board' }, () => null)
    })
    expect(await screen.findByText('drawn board')).toBeTruthy()
    expect(screen.queryByLabelText(zh['db.search'])).toBeNull()
    expect(renderers.getSnapshot()).toEqual(['board'])
    await act(async () => { remove() })
    expect(screen.getByLabelText(zh['db.search'])).toBeTruthy()
    expect(screen.queryByText('drawn board')).toBeNull()
  } finally {
    await host.dispose()
  }
})

it('creates an Activity view and opens an authorized page from its timeline', async () => {
  const slots = new SlotCore()
  declareViewSlot(slots)
  slots.register({ name: 'space.view', key: 'activity' }, () => null)
  const addresses: string[] = []
  const peekCard = vi.fn<SpacePageProps['peekCard']>()
  const { host, store } = await mounted((owner, fallback, useResource) => {
    if (owner.view.kind !== 'activity' || owner.activity === undefined) return fallback
    const actions = owner.view.config?.actions
    if (!Array.isArray(actions) || !actions.every(action => typeof action === 'string')) throw new Error('Missing saved actions')
    return <SpaceTeamActivity {...owner.activity} filters={{ actions, actors: { kind: 'all' } }} memberId={undefined}
      openPage={owner.onOpen} t={translate} useResource={useResource} />
  }, 'table', viewRendererKindsSource(slots), host => vi.fn().mockImplementation((address: string) => {
    const url = new URL(address)
    addresses.push(url.pathname)
    if (url.host !== 'team' || url.pathname !== '/activity') return { status: 'loading', failure: undefined, value: undefined }
    return { status: 'live', failure: undefined, value: { kind: 'activity', value: host.space.teamActivity({
      spaceId: url.searchParams.get('spaceId')!,
      actorId: url.searchParams.get('actorId')!,
      cursor: url.searchParams.get('cursor'), limit: 20,
    }) } }
  }), peekCard)
  try {
    const snapshot = store.getSnapshot().snapshot!
    const row = snapshot.pages.find(page => page.title === 'First row')!
    await host.space.recordTeamActivity(snapshot.space.id, 'owner', 'set-property', row.id, 'Excluded action')
    fireEvent.click(screen.getByRole('button', { name: zh['database.saveView'] }))
    fireEvent.click(screen.getByRole('button', { name: zh['view.activity'] }))
    fireEvent.click(screen.getAllByRole('button', { name: zh['database.saveView'] }).at(-1)!)
    const tab = await screen.findByRole('tab', { name: zh['view.activity'], selected: true })
    const initial = store.getSnapshot()
    const config = () => {
      const current = store.getSnapshot()
      return current.snapshot?.views.find(view => view.id === initial.selectedViewId)?.config
    }
    expect(config()).toEqual({ actions: [], actors: { kind: 'all' } })
    expect(addresses).toContain('/activity')
    expect(screen.getByText('Excluded action')).toBeTruthy()
    fireEvent.click(screen.getByText(zh['activity.filters.label']))
    fireEvent.click(screen.getByRole('checkbox', { name: zh['teams.action.createPage'] }))
    expect(screen.getByText('Excluded action')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh['teams.save'] }))
    await waitFor(() => { expect(config()).toEqual({ actions: ['create-page'], actors: { kind: 'all' } }) })
    expect(screen.queryByText('Excluded action')).toBeNull()
    const target = await screen.findByRole('button', { name: 'First row' })
    const article = target.closest('article')!
    await expect(JSON.stringify({ view: tab.textContent, config: config(),
      action: within(article).getByText(zh['teams.action.createPage']).textContent, target: target.textContent }, null, 2) + '\n')
      .toMatchFileSnapshot('./expected/saved-activity-view.txt')
    const databaseId = store.getSnapshot().pageId
    fireEvent.click(target)
    expect(peekCard).toHaveBeenCalledExactlyOnceWith(row.id)
    expect(store.getSnapshot().pageId).toBe(databaseId)
  } finally {
    await host.dispose()
  }
}, 30_000)
