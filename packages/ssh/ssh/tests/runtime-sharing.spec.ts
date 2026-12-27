/** Connections made at once share one download and one transfer of Node.js. */

import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { installRemoteRuntime, type RemoteRun, type SshSetupProgress } from '../src/node-runtime.ts'

const VERSION = '24.24.0'

function member(name: string, body: string): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0)
  header.write(body.length.toString(8).padStart(11, '0'), 124)
  return Buffer.concat([header, Buffer.from(body.padEnd(512, '\0'))])
}

async function world() {
  const directory = await mkdtemp(join(tmpdir(), 'orsus-shared-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const top = `node-v${VERSION}-linux-x64`
  const archive = gzipSync(Buffer.concat([member(`${top}/bin/node`, 'node'), member(`${top}/LICENSE`, 'licence'), Buffer.alloc(1024)]))
  const served = Promise.withResolvers<undefined>()
  const fetchStub = vi.fn(async () => { await served.promise; return new Response(new Uint8Array(archive)) })
  const arrived = Promise.withResolvers<undefined>()
  const transfers: (AbortSignal | undefined)[] = []
  const run: RemoteRun = async (_command, stdin, progress, signal) => {
    if (stdin === undefined) return 'orsus-ready\n'
    transfers.push(signal)
    progress?.(1, 2)
    await arrived.promise
    signal?.throwIfAborted()
    return 'orsus-node-path /home/a/.cache/orsus/node/bin/node\n'
  }
  const source = {
    cacheDirectory: directory,
    pin: { version: VERSION, archives: { 'linux-x64': createHash('sha256').update(archive).digest('hex') } },
    fetch: fetchStub,
  }
  const connect = (server: string, signal?: AbortSignal, onProgress?: (step: SshSetupProgress) => void) =>
    installRemoteRuntime({ server, facts: { remoteOs: 'Linux x86_64' }, source, run, signal, onProgress })
  return { connect, fetchStub, served, arrived, transfers }
}

describe('two connections made at once', () => {
  it('share the download and, to one server, the transfer, and both see the progress', async () => {
    const { connect, fetchStub, served, arrived, transfers } = await world()
    const steps: SshSetupProgress[][] = [[], []]
    const both = Promise.all([0, 1].map(index => connect('a', undefined, (step) => { steps[index]?.push(step) })))
    const other = connect('b')
    served.resolve(undefined)
    await vi.waitFor(() => { expect(transfers).toHaveLength(2) })
    arrived.resolve(undefined)
    const node = { node: '/home/a/.cache/orsus/node/bin/node' }
    expect(await both).toEqual([node, node])
    expect(await other).toEqual(node)
    expect(fetchStub).toHaveBeenCalledTimes(1)
    for (const seen of steps) expect(seen).toContainEqual({ stage: 'send', percent: 50 })
  })

  it('goes on for the one that stays when the other cancels, and stops when both have', async () => {
    const { connect, served, arrived, transfers } = await world()
    served.resolve(undefined)
    const first = new AbortController()
    const second = new AbortController()
    const leaving = expect(connect('a', first.signal)).rejects.toThrow('first left')
    const staying = connect('a', second.signal)
    await vi.waitFor(() => { expect(transfers).toHaveLength(1) })
    first.abort(new Error('first left'))
    await leaving
    expect(transfers[0]?.aborted).toBe(false)
    arrived.resolve(undefined)
    await expect(staying).resolves.toHaveProperty('node')

    const alone = new AbortController()
    const again = await world()
    again.served.resolve(undefined)
    const cancelled = expect(again.connect('a', alone.signal)).rejects.toThrow('gone')
    await vi.waitFor(() => { expect(again.transfers).toHaveLength(1) })
    alone.abort(new Error('gone'))
    await cancelled
    expect(again.transfers[0]?.aborted).toBe(true)
  })
})
