/** Application decisions are checked at dispatch and revocation cancels owned work. */
import { setImmediate } from 'node:timers/promises'
import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/orsus-agent-loop-testkit'
import { SessionId } from '@moonweaveai/orsus-session'
import UserQuestions, { UserQuestionError, type AskUserQuestionAnswer, type AskUserQuestionRequest } from '@moonweaveai/orsus-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApplicationAuthorizationResult, ApplicationAccess } from '../src/application-access.ts'
import type { CuaApplicationGrant } from '../src/application-types.ts'
import type { CuaAppHandle } from '../src/types.ts'
import { NativeClient } from '../src/native-client.ts'

const native = vi.hoisted(() => ({ instances: [] as Array<{
  disposed: boolean
  request: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}> }))

vi.mock('../src/native-client.ts', async original => ({
  ...await original<typeof import('../src/native-client.ts')>(),
  NativeClient: class {
    disposed = false
    request = vi.fn(async (method: string) => method === 'openPermissionSettings' ? { opened: true }
      : { accessibility: false, screenRecording: false, helper: { pid: 9 }, parent: { pid: 8 } })
    invalidate() { this.disposed = true }
    dispose = vi.fn(async () => { this.disposed = true })
    constructor() { native.instances.push(this) }
  },
}))

const unusedConnector = () => { throw new Error('Mocked native client does not connect') }

const nativeConfig = { helperPath: '/fixture', cwd: '/', timeoutMs: 1000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000, axTimeoutMs: 100,
  maxRequestBytes: 4096, maxResponseBytes: 4096, graceMs: 100, textEventIntervalMs: 1 }
const identity = ApplicationAuthorizationResult.parse({ id: 'a'.repeat(64), name: 'Test application', executablePath: '/Applications/Fixture.app/Contents/MacOS/Fixture', persistable: true })
const handle = 'fixture-app' as CuaAppHandle
const signal = new AbortController().signal

async function setup(choice = 'Allow for this task', options: { writable?: boolean; questions?: boolean; initial?: readonly CuaApplicationGrant[] } = {}) {
  native.instances.length = 0
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  if (options.questions !== false) await ctx.plugin(UserQuestions)
  const owner = await ctx.agents.create({ sessionId: SessionId('cua-access-test') })
  const answer = vi.fn<(request: AskUserQuestionRequest) => Promise<AskUserQuestionAnswer>>(async () => ({ answers: [{ id: 'cua-app-access', selected: [choice] }] }))
  ctx.on('user-questions/request', answer)
  let grants: readonly CuaApplicationGrant[] = options.initial ?? []
  const save = vi.fn(async (next: readonly CuaApplicationGrant[]) => { grants = next })
  let writable = options.writable !== false
  const access = new ApplicationAccess(ctx, { grants: () => grants, get save() { return writable ? save : undefined } })
  const client = new NativeClient(ctx, nativeConfig, unusedConnector)
  return { ctx, owner, agent: owner.agent, answer, save, access, client, grants: () => grants,
    setWritable(value: boolean) { writable = value },
  }
}

it('refuses raw handle dispatch until getApp obtains consent', async () => {
  const f = await setup()
  const dispatch = vi.fn(async () => null)
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REQUIRED')
  expect(dispatch).not.toHaveBeenCalled()
})

it('retains task consent for the exact helper handle without saving it', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => 'read')).resolves.toBe('read')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.save).not.toHaveBeenCalled()
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await expect(f.access.run(replacement, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('limits all-app consent to one live helper and one reply without saving it', async () => {
  const f = await setup('Allow all apps this turn')
  f.agent.session.append('turn/start', { turn: 1 })
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const second = 'second-app' as CuaAppHandle
  const other = { ...identity, id: 'b'.repeat(64) as typeof identity.id, persistable: false }
  await f.access.select(f.agent, f.client, second, other, signal)
  await expect(f.access.run(f.client, second, signal, async () => 'read')).resolves.toBe('read')
  expect(f.answer).toHaveBeenCalledOnce()
  f.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await expect(f.access.run(f.client, second, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  f.agent.session.append('turn/start', { turn: 2 })
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, second, other, signal)
  expect(f.answer).toHaveBeenCalledTimes(3)
  expect(f.save).not.toHaveBeenCalled()
})

it('does not accept all-app consent outside a live reply', async () => {
  const f = await setup('Allow all apps this turn')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
})

it('keeps an explicitly refused app blocked even after a broader grant', async () => {
  const f = await setup('Allow all apps this turn')
  f.agent.session.append('turn/start', { turn: 1 })
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  const second = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, 'second-app' as CuaAppHandle, second, signal)
  await expect(f.access.select(f.agent, replacement, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it('does not repeatedly ask after an application is denied', async () => {
  const f = await setup('Deny')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.grants()).toEqual([])
})

it('treats explicit question cancellation as a denial for the current task', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('user cancelled', 'ASK_CANCELLED'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
})

it('preserves an unavailable answerer error without granting access', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('no answerer', 'NO_PROVIDER'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('no answerer')
  f.answer.mockRejectedValueOnce(new Error('connection closed'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('connection closed')
  expect(f.grants()).toEqual([])
})

it('refuses a forged Always allow answer for an unsigned application', async () => {
  const f = await setup('Always allow')
  await expect(f.access.select(f.agent, f.client, handle, { ...identity, persistable: false }, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
})

it('reuses only saved signed identities when a task or helper is replaced', async () => {
  const { persistable: _persistable, ...grant } = identity
  const f = await setup('Deny', { initial: [grant] })
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  expect(f.answer).not.toHaveBeenCalled()
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await expect(f.access.run(replacement, handle, signal, async () => 'read')).resolves.toBe('read')
  const changed = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  await expect(f.access.select(f.agent, replacement, 'second' as CuaAppHandle, changed, signal)).rejects.toThrow('APP_ACCESS_DENIED')
})

it.each([
  { answers: [] },
  { answers: [{ id: 'another-question', selected: ['Allow for this task'] }] },
  { answers: [{ id: 'cua-app-access', selected: ['Allow for this task', 'Deny'] }] },
  { answers: [{ id: 'cua-app-access', selected: [], custom: 'Always allow' }] },
  { answers: [{ id: 'cua-app-access', selected: ['Allow for this task'], custom: 'different scope' }] },
])('does not interpret an incomplete or free-text answer as consent: %j', async (answer) => {
  const f = await setup()
  f.answer.mockResolvedValueOnce(answer)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
})

it('keeps a persistence failure closed and permits an explicit later decision', async () => {
  const f = await setup('Always allow')
  f.save.mockRejectedValueOnce(new Error('write refused'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('write refused')
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.grants()).toHaveLength(1)
})

it('merges a concurrently saved decision using the latest grant list', async () => {
  const f = await setup('Always allow')
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const selected = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  await f.save([{ id: identity.id, name: 'Old label', executablePath: '/old' }])
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Always allow'] }] })
  await selected
  const { persistable: _persistable, ...selectedGrant } = identity
  expect(f.grants()).toMatchObject([selectedGrant])
  expect(f.grants()[0]?.grantedAt).toBeGreaterThan(0)
})

it('refuses queued persistence when the profile writer disappears', async () => {
  const f = await setup('Always allow')
  const saving: PromiseWithResolvers<void> = Promise.withResolvers()
  const release: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { release.resolve() })
  f.save.mockImplementationOnce(async () => { saving.resolve(); await release.promise })
  const first = f.access.select(f.agent, f.client, handle, identity, signal)
  await saving.promise
  const other = { ...identity, id: 'b'.repeat(64) as typeof identity.id }
  const second = f.access.select(f.agent, f.client, 'second' as CuaAppHandle, other, signal)
  const refused = expect(second).rejects.toThrow('cannot be saved')
  await vi.waitFor(() => { expect(f.answer).toHaveBeenCalledTimes(2) })
  await setImmediate()
  f.setWritable(false)
  release.resolve()
  await first
  await refused
  expect(f.save).toHaveBeenCalledOnce()
})

it('serializes duplicate application questions and rejects every waiting selection after denial', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  const second = f.access.select(f.agent, f.client, handle, identity, signal)
  const result = Promise.allSettled([first, second])
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  for (const settled of await result) {
    expect(settled.status).toBe('rejected')
    if (settled.status === 'rejected') expect(String(settled.reason)).toContain('APP_ACCESS_DENIED')
  }
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, handle, signal, async () => 'leaked access')).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('reuses one accepted question for duplicate selections', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const first = f.access.select(f.agent, f.client, handle, identity, signal)
  await entered.promise
  const second = f.access.select(f.agent, f.client, handle, identity, signal)
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }] })
  await Promise.all([first, second])
  expect(f.answer).toHaveBeenCalledOnce()
  await expect(f.access.run(f.client, handle, signal, async () => 'allowed')).resolves.toBe('allowed')
})

it('reports delegated approval as a main-task action without granting access', async () => {
  const f = await setup()
  f.answer.mockRejectedValueOnce(new UserQuestionError('ask_user_question is unavailable', 'DELEGATED_CALLER'))
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_APPROVAL_UNAVAILABLE')
  expect(f.grants()).toEqual([])
})

it('keeps another task allowed when the same application is denied in a new task', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: SessionId('cua-task-denial') })
  const client = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  await expect(f.access.select(owner.agent, client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.client.disposed).toBe(false)
  await expect(f.access.run(f.client, handle, signal, async () => 'still allowed')).resolves.toBe('still allowed')
})

it('enforces a removed saved grant before its configuration notification arrives', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  await f.save([])
  const dispatch = vi.fn(async () => 'unauthorized input')
  await expect(f.access.run(f.client, handle, signal, dispatch)).rejects.toThrow('APP_ACCESS_REVOKED')
  expect(dispatch).not.toHaveBeenCalled()
  expect(f.client.disposed).toBe(true)
})

it('cancels native work when saved consent is removed from configuration', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<undefined>()
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    const done = Promise.withResolvers<null>()
    operationSignal.addEventListener('abort', () => { done.reject(new Error('native cancelled')) }, { once: true })
    entered.resolve(undefined)
    return done.promise
  })
  const rejected = expect(pending).rejects.toThrow('native cancelled')
  await entered.promise
  await f.save([])
  f.ctx.emit('loader/volatile-update', [['allowedApps']])
  f.ctx.emit('loader/volatile-update', [['allowedApps']])
  await rejected
  expect(f.client.disposed).toBe(true)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REVOKED')
  await f.save([{ id: identity.id, name: identity.name, executablePath: identity.executablePath }])
  const replacement = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(f.agent, replacement, handle, identity, signal)
  await expect(f.access.run(f.client, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
  await expect(f.access.run(replacement, handle, signal, async () => 'fresh')).resolves.toBe('fresh')
  f.access.forget(f.agent)
  await expect(f.access.run(replacement, handle, signal, async () => null)).rejects.toThrow('APP_ACCESS_REQUIRED')
})

it('fails closed without a human answerer and never offers persistence without its owner', async () => {
  const f = await setup('Always allow', { writable: false, questions: false })
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_APPROVAL_UNAVAILABLE')
  await f.ctx.plugin(UserQuestions)
  await expect(f.access.select(f.agent, f.client, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.save).not.toHaveBeenCalled()
})

it('rejects an answer for a helper that exits while the human question is pending', async () => {
  const f = await setup()
  const answer = Promise.withResolvers<AskUserQuestionAnswer>()
  const entered: PromiseWithResolvers<void> = Promise.withResolvers()
  onTestFinished(() => { answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] }) })
  f.answer.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const selected = f.access.select(f.agent, f.client, handle, identity, signal)
  const rejected = expect(selected).rejects.toThrow('NATIVE_CLOSED')
  await entered.promise
  f.client.invalidate()
  answer.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this task'] }] })
  await rejected
})

it('refuses closed helpers and forgets one task without removing another task', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const owner = await f.ctx.agents.create({ sessionId: SessionId('other-consented-task') })
  const other = new NativeClient(f.ctx, nativeConfig, unusedConnector)
  await f.access.select(owner.agent, other, handle, identity, signal)
  f.ctx.emit('loader/volatile-update', [['allowedApps']])
  f.access.forget(f.agent)
  await expect(f.access.run(other, handle, signal, async () => 'kept')).resolves.toBe('kept')
  other.invalidate()
  await expect(f.access.run(other, handle, signal, async () => null)).rejects.toThrow('NATIVE_CLOSED')
  await expect(f.access.select(owner.agent, other, handle, identity, signal)).rejects.toThrow('NATIVE_CLOSED')
})

it('keeps an active task operation running when a different task denies the same application', async () => {
  const f = await setup()
  await f.access.select(f.agent, f.client, handle, identity, signal)
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<null>()
  const pending = f.access.run(f.client, handle, signal, async (operationSignal) => {
    entered.resolve(operationSignal)
    return release.promise
  })
  try {
    const operationSignal = await entered.promise
    const owner = await f.ctx.agents.create({ sessionId: SessionId('denying-task') })
    const other = new NativeClient(f.ctx, nativeConfig, unusedConnector)
    f.answer.mockResolvedValueOnce({ answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
    await expect(f.access.select(owner.agent, other, handle, identity, signal)).rejects.toThrow('APP_ACCESS_DENIED')
    expect(operationSignal.aborted).toBe(false)
    release.resolve(null)
    await expect(pending).resolves.toBeNull()
  } finally { release.resolve(null); await pending }
})

it('asks the owning conversation for a delegated agent, naming it', async () => {
  const f = await setup('Allow for this task')
  const child = await f.ctx.agents.create({
    sessionId: SessionId('cua-access-child'), parentAgent: f.agent,
    meta: { parentSession: f.agent.session.id, origin: 'subagent' },
  })
  child.agent.session.append('subagent/descriptor' as never, { label: 'Fill in the form' } as never)
  await f.access.select(child.agent, f.client, handle, identity, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  const request = f.answer.mock.calls[0]![0]
  expect(request.agent === f.agent).toBe(true)
  expect(request.questions[0]?.question).toContain('Test application for the delegated agent “Fill in the form”')
  await expect(f.access.run(f.client, handle, signal, async () => 'read')).resolves.toBe('read')
})

interface Source {
  kind: string
  rpcId?: string
  author?: string
  trust?: string
  messageId?: string
  principal?: { kind: string; principalId?: string }
}

function write(agent: Awaited<ReturnType<typeof setup>>['agent'], id: string, source: Source): void {
  agent.session.append('user/message', { role: 'user', id: id as never, content: [{ type: 'text', text: 'try again' }], source: source as never }, { surfaceOp: 'append' })
}

async function refused() {
  const f = await setup('Deny')
  const select = () => f.access.select(f.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  await expect(select()).rejects.toThrow('writing in the conversation')
  expect(f.answer).toHaveBeenCalledOnce()
  return { ...f, select }
}

it.each<Source>([
  { kind: 'user', rpcId: 'prompt-1' },
  { kind: 'chat', author: 'human:ada', trust: 'verified', messageId: 'm1' },
])('asks again for a refused application after the person writes: %j', async (source) => {
  const f = await refused()
  write(f.agent, 'u1', source)
  await expect(f.select()).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it.each<Source>([
  { kind: 'chat', author: 'agent:helper', trust: 'internal', messageId: 'm1' },
  { kind: 'chat', trust: 'verified', messageId: 'm1' },
  { kind: 'user' },
  { kind: 'user', rpcId: 'canti-ancestor-recovery:1' },
  { kind: 'schedule' },
  { kind: 'webhook' },
])('keeps a refusal through a message no person wrote: %j', async (source) => {
  const f = await refused()
  write(f.agent, 'u1', source)
  await expect(f.select()).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
})

it('does not count a redelivered chat message as the person writing again', async () => {
  const f = await setup('Deny')
  const chat = { kind: 'chat', author: 'human:ada', trust: 'verified', messageId: 'm1' }
  write(f.agent, 'u1', chat)
  const select = () => f.access.select(f.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  write(f.agent, 'u2', chat)
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
})

it('lets another person bring back only a refusal from their own request, and never from another conversation', async () => {
  const f = await setup('Deny')
  const select = () => f.access.select(f.agent, new NativeClient(f.ctx, nativeConfig, unusedConnector), handle, identity, signal)
  const member = (id: string): Source => ({ kind: 'user', rpcId: `prompt-${id}`, principal: { kind: 'member', principalId: id } })
  write(f.agent, 'u1', member('ada'))
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  write(f.agent, 'u2', member('grace'))
  write(f.agent, 'u3', { kind: 'chat', author: 'human:grace', messageId: 'm3' })
  const elsewhere = await f.ctx.agents.create({ sessionId: SessionId('another-conversation') })
  write(elsewhere.agent, 'u4', { kind: 'user', rpcId: 'prompt-owner' })
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledOnce()
  write(f.agent, 'u5', member('ada'))
  await expect(select()).rejects.toThrow('APP_ACCESS_DENIED')
  expect(f.answer).toHaveBeenCalledTimes(2)
})

it.each([
  'C:\\Windows\\System32\\cmd.exe', '/usr/bin/python3.12',
])('neither offers nor honours "Always allow" for %s, which runs other programs', async (executablePath) => {
  const shell = { ...identity, executablePath }
  const { persistable: _persistable, ...grant } = shell
  const f = await setup('Allow for this task', { initial: [grant] })
  await f.access.select(f.agent, f.client, handle, shell, signal)
  expect(f.answer).toHaveBeenCalledOnce()
  expect(f.answer.mock.calls[0]![0].questions[0]?.options?.map(option => option.label)).not.toContain('Always allow')
})

it('tells the question surface what it asks and saves when a decision was made', async () => {
  const f = await setup('Always allow')
  await f.access.select(f.agent, f.client, handle, identity, signal)
  expect(f.answer.mock.calls[0]![0].questions[0]?.intent)
    .toEqual({ kind: 'app-access', app: identity.name, path: identity.executablePath, allApps: false })
  expect(f.grants()[0]?.grantedAt).toBeGreaterThan(0)
})
