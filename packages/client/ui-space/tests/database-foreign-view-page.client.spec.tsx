// @vitest-environment jsdom
/** The database page hands a saved view of a kind it cannot draw to the `space.database.view` slot. */
import { useSyncExternalStore, type ReactNode } from 'react'
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { api } from './space-api.ts'
import { zh, type SpaceKey } from '../src/client/locales.ts'
import { SpaceScreenStore, createSpaceActions } from '../src/client/store.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import type { SpaceViewOwnerProps } from '../src/client/SpaceViewSlot.ts'

afterEach(cleanup)

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = zh[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

async function mounted(renderView: (owner: SpaceViewOwnerProps, fallback: ReactNode) => ReactNode) {
  const host = await api()
  host.space.registerViewKind('mind-map', { validate: () => null })
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Views')
  await store.createDatabase('Tasks', 'Stage', 'Due')
  await store.addRow('First row')
  await store.saveDatabaseView({
    name: 'Map', kind: 'mind-map', filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  })
  const missing = (what: string) => async () => { throw new Error(`No ${what} expected in this scenario`) }
  render(
    <SpacePage
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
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
      renderSlot={((name: string, owner: SpaceViewOwnerProps, options?: { fallback?: ReactNode }) => {
        if (name !== 'space.database.view') throw new Error(`Unexpected slot ${name}`)
        return renderView(owner, options?.fallback)
      }) as never}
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

it('shows the slot fallback notice for a saved view of a kind no plugin draws', async () => {
  const { host } = await mounted((_owner, fallback) => fallback)
  try {
    const tab = await screen.findByRole('tab', { name: 'Map' })
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe(zh['view.unavailable'])
  } finally {
    await host.dispose()
  }
})

it('passes the selected view with the database rows to the slot occupant and opens a row from it', async () => {
  const { host, store } = await mounted(owner => (
    <button type="button" onClick={() => { owner.onOpen(owner.rows[0]!.id) }}>
      {`${owner.view.kind}:${owner.rows.length}:${owner.properties.length}`}
    </button>
  ))
  try {
    const button = await screen.findByRole('button', { name: 'mind-map:1:2' })
    fireEvent.click(button)
    await waitFor(() => { expect(store.getSnapshot().pageId).toBe(store.getSnapshot().snapshot!.pages.find(page => page.title === 'First row')!.id) })
  } finally {
    await host.dispose()
  }
})
