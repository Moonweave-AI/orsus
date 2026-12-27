// @vitest-environment jsdom
/** What the Conversation shows while a page action finds or creates its Session. */
import { describe, expect, it, vi } from 'vitest'
import { kit } from '../src/index.ts'

type Services = Partial<Record<kit.SessionOpenServiceName, unknown>>

function request(services: Services, extra: Partial<kit.OpenSessionRequest> = {}): kit.OpenSessionRequest {
  return { get: name => services[name], title: 'Task', prompt: '', closePanel: vi.fn(), ...extra }
}

function workspace(activeSpaceId: string | null = null) {
  const notice = { failed: vi.fn<(detail: string | undefined, retry: () => void) => void>(), unavailable: vi.fn(), superseded: false }
  const uiWorkspace = {
    beginSessionOpening: vi.fn(() => notice),
    openSession: vi.fn(),
    spaceScope: {
      isSessionAdmitted: vi.fn(() => false),
      getSnapshot: () => ({ activeSpaceId, defaultWorkspaceId: null, allowedWorkspaceIds: new Set<string>(),
        foreignWorkspaceIds: new Set<string>(), foreignSessionIds: new Set<string>() }),
    },
  }
  return { notice, uiWorkspace }
}

const listed = (...ids: string[]) => ({ getSnapshot: () => ({ byId: Object.fromEntries(ids.map(id => [id, { id }])) }) })

describe('opening a Session from a page', () => {
  it('opens an agent Session when no Space is active', async () => {
    const { uiWorkspace } = workspace()
    const services = { uiWorkspace, sessions: { list: listed('resident-1') }, workspaces: { list: { getSnapshot: () => ({ items: [] }) } } }
    expect(await kit.openSessionWithPrompt(request(services, { sessionId: 'resident-1' }))).toEqual({ id: 'resident-1', created: false })
    expect(uiWorkspace.openSession).toHaveBeenCalledWith('resident-1')
    expect(uiWorkspace.beginSessionOpening).not.toHaveBeenCalled()
  })

  it('shows the Conversation before an unlisted Session has been looked up', async () => {
    const { uiWorkspace } = workspace()
    const refreshed = Promise.withResolvers<undefined>()
    const closePanel = vi.fn()
    const services = { uiWorkspace, sessions: { list: listed(), refresh: () => refreshed.promise } }
    const opening = kit.openSessionWithPrompt(request(services, { sessionId: 's1', closePanel }))
    expect(uiWorkspace.beginSessionOpening).toHaveBeenCalledOnce()
    expect(closePanel).toHaveBeenCalled()
    refreshed.resolve(undefined)
    expect(await opening).toEqual({ id: 's1', created: false })
  })

  it('says that the Space does not offer a Session instead of doing nothing', async () => {
    const { uiWorkspace, notice } = workspace('space-a')
    const services = { uiWorkspace, sessions: { list: listed('s1') }, workspaces: { list: { getSnapshot: () => ({ items: [] }) } } }
    expect(await kit.openSessionWithPrompt(request(services, { sessionId: 's1' }))).toBeUndefined()
    expect(notice.unavailable).toHaveBeenCalledOnce()
    expect(uiWorkspace.openSession).not.toHaveBeenCalled()
  })

  it('reports a creation the Host refused and asks again on retry', async () => {
    const { uiWorkspace, notice } = workspace()
    let attempts = 0
    const forWork = vi.fn(async () => {
      if (++attempts === 1) throw new Error('disk is full')
      return { sessionId: 'work-1', created: true }
    })
    const services = { uiWorkspace, sessions: { forWork } }
    await expect(kit.openSessionWithPrompt(request(services, { work: { kind: 'task', ref: 'T-1' } }))).rejects.toThrow('disk is full')
    expect(notice.failed).toHaveBeenCalledWith('disk is full', expect.any(Function))
    notice.failed.mock.calls[0]![1]()
    await vi.waitFor(() => { expect(uiWorkspace.openSession).toHaveBeenCalledWith('work-1') })
  })

  it('reports a creation that produced no Session', async () => {
    const { uiWorkspace, notice } = workspace()
    expect(await kit.openSessionWithPrompt(request({ uiWorkspace }))).toBeUndefined()
    expect(notice.failed).toHaveBeenCalledWith(undefined, expect.any(Function))
  })

  it('leaves the person where they went while the Session was created', async () => {
    const { uiWorkspace, notice } = workspace()
    const created = Promise.withResolvers<string>()
    const opening = kit.openSessionWithPrompt(request({ uiWorkspace, sessions: { create: () => created.promise } }))
    notice.superseded = true
    created.resolve('s2')
    expect(await opening).toEqual({ id: 's2', created: true })
    expect(uiWorkspace.openSession).not.toHaveBeenCalled()
  })
})
