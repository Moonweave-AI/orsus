/** A helper connection that outlives its sessions. */
import type { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { RemoteHelperTransportError, type HelperHello, type RemoteHelperConnection } from '@moonweaveai/orsus-remote-helper'
import { reopeningHelperConnection } from '../src/index.ts'

const anything = z.unknown()

function setup() {
  let current: RemoteHelperConnection | undefined
  const answers: string[] = []
  const sessions: { readonly number: number; lose(): void; fail: Error | undefined }[] = []
  const open = vi.fn(async (): Promise<RemoteHelperConnection> => {
    const number = sessions.length + 1
    const connection: RemoteHelperConnection = {
      ready: Promise.resolve({ executable: `/helper-${String(number)}` } as HelperHello),
      ptcLaunch: { kind: 'embedded', executable: `/helper-${String(number)}` },
      request: (method, params, result) => {
        answers.push(`${String(number)} ${method}`)
        const failure = state.fail
        if (failure !== undefined) {
          state.fail = undefined
          state.lose()
          return Promise.reject(failure)
        }
        return Promise.resolve(result.parse(method === 'process.prepare' || method === 'fs.stream' ? { id: `p${String(number)}` } : { method, params }))
      },
      connectStream: () => Promise.resolve({ session: number } as never as Socket),
      dispose: () => Promise.resolve(),
    }
    const state = { number, fail: undefined as Error | undefined, lose: () => { if (current === connection) current = undefined } }
    sessions.push(state)
    current = connection
    return Promise.resolve(connection)
  })
  return { open, answers, sessions, current: () => current }
}

const lost = (): Error => new RemoteHelperTransportError('gone', 'TRANSPORT_DISCONNECTED')

describe('reopeningHelperConnection', () => {
  it('opens a new session for the next operation and names the facts of the latest one', async () => {
    const { open, answers, sessions, current } = setup()
    const connection = reopeningHelperConnection(await open(), { current, open })
    await connection.request('fs.stat', {}, anything)
    sessions[0]!.lose()
    expect(connection.ptcLaunch.executable).toBe('/helper-1')
    await connection.request('fs.write', {}, anything)
    expect(answers).toEqual(['1 fs.stat', '2 fs.write'])
    expect(connection.ptcLaunch.executable).toBe('/helper-2')
    await expect(connection.ready).resolves.toMatchObject({ executable: '/helper-2' })
    await connection.dispose()
    expect(current()).toBeDefined()
  })

  it('repeats an operation that changes nothing and reports one that may have taken effect', async () => {
    const { open, answers, sessions, current } = setup()
    const connection = reopeningHelperConnection(await open(), { current, open })
    sessions[0]!.fail = lost()
    await connection.request('fs.list', {}, anything)
    expect(answers).toEqual(['1 fs.list', '2 fs.list'])
    sessions[1]!.fail = lost()
    const error: unknown = await connection.request('fs.write', {}, anything).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'TRANSPORT_DISCONNECTED', message: expect.stringContaining('took effect') as string, cause: { message: 'gone' } })
    expect(answers).toHaveLength(3)
    // A refusal of the helper is an answer, not a lost connection.
    await connection.request('fs.stat', {}, anything)
    sessions[2]!.fail = new Error('no such file')
    await expect(connection.request('fs.stat', {}, anything)).rejects.toThrow('no such file')
    expect(open).toHaveBeenCalledTimes(3)
  })

  it('never takes an operation on a process or stream of an ended session to the next one', async () => {
    const { open, answers, sessions, current } = setup()
    const connection = reopeningHelperConnection(await open(), { current, open })
    await connection.request('process.prepare', {}, anything)
    await connection.request('process.start', { id: 'p1' }, anything)
    await connection.request('terminal.write', { id: 'p1' }, anything)
    await connection.connectStream({ path: '/s', capability: '0'.repeat(64) })
    sessions[0]!.lose()
    for (const method of ['process.done', 'process.terminate', 'terminal.write', 'fs.next']) {
      await expect(connection.request(method, { id: 'p1' }, anything)).rejects.toMatchObject({ code: 'TRANSPORT_DISCONNECTED' })
    }
    await expect(connection.connectStream({ path: '/s', capability: '0'.repeat(64) })).rejects.toThrow('interrupted')
    expect(open).toHaveBeenCalledTimes(1)
    await connection.request('terminal.environment', {}, anything)
    await expect(connection.request('process.done', { id: 'p1' }, anything)).rejects.toThrow('The next command connects again')
    await connection.request('process.prepare', {}, anything)
    await connection.request('process.done', { id: 'p2' }, anything)
    expect(answers.slice(3)).toEqual(['2 terminal.environment', '2 process.prepare', '2 process.done'])
  })

  it('prepares the computer before new work and leaves running processes and streams alone', async () => {
    const { open, answers, current } = setup()
    const prepare = vi.fn(() => Promise.resolve())
    const connection = reopeningHelperConnection(await open(), { current, open, prepare })
    await connection.request('process.prepare', {}, anything)
    await connection.request('process.start', { id: 'p1' }, anything)
    expect(prepare).toHaveBeenCalledTimes(1)
    prepare.mockRejectedValue(new Error('no network relay'))
    await connection.request('process.done', { id: 'p1' }, anything)
    await connection.request('process.terminate', { id: 'p1' }, anything)
    await connection.connectStream({ path: '/s', capability: '0'.repeat(64) })
    await expect(connection.request('fs.stat', {}, anything)).rejects.toThrow('no network relay')
    expect(answers).toEqual(['1 process.prepare', '1 process.start', '1 process.done', '1 process.terminate'])
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('ends with the caller’s cancellation', async () => {
    const { open, sessions, current } = setup()
    const connection = reopeningHelperConnection(await open(), { current, open })
    const abort = new AbortController()
    sessions[0]!.fail = lost()
    abort.abort()
    await expect(connection.request('fs.stat', {}, anything, abort.signal)).rejects.toThrow('gone')
    expect(open).toHaveBeenCalledTimes(1)
  })
})
