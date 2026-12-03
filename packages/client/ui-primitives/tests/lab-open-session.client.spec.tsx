// @vitest-environment jsdom
/** Tests for the lab session opener, breadcrumb source, sign-in opener and shared icons. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lab } from '../src/index.ts'

afterEach(cleanup)

type Services = Partial<Record<lab.SessionOpenServiceName, unknown>>

function request(services: Services, extra: Partial<lab.OpenSessionRequest> = {}): lab.OpenSessionRequest {
  return { get: name => services[name], title: 'Goal: ship', prompt: ' Do it ', closePanel: vi.fn(), ...extra }
}

describe('openSessionWithPrompt', () => {
  it('reopens an existing session in the catalog and binds its agent', async () => {
    const selectSession = vi.fn()
    const openSession = vi.fn()
    const bindAgent = vi.fn(async () => undefined)
    const base = request({
      sessions: { selectSession, list: { getSnapshot: () => ({ phase: 'ready', byId: { s1: { id: 's1' } } }) } },
      uiWorkspace: { openSession },
    }, { sessionId: ' s1 ', bindAgent })
    expect(await lab.openSessionWithPrompt(base)).toEqual({ id: 's1', created: false })
    expect(bindAgent).toHaveBeenCalledWith('s1')
    expect(selectSession).toHaveBeenCalledWith('s1')
    expect(openSession).toHaveBeenCalledWith('s1')
    expect(base.closePanel).toHaveBeenCalled()
  })

  it('refreshes a catalog that lacks the session and replaces it when still missing', async () => {
    const refresh = vi.fn(async () => { throw new Error('offline') })
    const create = vi.fn(async () => 'new1')
    const prompt = vi.fn(async () => ({ ok: true }))
    const rename = vi.fn(async () => undefined)
    const result = await lab.openSessionWithPrompt(request({
      sessions: {
        refresh,
        create,
        binding: () => ({ session: { prompt, rename } }),
        list: { getSnapshot: () => ({ phase: 'ready', byId: {} }) },
      },
      workspaces: { list: { getSnapshot: () => ({ items: [{ id: 'w1', path: ' /repo ' }] }) } },
    }, { sessionId: 'gone' }))
    expect(result).toEqual({ id: 'new1', created: true })
    expect(refresh).toHaveBeenCalled()
    expect(create).toHaveBeenCalledWith({ workspaceId: 'w1' })
    expect(rename).toHaveBeenCalledWith('Goal: ship')
    expect(prompt).toHaveBeenCalledWith([{ type: 'text', text: 'Do it' }], 'queue')
  })

  it('creates through the session controller with the first workspace that has a path and seeds the draft when dispatch fails', async () => {
    const createSession = vi.fn(async () => ({ sessionId: ' c1 ' }))
    const setDraft = vi.fn()
    const send = vi.fn(async () => { throw new Error('closed') })
    const result = await lab.openSessionWithPrompt(request({
      sessionController: { createSession },
      workspaceRegistry: { list: () => [{ id: 'a' }, { workspaceId: 'b', cwd: '/b' }] },
      sessions: { binding: () => ({ session: { send } }) },
      conversation: { input: { shell: () => ({ draftSnapshot: { text: ' ' }, setDraft }) } },
    }))
    expect(result).toEqual({ id: 'c1', created: true })
    expect(createSession).toHaveBeenCalledWith({ cwd: '/b', workspaceId: 'b' })
    expect(setDraft).toHaveBeenCalledWith('Do it')
  })

  it('creates through sessions with a cwd only and skips the prompt of an active session', async () => {
    const create = vi.fn(async () => 'x')
    const prompt = vi.fn()
    const result = await lab.openSessionWithPrompt(request({
      workspaces: { getSnapshot: () => ({ items: [{ cwd: '/only' }] }) },
      sessions: { create, binding: () => ({ session: { prompt, getSnapshot: () => ({ running: true }) } }), list: { getSnapshot: () => ({ byId: { x: { id: 'x', blank: false } } }) } },
    }))
    expect(result?.id).toBe('x')
    expect(create).toHaveBeenCalledWith({ cwd: '/only' })
    expect(prompt).not.toHaveBeenCalled()
  })

  it('initializes the default workspace, opens it, and reads the id handed to its callback', async () => {
    const openWorkspace = vi.fn(async (_id: string, before?: (sessionId: string) => void) => { before?.('o1') })
    const result = await lab.openSessionWithPrompt(request({
      workspaces: { initializeDefault: async () => ({ workspaceId: 'w9' }) },
      uiWorkspace: { openWorkspace },
    }))
    expect(result).toEqual({ id: 'o1', created: true })
  })

  it('survives a failing default workspace and creates through the store', async () => {
    const createViaStore = vi.fn(async () => 'st1')
    const closePanel = vi.fn()
    const result = await lab.openSessionWithPrompt(request({
      workspaces: { initializeDefault: async () => { throw new Error('ineligible') } },
    }, { createViaStore, closePanel }))
    expect(result?.id).toBe('st1')
    expect(createViaStore).toHaveBeenCalledWith(undefined)
  })

  it('closes the panel and returns undefined when no session can be created', async () => {
    const closePanel = vi.fn()
    const empty = request({ workspaces: { initializeDefault: async () => undefined } }, { closePanel })
    expect(await lab.openSessionWithPrompt(empty)).toBeUndefined()
    expect(closePanel).toHaveBeenCalled()
    expect(await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => ({}) } }))).toBeUndefined()
  })

  it('reads a created id from an id field and from an unusable controller reply', async () => {
    const byId = await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => ({ id: ' c2 ' }) } }))
    expect(byId?.id).toBe('c2')
    const create = vi.fn(async () => null)
    expect(await lab.openSessionWithPrompt(request({ sessions: { create } }))).toBeUndefined()
    expect(create).toHaveBeenCalledWith(undefined)
  })

  it('does not rename a created session when the title is blank', async () => {
    const rename = vi.fn(async () => undefined)
    const result = await lab.openSessionWithPrompt(request({
      sessions: { create: async () => 'n1', binding: () => ({ session: { rename } }) },
    }, { title: '   ' }))
    expect(result).toEqual({ id: 'n1', created: true })
    expect(rename).not.toHaveBeenCalled()
  })

  it('dispatches through the remote prompt, then the remote sendMessage, and reports refusals as failed dispatch', async () => {
    const remotePrompt = vi.fn(async () => ({ ok: true }))
    await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => 'r1' }, remote: { session: { prompt: remotePrompt } } }))
    const uuid: unknown = expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(remotePrompt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'r1', mode: 'queue', requestId: uuid }))
    const sendMessage = vi.fn(async () => ({ ok: false }))
    const setDraft = vi.fn()
    await lab.openSessionWithPrompt(request({
      sessionController: { createSession: async () => 'r2' },
      remote: { session: { sendMessage, rename: async () => { throw new Error('x') } } },
      conversation: { input: { shell: () => ({ setDraft }) } },
    }))
    expect(sendMessage).toHaveBeenCalledWith({ sessionId: 'r2', content: 'Do it' })
    expect(setDraft).toHaveBeenCalledWith('Do it')
  })

  it('renames through the remote', async () => {
    const remoteRename = vi.fn(async () => undefined)
    const remotePrompt = vi.fn(async () => undefined)
    await lab.openSessionWithPrompt(request({
      sessionController: { createSession: async () => 'r3' },
      remote: { session: { prompt: remotePrompt, rename: remoteRename } },
    }))
    expect(remoteRename).toHaveBeenCalledWith({ sessionId: 'r3', title: 'Goal: ship' })
    expect(remotePrompt).toHaveBeenCalled()
  })

  it('sends the prompt through a session that only offers send', async () => {
    const send = vi.fn(async () => undefined)
    await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => 's9' }, sessions: { binding: () => ({ session: { send } }) } }))
    expect(send).toHaveBeenCalledWith('Do it')
  })

  it('does nothing with an empty prompt and tolerates a draft shell that throws', async () => {
    const shell = vi.fn(() => { throw new Error('not ready') })
    await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => 'e1' }, conversation: { input: { shell } } }, { prompt: '  ' }))
    expect(shell).not.toHaveBeenCalled()
    await lab.openSessionWithPrompt(request({ sessionController: { createSession: async () => 'e2' }, conversation: { input: { shell } } }))
    expect(shell).toHaveBeenCalled()
  })
})

describe('crumbSource, signInOpener and icons', () => {
  it('re-reads crumbs on refresh and notifies subscribers until unsubscribed', () => {
    let label = 'a'
    const source = lab.crumbSource(() => [{ label }])
    const listener = vi.fn()
    const stop = source.subscribe(listener)
    label = 'b'
    source.refresh()
    expect(source.getSnapshot()).toEqual([{ label: 'b' }])
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    source.refresh()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('opens sign-in through the account service, else the members service, else nothing', () => {
    const account = vi.fn()
    const members = vi.fn()
    lab.signInOpener(name => (name === 'uiSettingsAccount' ? { openSignIn: account } : { openSignIn: members }))()
    expect(account).toHaveBeenCalled()
    expect(members).not.toHaveBeenCalled()
    lab.signInOpener(name => (name === 'uiSpaceMembers' ? { openSignIn: members } : undefined))()
    expect(members).toHaveBeenCalled()
    expect(() => { lab.signInOpener(() => undefined)() }).not.toThrow()
  })

  it('renders the arrow icons at the requested size', () => {
    const { container } = render(<><lab.IconArrowUp /><lab.IconArrowDown size={10} /></>)
    expect(container.querySelectorAll('svg')[0]?.getAttribute('width')).toBe('16')
    expect(container.querySelectorAll('svg')[1]?.getAttribute('width')).toBe('10')
  })
})
