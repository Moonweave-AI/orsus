// @vitest-environment jsdom
/** Weighted task plan editing through the Space task details and SQLite. */
import { useSyncExternalStore } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let label = en[key]
  for (const [name, value] of Object.entries(values ?? {})) label = label.replaceAll(`{${name}}`, String(value))
  return label
}

it('revises a weighted task plan and retains its progress when the task reopens', async () => {
  const host = await api()
  const pending: Promise<unknown>[] = []
  let view: ReturnType<typeof render> | undefined
  try {
    const space = await host.space.createSpace('Field verification')
    const { page: task } = await host.space.createPage({
      spaceId: space.id, kind: 'task', status: 'queued', bodyKind: 'prose', mediaType: 'text/plain', title: 'Verify field report',
    })
    const original = [
      { title: 'Verify instruments', countable: true, weight: 2, orderKey: '1', parentIndex: null },
      { title: 'Document optional notes', countable: true, weight: 1, orderKey: '2', parentIndex: null },
    ]
    await host.ctx.spaceController.savePlan({ taskPageId: task.id, items: original, dependsOn: [] })
    const snapshot = () => host.space.snapshot(space.id)
    const prior = snapshot().planItems.find(item => item.title === original[0]?.title)
    if (prior === undefined) throw new Error('The original plan did not retain its instrument item')
    await host.ctx.spaceController.acceptPlanItem({ itemId: prior.id, acceptedBy: 'owner' })

    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    const refresh = vi.spyOn(store, 'refresh')
    try {
      store.navigate('tasks')
    } finally {
      pending.push(...refresh.mock.results.flatMap(result => result.type === 'return' ? [result.value] : []))
      refresh.mockRestore()
    }
    expect(pending).toHaveLength(0)
    await Promise.all(pending)
    const actions = createSpaceActions(store)
    const track = <T,>(operation: Promise<T>): Promise<T> => {
      pending.push(operation)
      return operation
    }
    const tracked: typeof actions = { ...actions,
      addPlanItem: (...args) => track(actions.addPlanItem(...args)),
      acceptPlan: (...args) => track(actions.acceptPlan(...args)),
      dropPlan: (...args) => track(actions.dropPlan(...args)),
      cancel: (...args) => track(actions.cancel(...args)),
      reopen: (...args) => track(actions.reopen(...args)),
    }
    const unused = (): never => { throw new Error('The task plan unexpectedly requested an unrelated surface') }
    view = render(<SpacePage claimDock={() => () => {}} closePeek={() => {}} useTaskPeeks={selector => selector(0)} peekCard={() => { throw new Error('No card preview requested') }}
      useResource={() => ({ status: 'loading', value: undefined, failure: undefined })}
      requestNativeReview={unused} controlNativeProject={unused} openTeamCollaboration={unused}
      resolveContentReference={unused} loadContentReferences={unused} openGraphDataReference={unused} openContentReference={unused}
      loadDirectories={unused} pickDirectory={unused} loadPermissionPresets={host.loadPermissionPresets} loadModels={unused}
      renderSlot={unused} renderFactorySlot={unused}
      actions={tracked} t={translate} useViewRendererKinds={selector => selector([])}
      useSpace={selector => selector(useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot()))}
      openPage={unused} openSession={unused} startChat={unused} />)
    const detail = within(screen.getByRole('region', { name: en['home.taskInstructions'] }))
    fireEvent.click(detail.getByText(en['task.details'], { selector: 'summary' }))
    const plan = within(detail.getByRole('region', { name: en['plan.add'] }))
    const clickAndSettle = async (button: HTMLElement): Promise<void> => {
      const index = pending.length
      await act(async () => {
        fireEvent.click(button)
        const operation = pending[index]
        if (operation === undefined) throw new Error('The plan control did not start a Store action')
        await operation
      })
    }
    const progress = (done: number, total: number): void => {
      const ratio = Math.round((done / total) * 100)
      const bar = detail.getByRole('progressbar', { name: translate('plan.progress', { ratio }) })
      expect(bar.getAttribute('aria-valuenow')).toBe(String(ratio))
      expect(bar.getAttribute('aria-valuetext')).toBe(translate('plan.count', { done, total }))
    }

    progress(2, 3)
    const add = plan.getByRole('button', { name: en['plan.add'] })
    expect(add).toHaveProperty('disabled', true)
    const title = plan.getByRole('textbox', { name: en['plan.add'] })
    fireEvent.change(title, { target: { value: 'Cross-check calibration' } })
    const weight = plan.getByRole('spinbutton', { name: en['plan.weight'] })
    fireEvent.change(weight, { target: { value: '1.5' } })
    expect(add).toHaveProperty('disabled', true)
    fireEvent.change(weight, { target: { value: '3' } })
    fireEvent.click(plan.getByRole('button', { name: en['plan.decreaseWeight'] }))
    expect(weight).toHaveProperty('value', '2')
    fireEvent.click(plan.getByRole('button', { name: en['plan.increaseWeight'] }))
    expect(weight).toHaveProperty('value', '3')
    fireEvent.click(plan.getByRole('button', { name: en['plan.parent'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: prior.title }, { timeout: 5000 }))
    await clickAndSettle(add)
    expect(title).toHaveProperty('value', '')
    const current = () => snapshot().planItems.filter(item => item.planRevision === prior.planRevision + 1)
    const parent = current().find(item => item.title === prior.title)
    const child = current().find(item => item.title === 'Cross-check calibration')
    const optional = current().find(item => item.title === 'Document optional notes')
    if (parent === undefined || child === undefined || optional === undefined) throw new Error('The revised plan omitted an item')
    expect(parent.countable).toBe(false)
    expect(child).toMatchObject({ parentItemId: parent.id, countable: true, weight: 3 })
    expect(snapshot().planItems.find(item => item.id === prior.id)?.state).toBe('accepted')
    expect(plan.getByText(`${prior.planRevision} ${prior.title}`)).toBeDefined()
    progress(0, 4)

    await clickAndSettle(plan.getByRole('button', { name: `${en['plan.accept']} ${child.id.slice(0, 8)}` }))
    expect(current().find(item => item.id === child.id)).toMatchObject({ state: 'accepted', acceptedBy: 'owner' })
    progress(3, 4)
    await clickAndSettle(plan.getByRole('button', { name: `${en['plan.drop']} ${optional.id.slice(0, 8)}` }))
    expect(current().find(item => item.id === optional.id)).toMatchObject({ state: 'dropped', countable: false })
    progress(3, 3)

    const reason = plan.getByRole('textbox', { name: en['task.cancelAction'] })
    const cancel = plan.getByRole('button', { name: en['task.cancelAction'] })
    const reopen = plan.getByRole('button', { name: en['task.reopenAction'] })
    expect(cancel).toHaveProperty('disabled', true)
    expect(reopen).toHaveProperty('disabled', true)
    fireEvent.change(reason, { target: { value: 'Awaiting the revised field report' } })
    await clickAndSettle(cancel)
    expect(host.space.getPage(task.id)?.status).toBe('cancelled')
    fireEvent.change(reason, { target: { value: 'Revised field report arrived' } })
    await clickAndSettle(reopen)
    expect(host.space.getPage(task.id)?.status).toBe('queued')
    expect(snapshot().taskMeta.find(item => item.pageId === task.id)).toMatchObject({
      cancelReason: 'Awaiting the revised field report', reopenReason: 'Revised field report arrived',
    })
    progress(3, 3)
  } finally {
    view?.unmount()
    await Promise.allSettled(pending)
    await host.dispose()
  }
}, 60_000)
