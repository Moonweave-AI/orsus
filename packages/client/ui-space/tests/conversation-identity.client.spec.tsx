// @vitest-environment jsdom
/** Conversation identity, plan progress and the Space panel icon read the real SQLite-backed screen. */
import { useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SessionId } from '@moonweaveai/cantilune-session'
import { api } from './space-api.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { en } from '../src/client/locales.ts'
import type { SpaceTranslate } from '../src/client/SpacePage.tsx'
import { SpaceIcon } from '../src/client/SpacePage.tsx'
import { AgentBadge, PlanMeter, TurnIdentity } from '../src/client/SpaceConversationIdentity.tsx'

afterEach(cleanup)
const t: SpaceTranslate = (key, values) => Object.entries(values ?? {})
  .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'

it('shows the bound agent badge with its image and opens its page, and nothing for an unbound session', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Badges')
    const blob = await host.space.putBlob('image/png', pixel)
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Imaged', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: false, avatar: { kind: 'image', blobId: blob } })
    const sessionId = SessionId('badge-session')
    await host.space.bindWorkSet({ spaceId: space.id, aiMemberId: agent.id, authorizedBy: 'owner', runId: null,
      sessionId, purpose: 'conversation', readablePageIds: [], writablePageIds: [], searchRootIds: [],
      includeChildren: false, followReferences: false, toolPreset: 'read', maxTokens: null, instruction: null })
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectSpace(space.id)
    const openPage = vi.fn()
    function Identity({ session, seq, previousSeq, source = store }: {
      session: string
      seq: number
      previousSeq?: number
      source?: SpaceScreenStore
    }) {
      const useSpace: Parameters<typeof AgentBadge>[0]['useSpace'] = selector => selector(useSyncExternalStore(
        listener => source.subscribe(listener), () => source.getSnapshot()))
      return <>
        <AgentBadge sessionId={SessionId(session)} useSpace={useSpace} t={t} openPage={openPage} />
        <TurnIdentity sessionId={SessionId(session)} seq={seq} useSpace={useSpace}
          {...(previousSeq === undefined ? {} : { previousSeq })} />
      </>
    }
    const view = render(<Identity session="badge-session" seq={1} />)
    const badge = screen.getByRole('button', { name: new RegExp(en['agent.badge'].replace('{name}', 'Imaged')) })
    expect(badge.querySelector('img')?.src).toBe(`data:image/png;base64,${pixel}`)
    expect(view.container.querySelectorAll('p img')).toHaveLength(1)
    fireEvent.click(badge)
    expect(openPage).toHaveBeenCalledExactlyOnceWith(store.getSnapshot().bindings[0]?.pageId)
    view.rerender(<Identity session="badge-session" seq={2} previousSeq={1} />)
    expect(view.container.querySelector('p')).toBeNull()
    view.rerender(<Identity session="unbound-session" seq={1} />)
    expect(view.container.textContent).toBe('')
    const unloaded = new SpaceScreenStore(host.api)
    expect(unloaded.getSnapshot().snapshot).toBeNull()
    view.rerender(<Identity session="badge-session" seq={1} source={unloaded} />)
    expect(view.container.textContent).toBe('')
  } finally { await host.dispose() }
})

it('reports weighted accepted progress for the run bound to the session and hides empty plans', async () => {
  const host = await api()
  try {
    const space = await host.space.createSpace('Plans')
    const agent = await host.space.upsertAgent({ spaceId: space.id, name: 'Planner', duty: '', instructions: '',
      modelId: 'provider/model', toolPreset: 'read', mayOwnTasks: true, avatar: { kind: 'monogram' } })
    const { page: task } = await host.space.createPage({
      spaceId: space.id, kind: 'task', status: 'queued', bodyKind: 'prose', mediaType: 'text/plain', title: 'Planned work',
    })
    const run = await host.space.startRun({ taskPageId: task.id, ownerPrincipalId: agent.id, toolPreset: 'read',
      readablePageIds: [], hold: true, actorId: 'owner' })
    await host.space.attachRunSession(run.run.id, 'plan-session')
    await host.space.activateRun(run.run.id, 0)
    const store = new SpaceScreenStore(host.api)
    await store.refresh()
    await store.selectSpace(space.id)
    const openPage = vi.fn()
    function Meter({ session }: { session: string }) {
      const useSpace: Parameters<typeof PlanMeter>[0]['useSpace'] = selector => selector(useSyncExternalStore(
        listener => store.subscribe(listener), () => store.getSnapshot()))
      return <PlanMeter sessionId={SessionId(session)} useSpace={useSpace} t={t} openPage={openPage} />
    }
    const view = render(<Meter session="plan-session" />)
    expect(view.container.textContent).toBe('')
    await host.ctx.spaceController.savePlan({ taskPageId: task.id, dependsOn: [], items: [
      { title: 'Measure', countable: true, weight: 3, orderKey: '1', parentIndex: null },
      { title: 'Report', countable: true, weight: 1, orderKey: '2', parentIndex: null },
      { title: 'Note', countable: false, weight: 5, orderKey: '3', parentIndex: null },
    ] })
    const measure = host.space.snapshot(space.id).planItems.find(item => item.title === 'Measure')
    await host.ctx.spaceController.acceptPlanItem({ itemId: measure!.id, acceptedBy: 'owner' })
    await store.refresh()
    view.rerender(<Meter session="plan-session" />)
    expect(screen.getByText(t('plan.count', { done: 3, total: 4 }))).toBeTruthy()
    expect(screen.getByLabelText(t('plan.progress', { ratio: 75 }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(openPage).toHaveBeenCalledExactlyOnceWith(task.id)
    view.rerender(<Meter session="other-session" />)
    expect(view.container.textContent).toBe('')
  } finally { await host.dispose() }
})

it('renders the Space panel icon at the requested size', () => {
  const { container } = render(<SpaceIcon size={24} />)
  expect(container.querySelector('svg')).not.toBeNull()
})
