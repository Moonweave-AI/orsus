// @vitest-environment jsdom
/** Property button authorizations and execution through mounted page fields and SQLite. */
import { useSyncExternalStore } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { zh, type SpaceKey } from '../src/client/locales.ts'
import { SpacePageAttributes } from '../src/client/SpacePageAttributes.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = zh[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

it('authorizes inherited and page-owned buttons and refuses a revoked authorizer', async () => {
  const host = await api()
  const pending: Promise<unknown>[] = []
  let view: ReturnType<typeof render> | undefined
  try {
    const { space: registry, ctx: { spaceController } } = host
    const space = await registry.createSpace('Button authorization')
    const { page: database } = await spaceController.createPage({ spaceId: space.id, title: 'Measurements', kind: 'organization',
      bodyKind: 'prose', mediaType: 'text/plain', actorId: 'owner' })
    const defined = await spaceController.defineDatabase({ pageId: database.id, actorId: 'owner', properties: [{ name: 'Reading', type: 'number' }] })
    const inherited = await spaceController.savePropertyDefinition({ pageId: database.id, scope: 'database', actorId: 'owner',
      name: 'Analyze measurements', type: 'button', expectedRevision: defined.database.revision })
    const { page: row } = await spaceController.submitForm({ databasePageId: database.id, actorId: 'owner', title: 'Specimen', values: [] })
    const own = await spaceController.savePropertyDefinition({ pageId: row.id, scope: 'page', actorId: 'owner',
      name: 'Verify specimen', type: 'button', expectedRevision: 0 })
    const profile = { spaceId: space.id, duty: 'Review measurements', instructions: '', modelId: 'fixture/model',
      toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' as const } }
    const analyst = await registry.upsertAgent({ ...profile, name: 'Analyst' })
    const reviewer = await registry.upsertAgent({ ...profile, name: 'Reviewer' })
    const password = 'fixture-authorizer'
    const admin = await registry.inviteMember(space.id, null, 'Button authorizer', 'admin', password)
    const addTrigger = vi.fn(host.api.addTrigger)
    const executeButton = vi.fn(host.api.executePropertyButton)
    const transport = { ...host.api, addTrigger, executePropertyButton: executeButton }
    const adminStore = new SpaceScreenStore(transport)
    await adminStore.refresh()
    await adminStore.login(admin.name, password)
    await adminStore.selectPage(row.id)

    function Fields({ store }: { store: SpaceScreenStore }) {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      const snapshot = state.snapshot!
      const actions = createSpaceActions(store)
      return <SpacePageAttributes page={snapshot.pages.find(page => page.id === row.id)!} snapshot={snapshot}
        actions={{ ...actions,
          configurePropertyButton: (...args) => {
            const operation = actions.configurePropertyButton(...args)
            pending.push(operation)
            return operation
          },
          executePropertyButton: (...args) => {
            const operation = actions.executePropertyButton(...args)
            pending.push(operation)
            return operation
          },
        }} avatars={state.avatars} t={translate} onOpen={() => { throw new Error('No linked page is opened') }} />
    }
    const clickAndSettle = async (button: HTMLElement): Promise<void> => {
      const index = pending.length
      await act(async () => {
        fireEvent.click(button)
        const operation = pending[index]
        if (operation === undefined) throw new Error('The button did not start a Store action')
        await operation
      })
    }
    const configure = async (name: string, agent: string): Promise<void> => {
      const field = screen.getByRole('button', { name }).closest('dd')!
      fireEvent.click(within(field).getByRole('button', { name: zh['property.configureButton'] }))
      fireEvent.click(screen.getByRole('option', { name: agent }))
      await clickAndSettle(screen.getByRole('button', { name: zh['property.authorizeButton'] }))
    }

    view = render(<Fields store={adminStore} />)
    await configure('Analyze measurements', analyst.name)
    await configure('Verify specimen', analyst.name)
    const triggers = registry.snapshot(space.id).triggers
    expect(triggers).toHaveLength(2)
    expect(triggers).toEqual(expect.arrayContaining([
      expect.objectContaining({ databasePageId: database.id, propertyId: inherited.propertyId,
        agentId: analyst.id, authorizedBy: admin.principalId }),
      expect.objectContaining({ databasePageId: row.id, propertyId: own.propertyId, agentId: analyst.id, authorizedBy: admin.principalId }),
    ]))
    expect(addTrigger.mock.calls.map(([request]) => request.databasePageId)).toEqual([database.id, row.id])

    await clickAndSettle(screen.getByRole('button', { name: 'Verify specimen' }))
    const comments = registry.snapshot(space.id).comments
    expect(comments).toEqual([expect.objectContaining({
      pageId: row.id, revisionId: row.headRevisionId, anchor: own.propertyId, anchorUnit: 'cell', authorId: admin.principalId,
      body: expect.stringContaining('@Analyst Execute button "Verify specimen"') as string,
    })])

    await registry.removeMember(space.id, 'owner', admin.principalId)
    await configure('Analyze measurements', reviewer.name)
    expect(adminStore.getSnapshot().error).toContain('the page grant does not allow that')
    expect(addTrigger).toHaveBeenLastCalledWith({ spaceId: space.id, databasePageId: database.id,
      propertyId: inherited.propertyId, agentId: reviewer.id, authorizedBy: admin.principalId })
    expect(screen.getByRole('listbox', { name: zh['property.chooseAgent'] })).toBeDefined()
    expect(registry.snapshot(space.id).triggers).toEqual(triggers)
    view.unmount()

    const ownerStore = new SpaceScreenStore(transport)
    await ownerStore.refresh()
    await ownerStore.selectPage(row.id)
    view = render(<Fields store={ownerStore} />)
    await clickAndSettle(screen.getByRole('button', { name: 'Analyze measurements' }))
    expect(executeButton).toHaveBeenLastCalledWith({ pageId: row.id, propertyId: inherited.propertyId, actorId: 'owner' })
    expect(ownerStore.getSnapshot().error).toBe('button operation failed to dispatch')
    expect(registry.snapshot(space.id).comments).toEqual(comments)
    expect(registry.listReceipts(space.id).filter(receipt => receipt.operation === 'property-button')
      .map(receipt => receipt.status).sort()).toEqual(['partial', 'succeeded'])
  } finally {
    await Promise.allSettled(pending)
    view?.unmount()
    await host.dispose()
  }
})
