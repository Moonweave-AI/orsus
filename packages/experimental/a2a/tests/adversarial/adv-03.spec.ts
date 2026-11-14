/** ADV-03 (identity and privilege): a caller cannot act as another caller, a resident, or reach another caller's tasks. */

import { describe, expect, it } from 'vitest'
import { callerMember } from '../../src/index.ts'
import { rpc, setup, TOKENS, userMessage } from '../harness.ts'

const alice = { id: 'alice' }
const bob = { id: 'bob' }

describe('ADV-03 identity', () => {
  it('ignores sender claims in the message and always sends as the authenticated caller', async () => {
    const h = await setup()
    await h.runtime!.gateway!.dispatch(alice, 'ada', rpc('SendMessage', {
      message: userMessage('m1', 'hi', { metadata: { sender: 'eve', from: { kind: 'agent', resident: 'eve' } }, role: 'ROLE_USER' }),
      metadata: { principal: 'owner' },
    }))
    const source = h.followups[0]!.source as { sender: string }
    expect(source.sender).toBe('human:a2a:alice')
  })

  it('does not let a caller read, list, continue, or cancel another caller\'s task', async () => {
    const h = await setup()
    const gateway = h.runtime!.gateway!
    const created = await gateway.dispatch(alice, 'ada', rpc('SendMessage', { message: userMessage('m1', 'secret plan') }))
    const task = (created as { result: { task: { id: string; contextId: string } } }).result.task
    const attempts = [
      rpc('GetTask', { id: task.id }),
      rpc('CancelTask', { id: task.id }),
      rpc('SendMessage', { message: userMessage('x1', 'inject', { taskId: task.id }) }),
    ]
    for (const attempt of attempts) {
      expect(await gateway.dispatch(bob, 'ada', attempt)).toMatchObject({ error: { code: -32001 } })
    }
    expect(await gateway.dispatch(bob, 'ada', rpc('SendMessage', { message: userMessage('x2', 'join', { contextId: task.contextId }) })))
      .toMatchObject({ error: { code: -32602 } })
    expect(await gateway.dispatch(bob, 'ada', rpc('ListTasks', {}))).toMatchObject({ result: { tasks: [], totalSize: 0 } })
    expect(h.bus.thread(task.contextId as never)?.participants).toEqual([{ kind: 'agent', resident: 'ada' }, callerMember(alice)])
  })

  it('answers an unknown id and a foreign id identically so ids cannot be probed', async () => {
    const h = await setup()
    const gateway = h.runtime!.gateway!
    const created = await gateway.dispatch(alice, 'ada', rpc('SendMessage', { message: userMessage('m1', 'x') }))
    const id = (created as { result: { task: { id: string } } }).result.task.id
    const foreign = await gateway.dispatch(bob, 'ada', rpc('GetTask', { id }))
    const unknown = await gateway.dispatch(bob, 'ada', rpc('GetTask', { id: 'a2a-task-0' }))
    expect(foreign).toEqual(unknown)
  })

  it('keeps unlisted, dormant, and unauthenticated endpoints indistinguishable from absent ones over HTTP', async () => {
    const h = await setup()
    const port = h.runtime!.address!.port
    const call = (path: string, token?: string): Promise<number> => fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...token === undefined ? {} : { authorization: `Bearer ${token}` } },
      body: JSON.stringify(rpc('ListTasks', {})),
    }).then(response => response.status)
    expect(await call('/a2a/eve', TOKENS.alice)).toBe(404)
    expect(await call('/a2a/dormant', TOKENS.alice)).toBe(404)
    expect(await call('/a2a/ghost', TOKENS.alice)).toBe(404)
    expect(await call('/a2a/eve')).toBe(401)
    expect(await call('/a2a/ada')).toBe(401)
  })
})
