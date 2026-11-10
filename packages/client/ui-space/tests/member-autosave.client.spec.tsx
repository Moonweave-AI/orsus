// @vitest-environment jsdom
/** Member detail remounts retain acknowledged names independently of the overview refresh. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import LlmRuntime from '@moonweaveai/dsh-llm'
import { teamMembers } from '@moonweaveai/dsh-space/types'
import { buildModelCatalog } from '../../../api/session-controller/src/catalog.ts'
import { MemberRole } from '../src/client/SpaceTeams.tsx'
import { zh, type SpaceKey } from '../src/client/locales.ts'
import { SpaceScreenStore, type SpaceApi } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { api } from './space-api.ts'

afterEach(cleanup)

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = zh[key]
  if (values !== undefined) for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

async function fixture() {
  const host = await api()
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const requests: Parameters<SpaceApi['upsertAgent']>[0][] = []
  const pending: Promise<boolean>[] = []
  try {
    await host.ctx.plugin(LlmRuntime)
    const store = new SpaceScreenStore({ ...host.api, upsertAgent: async (request) => {
      if (request.agentId !== undefined) {
        requests.push(request)
        if (requests.length === 1) { entered.resolve(undefined); await release.promise }
      }
      return host.api.upsertAgent(request)
    } })
    await store.createSpace('Member save acknowledgments')
    await store.saveAgent({ name: 'Researcher A', duty: 'Read sources', instructions: 'Retain evidence.',
      modelId: 'provider/model', avatar: { kind: 'monogram' } })
    const member = teamMembers(store.getSnapshot().snapshot!).find(item => item.kind === 'ai')!
    const agent = store.getSnapshot().snapshot!.agents.find(item => item.id === member.id)!
    const key = JSON.stringify([agent.spaceId, 'owner', member.id])
    const actions = { ...createSpaceActions(store), saveAgent: (...args: Parameters<SpaceScreenStore['saveAgent']>) => {
      const result = store.saveAgent(...args)
      pending.push(result)
      return result
    } }
    const loadModels = () => buildModelCatalog(host.ctx, { provider: 'provider', model: 'model' })
    function Detail() {
      const state = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
      return <MemberRole member={member} peers={[member]} screen={state} actions={actions} t={translate}
        loadModels={loadModels} loadPermissionPresets={host.loadPermissionPresets}
        saveHumanResponsibility={async () => { throw new Error('No human edit requested') }}
        navigate={() => { throw new Error('No permission navigation requested') }} />
    }
    return { host, store, member, agent, key, requests, entered, release, pending, Detail }
  } catch (error) {
    release.resolve(undefined)
    await Promise.allSettled(pending)
    await host.dispose()
    throw error
  }
}

function rename(value: string): void {
  fireEvent.click(screen.getByRole('button', { name: zh['agent.createName'] }))
  const input = screen.getByRole('textbox', { name: zh['agent.createName'] })
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}

it('continues a remounted pending rename from its acknowledgment while the overview still has the old name', async () => {
  const value = await fixture()
  let view = render(<value.Detail />)
  try {
    rename('Researcher B')
    await value.entered.promise
    expect(value.store.getSnapshot().memberDrafts[value.key]?.pending).toBe(1)
    view.unmount()
    view = render(<value.Detail />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: zh['agent.createName'] }).disabled).toBe(true)
    await act(async () => { value.release.resolve(undefined); await Promise.all(value.pending) })
    await waitFor(() => { expect(value.store.getSnapshot().memberDrafts[value.key]).toBeUndefined() })
    expect(value.store.getSnapshot().snapshot!.agents.find(item => item.id === value.member.id)?.name).toBe('Researcher B')
    expect(value.member.name).toBe('Researcher A')
    expect(screen.getByRole('button', { name: zh['agent.createName'] }).textContent).toBe('Researcher B')
    rename('Researcher C')
    await waitFor(() => { expect(value.host.space.getAgent(value.member.id)?.name).toBe('Researcher C') })
    await waitFor(() => { expect(value.store.getSnapshot().memberDrafts[value.key]).toBeUndefined() })
    expect(value.requests.map(request => request.expectedName)).toEqual(['Researcher A', 'Researcher B'])
    expect(value.store.getSnapshot().error).toBeNull()
  } finally {
    view.unmount()
    value.release.resolve(undefined)
    await Promise.allSettled(value.pending)
    await value.host.dispose()
  }
})

it('keeps the original conditional name after a remounted pending rename fails against an external change', async () => {
  const value = await fixture()
  let view = render(<value.Detail />)
  try {
    rename('Researcher B')
    await value.entered.promise
    await value.host.space.updatePage(value.agent.pageId, { title: 'External researcher' })
    view.unmount()
    view = render(<value.Detail />)
    await act(async () => { value.release.resolve(undefined); await Promise.all(value.pending) })
    await waitFor(() => { expect(value.store.getSnapshot().memberDrafts[value.key]?.pending).toBe(0) })
    expect(value.store.getSnapshot().memberDrafts[value.key]).toMatchObject({ expectedName: 'Researcher A',
      changes: { name: 'Researcher B' } })
    expect(value.store.getSnapshot().memberDrafts[value.key]?.error).not.toBeNull()
    rename('Researcher C')
    await waitFor(() => { expect(value.requests).toHaveLength(2) })
    await waitFor(() => { expect(value.store.getSnapshot().memberDrafts[value.key]?.pending).toBe(0) })
    expect(value.requests.map(request => request.expectedName)).toEqual(['Researcher A', 'Researcher A'])
    expect(value.host.space.getAgent(value.member.id)?.name).toBe('External researcher')
    expect(value.store.getSnapshot().memberDrafts[value.key]).toMatchObject({ expectedName: 'Researcher A',
      changes: { name: 'Researcher C' } })
    expect(value.store.getSnapshot().memberDrafts[value.key]?.error).not.toBeNull()
  } finally {
    view.unmount()
    value.release.resolve(undefined)
    await Promise.allSettled(value.pending)
    await value.host.dispose()
  }
})

it('keeps focus and new duty text when an earlier name save fails after the user enters another field', async () => {
  const value = await fixture()
  const view = render(<value.Detail />)
  try {
    rename('Researcher B')
    await value.entered.promise
    fireEvent.click(screen.getByRole('button', { name: zh['agent.duty'] }))
    const duty = screen.getByRole('textbox', { name: zh['agent.duty'] })
    fireEvent.change(duty, { target: { value: 'Keep this new responsibility' } })
    expect(document.activeElement).toBe(duty)
    await value.host.space.updatePage(value.agent.pageId, { title: 'External researcher' })
    await act(async () => { value.release.resolve(undefined); await Promise.all(value.pending) })
    await waitFor(() => { expect(value.store.getSnapshot().memberDrafts[value.key]?.pending).toBe(0) })
    expect(value.store.getSnapshot().memberDrafts[value.key]?.error).not.toBeNull()
    expect(document.activeElement).toBe(duty)
    expect(screen.queryByRole('textbox', { name: zh['agent.createName'] })).toBeNull()
    expect(duty).toHaveProperty('value', 'Keep this new responsibility')
    expect(value.store.getSnapshot().memberDrafts[value.key]?.changes).toEqual({
      name: 'Researcher B', duty: 'Keep this new responsibility',
    })
    expect(value.host.space.getAgent(value.member.id)?.name).toBe('External researcher')
  } finally {
    view.unmount()
    value.release.resolve(undefined)
    await Promise.allSettled(value.pending)
    await value.host.dispose()
  }
})
