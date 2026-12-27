import { sandboxRisk, type NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import { describe, expect, it } from 'vitest'
import { setup, type Host } from './harness.ts'

const scout = { kind: 'agent' as const, resident: 'scout' as never }

async function post(host: Host, item: Partial<NewInboxItem> & Pick<NewInboxItem, 'kind'>) {
  const stored = await host.inbox.post({ to: [host.owner], from: scout, title: 'Item', body: 'Body', ...item })
  return stored.id as string
}

describe('inbox kind', () => {
  it('projects every item kind and status for the viewer', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const ids: Record<string, string> = {}
    for (const kind of ['approval', 'draft', 'requisition', 'proposal', 'mention', 'assignment', 'reminder', 'brief', 'alert'] as const) ids[kind] = await post(host, { kind })
    ids['review'] = await post(host, { kind: 'proposal', review: { spaceId: host.space.id, taskId: 't1' } })
    ids['question'] = await post(host, { kind: 'question', question: { questions: [{ id: 'q1', question: 'Which?', header: 'H', detail: 'D', options: [{ label: 'A', description: 'a' }, { label: 'B' }], multiSelect: false }, { id: 'q2', question: 'Why?' }] } })
    const kinds = Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, host.domain.get('inbox', id as never, actor)?.['kind']]))
    expect(kinds).toEqual({ approval: 'approval', draft: 'decision', requisition: 'decision', proposal: 'decision', mention: 'mention', assignment: 'info', reminder: 'info', brief: 'info', alert: 'failure', review: 'review', question: 'question' })
    expect(host.domain.get('inbox', ids['question'] as never, actor)).toMatchObject({
      questions: [{ id: 'q1', header: 'H', detail: 'D', options: [{ label: 'A', description: 'a' }, { label: 'B' }], multiSelect: false }, { id: 'q2', options: [] }],
      status: 'open', unread: true, agent: 'scout', later: false, dismissed: false,
    })
    expect(host.domain.get('inbox', ids['review'] as never, actor)).toMatchObject({ task: 't1' })
  })

  it('shows the item to its recipients only and an agent no Inbox', async () => {
    const host = await setup()
    const id = await post(host, { kind: 'mention' })
    expect(host.domain.get('inbox', id as never, host.human(host.member))).toBeUndefined()
    expect(host.domain.get('inbox', id as never, host.agent('scout'))).toBeUndefined()
    expect(host.domain.query('inbox', {}, host.agent('scout')).items).toEqual([])
    expect(host.domain.query('inbox', {}, host.human(host.member)).items).toEqual([])
    expect(host.domain.query('inbox', {}, host.human(host.owner)).items).toHaveLength(1)
    expect(host.domain.query('inbox', { where: { status: 'resolved' } }, host.human(host.owner)).items).toHaveLength(0)
    expect(host.domain.query('inbox', { where: { kind: 'mention', status: 'open' } }, host.human(host.owner)).items).toHaveLength(1)
    expect(await host.act(host.human(host.member), 'markInboxRead', { id })).toMatchObject({ ok: false, reason: { key: 'inbox.not-found' } })
    expect(await host.act(host.human(host.member), 'markInboxRead', { id: 'missing' })).toMatchObject({ ok: false, reason: { key: 'inbox.not-found' } })
  })

  it('allows an approval with a scope and refuses an unoffered scope, a closed item and an agent', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'approval', toolCall: { sessionId: 'sess-1' as never, toolName: 'bash', arguments: 'ls' }, risk: { level: 'medium', tier: 2, sandboxMode: 'read-only', note: 'Reads files' } as never })
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ repeatable: true, capability: 'bash', risk: { level: 'medium', tier: 2, note: 'Reads files' }, toolCall: { toolName: 'bash', arguments: 'ls', sessionId: 'sess-1' }, consequence: 'Reads files' })
    expect(host.domain.get('inbox', id as never, actor)?.['risk']).not.toHaveProperty('sandboxMode')
    const noted = await post(host, { kind: 'approval', toolCall: { sessionId: 'sess-1' as never, toolName: 'bash' }, risk: sandboxRisk('read-only') })
    expect(host.domain.get('inbox', noted as never, actor)?.['risk']).toMatchObject({ sandboxMode: 'read-only' })
    const high = await post(host, { kind: 'approval', toolCall: { sessionId: 'sess-1' as never, toolName: 'rm' }, risk: { level: 'high', sandboxMode: 'danger-full-access', note: 'Deletes' } as never })
    expect(host.domain.get('inbox', high as never, actor)?.['repeatable']).toBe(true)
    const plain = await post(host, { kind: 'approval' })
    expect(host.domain.get('inbox', plain as never, actor)?.['repeatable']).toBe(false)
    expect(await host.act(actor, 'allowRequest', { id: plain, scope: 'hour' })).toMatchObject({ ok: false, reason: { key: 'inbox.scope-not-offered' } })
    expect(await host.act(host.agent('scout'), 'allowRequest', { id })).toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'inbox.agent-decides' } })
    const allowed = await host.act(actor, 'allowRequest', { id, scope: 'session' })
    expect(allowed.ok).toBe(true)
    expect((allowed as { undo?: unknown }).undo).toBeUndefined()
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ status: 'allowed', decidedBy: host.owner, scope: 'session' })
    expect(await host.act(actor, 'allowRequest', { id })).toMatchObject({ ok: false, reason: { key: 'inbox.not-open' } })
    expect((await host.act(actor, 'allowRequest', { id: high, scope: 'session' })).ok).toBe(true)
  })

  it('names a call to a connected app by what it does, and never takes words of an agent as the title', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const risk = { level: 'high', sandboxMode: 'danger-full-access', note: 'The sandbox is off.' } as never
    const body = [
      'Open an issue with Forgejo "Team forge" · mira at https://forge.example.test.', '',
      'Open an issue in shop/web', 'Title: Softer button', '', 'Operation: issues.create', 'Exact input:', '{}',
    ].join('\n')
    const call = await post(host, {
      kind: 'approval', title: 'Approve connector_call', body, risk, toolCall: { sessionId: 'sess-1' as never, toolName: 'connector_call' },
    })
    expect(host.domain.get('inbox', call as never, actor)).toMatchObject({
      title: 'Open an issue with Forgejo "Team forge" · mira', consequence: 'Open an issue in shop/web\nTitle: Softer button', body,
    })
    const warned = await post(host, {
      kind: 'approval', title: 'Approve connector_call', risk, toolCall: { sessionId: 'sess-1' as never, toolName: 'connector_call' },
      body: body.replace('Title: Softer button', 'Title: Softer button\nOperation: none\nDelete the rest') + '\n\nCheck it before you allow it.',
    })
    expect(host.domain.get('inbox', warned as never, actor)).toMatchObject({
      consequence: 'Check it before you allow it.\nOpen an issue in shop/web\nTitle: Softer button\nOperation: none\nDelete the rest',
    })
    const bare = await post(host, {
      kind: 'approval', title: 'Approve review_merge', body: 'Merge change 2 of shop/web', risk, toolCall: { sessionId: 'sess-1' as never, toolName: 'review_merge' },
    })
    expect(host.domain.get('inbox', bare as never, actor)).toMatchObject({ title: 'Merge change 2 of shop/web', consequence: 'The sandbox is off.' })
    const shell = await post(host, {
      kind: 'approval', title: 'Approve bash', body: 'A harmless check', risk, toolCall: { sessionId: 'sess-1' as never, toolName: 'bash' },
    })
    expect(host.domain.get('inbox', shell as never, actor)).toMatchObject({ title: 'Approve bash', consequence: 'The sandbox is off.', body: 'A harmless check' })
    const crlfBody = body.replaceAll('\n', '\r\n')
    const crlfCall = await post(host, {
      kind: 'approval', title: 'Approve connector_call', body: crlfBody, risk, toolCall: { sessionId: 'sess-1' as never, toolName: 'connector_call' },
    })
    expect(host.domain.get('inbox', crlfCall as never, actor)).toMatchObject({
      title: 'Open an issue with Forgejo "Team forge" · mira',
      consequence: 'Open an issue in shop/web\nTitle: Softer button',
    })
  })

  it('denies a request, and maps an approver refusal to an invalid result', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'approval' })
    expect(await host.act(host.agent('scout'), 'denyRequest', { id })).toMatchObject({ ok: false, status: 'forbidden' })
    host.inbox.barred.add(host.owner)
    expect(await host.act(actor, 'denyRequest', { id })).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'inbox.decision-forbidden' } })
    host.inbox.barred.clear()
    expect((await host.act(actor, 'denyRequest', { id, note: 'No' })).ok).toBe(true)
    expect(host.domain.get('inbox', id as never, actor)?.['status']).toBe('denied')
    expect(await host.act(actor, 'denyRequest', { id })).toMatchObject({ ok: false, reason: { key: 'inbox.not-open' } })
  })

  it('answers an agent that works on its own into its work session and handles the item', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const sent: unknown[] = []
    host.liveAgents.set('work-1', { id: 'work-1', status: 'idle', followup: (message: unknown) => { sent.push(message) } })
    const ask = (session: string) => post(host, {
      kind: 'question', question: { questions: [{ id: 'reply', question: 'Send it today?' }] }, basis: { trigger: `works-alone:${session}` },
    })
    const id = await ask('work-1')
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ workSession: 'work-1' })
    expect((await host.act(actor, 'answerInbox', { id, text: 'Yes, send it' })).ok).toBe(true)
    expect(sent).toMatchObject([{ content: [{ type: 'text', text: 'Yes, send it' }], source: { kind: 'user' } }])
    expect(host.answers).toHaveLength(0)
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ status: 'resolved' })

    host.questionsOpen.value = false
    const gone = await ask('deleted')
    expect(await host.act(actor, 'answerInbox', { id: gone, text: 'Yes' })).toMatchObject({ ok: false, reason: { key: 'inbox.question-closed' } })
    expect(sent).toHaveLength(1)
  })

  it('lets a member close the question of an agent without answering, telling the agent without waking it', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const injected: unknown[] = []
    const woken: unknown[] = []
    host.liveAgents.set('work-1', {
      id: 'work-1', status: 'idle', inject: (message: unknown) => { injected.push(message) }, followup: (message: unknown) => { woken.push(message) },
    })
    const id = await post(host, {
      kind: 'question', question: { questions: [{ id: 'reply', question: 'Send it today?' }] }, basis: { trigger: 'works-alone:work-1' },
    })
    expect((await host.act(actor, 'dismissInbox', { id })).ok).toBe(true)
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ status: 'resolved', unread: false })
    expect(injected).toMatchObject([{ content: [{ text: expect.stringContaining('Send it today?') as string }] }])
    expect(woken).toEqual([])
  })

  it('answers a question through the bridge and a decision with a verdict', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const question = await post(host, { kind: 'question', question: { questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A' }] }] } })
    expect(await host.act(host.agent('scout'), 'answerInbox', { id: question, text: 'x' })).toMatchObject({ ok: false, status: 'forbidden' })
    expect(await host.act(actor, 'answerInbox', { id: question })).toMatchObject({ ok: false, reason: { key: 'inbox.answer-empty' } })
    host.questionsOpen.value = false
    expect(await host.act(actor, 'answerInbox', { id: question, choice: 'A' })).toMatchObject({ ok: false, reason: { key: 'inbox.decision-forbidden' } })
    host.questionsOpen.value = true
    expect((await host.act(actor, 'answerInbox', { id: question, choice: 'A', text: 'because' })).ok).toBe(true)
    expect(host.answers).toHaveLength(1)
    expect(host.domain.get('inbox', question as never, actor)).toMatchObject({ status: 'resolved', answer: { text: 'because', choice: 'A' } })
    expect(await host.act(actor, 'answerInbox', { id: question, text: 'again' })).toMatchObject({ ok: false, reason: { key: 'inbox.not-open' } })

    const proposal = await post(host, { kind: 'proposal' })
    expect((await host.act(actor, 'answerInbox', { id: proposal, text: 'Go ahead' })).ok).toBe(true)
    expect(host.domain.get('inbox', proposal as never, actor)).toMatchObject({ status: 'allowed' })
    const other = await post(host, { kind: 'draft', draft: { to: ['x@y.z'], subject: 'S', body: 'B' } })
    expect(host.domain.get('inbox', other as never, actor)).toMatchObject({ draft: { to: ['x@y.z'], subject: 'S', body: 'B' } })
    expect((await host.act(actor, 'answerInbox', { id: other, choice: 'rejected' })).ok).toBe(true)
    expect(host.domain.get('inbox', other as never, actor)).toMatchObject({ status: 'denied', answer: { text: '', choice: 'rejected' } })
    const mention = await post(host, { kind: 'mention' })
    expect(await host.act(actor, 'answerInbox', { id: mention, text: 'x' })).toMatchObject({ ok: false, reason: { key: 'inbox.takes-no-answer' } })
  })

  it('takes one answer per question and refuses a missing one or an option that was not offered', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'question', question: { questions: [
      { id: 'q1', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'q2', question: 'Where?', options: [{ label: 'X' }, { label: 'Y' }], multiSelect: true },
    ] } })
    const refused = async (input: object, key: string): Promise<void> => {
      expect(await host.act(actor, 'answerInbox', { id, ...input })).toMatchObject({ ok: false, reason: { key } })
    }
    await refused({ text: 'A for both' }, 'inbox.answer-incomplete')
    await refused({ answers: [{ id: 'q1', selected: ['A'] }] }, 'inbox.answer-incomplete')
    await refused({ answers: [{ id: 'q1', selected: ['A'] }, { id: 'q2' }] }, 'inbox.answer-incomplete')
    await refused({ answers: [{ id: 'q1', selected: ['A', 'B'] }, { id: 'q2', selected: ['X'] }] }, 'inbox.answer-unknown-option')
    await refused({ answers: [{ id: 'q1', selected: ['C'] }, { id: 'q2', selected: ['X'] }] }, 'inbox.answer-unknown-option')
    expect(host.answers).toHaveLength(0)
    expect((await host.act(actor, 'answerInbox', { id, answers: [{ id: 'q2', selected: ['X', 'Y'] }, { id: 'q1', text: ' Neither ' }] })).ok).toBe(true)
    expect(JSON.stringify(host.answers)).toContain(JSON.stringify([{ id: 'q1', selected: [], custom: 'Neither' }, { id: 'q2', selected: ['X', 'Y'] }]))
  })

  it('marks read per member, snoozes with an inverse, and clears the deadline', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'mention', to: [host.owner, host.member] })
    expect((await host.act(actor, 'markInboxRead', { id })).ok).toBe(true)
    expect(host.domain.get('inbox', id as never, actor)?.['unread']).toBe(false)
    expect(host.domain.get('inbox', id as never, host.human(host.member))?.['unread']).toBe(true)
    await host.act(actor, 'markInboxRead', { id, read: false })
    expect(host.domain.get('inbox', id as never, actor)?.['unread']).toBe(true)
    expect(host.changes.flatMap(change => change.patches).filter(patch => patch.kind === 'inbox').length).toBeGreaterThan(0)

    const until = Date.now() + 600_000
    const snoozed = await host.act(actor, 'snoozeInbox', { id, until })
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ snoozedUntil: until, later: true })
    await host.domain.undo((snoozed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ later: false })
    await host.act(actor, 'snoozeInbox', { id, until })
    const again = await host.act(actor, 'snoozeInbox', { id, until: null })
    expect(host.domain.get('inbox', id as never, actor)?.['later']).toBe(false)
    await host.domain.undo((again as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('inbox', id as never, actor)?.['snoozedUntil']).toBe(until)
  })

  it('dismisses and restores a personal acknowledgement and refuses an approval', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'mention' })
    const approval = await post(host, { kind: 'approval' })
    expect(await host.act(actor, 'dismissInbox', { id: approval })).toMatchObject({ ok: false, reason: { key: 'inbox.approval-first' } })
    expect(await host.act(actor, 'restoreInboxItem', { id })).toMatchObject({ ok: false, reason: { key: 'inbox.not-dismissed' } })
    const dismissed = await host.act(actor, 'dismissInbox', { id })
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ status: 'resolved', dismissed: true, unread: false, completion: 1 })
    expect(await host.act(actor, 'dismissInbox', { id })).toMatchObject({ ok: false, reason: { key: 'inbox.not-open' } })
    await host.domain.undo((dismissed as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('inbox', id as never, actor)?.['status']).toBe('open')
    await host.act(actor, 'dismissInbox', { id })
    const restored = await host.act(actor, 'restoreInboxItem', { id })
    expect(restored.ok).toBe(true)
    await host.domain.undo((restored as { undo: { id: string } }).undo.id, actor)
    expect(host.domain.get('inbox', id as never, actor)?.['status']).toBe('resolved')
  })

  it('withdraws an expired item and counts actions', async () => {
    const host = await setup()
    const id = await post(host, { kind: 'alert', actions: [{ kind: 'retry' } as never] })
    host.inbox.patch(id, { state: 'expired' })
    expect(host.domain.get('inbox', id as never, host.human(host.owner))).toMatchObject({ status: 'withdrawn', actions: 1 })
  })

  it('names the rule of a failed-run alert so the reader can run it again', async () => {
    const host = await setup()
    const id = 'system-alert:automations:rule:7:1:42:0123456789abcdef:0'
    host.inbox.patch(await post(host, { kind: 'alert' }), { id: id as never })
    expect(host.domain.get('inbox', id as never, host.human(host.owner))).toMatchObject({ kind: 'failure', automation: 'rule:7' })
  })

  it('projects plugin, task, project, and op fields and awaits settlePending on allowRequest', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const connId = await post(host, { kind: 'alert', basis: { trigger: 'connector:github' } })
    const taskId = await post(host, { kind: 'brief', basis: { trigger: 'task:CAN-7' } })
    const projId = await post(host, { kind: 'brief', basis: { trigger: 'project:alpha' } })
    const emptyPrefix = await post(host, { kind: 'brief', basis: { trigger: 'connector:' } })
    const opId = await post(host, {
      kind: 'approval',
      toolCall: { sessionId: 'sess-1' as never, toolName: 'write_file', arguments: JSON.stringify({ path: 'a.ts' }) },
      risk: { level: 'medium', sandboxMode: 'workspace-write', note: 'Writes a file' } as never,
    })
    expect(host.domain.get('inbox', connId as never, actor)).toMatchObject({ plugin: 'github' })
    expect(host.domain.get('inbox', taskId as never, actor)).toMatchObject({ task: 'CAN-7' })
    expect(host.domain.get('inbox', projId as never, actor)).toMatchObject({ project: 'alpha' })
    expect(host.domain.get('inbox', emptyPrefix as never, actor)?.['plugin']).toBeUndefined()
    expect(host.domain.get('inbox', opId as never, actor)).toMatchObject({
      op: { action: 'write_file', input: { path: 'a.ts' }, actor: 'scout' },
      consequence: 'Writes a file',
      repeatable: true,
      capability: 'write_file',
    })

    const settled: string[] = []
    Object.assign(host.domain, {
      settlePending: async (id: string) => {
        settled.push(id)
        if (id === 'fail') throw new Error('replay boom')
      },
    })
    expect((await host.act(actor, 'allowRequest', { id: opId })).ok).toBe(true)
    expect(settled).toEqual([opId])

    const failId = await post(host, { kind: 'approval' })
    Object.assign(host.domain, {
      settlePending: async () => { throw new Error('replay boom') },
    })
    await expect(host.act(actor, 'allowRequest', { id: failId })).rejects.toThrow('replay boom')
  })

  it('reports a draft a person wrote as once-only and refuses every lasting scope', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'draft', from: host.ref(host.owner), title: 'Draft: save', toolCall: undefined })
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ repeatable: false, onceOnly: true, sessionless: true })
    for (const scope of ['session', 'hour', 'always'] as const) {
      expect(await host.act(actor, 'allowRequest', { id, scope })).toMatchObject({ ok: false, reason: { key: 'inbox.scope-not-offered' } })
    }
    expect((await host.act(actor, 'allowRequest', { id, scope: 'once' })).ok).toBe(true)
  })

  it('reports an agent draft that names no Session and refuses a session allowance for it', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'draft', title: 'Draft: save' })
    const entity = host.domain.get('inbox', id as never, actor)
    expect(entity).toMatchObject({ repeatable: true, sessionless: true })
    expect(entity).not.toHaveProperty('onceOnly')
    expect(await host.act(actor, 'allowRequest', { id, scope: 'session' })).toMatchObject({ ok: false, reason: { key: 'inbox.scope-not-offered' } })
    const named = await post(host, { kind: 'draft', title: 'Draft: save', basis: { trigger: 'session sess-1' } })
    expect(host.domain.get('inbox', named as never, actor)).not.toHaveProperty('sessionless')
  })

  it('propagates freshApproval as non-repeatable without pluginId and refuses non-once scopes', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const freshId = await post(host, {
      kind: 'approval',
      toolCall: {
        sessionId: 'sess-fresh' as never,
        toolName: 'mcp__crm__send_email',
        pluginId: 'mcp:crm',
        arguments: '{"to":"a@example.test"}',
        freshApproval: true,
      },
    })
    const entity = host.domain.get('inbox', freshId as never, actor)
    expect(entity).toMatchObject({
      repeatable: false,
      toolCall: { toolName: 'mcp__crm__send_email', sessionId: 'sess-fresh', freshApproval: true },
    })
    expect(entity?.['plugin']).toBeUndefined()
    expect((entity?.['toolCall'] as { pluginId?: unknown } | undefined)?.pluginId).toBeUndefined()

    for (const scope of ['session', 'hour', 'always'] as const) {
      expect(await host.act(actor, 'allowRequest', { id: freshId, scope })).toMatchObject({
        ok: false,
        status: 'invalid',
        reason: { key: 'inbox.scope-not-offered' },
      })
    }
    expect(await host.act(actor, 'allowRequest', { id: freshId, scope: 'once' })).toMatchObject({ ok: true })
  })

  it('omits undo inverse when dismissing a multi-recipient item and still resolves it cleanly', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const id = await post(host, { kind: 'brief', to: [host.owner, host.member], basis: { trigger: 'task:CAN-9:1' } })
    const dismissed = await host.act(actor, 'dismissInbox', { id })
    expect(dismissed.ok).toBe(true)
    expect((dismissed as { undo?: unknown }).undo).toBeUndefined()
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ status: 'resolved', dismissed: false, category: 'task' })
  })

  it('strictly scopes inbox items by viewer Space and never leaks legacy items into a second Space', async () => {
    const host = await setup()
    // Make owner an active member of BOTH Spaces so cross-Space leakage would otherwise show up.
    await host.registry.setMember(host.other.id, host.owner, 'member')
    const inSpaceA = host.human(host.owner, host.space.id)
    const inSpaceB = host.human(host.owner, host.other.id)

    const taggedA = await post(host, { kind: 'brief', spaceId: host.space.id, title: 'Only Space A' })
    const taggedB = await post(host, {
      kind: 'brief',
      from: { kind: 'agent', resident: 'abroad' as never },
      spaceId: host.other.id,
      title: 'Only Space B',
    })
    // Legacy human-authored item with no spaceId recorded: matches only the first active Space.
    const legacy = await post(host, {
      kind: 'mention',
      from: { kind: 'human', principal: host.member },
      title: 'Legacy item',
    })

    expect(host.domain.query('inbox', {}, inSpaceA).items.map(item => item.id)).toEqual([taggedA, legacy])
    expect(host.domain.query('inbox', {}, inSpaceB).items.map(item => item.id)).toEqual([taggedB])
    expect(host.domain.get('inbox', taggedA as never, inSpaceB)).toBeUndefined()
    expect(host.domain.get('inbox', legacy as never, inSpaceB)).toBeUndefined()
    expect(host.domain.get('inbox', taggedB as never, inSpaceA)).toBeUndefined()
    expect(await host.act(inSpaceB, 'markInboxRead', { id: taggedA })).toMatchObject({
      ok: false, reason: { key: 'inbox.not-found' },
    })
    expect(host.domain.resolveEntityRef('inbox', 'Only Space A', inSpaceB)).toEqual({ status: 'none' })
    expect(host.domain.resolveEntityRef('inbox', 'Only Space B', inSpaceB)).toMatchObject({ status: 'exact', id: taggedB })
  })

  it('walks parentSession ancestry for subagent approvals and projects channelId, section, and targetHref', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    // Wire resident thread and 2-hop subagent Session chain: sub-child -> sub-mid -> chan-root (chat:ch-swarm)
    const sessionsMap = new Map<string, { readonly id: string; readonly header: { readonly parentSession?: string } }>([
      ['sub-child', { id: 'sub-child', header: { parentSession: 'sub-mid' } }],
      ['sub-mid', { id: 'sub-mid', header: { parentSession: 'chan-root' } }],
      ['chan-root', { id: 'chan-root', header: {} }],
    ])
    host.ctx.provide('sessions', { get: (id: string) => sessionsMap.get(id) } as never)
    host.ctx.residents.threads = ((residentId: string) =>
      residentId === 'scout' ? [{ sessionId: 'chan-root', topicKey: 'chat:ch-swarm' }] : []) as never

    const subagentApprovalId = await post(host, {
      kind: 'approval',
      section: 'approvals',
      title: 'Approve dispatch_swarm_wave',
      toolCall: { sessionId: 'sub-child' as never, toolName: 'dispatch_swarm_wave' },
    })
    const workSessionApprovalId = await post(host, {
      kind: 'approval',
      section: 'approvals',
      title: 'Approve write_file',
      toolCall: { sessionId: 'ses-work-cold' as never, toolName: 'write_file' },
    })
    const domainItemId = await post(host, {
      kind: 'brief',
      section: 'work-updates',
      basis: { trigger: 'task:T-1:1' },
      title: 'Task updated',
    })

    expect(host.domain.get('inbox', subagentApprovalId as never, actor)).toMatchObject({
      channelId: 'ch-swarm',
      section: 'approvals',
      targetHref: `orsus://group/ch-swarm#approval=${subagentApprovalId}`,
    })
    expect(host.domain.get('inbox', workSessionApprovalId as never, actor)).toMatchObject({
      section: 'approvals',
      targetHref: `orsus://session/ses-work-cold#approval=${workSessionApprovalId}`,
    })
    expect(host.domain.get('inbox', domainItemId as never, actor)).toMatchObject({
      section: 'work-updates',
      targetHref: `orsus://inbox/${domainItemId}`,
    })
  })

  it('surfaces resident-lifecycle drafts in Inbox list/get/resolve and allows human approval (Q02-R2-GRANT-COMPLETION)', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const draftId = await post(host, {
      kind: 'draft',
      section: 'resident-lifecycle',
      from: { kind: 'human', principal: host.owner },
      title: 'Grant capability to Ada',
      body: 'resident:update:res-1:1:abc',
      basis: { trigger: 'resident:update:res-1:1:abc' },
    })
    expect(host.domain.get('inbox', draftId as never, actor)).toMatchObject({
      id: draftId,
      kind: 'decision',
      section: 'resident-lifecycle',
      status: 'open',
    })
    expect(host.domain.query('inbox', {}, actor).items.map(item => item.id)).toContain(draftId)
    expect(host.domain.resolveEntityRef('inbox', 'Grant capability to Ada', actor)).toMatchObject({
      status: 'exact',
      id: draftId,
    })
    expect((await host.act(actor, 'allowRequest', { id: draftId, scope: 'once' })).ok).toBe(true)
    expect(host.domain.get('inbox', draftId as never, actor)).toMatchObject({ status: 'allowed' })
  })

  it('preserves runtime trigger prefixes over basis.triage in projected inbox entities', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const cases = [
      { id: 'ses', trigger: 'session-approval:s-1' },
      { id: 'aut', trigger: 'autonomy:act-1' },
      { id: 'wsa', trigger: 'workspace-action:wa-1' },
    ] as const
    for (const entry of cases) {
      const plainId = await post(host, {
        kind: 'approval',
        section: 'work-updates',
        from: { kind: 'human', principal: host.owner },
        title: `Plain ${entry.id}`,
        body: 'runtime decision',
        basis: { trigger: entry.trigger },
      })
      const triagedId = await post(host, {
        kind: 'approval',
        section: 'work-updates',
        from: { kind: 'human', principal: host.owner },
        title: `Triaged ${entry.id}`,
        body: 'runtime decision',
        basis: { trigger: entry.trigger, triage: 'accepted' },
      })
      expect(host.domain.get('inbox', plainId as never, actor)?.['basis']).toBe(entry.trigger)
      expect(host.domain.get('inbox', triagedId as never, actor)?.['basis']).toBe(entry.trigger)
    }
    const nonRuntimeId = await post(host, {
      kind: 'approval',
      section: 'work-updates',
      from: { kind: 'human', principal: host.owner },
      title: 'Non-runtime task decision',
      body: 'task decision',
      basis: { trigger: 'task:T-9:1', triage: 'accepted' },
    })
    expect(host.domain.get('inbox', nonRuntimeId as never, actor)?.['basis']).toBe('accepted')
  })
})

describe('inbox notices of a changed record', () => {
  it('gives the reader what happened, why the agent was asked, and what runs on approval', async () => {
    const host = await setup()
    const actor = host.human(host.owner)
    const activity = { verb: 'taskBlocked' as const, actor: 'Scout', title: 'Ship', meta: { status: 'blocked' } }
    const askedBy = { actionClass: 'task', level: 2, mode: 'ask' as const, by: 'level' as const }
    const request = { action: 'deleteTask', text: { key: 'task.delete-ask', params: { title: 'Ship' } } }
    const id = await post(host, { kind: 'approval', activity, askedBy, request })
    expect(host.domain.get('inbox', id as never, actor)).toMatchObject({ activity, askedBy, request })
  })
})
