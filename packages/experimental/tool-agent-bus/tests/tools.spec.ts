import { describe, expect, it } from 'vitest'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { AutonomyService, ClassifierCall, ToolClassifier } from '@moonweaveai/orsus-experimental-autonomy'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { SessionId } from '@moonweaveai/orsus-session'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { cause } from '../../agent-bus/tests/adversarial/cause.ts'
import { sessionOf, setup } from '../../agent-bus/tests/harness.ts'
import { classifyBusCall } from '../src/classify.ts'
import { apply, name } from '../src/index.ts'
import { SEND_PARAMETERS } from '../src/schemas.ts'
import { createBusTools, topicFrom } from '../src/tools.ts'

/** Copy a tool result into JSON so presenters accept it. */
function asJson(value: unknown): JsonValue {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) return value.map(asJson)
  if (typeof value === 'object') {
    const out: { [key: string]: JsonValue } = {}
    for (const [key, item] of Object.entries(value)) out[key] = asJson(item)
    return out
  }
  throw new Error('tool result is not JSON')
}

/** Read one JSON object field. */
function field(value: JsonValue, key: string): JsonValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`expected object with ${key}`)
  const found = value[key]
  if (found === undefined) throw new Error(`missing ${key}`)
  return found
}

function callTitle(tool: ToolDefinition, args: unknown): string {
  const view = tool.presentCall?.(args)
  if (view === undefined) throw new Error(`missing call view for ${tool.name}`)
  return view.title
}

function resultTitle(tool: ToolDefinition, args: unknown, failed: boolean): string | undefined {
  const view = tool.presentResult?.(args, { isError: failed, content: [] })
  return view?.title
}

function exec(agent: Agent | undefined, signal = new AbortController().signal): ToolRunContext {
  return {
    agent,
    signal,
    callId: ToolCallId('call-1'),
    name: 'bus_send',
    arguments: {},
  } as ToolRunContext
}

const residentId = 'ada' as ClassifierCall['residentId']

describe('bus tools', () => {
  it('derives a short topic and classifies sends and reads', () => {
    expect(topicFrom('  plan the review  ')).toBe('plan the review')
    expect(topicFrom('   \nignored')).toBe('bus')
    expect(topicFrom(`${'x'.repeat(90)}\nrest`)).toHaveLength(80)
    const roots: ClassifierCall['writeRoots'] = []
    expect(classifyBusCall({ toolName: 'bus_thread_read', input: {}, writeRoots: roots, residentId })?.kind).toBe('class')
    expect(classifyBusCall({ toolName: 'bus_list_threads', input: {}, writeRoots: roots, residentId })).toEqual({ kind: 'class', actionClass: 'read' })
    expect(classifyBusCall({ toolName: 'bus_send', input: { to: { kind: 'human', id: 'ada' } }, writeRoots: roots, residentId })).toEqual({ kind: 'class', actionClass: 'message-human' })
    expect(classifyBusCall({ toolName: 'bus_send', input: { to: { kind: 'agent', id: 'a' } }, writeRoots: roots, residentId })).toEqual({ kind: 'class', actionClass: 'message-agent' })
    expect(classifyBusCall({ toolName: 'bus_send', input: { to: { kind: 'circle', id: 'c' } }, writeRoots: roots, residentId })).toEqual({ kind: 'class', actionClass: 'message-agent' })
    expect(classifyBusCall({ toolName: 'bus_send', input: { to: { id: 'a' } }, writeRoots: roots, residentId })).toBeUndefined()
    expect(classifyBusCall({ toolName: 'bus_send', input: null, writeRoots: roots, residentId })).toBeUndefined()
    expect(classifyBusCall({ toolName: 'other', input: {}, writeRoots: roots, residentId })).toBeUndefined()
    expect(Object.keys(SEND_PARAMETERS)).toEqual(['to', 'act', 'content', 'refs', 'deadline', 'priority'])
    expect(SEND_PARAMETERS).not.toHaveProperty('hop')
    expect(SEND_PARAMETERS).not.toHaveProperty('from')
  })

  it('sends, reads, and lists as the resident bound to the session', async () => {
    const harness = await setup({ bindings: true })
    const session = SessionId('sess-tool')
    harness.sessions.set(session, harness.agentA.resident)
    const agent = { session: { id: session } } as Agent
    const [send, read, list] = createBusTools({ bus: harness.bus, bindings: harness.ctx.residentBindings })
    if (send === undefined || read === undefined || list === undefined) throw new Error('missing tool')
    const sent = asJson(await send.execute({ to: { kind: 'agent', id: 'resident-b' }, act: 'request', content: 'hello bus' }, exec(agent)))
    expect(field(sent, 'disposition')).toBe('delivered')
    expect(field(sent, 'hop')).toBe(0)
    expect(harness.followups).toHaveLength(1)
    const listed = asJson(await list.execute({}, exec(agent)))
    const threads = field(listed, 'threads')
    if (!Array.isArray(threads)) throw new Error('expected threads')
    expect(threads).toHaveLength(1)
    const threadId = field(sent, 'threadId')
    if (typeof threadId !== 'string') throw new Error('expected thread id')
    const transcript = asJson(await read.execute({ threadId }, exec(agent)))
    const envelopes = field(transcript, 'envelopes')
    if (!Array.isArray(envelopes)) throw new Error('expected envelopes')
    const first = envelopes[0]
    if (typeof first !== 'object' || first === null || Array.isArray(first)) throw new Error('expected envelope')
    expect(first['content']).toBe('hello bus')
    const sendArgs = { to: { kind: 'agent' as const, id: 'resident-b' }, act: 'request' as const, content: 'hello bus' }
    expect(callTitle(send, sendArgs)).toBe('Bus request')
    expect(resultTitle(send, sendArgs, true)).toBeUndefined()
    expect(resultTitle(send, sendArgs, false)).toBe('Bus envelope')
    expect(callTitle(read, { threadId })).toBe('Read bus thread')
    expect(resultTitle(read, { threadId }, false)).toBe('Bus thread')
    expect(callTitle(list, {})).toBe('List bus threads')
    expect(read.isConcurrencySafe?.({ threadId })).toBe(true)
    expect(list.isConcurrencySafe?.({})).toBe(true)
    expect(send.output.render(sendArgs, sent)[0]).toMatchObject({ type: 'text' })
    expect(read.output.render({ threadId }, transcript)[0]).toMatchObject({ type: 'text' })
    expect(list.output.render({}, listed)[0]).toMatchObject({ type: 'text' })
    expect(send.output.presentationMeta?.(sendArgs, sent)).toMatchObject({ disposition: 'delivered' })
    expect(resultTitle(read, { threadId }, true)).toBeUndefined()
    expect(resultTitle(list, {}, true)).toBeUndefined()
    expect(resultTitle(list, {}, false)).toBe('Bus threads')
    await send.execute({
      to: { kind: 'human', id: 'ada' }, act: 'inform', content: 'hi ada',
      refs: [{ kind: 'task', id: 'task-1' }], deadline: '2026-11-13T00:00:00.000Z', priority: 'high',
    }, exec(agent))
    await expect(send.execute({ to: { kind: 'circle', id: 'missing' }, act: 'cfp', content: 'call' }, exec(agent))).rejects.toThrow(/directory/)
    await expect(send.execute({ to: { kind: 'agent', id: ' ' }, act: 'request', content: 'x' }, exec(agent))).rejects.toThrow(/to.id/)
    await expect(send.execute({ to: { kind: 'human', id: 'ada' }, act: 'inform', content: 'note' }, exec(undefined))).rejects.toThrow(/calling Agent/)
    harness.sessions.delete(session)
    await expect(list.execute({}, exec(agent))).rejects.toThrow(/does not belong to a resident/)
    const aborted = new AbortController()
    aborted.abort()
    await expect(read.execute({ threadId }, exec(agent, aborted.signal))).rejects.toThrow()
  })

  it('returns an escalation when a reply would pass the hop limit', async () => {
    const harness = await setup({ bindings: true, config: { maxHop: 1 }, directory: true })
    harness.coordinator = harness.human
    const session = SessionId('sess-escalate')
    harness.sessions.set(session, harness.agentA.resident)
    const agent = { session: { id: session } } as Agent
    const thread = await harness.bus.openThread(harness.agentA, {
      topic: 'escalate', participants: [harness.agentA, harness.agentB, harness.agentC], budgetRef: 'budget',
    })
    const first = await harness.bus.send(harness.agentB, { to: harness.agentC, act: 'request', content: 'one', threadId: thread.id })
    await cause(harness.bus, sessionOf(harness.agentC.resident), first.envelope, 1)
    const second = await harness.bus.send(harness.agentC, { to: harness.agentA, act: 'request', content: 'two' }, sessionOf(harness.agentC.resident))
    await cause(harness.bus, session, second.envelope, 2)
    const [send] = createBusTools({ bus: harness.bus, bindings: harness.ctx.residentBindings })
    if (send === undefined) throw new Error('missing tool')
    const escalated = asJson(await send.execute({ to: { kind: 'agent', id: 'resident-b' }, act: 'request', content: 'three' }, exec(agent)))
    expect(escalated).toMatchObject({ disposition: 'escalated', hop: 2, target: { kind: 'human', id: 'owner-ada' } })
  })

  it('registers tools and withdraws autonomy declarations', async () => {
    const harness = await setup({ bindings: true })
    const declared: string[] = []
    let classifier: ToolClassifier | undefined
    const stops: string[] = []
    const unused = (): never => { throw new Error('unused autonomy method') }
    const autonomy: AutonomyService = {
      declare: (toolName) => {
        declared.push(toolName)
        return () => { stops.push(toolName) }
      },
      registerClassifier: (fn) => {
        classifier = fn
        return () => { classifier = undefined }
      },
      registerWriteScope: unused,
      registerInbox: unused,
      classify: unused,
      approvalScopes: unused,
      turnToken: () => undefined,
      bindTurn: () => false,
      noteInput: () => false,
      evaluate: unused,
      inbox: () => undefined,
      requestMemoryConfirmation: unused,
      registerMemoryConfirmation: unused,
      turnUntrusted: () => false,
      turnInputTrust: unused,
      registerSinkGate: unused,
      sinkAskOf: () => undefined,
      noteSinkApproved: unused,
      sinkApproved: () => false,
      registerActionClass: unused,
      actionClassPolicy: unused,
      activationOf: () => undefined,
      limitsFullAccess: () => false,
      promptedByOwner: () => false,
    }
    harness.ctx.provide('autonomy', autonomy)
    harness.ctx.provide('tools', { register: () => undefined, attestEffect: () => undefined })
    apply(harness.ctx)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(declared).toEqual(['bus_send', 'bus_thread_read', 'bus_list_threads'])
    expect(classifier?.({ toolName: 'bus_send', input: { to: { kind: 'circle', id: 'c' } }, writeRoots: [], residentId })).toEqual({ kind: 'class', actionClass: 'message-agent' })
    expect(name).toBe('tool-agent-bus')
    await harness.ctx.fiber.dispose()
    expect(stops).toEqual(['bus_send', 'bus_thread_read', 'bus_list_threads'])
    expect(classifier).toBeUndefined()
  })
})
