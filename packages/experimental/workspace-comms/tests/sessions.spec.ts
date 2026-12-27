import { describe, expect, it, vi } from 'vitest'
import type { ActionDefinition } from '@moonweaveai/orsus-experimental-workspace-domain'
import { spaceOfDirectory } from '../src/index.ts'
import { setup, type Host } from './harness.ts'

/** Snapshot service that captures no file, for tests of the records; `checkpoint-restore.spec.ts` covers the files. */
function recordOnlySnapshots(host: Host): void {
  let next = 0
  host.ctx.provide('sessionSnapshots' as never, {
    capture: () => Promise.resolve({ ok: true, id: `snapshot-${++next}` }),
    release: () => Promise.resolve({ ok: true }),
    restore: () => Promise.resolve({ ok: true, backup: `snapshot-${++next}`, drifted: false }),
  } as never)
}

describe('session and checkpoint kinds', () => {
  it('creates, renames, closes and reopens a session with inverses', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', project: 'p1', task: 't1', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    expect(host.domain.get('session', id as never, actor)).toMatchObject({ title: 'Research', agent: 'scout', status: 'idle', project: 'p1', task: 't1', sessionId: 'sess-1' })
    expect(host.domain.get('session', id as never, host.human(host.stranger, host.other.id))).toBeUndefined()
    const renamed = await host.act(actor, 'renameSession', { id, title: 'Deep research' })
    await host.domain.undo((renamed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('session', id as never, actor)?.['title']).toBe('Research')
    const closed = await host.act(actor, 'closeSession', { id })
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('closed')
    expect(await host.act(actor, 'closeSession', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'session.already-closed' } })
    await host.domain.undo((closed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('idle')
    expect(await host.act(actor, 'reopenSession', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'session.not-closed' } })
    await host.act(actor, 'closeSession', { id })
    expect((await host.act(actor, 'reopenSession', { id })).ok).toBe(true)
    expect(await host.act(actor, 'renameSession', { id: 'missing', title: 'x' })).toMatchObject({ ok: false, reason: { key: 'session.not-found' } })
    expect(await host.act(actor, 'createSession', { agent: host.member, title: 'x' })).toMatchObject({ ok: false, reason: { key: 'session.needs-agent' } })
  })

  it('derives waiting from an open request of the session and lists by agent', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    await host.act(actor, 'createSession', { agent: 'maker', title: 'Build' })
    await host.inbox.post({ kind: 'approval', to: [host.owner], from: { kind: 'agent', resident: 'scout' as never }, title: 'Run', body: '', toolCall: { sessionId: 'sess-1' as never, toolName: 'bash' } })
    expect(host.domain.get('session', id as never, actor)?.['status']).toBe('waiting')
    expect(host.domain.get('session', id as never, host.agent('scout'))?.['status']).toBe('idle')
    expect(host.domain.query('session', { where: { agent: 'scout' } }, actor).items).toHaveLength(1)
    expect(host.domain.query('session', {}, actor).items).toHaveLength(2)
  })

  it('closing a session revokes its session-scoped allowances', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const made = await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' })
    const id = (made as { value: string }).value
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'session' })
    await host.act(actor, 'grantAllowance', { agent: 'scout', capability: 'run-code', scope: 'hour' })
    await host.act(actor, 'closeSession', { id })
    expect(host.allowances.records.map(record => record.revokedBy)).toEqual([host.owner, undefined])
  })

  it('creates, branches, deletes, reverts and reopens checkpoints', async () => {
    const host = await setup()
    recordOnlySnapshots(host)
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' }) as { value: string }).value
    const first = await host.act(actor, 'createCheckpoint', { session, title: 'Before' })
    const cp = (first as { value: string }).value
    expect(host.domain.get('checkpoint', cp as never, actor)).toMatchObject({ session, title: 'Before', kind: 'checkpoint', status: 'open', by: host.owner })
    const branch = await host.act(actor, 'createCheckpoint', { session, branch: true, from: cp })
    const branchId = (branch as { value: string }).value
    expect(host.domain.get('checkpoint', branchId as never, actor)).toMatchObject({ kind: 'branch', from: cp, title: '' })
    expect(host.domain.query('checkpoint', { where: { session } }, actor).items).toHaveLength(2)
    expect(host.domain.query('checkpoint', {}, actor).items).toHaveLength(2)
    expect(host.domain.get('checkpoint', cp as never, host.human(host.stranger, host.other.id))).toBeUndefined()
    await host.domain.undo((branch as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('checkpoint', branchId as never, actor)).toBeUndefined()

    const revert = await host.act(actor, 'requestRevert', { checkpoint: cp })
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('reverted')
    expect(await host.act(actor, 'requestRevert', { checkpoint: cp })).toMatchObject({ ok: false, reason: { key: 'checkpoint.not-revertible' } })
    await host.domain.undo((revert as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('open')
    expect(await host.act(actor, 'createCheckpoint', { session, from: 'missing' })).toMatchObject({ ok: false, reason: { key: 'checkpoint.not-found' } })
    expect(await host.act(actor, 'createCheckpoint', { session: 'missing' })).toMatchObject({ ok: false, reason: { key: 'session.not-found' } })
  })

  it('asks before an agent reverts a session', async () => {
    const host = await setup()
    recordOnlySnapshots(host)
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'Research', sessionId: 'sess-1' }) as { value: string }).value
    const cp = (await host.act(actor, 'createCheckpoint', { session }) as { value: string }).value
    const asked = await host.act(host.agent('scout'), 'requestRevert', { checkpoint: cp })
    expect(asked).toMatchObject({ ok: false, status: 'pending' })
    expect(host.domain.get('checkpoint', cp as never, actor)?.['status']).toBe('open')
  })

  it('projects running status when linked run or product session is active, and discards newer checkpoints with a backup on revert', async () => {
    const host = await setup()
    recordOnlySnapshots(host)
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'Live', sessionId: 'sess-live' }) as { value: string }).value
    expect(host.domain.get('session', session as never, actor)?.['status']).toBe('idle')

    host.runningSessions.add('sess-live')
    expect(host.domain.get('session', session as never, actor)?.['status']).toBe('running')
    host.runningSessions.delete('sess-live')
    expect(host.domain.get('session', session as never, actor)?.['status']).toBe('idle')

    const disposeRun = host.domain.registerKind('run', {
      list: () => ({ items: [{ id: 'run-1' as never, rev: 1, session, status: 'running' }], nextCursor: null }),
      get: () => undefined,
    })
    expect(host.domain.get('session', session as never, actor)?.['status']).toBe('running')
    disposeRun()

    const cp1 = (await host.act(actor, 'createCheckpoint', { session, title: 'Step 1' }) as { value: string }).value
    await new Promise(resolve => setTimeout(resolve, 10))
    const cp2 = (await host.act(actor, 'createCheckpoint', { session, title: 'Step 2' }) as { value: string }).value
    const reverted = await host.act(actor, 'requestRevert', { checkpoint: cp1 })
    expect(reverted.ok).toBe(true)
    const rawVal = reverted.ok && typeof reverted.value === 'object' && reverted.value !== null && !Array.isArray(reverted.value) ? reverted.value : {}
    const value = { backup: typeof rawVal['backup'] === 'string' ? rawVal['backup'] : '', discarded: Array.isArray(rawVal['discarded']) ? rawVal['discarded'].map(String) : [] }
    expect(value.discarded).toEqual([cp2])
    expect(host.domain.get('checkpoint', cp1 as never, actor)?.['status']).toBe('reverted')
    expect(host.domain.get('checkpoint', cp2 as never, actor)?.['status']).toBe('discarded')
    expect(host.domain.get('checkpoint', value.backup as never, actor)).toMatchObject({
      kind: 'checkpoint', status: 'open', from: cp1, title: 'Step 1', replacedBy: 'revert',
    })

    await host.domain.undo((reverted as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('checkpoint', cp1 as never, actor)?.['status']).toBe('open')
    expect(host.domain.get('checkpoint', cp2 as never, actor)?.['status']).toBe('open')
    expect(host.domain.get('checkpoint', value.backup as never, actor)).toBeUndefined()
  })

  it('binds and switches a session agent, upserts session rows, attaches resident charter, and handles missing residents safely', async () => {
    const host = await setup()
    const actor = host.human(host.owner)

    // Bind an unregistered resident id safely without crashing (e.g. demo/custom workspace agent).
    const unregistered = await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-blank', agent: 'atlas', title: 'Blank session', goal: 'g1' })
    expect(unregistered.ok).toBe(true)
    const rowId = (unregistered as { value: string }).value
    expect(host.domain.get('session', rowId as never, actor)).toMatchObject({ sessionId: 'prod-blank', agent: 'atlas', title: 'Blank session' })

    expect(host.domain.get('session', rowId as never, actor)?.['goal']).toBe('g1')
    expect(host.domain.get('session', rowId as never, host.human(host.member))?.['goal']).toBeUndefined()

    // Rebinding the same product session updates the existing row in place and supports undo.
    const rebound = await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-blank', agent: 'scout' })
    expect(rebound.ok).toBe(true)
    expect(host.domain.get('session', rowId as never, actor)?.['goal']).toBeUndefined()
    expect((rebound as { value: string }).value).toBe(rowId)
    expect(host.domain.get('session', rowId as never, actor)).toMatchObject({ sessionId: 'prod-blank', agent: 'scout', title: 'Blank session' })

    await host.domain.undo((rebound as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('session', rowId as never, actor)).toMatchObject({ sessionId: 'prod-blank', agent: 'atlas' })

    // Binding again with another title leaves the linked Session's name alone: the person may have chosen it.
    await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-blank', agent: 'atlas', title: 'Item title' })
    expect(host.domain.get('session', rowId as never, actor)).toMatchObject({ title: 'Blank session' })

    // Archived resident and human principals are refused.
    expect(await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-blank', agent: 'gone' })).toMatchObject({
      ok: false, reason: { key: 'session.needs-agent' },
    })
    expect(await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-blank', agent: host.member })).toMatchObject({
      ok: false, reason: { key: 'session.needs-agent' },
    })

    // Attaches resident instructions and identity when a live Agent with systemPrompt is created.
    const sections: { name: string; text: (ctx: { agent?: unknown }) => string }[] = []
    const contexts: { name: string; text: (ctx: { agent?: unknown }) => string }[] = []
    const fakeAgentCtx = {
      get: (name: string) => name === 'systemPrompt' ? {
        getSectionOrder: () => 50,
        getContextOrder: () => 50,
        section: (spec: { name: string; text: (ctx: { agent?: unknown }) => string }) => { sections.push(spec); return () => {} },
        context: (spec: { name: string; text: (ctx: { agent?: unknown }) => string }) => { contexts.push(spec); return () => {} },
      } : undefined,
    }
    const fakeAgent = { id: 'prod-live', status: 'idle', ctx: fakeAgentCtx }
    await host.act(actor, 'bindSessionAgent', { sessionId: 'prod-live', agent: 'scout' })
    host.ctx.emit('agent/created', { agent: fakeAgent as never, source: 'startup' })
    expect(sections.some(s => s.name === 'workspace-comms:resident-instructions')).toBe(true)
    const identityCtx = contexts.find(c => c.name === 'workspace-comms:resident-identity')
    expect(identityCtx).toBeDefined()
    expect(identityCtx?.text({ agent: fakeAgent })).toContain('Resident name: "Scout"')
    expect(identityCtx?.text({ agent: { id: 'other' } })).toBe('')
    host.ctx.emit('agent/disposed', { agent: fakeAgent as never })

    // createSession with cwd succeeds cleanly even when agents.create is unavailable.
    const withCwd = await host.act(actor, 'createSession', { agent: 'scout', title: 'Run task', cwd: '/repo/web' })
    expect(withCwd.ok).toBe(true)
  })

  it('exposes Work Session bindings, syncs full-autonomy permission preset, and respects explicit mid-session model switches without false [model changed] notices', async () => {
    const { Context } = await import('@moonweaveai/cordis')
    const { default: SystemPrompt } = await import('@moonweaveai/orsus-system-prompt')
    const { agentEvents, installModelSelection } = await import('@moonweaveai/orsus-agent')
    const { createUserMessage } = await import('@moonweaveai/orsus-llm')
    const { Session, SessionId } = await import('@moonweaveai/orsus-session')
    const { AUTONOMY_VECTORS, ResidentId } = await import('@moonweaveai/orsus-experimental-resident')
    const host = await setup()
    const actor = host.human(host.owner)
    const externalBindings = new Map<string, string>()
    host.ctx.provide('residentBindings', {
      boundResidentId: (id: string) => externalBindings.get(id),
      registerSessionBinding: (id: string, residentId: string) => {
        externalBindings.set(id, residentId)
        return () => { if (externalBindings.get(id) === residentId) externalBindings.delete(id) }
      },
    } as never)
    const setPreset = vi.fn()
    host.ctx.provide('permissionPresets' as never, {
      names: ['read-only', 'workspace-write', 'danger-full-access'],
      current: () => 'workspace-write',
      set: setPreset,
    } as never)
    const scoutView = host.residents.get(ResidentId('scout'))
    expect(scoutView).toBeDefined()
    host.residents.set(ResidentId('scout'), {
      ...scoutView!,
      charter: {
        ...scoutView!.charter,
        autonomy: AUTONOMY_VECTORS.full,
        capabilities: {
          model: 'openai/gpt-4o-mini',
          systemPrompt: 'Scout instructions',
          skills: [],
          mcpServers: [],
          plugins: [],
        },
      },
    })

    const agentCtx = new Context()
    await agentCtx.plugin(SystemPrompt)
    const sessionId = SessionId('work-session-switch')
    const session = Session.create(sessionId)
    let sessionPicked: { provider: string; model: string } | undefined
    installModelSelection(agentCtx, {
      get current() {
        if (sessionPicked !== undefined) return sessionPicked
        const logged = session.requestHeader()?.config
        if (logged !== undefined && session.snapshotEvents().some(event => event.type === 'model/selection')) {
          return { provider: logged.provider, model: logged.model }
        }
        return undefined
      },
      get fallback() { return { provider: 'host-default', model: 'default-model' } },
      assembled: undefined,
    })
    const liveAgent = { id: sessionId, status: 'idle', session, ctx: agentCtx }

    await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout' })
    host.ctx.emit('agent/created', { agent: liveAgent as never, source: 'startup' })

    expect(host.ctx.workspaceComms.boundResidentId(sessionId)).toBe('scout')
    expect(externalBindings.get(sessionId)).toBe('scout')
    expect(setPreset).toHaveBeenCalledWith(session, 'danger-full-access')

    // Without an explicit model/selection event, defaults to the Resident's charter model.
    const signal = new AbortController().signal
    const seed = { provider: 'seed', model: 'seed' }
    expect((await agentCtx.systemPrompt.assemble()).variables).toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' })
    await expect(agentEvents(agentCtx, liveAgent as never).waterfall(
      'agent/request', { turn: 1, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toMatchObject({ provider: 'openai', model: 'gpt-4o-mini' })
    session.append('request/header', { header: { config: { provider: 'openai', model: 'gpt-4o-mini' } }, reason: 'initial' })

    // User switches model mid-session: selected model takes precedence, emits [model changed] ONCE, and never reverts.
    sessionPicked = { provider: 'anthropic', model: 'claude-sonnet-4' }
    session.append('model/selection', sessionPicked)
    expect((await agentCtx.systemPrompt.assemble()).variables).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4' })
    const input = createUserMessage({ content: [{ type: 'text', text: 'next' }], source: { kind: 'user' } })
    const preStep1 = await agentEvents(agentCtx, liveAgent as never).waterfall(
      'agent/pre-step', { turn: 2, step: 1, messages: [input], signal }, () => Promise.resolve({ kind: 'enter' as const, messages: [input] }),
    )
    expect(preStep1.kind).toBe('enter')
    if (preStep1.kind === 'enter') {
      expect(preStep1.messages.filter(m => m.source.kind === 'model-selection')).toHaveLength(1)
    }
    await expect(agentEvents(agentCtx, liveAgent as never).waterfall(
      'agent/request', { turn: 2, step: 1, signal }, () => Promise.resolve(seed),
    )).resolves.toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4' })

    // Commit header and clear pending picked selection; Step 2 stays on anthropic/claude-sonnet-4 with ZERO [model changed] notices!
    session.append('request/header', { header: { config: { provider: 'anthropic', model: 'claude-sonnet-4' } }, reason: 'change' })
    sessionPicked = undefined
    expect((await agentCtx.systemPrompt.assemble()).variables).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-4' })
    const preStep2 = await agentEvents(agentCtx, liveAgent as never).waterfall(
      'agent/pre-step', { turn: 2, step: 2, messages: [], signal }, () => Promise.resolve({ kind: 'enter' as const, messages: [] }),
    )
    expect(preStep2).toEqual({ kind: 'enter', messages: [] })

    host.ctx.emit('agent/disposed', { agent: liveAgent as never })
    expect(externalBindings.get(sessionId)).toBeUndefined()
    await agentCtx.fiber.dispose()
  })
})

describe('a checkpoint action planned before another one ran', () => {
  it('restores nothing when the record changed in between', async () => {
    const definitions = new Map<string, ActionDefinition>()
    const host = await setup({
      beforeComms: (ctx) => {
        const domain = ctx.workspaceDomain
        const register = domain.registerAction.bind(domain)
        vi.spyOn(domain, 'registerAction').mockImplementation((name, definition) => {
          definitions.set(name, definition as ActionDefinition)
          return register(name, definition)
        })
        return Promise.resolve()
      },
    })
    let restores = 0
    host.ctx.provide('sessionSnapshots' as never, {
      capture: () => Promise.resolve({ ok: true, id: 'snapshot' }),
      release: () => Promise.resolve({ ok: true }),
      restore: () => Promise.resolve({ ok: true, backup: `backup-${++restores}`, drifted: false }),
    } as never)
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'T', sessionId: 'sess-1' }) as { value: string }).value
    const checkpoint = (await host.act(actor, 'createCheckpoint', { session }) as { value: string }).value

    const revert = await definitions.get('requestRevert')!.plan({ checkpoint }, actor)
    const done = await host.act(actor, 'requestRevert', { checkpoint })
    await expect(revert.apply()).rejects.toMatchObject({ reason: { key: 'checkpoint.not-revertible' } })

    if (!done.ok) throw new Error('the revert was refused')
    const input = { id: checkpoint, backup: (done.value as { backup: string }).backup }
    const reopen = await definitions.get('reopenCheckpoint')!.plan(input, actor)
    expect((await host.act(actor, 'reopenCheckpoint', { id: checkpoint, backup: input.backup })).ok).toBe(true)
    await expect(reopen.apply()).rejects.toMatchObject({ reason: { key: 'checkpoint.not-reverted' } })
    expect(restores).toBe(2)
  })
})

describe('restores on a Host with a partial service set', () => {
  it('restores without an agent service', async () => {
    const host = await setup({ agents: false })
    recordOnlySnapshots(host)
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'T', sessionId: 'sess-1' }) as { value: string }).value
    const checkpoint = (await host.act(actor, 'createCheckpoint', { session }) as { value: string }).value
    expect(await host.act(actor, 'requestRevert', { checkpoint })).toMatchObject({ ok: true })
    expect(host.domain.get('checkpoint', checkpoint as never, actor)?.['status']).toBe('reverted')
  })

  it('reports mixed files from a snapshot service that gives no snapshot id', async () => {
    const host = await setup()
    host.ctx.provide('sessionSnapshots' as never, {
      capture: () => Promise.resolve({ ok: true, id: 'snapshot' }),
      release: () => Promise.resolve({ ok: true }),
      restore: () => Promise.resolve({ ok: false, code: 'restore-incomplete', detail: '' }),
    } as never)
    const warn = vi.spyOn(host.ctx.logger, 'warn')
    const actor = host.human(host.owner)
    const session = (await host.act(actor, 'createSession', { agent: 'scout', title: 'T', sessionId: 'sess-1' }) as { value: string }).value
    const checkpoint = (await host.act(actor, 'createCheckpoint', { session }) as { value: string }).value
    expect(await host.act(actor, 'requestRevert', { checkpoint }))
      .toMatchObject({ ok: false, reason: { key: 'checkpoint.restore-incomplete' } })
    expect(warn.mock.calls.flat().join(' ')).toContain('refs/orsus/checkpoints/')
    expect(host.domain.get('checkpoint', checkpoint as never, actor)?.['status']).toBe('open')
  })
})

describe('the first binding of a named conversation', () => {
  it('keeps the name a person gave it, live or stored, and renaming still renames', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const hand = { title: 'My own name', source: { kind: 'user' } }
    host.ctx.provide('sessionTitle' as never, { get: () => hand } as never)
    host.ctx.provide('sessionQuery' as never, {
      readTitleSnapshot: (id: string) => id === 'stored-named'
        ? Promise.resolve({ title: hand })
        : id === 'stored-auto'
          ? Promise.resolve({ title: { title: 'Generated', source: { kind: 'provider' } } })
          : Promise.reject(new Error('no such session')),
    } as never)
    const rename = vi.fn(() => Promise.resolve({}))
    host.ctx.provide('sessionController' as never, { rename } as never)
    const rows = new Map<string, string>()
    const titleOf = async (sessionId: string): Promise<unknown> => {
      const bound = await host.act(actor, 'bindSessionAgent', { sessionId, agent: 'scout', title: 'From the page' })
      rows.set(sessionId, (bound as { value: string }).value)
      return host.domain.get('session', rows.get(sessionId) as never, actor)?.['title']
    }

    expect(await titleOf('stored-named')).toBe('My own name')
    expect(rename).not.toHaveBeenCalled()
    expect(await titleOf('stored-auto')).toBe('From the page')
    expect(await titleOf('unknown-session')).toBe('From the page')

    await host.act(actor, 'renameSession', { id: rows.get('stored-named'), title: 'Renamed' })
    expect(rename).toHaveBeenLastCalledWith({ sessionId: 'stored-named', title: 'Renamed' })
  })
})

describe('the member behind a Session an agent creates', () => {
  it('records the member the agent works for, so the new Session gets no more rights', async () => {
    const host = await setup()
    Object.assign(host.ctx.get('agents')!, { create: () => Promise.resolve({}) })
    const note = vi.spyOn(host.ctx.get('spaceRoot')!, 'noteSessionStarter').mockResolvedValue()
    const agent = { kind: 'agent' as const, id: 'scout', spaceId: host.human(host.owner).spaceId, forMember: host.member }
    expect((await host.act(agent, 'createSession', { agent: 'scout', title: 'Own work', cwd: '/repo/web' })).ok).toBe(true)
    expect(note).toHaveBeenCalledWith(agent.spaceId, expect.stringMatching(/^ses-/), host.member)
  })

  it('keeps an unrecorded Host Session for the Host owner while allowing shared group conversations and refusing other members, guests, and members who left', async () => {
    const host = await setup()
    const spaceId = host.space.id
    const owner = host.human(host.owner)
    const member = host.human(host.member)
    const guestId = (await host.registry.inviteMember(spaceId, host.owner, 'Guest', 'guest', 'pw-guest')).principalId
    const guest = host.human(guestId)
    const formerId = (await host.registry.inviteMember(spaceId, host.owner, 'Former', 'member', 'pw-former')).principalId
    await host.registry.removeMember(spaceId, host.owner, formerId)
    const former = host.human(formerId)

    // Unrecorded Host Session: refused for member, guest, and member who left; allowed for Host owner and local-owner-*.
    expect(await host.act(member, 'bindSessionAgent', { sessionId: 'host-unrecorded', agent: 'scout', title: 'Hijack' }))
      .toMatchObject({ ok: false, reason: { key: 'session.not-found', params: { detail: 'This conversation belongs to another member.' } } })
    expect(await host.act(member, 'createSession', { sessionId: 'host-unrecorded', agent: 'scout', title: 'Hijack' }))
      .toMatchObject({ ok: false, reason: { key: 'session.not-found', params: { detail: 'This conversation belongs to another member.' } } })
    expect(await host.act(member, 'setSessionSwarmMode', { sessionId: 'host-unrecorded', enabled: true }))
      .toMatchObject({ ok: false, reason: { key: 'session.not-found', params: { detail: 'This conversation belongs to another member.' } } })
    expect((await host.act(guest, 'bindSessionAgent', { sessionId: 'host-unrecorded', agent: 'scout' })).ok).toBe(false)
    expect((await host.act(former, 'bindSessionAgent', { sessionId: 'host-unrecorded', agent: 'scout' })).ok).toBe(false)
    expect((await host.act(owner, 'bindSessionAgent', { sessionId: 'host-unrecorded', agent: 'scout' })).ok).toBe(true)

    // Shared group conversation remains usable by active members of that group.
    const group = await host.act(owner, 'createGroup', { title: 'Shared', members: [host.owner, host.member, 'scout'] })
    expect(group.ok).toBe(true)
    const channelId = (group as { value: string }).value
    await host.ctx.spaceChat.linkSession(
      channelId as never,
      'shared-group-session',
      { kind: 'human', principal: host.owner },
    )
    expect((await host.act(member, 'setSessionSwarmMode', { sessionId: 'shared-group-session', enabled: true })).ok).toBe(true)
  })

  it('matches Space working directories by full path segments and case-insensitively on win32', () => {
    const fakeCtx = {
      get: (key: string) => key === 'spaceRoot'
        ? {
          locatePath: (target: string, platform?: NodeJS.Platform) => (
            platform === 'win32' && target.startsWith('\\\\?\\C:\\Long\\')
              ? { spaceId: 'space-10', relativePath: 'sub' }
              : undefined
          ),
        }
        : undefined,
      spaceRegistry: {
        listSpaces: () => [
          { id: 'space-1', deleted: false },
          { id: 'space-10', deleted: false },
          { id: 'Space-Mixed', deleted: false },
        ],
      },
    }
    expect(spaceOfDirectory(fakeCtx as never, '/Users/ada/.orsus/workspaces/space-10/repo', 'darwin')).toBe('space-10')
    expect(spaceOfDirectory(fakeCtx as never, 'C:\\Users\\Ada\\.orsus\\Workspaces\\space-10\\repo', 'win32')).toBe('space-10')
    expect(spaceOfDirectory(fakeCtx as never, 'c:\\users\\ada\\.orsus\\workspaces\\space-mixed\\repo', 'win32')).toBe('Space-Mixed')
    expect(spaceOfDirectory(fakeCtx as never, '\\\\?\\C:\\Long\\Workspace\\sub', 'win32')).toBe('space-10')
  })
})
