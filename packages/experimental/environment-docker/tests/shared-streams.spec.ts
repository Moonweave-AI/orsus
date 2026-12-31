/** Data streams carried with the helper's administrative frames over one Engine exec. */
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { ExecStdioTransport, resolveExecStdioTransportConfig, serveStreamMux, type ExecSession } from '@moonweaveai/orsus-remote-helper'
import { SharedExec } from '../src/shared-streams.ts'

async function shared(diagnostic = '') {
  const directory = await mkdtemp('/tmp/orsus-shared-')
  const path = join(directory, 'echo')
  const server = createServer({ allowHalfOpen: true }, (socket) => { socket.pipe(socket) })
  await new Promise<void>((resolve) => { server.listen(path, resolve) })
  const commands: (readonly string[])[] = []
  const ended = Promise.withResolvers<undefined>()
  let terminations = 0
  const exec = new SharedExec((command) => {
    commands.push(command)
    const [up, down] = [new PassThrough(), new PassThrough()]
    const helper = serveStreamMux(up, down)
    helper.control.pipe(helper.control)
    const session: ExecSession = {
      input: down,
      output: up,
      exited: ended.promise,
      diagnostic: () => diagnostic,
      terminate: () => {
        terminations++
        helper.close()
        ended.resolve(undefined)
        return Promise.resolve()
      },
    }
    return Promise.resolve(session)
  }, '/opt/orsus/helper', 'linux')
  const transport = exec.carry(new ExecStdioTransport(resolveExecStdioTransportConfig({
    socketDirectory: directory, guestSocketDirectory: directory, openExec: exec.open, requestTimeoutMs: 5000,
  })))
  onTestFinished(async () => {
    await transport.close()
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  return { exec, transport, directory, path, commands, terminations: () => terminations }
}

const capability = '0'.repeat(64)
const bridges = async (): Promise<string[]> => (await readdir(tmpdir())).filter(name => name.startsWith('orsus-stream-'))

describe.skipIf(process.platform === 'win32')('SharedExec', () => {
  it('carries frames and many streams over one exec, and removes what it made on this computer', async () => {
    const before = await bridges()
    const { transport, path, commands, terminations } = await shared()
    const channel = await transport.open()
    channel.output.write('ask')
    expect(String((await once(channel.input, 'data'))[0])).toBe('ask')
    const large = Buffer.alloc(1024 * 1024, 7)
    const answers = await Promise.all([large, Buffer.from('a'), Buffer.from('b')].map(async (data) => {
      const socket = await channel.openStream({ path, capability })
      const received = buffer(socket)
      socket.end(data)
      return (await received).equals(data)
    }))
    expect(answers).toEqual([true, true, true])
    expect(commands).toEqual([['/opt/orsus/helper', 'mux']])
    const open = await channel.openStream({ path, capability })
    const closed = once(open.resume(), 'close')
    await channel.close()
    await closed
    expect(terminations()).toBe(1)
    expect(await bridges()).toEqual(before)
  })

  it('refuses a path outside the helper directory and a cancelled opening', async () => {
    const { transport, path, directory } = await shared()
    const channel = await transport.open()
    for (const refused of ['relative', `${directory}/../x`, '/etc/passwd']) {
      await expect(channel.openStream({ path: refused, capability })).rejects.toThrow('invalid stream path')
    }
    await expect(channel.openStream({ path, capability }, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
  })

  it('tells a helper that cannot share from one that failed', async () => {
    const older = await shared('Error: Helper arguments must be empty or "stream-bridge <socket path>"')
    expect(older.exec.unsupported()).toBe(false)
    await older.transport.open()
    expect(older.exec.unsupported()).toBe(true)
    const broken = await shared('Killed')
    await broken.transport.open()
    expect(broken.exec.unsupported()).toBe(false)
  })
})
