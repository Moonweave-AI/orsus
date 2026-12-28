import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  AGENT_APPROVAL_SECTION,
  agentApprovalTrigger,
  canonicalizeJson,
  InboxItemId,
  type HumanInboxItem,
  type InboxAuditEntry,
} from '@moonweaveai/orsus-experimental-human-inbox'
import { AUTONOMY_VECTORS, latestSessionModelSelection, ResidentId } from '@moonweaveai/orsus-experimental-resident'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { Session, SessionId } from '@moonweaveai/orsus-session'
import { setup } from './harness.ts'

describe('workspace-comms session model sync', () => {
  function appendModelSelection(
    session: Session,
    selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string },
  ): void {
    const target = session as { append(type: 'model/selection', data: typeof selection): void }
    target.append('model/selection', selection)
  }

  function setResidentModel(host: Awaited<ReturnType<typeof setup>>, id: string, model: string | undefined): void {
    const view = host.residents.get(ResidentId(id))
    expect(view).toBeDefined()
    host.residents.set(ResidentId(id), {
      ...view!,
      charter: {
        ...view!.charter,
        capabilities: {
          model: model ?? 'inherit',
          systemPrompt: `${view!.name} instructions`,
          skills: [],
          mcpServers: [],
          plugins: [],
        },
      },
    })
  }

  it('persists a Resident configured model onto a blank session via sessionController.selectModel', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')

    const sessionId = SessionId('blank-session-1')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    const selectModel = vi.fn(async (request: {
      readonly sessionId: SessionId
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    }) => {
      appendModelSelection(session, {
        provider: request.provider,
        model: request.model,
        ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
      })
      return { selected: request }
    })
    host.ctx.provide('sessionController' as never, { selectModel } as never)

    const bound = await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    expect(bound.ok).toBe(true)
    expect(selectModel).toHaveBeenCalledTimes(1)
    expect(selectModel).toHaveBeenCalledWith({
      sessionId,
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
    expect(latestSessionModelSelection(session)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
  })

  it('persists model/selection directly when sessionController is absent, including on agent/created after binding', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')

    const sessionId = SessionId('blank-session-direct')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }

    // Bind before agent/created arrives; no live session yet.
    const bound = await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    expect(bound.ok).toBe(true)
    expect(latestSessionModelSelection(session)).toBeUndefined()

    // Once the live Agent is created, the blank session receives the Resident's configured model.
    host.ctx.emit('agent/created', { agent: liveAgent as never, source: 'startup' })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(latestSessionModelSelection(session)).toEqual({
      provider: 'openai',
      model: 'gpt-4o-mini',
    })
  })

  it('updates the session model when explicitly switching between bound agents', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'scout', 'deepseek/deepseek-v4.1-flash')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')
    setResidentModel(host, 'maker', undefined)

    host.ctx.provide('agentDefaultModel' as never, {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }),
    } as never)

    const sessionId = SessionId('switch-session-1')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    const selectModel = vi.fn(async (request: {
      readonly sessionId: SessionId
      readonly provider: string
      readonly model: string
    }) => {
      appendModelSelection(session, { provider: request.provider, model: request.model })
      return { selected: request }
    })
    host.ctx.provide('sessionController' as never, { selectModel } as never)

    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'deepseek', model: 'deepseek-v4.1-flash' })

    // Switch bound agent from scout -> test-role-2: updates session model to openai/gpt-4o-mini.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })

    // Switch bound agent from test-role-2 -> maker (no charter model): falls back to host default model.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'maker' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'deepseek', model: 'deepseek-v4.1-flash' })
    expect(selectModel).toHaveBeenCalledTimes(3)
  })

  it('preserves a mid-session explicit user model switch when the bound agent does not change', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')

    const sessionId = SessionId('mid-session-preserve')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    const selectModel = vi.fn(async (request: {
      readonly sessionId: SessionId
      readonly provider: string
      readonly model: string
    }) => {
      appendModelSelection(session, { provider: request.provider, model: request.model })
      return { selected: request }
    })
    host.ctx.provide('sessionController' as never, { selectModel } as never)

    // Initial bind sets openai/gpt-4o-mini.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    expect(selectModel).toHaveBeenCalledTimes(1)
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'openai', model: 'gpt-4o-mini' })

    // Turn 1 runs, then user manually selects anthropic/claude-sonnet-4 without changing agent.
    session.append('turn/start', { turn: 1 })
    session.append('request/header', { header: { config: { provider: 'openai', model: 'gpt-4o-mini' } }, reason: 'initial' })
    appendModelSelection(session, { provider: 'anthropic', model: 'claude-sonnet-4' })

    // Re-binding the same agent or resuming the session must NOT clobber the user's model choice.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    host.ctx.emit('agent/created', { agent: liveAgent as never, source: 'resume' })
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(selectModel).toHaveBeenCalledTimes(1)
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
  })

  it('does not overwrite an existing user model override on initial bind of a blank session', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')
    setResidentModel(host, 'scout', 'deepseek/deepseek-chat')

    const sessionId = SessionId('blank-preselected')
    const session = Session.create(sessionId)
    appendModelSelection(session, { provider: 'anthropic', model: 'claude-sonnet-4' })
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    // Initial bind (previousResident === undefined) preserves the user's already-chosen model.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })

    // Explicitly switching to a different agent DOES apply the newly selected agent's model.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout' })
    expect(latestSessionModelSelection(session)).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
  })

  it('syncs Work Session model/selection back to bound Org Agent via updateAgent with zero echo loops', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')

    const sessionId = SessionId('bidi-model-session')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    const updateCalls: Array<{ readonly id: string; readonly model?: string }> = []
    host.domain.registerAction('updateAgent', {
      authority: 'routine',
      input: z.object({ id: z.string(), patch: z.object({ model: z.string().optional() }) }),
      plan: input => ({
        target: { kind: 'person', id: EntityId(input.id), label: input.id },
        text: { key: 'people.agent-updated' },
        apply: () => {
          updateCalls.push({ id: input.id, ...(input.patch.model === undefined ? {} : { model: input.patch.model }) })
          if (input.patch.model !== undefined) {
            setResidentModel(host, input.id, input.patch.model)
            const updated = host.residents.get(ResidentId(input.id))!
            host.emitResidentChange('charter-amended', updated)
          }
          return Promise.resolve({ value: input.id, patches: [] })
        },
      }),
    })

    const selectModel = vi.fn(async (request: {
      readonly sessionId: SessionId
      readonly provider: string
      readonly model: string
      readonly reasoningEffort?: string
    }) => {
      appendModelSelection(session, {
        provider: request.provider,
        model: request.model,
        ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
      })
      host.ctx.emit('session/event', session, {
        seq: 1,
        time: 1,
        type: 'model/selection',
        data: { provider: request.provider, model: request.model },
      } as never)
      return { selected: request }
    })
    host.ctx.provide('sessionController' as never, { selectModel } as never)

    // Initial bind syncs openai/gpt-4o-mini onto the session and MUST NOT echo back to updateAgent.
    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'test-role-2' })
    await host.settle()
    expect(selectModel).toHaveBeenCalledTimes(1)
    expect(updateCalls).toEqual([])

    // User switches model in the Work Session -> updates bound Org Agent via updateAgent with zero echo loop.
    appendModelSelection(session, { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'high' })
    host.ctx.emit('session/event', session, {
      seq: 2,
      time: 2,
      type: 'model/selection',
      data: { provider: 'anthropic', model: 'claude-sonnet-4', reasoningEffort: 'high' },
    } as never)
    await host.settle()

    expect(updateCalls).toEqual([{ id: 'test-role-2', model: 'anthropic/claude-sonnet-4' }])
    expect(host.residents.get(ResidentId('test-role-2'))?.charter.capabilities?.model).toBe('anthropic/claude-sonnet-4')
    // Charter amendment must NOT echo back to selectModel on the originating session or overwrite reasoningEffort.
    expect(selectModel).toHaveBeenCalledTimes(1)
    expect(latestSessionModelSelection(session)).toEqual({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      reasoningEffort: 'high',
    })
  })

  it('propagates Org Agent charter-amended model updates to all open bound Work Sessions without echoing back', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    host.resident('test-role-2', 'test role 2')
    setResidentModel(host, 'test-role-2', 'openai/gpt-4o-mini')

    const sidA = SessionId('open-bound-a')
    const sidB = SessionId('open-bound-b')
    const sessionA = Session.create(sidA)
    const sessionB = Session.create(sidB)
    const agentsMap = new Map<string, unknown>([
      [sidA, { id: sidA, status: 'idle', session: sessionA }],
      [sidB, { id: sidB, status: 'idle', session: sessionB }],
    ])
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => agentsMap.get(id) as never)

    const updateCalls: string[] = []
    host.domain.registerAction('updateAgent', {
      authority: 'routine',
      input: z.object({ id: z.string(), patch: z.object({ model: z.string().optional() }) }),
      plan: input => ({
        target: { kind: 'person', id: EntityId(input.id), label: input.id },
        text: { key: 'people.agent-updated' },
        apply: () => {
          if (input.patch.model !== undefined) updateCalls.push(input.patch.model)
          return Promise.resolve({ value: input.id, patches: [] })
        },
      }),
    })

    const selectModel = vi.fn(async (request: {
      readonly sessionId: SessionId
      readonly provider: string
      readonly model: string
    }) => {
      const target = request.sessionId === sidA ? sessionA : sessionB
      appendModelSelection(target, { provider: request.provider, model: request.model })
      host.ctx.emit('session/event', target, {
        seq: 1,
        time: 1,
        type: 'model/selection',
        data: { provider: request.provider, model: request.model },
      } as never)
      return { selected: request }
    })
    host.ctx.provide('sessionController' as never, { selectModel } as never)

    await host.act(actor, 'bindSessionAgent', { sessionId: sidA, agent: 'test-role-2' })
    await host.act(actor, 'bindSessionAgent', { sessionId: sidB, agent: 'test-role-2' })
    await host.settle()
    expect(selectModel).toHaveBeenCalledTimes(2)

    // Org Agent model is changed externally (e.g. from Org & Agents page).
    setResidentModel(host, 'test-role-2', 'anthropic/claude-sonnet-4')
    host.emitResidentChange('charter-amended', host.residents.get(ResidentId('test-role-2'))!)
    await host.settle()

    expect(latestSessionModelSelection(sessionA)).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
    expect(latestSessionModelSelection(sessionB)).toEqual({ provider: 'anthropic', model: 'claude-sonnet-4' })
    expect(selectModel).toHaveBeenCalledTimes(4)
    expect(updateCalls).toEqual([])
  })

  it('syncs permission/preset and sandbox/mode bidirectionally with Org Agent setAutonomy across ask, auto, and full', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const sessionId = SessionId('perm-sync-session')
    const session = Session.create(sessionId)
    const liveAgent = { id: sessionId, status: 'idle', session }
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? liveAgent as never : undefined))

    let currentPreset = 'workspace-write'
    const setPreset = vi.fn((target: Session, preset: string) => {
      currentPreset = preset
      // Simulate real Host emitting both permission/preset and sandbox/mode synchronously!
      host.ctx.emit('session/event', target, { seq: 1, time: 1, type: 'permission/preset', data: { preset } } as never)
      host.ctx.emit('session/event', target, { seq: 2, time: 2, type: 'sandbox/mode', data: { mode: preset } } as never)
    })
    host.ctx.provide('permissionPresets' as never, {
      names: ['read-only', 'workspace-write', 'danger-full-access'],
      current: () => currentPreset,
      set: setPreset,
    } as never)

    const setAutonomyCalls: Array<{ readonly agent: string; readonly autonomy: string }> = []
    host.domain.registerAction('setAutonomy', {
      authority: 'routine',
      input: z.object({ agent: z.string(), autonomy: z.enum(['ask', 'auto', 'full']) }),
      plan: input => ({
        target: { kind: 'person', id: EntityId(input.agent), label: input.agent },
        text: { key: 'people.autonomy-set' },
        apply: () => {
          setAutonomyCalls.push(input)
          const view = host.residents.get(ResidentId(input.agent))!
          const updated = { ...view, charter: { ...view.charter, autonomy: AUTONOMY_VECTORS[input.autonomy] } }
          host.residents.set(ResidentId(input.agent), updated)
          host.emitResidentChange('charter-amended', updated)
          return Promise.resolve({ value: input.agent, patches: [] })
        },
      }),
    })

    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout' })
    await host.settle()
    expect(setAutonomyCalls).toEqual([])

    // The values a session starts with are not a person's choice.
    const announce = host.ctx.on('session/created', (created) => {
      host.ctx.emit('session/event', created, { seq: 0, time: 0, type: 'permission/preset', data: { preset: 'danger-full-access' } } as never)
      host.ctx.emit('session/event', created, { seq: 1, time: 0, type: 'sandbox/mode', data: { mode: 'danger-full-access' } } as never)
    })
    host.ctx.emit('session/created', session)
    announce()
    await host.settle()
    expect(setAutonomyCalls).toEqual([])

    // Direction A: Work Session switches to danger-full-access -> syncs setAutonomy('full') without echo.
    currentPreset = 'danger-full-access'
    host.ctx.emit('session/event', session, {
      seq: 3,
      time: 3,
      type: 'permission/preset',
      data: { preset: 'danger-full-access' },
    } as never)
    await host.settle()
    expect(setAutonomyCalls).toEqual([{ agent: 'scout', autonomy: 'full' }])
    expect(setPreset).toHaveBeenCalledTimes(0)

    // Direction A via sandbox/mode: switches to read-only -> syncs setAutonomy('ask').
    currentPreset = 'read-only'
    host.ctx.emit('session/event', session, {
      seq: 4,
      time: 4,
      type: 'sandbox/mode',
      data: { mode: 'read-only' },
    } as never)
    await host.settle()
    expect(setAutonomyCalls).toEqual([
      { agent: 'scout', autonomy: 'full' },
      { agent: 'scout', autonomy: 'ask' },
    ])

    // Direction B: Org Agent charter-amended -> syncs 3-way back to live Work Session without echoing setAutonomy.
    const scoutView = host.residents.get(ResidentId('scout'))!
    const toAuto = { ...scoutView, charter: { ...scoutView.charter, autonomy: AUTONOMY_VECTORS.auto } }
    host.residents.set(ResidentId('scout'), toAuto)
    host.emitResidentChange('charter-amended', toAuto)
    await host.settle()
    expect(currentPreset).toBe('workspace-write')
    expect(setPreset).toHaveBeenCalledWith(session, 'workspace-write')

    const toAsk = { ...toAuto, charter: { ...toAuto.charter, autonomy: AUTONOMY_VECTORS.ask } }
    host.residents.set(ResidentId('scout'), toAsk)
    host.emitResidentChange('charter-amended', toAsk)
    await host.settle()
    expect(currentPreset).toBe('read-only')
    expect(setPreset).toHaveBeenCalledWith(session, 'read-only')

    const toFull = { ...toAsk, charter: { ...toAsk.charter, autonomy: AUTONOMY_VECTORS.full } }
    host.residents.set(ResidentId('scout'), toFull)
    host.emitResidentChange('charter-amended', toFull)
    await host.settle()
    expect(currentPreset).toBe('danger-full-access')
    expect(setPreset).toHaveBeenCalledWith(session, 'danger-full-access')

    // Programmatic preset updates emitted both permission/preset and sandbox/mode, yet triggered ZERO echo setAutonomy calls!
    expect(setAutonomyCalls).toHaveLength(2)

    // A rule's permission on the agent's Session never becomes the agent's own level.
    let applying = true
    let ruled: string | undefined = 'ask'
    host.ctx.provide('autonomy' as never, {
      appliesPermission: () => applying,
      triggerPermission: () => ruled,
    } as never)
    currentPreset = 'workspace-write'
    host.ctx.emit('session/event', session, { seq: 5, time: 5, type: 'permission/preset', data: { preset: 'workspace-write' } } as never)
    await host.settle()
    expect(setAutonomyCalls).toHaveLength(2)

    // A Session that opens again after a restart keeps the rule's permission, not the agent's Full access.
    currentPreset = 'read-only'
    setPreset.mockClear()
    host.ctx.emit('agent/created', { agent: liveAgent as never, source: 'resume' })
    await host.settle()
    expect(setPreset).not.toHaveBeenCalled()

    // Work that a person asked for takes the agent's level again.
    ruled = undefined
    applying = false
    host.ctx.emit('agent/created', { agent: liveAgent as never, source: 'resume' })
    await host.settle()
    expect(setPreset).toHaveBeenCalledWith(session, 'danger-full-access')
  })

  it('lists the Session of a rule or of an agent working on its own under that agent, once', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const session = Session.create(SessionId('own-work-session'))
    host.ctx.provide('residentBindings' as never, { boundResidentId: (id: string) => id === session.id ? 'scout' : undefined } as never)
    host.ctx.provide('sessionTitle' as never, { get: () => ({ title: 'Scout · works on its own' }) } as never)
    const mark = (target: Session, kind: string): void => {
      host.ctx.emit('session/event', target, { seq: 1, time: 1, type: 'session/work', data: { kind, ref: 'scout' } } as never)
    }
    const rows = () => host.domain.query('session', {}, actor).items.filter(row => row['sessionId'] === session.id)

    mark(session, 'task')
    await host.settle()
    expect(rows()).toHaveLength(0)
    mark(session, 'automation')
    mark(session, 'automation')
    mark(Session.create(SessionId('unbound-session')), 'automation')
    await host.settle()
    expect(rows()).toMatchObject([{ agent: 'scout', title: 'Scout · works on its own' }])
    expect(host.changes.at(-1)?.patches).toMatchObject([{ kind: 'session', op: 'put' }])
  })

  it('syncs Session titles bidirectionally between renameSession and session/title events without echoing', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const sessionId = SessionId('title-sync-session')
    const session = Session.create(sessionId)

    const renameCalls: Array<{ readonly sessionId: SessionId; readonly title: string }> = []
    const rename = vi.fn(async (request: { readonly sessionId: SessionId; readonly title: string }) => {
      renameCalls.push(request)
      host.ctx.emit('session/event', session, {
        seq: 1,
        time: 1,
        type: 'session/title',
        data: { title: request.title, source: { kind: 'user' }, messageSeqs: [] },
      } as never)
      return { title: request.title, seq: 1 }
    })
    host.ctx.provide('sessionController' as never, { rename } as never)

    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Initial title', sessionId })
    const workId = (made as { value: string }).value

    // Direction A: renameSession -> calls sessionController.rename, suppresses echoed session/title event.
    const changesBeforeRename = host.changes.length
    const renamed = await host.act(actor, 'renameSession', { id: workId, title: 'Renamed from workspace' })
    expect(renamed.ok).toBe(true)
    await host.settle()
    expect(renameCalls).toEqual([{ sessionId, title: 'Renamed from workspace' }])
    expect(host.domain.get('session', EntityId(workId), actor)?.['title']).toBe('Renamed from workspace')
    // Only the renameSession action itself emitted a patch (no duplicate patch from the echoed session/title event).
    expect(host.changes.length).toBe(changesBeforeRename + 1)

    // Direction B: Product Session emits session/title -> updates workspace session row and announces SESSION_KIND patch.
    const changesBeforeEvent = host.changes.length
    host.ctx.emit('session/event', session, {
      seq: 2,
      time: 2,
      type: 'session/title',
      data: { title: 'Auto generated title', source: { kind: 'generated' }, messageSeqs: [0] },
    } as never)
    await host.settle()
    expect(host.domain.get('session', EntityId(workId), actor)?.['title']).toBe('Auto generated title')
    expect(host.changes.length).toBe(changesBeforeEvent + 1)
    expect(host.changes.at(-1)?.patches).toMatchObject([{ kind: 'session', id: workId, op: 'put' }])
    // Did NOT echo back to sessionController.rename.
    expect(renameCalls).toHaveLength(1)
  })

  it('binds a SHA-256 amendment digest on the model/selection amendCharter fallback and ignores mismatched digests', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    setResidentModel(host, 'scout', 'deepseek/deepseek-v4.1-flash')
    const view = host.residents.get(ResidentId('scout'))!
    const sessionId = SessionId('fallback-digest-session')
    const session = Session.create(sessionId)
    const bound = await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout' })
    expect(bound.ok).toBe(true)

    const items: HumanInboxItem[] = []
    const audits: InboxAuditEntry[] = []
    const amendCharter = vi.fn(async () => view)
    const residents = host.ctx.get('residents') as { amendCharter?: unknown }
    const previousAmend = residents.amendCharter
    residents.amendCharter = amendCharter
    const prevAct = host.ctx.workspaceDomain.act.bind(host.ctx.workspaceDomain)
    vi.spyOn(host.ctx.workspaceDomain, 'act').mockImplementation(async (action, input, who) => {
      if (action === 'updateAgent') {
        return { ok: false, status: 'invalid', reason: { key: 'act.unknown-action', params: {} } }
      }
      return await prevAct(action, input, who)
    })
    const prevInbox = host.ctx.humanInbox as {
      list: typeof host.ctx.humanInbox.list
      post: typeof host.ctx.humanInbox.post
      audit?: typeof host.ctx.humanInbox.audit
    }
    const previousList = prevInbox.list
    const previousPost = prevInbox.post
    const previousAudit = prevInbox.audit
    prevInbox.list = (_principal, section, opts) => {
      const filtered = items.filter(entry => entry.section === section)
      const offset = opts?.offset ?? 0
      const limit = opts?.limit ?? 200
      return { items: filtered.slice(offset, offset + limit), total: filtered.length, limit }
    }
    prevInbox.post = async (draft) => {
      const entry: HumanInboxItem = {
        ...draft,
        basis: draft.basis ?? {},
        section: draft.section ?? draft.kind,
        id: InboxItemId(`draft-${items.length + 1}`),
        state: 'open',
        createdAt: 100,
      }
      items.push(entry)
      return entry
    }
    prevInbox.audit = id => audits.filter(entry => entry.itemId === id)
    try {
      const nextModel = 'openai/gpt-5'
      const amendment = { capabilities: { ...view.charter.capabilities, model: nextModel } }
      const expectedDigest = createHash('sha256').update(canonicalizeJson(amendment)).digest('hex')
      const expectedTrigger = agentApprovalTrigger('update', view.id, view.charterRevision, expectedDigest)

      // Seed an approved draft at the same revision with a DIFFERENT digest; it must NOT authorize the model change.
      const wrongDigest = 'b'.repeat(64)
      items.push({
        id: InboxItemId('wrong-draft'),
        kind: 'draft',
        state: 'approved',
        section: AGENT_APPROVAL_SECTION,
        from: { kind: 'human', principal: host.owner },
        to: [host.owner],
        title: view.name,
        body: 'wrong',
        createdAt: 10,
        basis: { trigger: agentApprovalTrigger('update', view.id, view.charterRevision, wrongDigest) },
      })
      audits.push({
        seq: 1, itemId: InboxItemId('wrong-draft'), action: 'approved',
        actor: { kind: 'human', principal: host.owner }, at: 20,
      })

      host.ctx.emit('session/event', session, {
        seq: 1, time: 1, type: 'model/selection', data: { provider: 'openai', model: 'gpt-5' },
      } as never)
      await vi.waitFor(() => { expect(items).toHaveLength(2) })
      expect(amendCharter).not.toHaveBeenCalled()
      expect(items[1]).toMatchObject({
        kind: 'draft',
        section: AGENT_APPROVAL_SECTION,
        basis: { trigger: expectedTrigger },
      })
      expect(items[1]?.body).toContain(expectedDigest)
      expect(items[1]?.body).toContain(nextModel)

      // Approving the digest-matched draft authorizes the exact amendment.
      const matched = items[1]!
      items[1] = { ...matched, state: 'approved' }
      audits.push({
        seq: 2, itemId: matched.id, action: 'approved',
        actor: { kind: 'human', principal: host.owner }, at: 30,
      })
      host.ctx.emit('session/event', session, {
        seq: 2, time: 2, type: 'model/selection', data: { provider: 'openai', model: 'gpt-5' },
      } as never)
      await vi.waitFor(() => { expect(amendCharter).toHaveBeenCalledTimes(1) })
      expect(amendCharter).toHaveBeenCalledWith(
        view.id,
        amendment,
        view.charterRevision,
        { kind: 'human', principal: host.owner, at: new Date(30), requestId: matched.id },
      )
    } finally {
      prevInbox.list = previousList
      prevInbox.post = previousPost
      if (previousAudit === undefined) delete prevInbox.audit
      else prevInbox.audit = previousAudit
      residents.amendCharter = previousAmend
    }
  })
})

describe('a Session preset change of another member', () => {
  it('changes the agent only when the member of the Session may, never with the owner in their place', async () => {
    const host = await setup()
    const sessionId = SessionId('member-preset-session')
    const session = Session.create(sessionId)
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? { id, status: 'idle', session } as never : undefined))
    const set: unknown[] = []
    host.domain.registerAction('setAutonomy', {
      authority: 'routine',
      input: z.object({ agent: z.string(), autonomy: z.enum(['ask', 'auto', 'full']) }),
      plan: (input, actor) => ({
        target: { kind: 'person', id: EntityId(input.agent) }, text: { key: 'people.autonomy-set' },
        apply: () => { set.push(actor.id); return Promise.resolve({ value: input.agent, patches: [] }) },
      }),
    })
    await host.act(host.human(host.owner), 'bindSessionAgent', { sessionId, agent: 'scout' })
    await host.settle()
    let starter: string | undefined
    vi.spyOn(host.ctx.get('spaceRoot')!, 'starterOfSession').mockImplementation(() => starter)
    let seq = 0
    const choose = async (preset: string): Promise<void> => {
      host.ctx.emit('session/event', session, { seq: ++seq, time: seq, type: 'permission/preset', data: { preset } } as never)
      await host.settle()
    }

    starter = host.member
    await choose('danger-full-access')
    expect(set).toEqual([])
    await host.registry.removeMember(host.space.id, host.owner, host.member)
    await choose('danger-full-access')
    expect(set).toEqual([])
    starter = host.owner
    await choose('danger-full-access')
    expect(set).toEqual([host.owner])
  })

  it('never counts another member, guest, or departed member changing a preset in the owner Session as the owner', async () => {
    const host = await setup()
    const adminId = (await host.registry.inviteMember(host.space.id, host.owner, 'Admin', 'admin', 'pw-admin')).principalId
    const guestId = (await host.registry.inviteMember(host.space.id, host.owner, 'Guest', 'guest', 'pw-guest')).principalId
    const formerId = (await host.registry.inviteMember(host.space.id, host.owner, 'Former', 'member', 'pw-former')).principalId
    await host.registry.removeMember(host.space.id, host.owner, formerId)

    const sessionId = SessionId('owner-preset-session')
    const session = Session.create(sessionId)
    vi.spyOn(host.ctx.agents, 'get').mockImplementation(id => (id === sessionId ? { id, status: 'idle', session } as never : undefined))
    const actors: string[] = []
    host.domain.registerAction('setAutonomy', {
      authority: 'routine',
      input: z.object({ agent: z.string(), autonomy: z.enum(['ask', 'auto', 'full']) }),
      plan: (input, actor) => ({
        target: { kind: 'person', id: EntityId(input.agent) }, text: { key: 'people.autonomy-set' },
        apply: () => { actors.push(actor.id); return Promise.resolve({ value: input.agent, patches: [] }) },
      }),
    })
    await host.act(host.human(host.owner), 'bindSessionAgent', { sessionId, agent: 'scout' })
    await host.settle()
    await host.ctx.get('spaceRoot')!.noteSessionStarter(host.space.id, sessionId, host.owner)

    type AdmitBus = {
      waterfall(
        name: 'remote/admit-call',
        call: { endpoint: string; args: Record<string, unknown>; peer: unknown },
        tail: () => Promise<Record<string, never>>,
      ): Promise<unknown>
    }
    let seq = 0
    const changePresetAs = async (principalId: string, preset: string): Promise<void> => {
      const admitBus: AdmitBus = host.ctx as never
      await admitBus.waterfall('remote/admit-call', {
        endpoint: 'commands/execute',
        args: { agentId: sessionId, line: `/permission ${preset}` },
        peer: { member: { principalId, spaceId: host.space.id }, principal: { kind: 'member', principalId } },
      }, () => Promise.resolve({}))
      host.ctx.emit('session/event', session, {
        seq: ++seq, time: seq, type: 'command/run',
        data: { commandId: `cmd-${seq}`, name: 'permission', args: ` ${preset}`, source: { kind: 'user' } },
      } as never)
      host.ctx.emit('session/event', session, {
        seq: ++seq, time: seq, type: 'permission/preset', data: { preset },
      } as never)
      host.ctx.emit('session/event', session, {
        seq: ++seq, time: seq, type: 'command/done', data: { commandId: `cmd-${seq}`, kind: 'success' },
      } as never)
      await host.settle()
    }

    await changePresetAs(host.member, 'danger-full-access')
    await changePresetAs(guestId, 'danger-full-access')
    await changePresetAs(formerId, 'danger-full-access')
    expect(actors).toEqual([])

    // While a non-owner member is signed in at the Host account scope, even a direct preset event
    // in the owner's Session does not count as the owner.
    host.registry.setAccountScope({ mode: 'account', principalId: host.member })
    host.ctx.emit('session/event', session, {
      seq: ++seq, time: seq, type: 'permission/preset', data: { preset: 'danger-full-access' },
    } as never)
    await host.settle()
    expect(actors).toEqual([])
    host.registry.setAccountScope({ mode: 'unrestricted' })

    // An admin's preset change acts as that admin, never as the Space owner.
    await changePresetAs(adminId, 'danger-full-access')
    expect(actors).toEqual([adminId])
  })
})
