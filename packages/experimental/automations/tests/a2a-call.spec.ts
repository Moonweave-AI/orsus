import { describe, expect, it } from 'vitest'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  AutomationId, AutomationRunId, createA2aCallExecutor, readA2aCallClient,
  type ExternalAction, type ExternalContext,
} from '../src/index.ts'

const resident = ResidentId('resident-ada')
const signal = new AbortController().signal
const call: ExternalAction = {
  kind: 'a2a-call', peer: 'analyst', text: 'summarize', actor: resident, taskId: 'task', contextId: 'ctx',
}
const http: ExternalAction = { kind: 'http', method: 'GET', url: 'https://example.com/' }

function context(extra: Partial<ExternalContext> = {}): ExternalContext {
  return {
    ruleId: AutomationId('rule'), runId: AutomationRunId('run'), approver: 'ada', signal: new AbortController().signal, ...extra,
  }
}

describe('A2A call client', () => {
  it('ignores values that are not a client', () => {
    expect(readA2aCallClient(undefined)).toBeUndefined()
    expect(readA2aCallClient(null)).toBeUndefined()
    expect(readA2aCallClient('peers')).toBeUndefined()
    expect(readA2aCallClient({})).toBeUndefined()
    expect(readA2aCallClient({ sendMessage: 'no' })).toBeUndefined()
  })

  it('passes the acting resident and returns the task id', async () => {
    const seen: unknown[] = []
    const client = readA2aCallClient({
      sendMessage: (peer: string, message: unknown, options: unknown) => {
        seen.push({ peer, message, options })
        return Promise.resolve({ trust: 'untrusted', task: { id: 'task-1', extra: true } })
      },
    })
    await expect(client?.sendMessage('analyst', { text: 'hi' }, { actor: resident, signal })).resolves.toEqual({ task: { id: 'task-1' } })
    expect(seen).toEqual([{ peer: 'analyst', message: { text: 'hi' }, options: { actor: resident, signal } }])
  })

  it('rejects a client result that has no task id', async () => {
    const client = readA2aCallClient({ sendMessage: () => Promise.resolve({ ok: true }) })
    await expect(client?.sendMessage('p', { text: 'hi' }, { actor: resident, signal })).rejects.toThrow(/no task/)
    const empty = readA2aCallClient({ sendMessage: () => Promise.resolve({ task: { id: '' } }) })
    await expect(empty?.sendMessage('p', { text: 'hi' }, { actor: resident, signal })).rejects.toThrow(/no task id/)
    const missing = readA2aCallClient({ sendMessage: () => Promise.resolve({ task: null }) })
    await expect(missing?.sendMessage('p', { text: 'hi' }, { actor: resident, signal })).rejects.toThrow(/no task id/)
  })
})

describe('a2a-call executor', () => {
  it('calls the client with the run actor and not a substituted event actor', async () => {
    const seen: unknown[] = []
    const executor = createA2aCallExecutor(() => ({
      sendMessage: (peer: string, message: unknown, options: { actor: string; signal: AbortSignal }) => {
        seen.push({ peer, message, actor: options.actor, signaled: options.signal instanceof AbortSignal })
        return Promise.resolve({ task: { id: 'task-9' } })
      },
    }))
    await expect(executor.run(call, context({ actor: resident, signal }))).resolves.toBe('task-9')
    expect(seen).toEqual([{
      peer: 'analyst', actor: resident, signaled: true, message: { text: 'summarize', taskId: 'task', contextId: 'ctx' },
    }])
  })

  it('omits continuation fields the action does not set', async () => {
    const seen: unknown[] = []
    const executor = createA2aCallExecutor(() => ({
      sendMessage: (_peer: string, message: unknown) => {
        seen.push(message)
        return Promise.resolve({ task: { id: 't' } })
      },
    }))
    const bare: ExternalAction = { kind: 'a2a-call', peer: 'p', text: 'hi', actor: resident }
    await executor.run(bare, context({ actor: resident, signal }))
    expect(seen).toEqual([{ text: 'hi' }])
  })

  it('refuses the wrong action, a missing resident, a missing client, and an aborted call', async () => {
    const executor = createA2aCallExecutor(() => ({
      sendMessage: () => Promise.resolve({ task: { id: 't' } }),
    }))
    await expect(executor.run(http, context({ actor: resident, signal }))).rejects.toThrow(/expected an a2a-call/)
    await expect(executor.run(call, context())).rejects.toThrow(/acting resident/)
    const missing = createA2aCallExecutor(() => undefined)
    await expect(missing.run(call, context({ actor: resident, signal }))).rejects.toThrow(/not available/)
    const aborted = new AbortController()
    aborted.abort()
    await expect(executor.run(call, context({ actor: resident, signal: aborted.signal }))).rejects.toThrow(/aborted/)
    const late = new AbortController()
    const slow = createA2aCallExecutor(() => ({
      sendMessage: () => {
        late.abort()
        return Promise.resolve({ task: { id: 't' } })
      },
    }))
    await expect(slow.run(call, context({ actor: resident, signal: late.signal }))).rejects.toThrow(/aborted/)
  })

  it('keeps a client rejection attached so a later failure is not unhandled', async () => {
    const executor = createA2aCallExecutor(() => ({
      sendMessage: () => Promise.reject(new Error('peer down')),
    }))
    await expect(executor.run(call, context({ actor: resident, signal }))).rejects.toThrow(/peer down/)
  })
})
