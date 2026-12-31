/** The Docker provider's egress tunnel in `admin-only` mode: relay exec per container run, restart, typed failure, and teardown. */
import type { Duplex } from 'node:stream'
import { PassThrough } from 'node:stream'
import type { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  DockerEnvironmentProvider,
  encodeFrame,
  FRAME,
  FrameDecoder,
  type ConfigInput,
  type EgressAttachment,
  type EgressSeam,
} from '../src/index.ts'
import { FakeEngine, frame, type FakeExec } from './support/fake-engine.ts'
import { dockerSpec, ENV_ID, expectCode, IMAGE, privateRoot, removeRoot, specFor } from './support/fixtures.ts'
import { createFakeHelpers, type FakeHelpers } from './support/helpers.ts'

const NAME = 'orsus-env_1'
const PROXY = '/run/orsus-egress/p.sock'
const DNS = '/run/orsus-egress/d.sock'

/** One relay exec the fake Engine started, as seen from the container side. */
interface RelayExec {
  readonly socket: Socket
  readonly cmd: readonly string[]
  readonly frames: { readonly type: number; readonly id: number; readonly payload: Buffer }[]
}

let engine: FakeEngine
let root: string
let helpers: FakeHelpers
let relays: RelayExec[]
/** Whether a relay exec answers READY at once. */
let answerReady: boolean
const providers: DockerEnvironmentProvider[] = []

beforeEach(async () => {
  engine = await FakeEngine.start()
  engine.images.add(IMAGE)
  root = await privateRoot()
  helpers = createFakeHelpers()
  relays = []
  answerReady = true
  engine.session = (socket: Socket, exec: FakeExec) => {
    if (!exec.cmd.includes('--tunnel')) {
      socket.on('data', (chunk: Buffer) => socket.write(frame('stdout', chunk)))
      socket.on('end', () => socket.end())
      return
    }
    const record: RelayExec = { socket, cmd: exec.cmd, frames: [] }
    relays.push(record)
    const decoder = new FrameDecoder()
    socket.on('data', (chunk: Buffer) => { decoder.push(chunk, (type, id, payload) => { record.frames.push({ type, id, payload }) }) })
    socket.on('error', () => undefined)
    socket.on('end', () => socket.end())
    if (answerReady) socket.write(frame('stdout', encodeFrame(FRAME.READY, 0)))
  }
})

afterEach(async () => {
  for (const provider of providers.splice(0)) await provider.dispose().then(undefined, () => undefined)
  await engine.close()
  await removeRoot(root)
})

interface FakeAttachment {
  readonly seam: EgressSeam
  /** In-container socket paths asked of `connect`, and the duplexes it returned. */
  readonly connects: string[]
  readonly connections: Duplex[]
  readonly releases: { count: number }
}

function attachment(withRelays = true): FakeAttachment {
  const connects: string[] = []
  const connections: Duplex[] = []
  const releases = { count: 0 }
  const attached: EgressAttachment = {
    env: { HTTPS_PROXY: 'http://127.0.0.1:3128' },
    extraHosts: ['gateway.orsus.internal:127.0.0.1'],
    mounts: [{ source: '/host/egress/abc', target: '/run/orsus-egress', readOnly: true }],
    relays: withRelays ? [{ kind: 'tcp', port: 3128, socket: PROXY }, { kind: 'dns', port: 5353, socket: DNS }] : [],
    // The pass-through writes back what it receives, standing in for an echoing egress listener.
    connect: (socket) => {
      connects.push(socket)
      const connection = new PassThrough({ allowHalfOpen: true })
      connections.push(connection)
      return connection
    },
    release: () => {
      releases.count++
      return Promise.resolve()
    },
  }
  return { seam: { attach: () => Promise.resolve(attached) }, connects, connections, releases }
}

function build(egress: EgressSeam | undefined, config: ConfigInput = {}, warn?: (message: string) => void): DockerEnvironmentProvider {
  const provider = new DockerEnvironmentProvider({
    spec: dockerSpec(engine.socketPath, root, { dataStreams: 'admin-only', egressTunnelRestartDelayMs: 1, ...config }),
    helpers: helpers.factory,
    egress,
    warn,
  })
  providers.push(provider)
  return provider
}

const strict = (): ReturnType<typeof specFor> => specFor({ network: { posture: 'strict' } })

/** Send a frame from the container side of relay exec `index`. */
function fromContainer(index: number, type: number, id: number, payload?: Buffer): void {
  relays[index]?.socket.write(frame('stdout', encodeFrame(type, id, payload)))
}

function open(index: number, id: number, route: number): void {
  const payload = Buffer.alloc(2)
  payload.writeUInt16BE(route, 0)
  fromContainer(index, FRAME.OPEN, id, payload)
}

async function started(
  config: ConfigInput = {}, warn?: (message: string) => void,
): Promise<{ provider: DockerEnvironmentProvider; egress: FakeAttachment }> {
  const egress = attachment()
  const provider = build(egress.seam, config, warn)
  await provider.create(strict(), ENV_ID)
  await provider.start(NAME)
  return { provider, egress }
}

describe('egress tunnel', () => {
  it('mounts no Host path and leaves the container command to the image', async () => {
    const egress = attachment()
    await build(egress.seam).create(strict(), ENV_ID)
    const body = engine.containers.get(NAME)?.body
    expect(body).not.toHaveProperty('Cmd')
    expect(JSON.stringify(body)).not.toContain('/host/egress/abc')
  })

  it('starts the relay exec with the configured limits and routes, and reaches the egress listener for each stream', async () => {
    const { egress } = await started({ egressTunnelMaxStreams: 8, egressTunnelWindowBytes: 32_768 })
    expect(relays).toHaveLength(1)
    expect(relays[0]?.cmd).toEqual(['node', '/opt/orsus/egress-relay.mjs', '--tunnel', '--max-streams=8', '--window=32768', `tcp:3128=${PROXY}`, `dns:5353=${DNS}`])
    open(0, 1, 1)
    await vi.waitFor(() => { expect(egress.connects).toEqual([DNS]) })
    fromContainer(0, FRAME.DATA, 1, Buffer.from('ping'))
    await vi.waitFor(() => { expect(relays[0]?.frames.some(item => item.type === FRAME.DATA && item.payload.toString() === 'ping')).toBe(true) })
  })

  it('runs one relay for start and every connection, and ends it with the container', async () => {
    const { provider } = await started()
    await provider.connect(NAME)
    await provider.connect(NAME)
    expect(relays).toHaveLength(1)
    await provider.stop(NAME)
    await vi.waitFor(() => { expect(relays[0]?.socket.destroyed).toBe(true) })
    await provider.start(NAME)
    expect(relays).toHaveLength(2)
  })

  it('shares one relay start among concurrent callers', async () => {
    answerReady = false
    const egress = attachment()
    const provider = build(egress.seam)
    await provider.create(strict(), ENV_ID)
    const first = provider.start(NAME)
    const second = provider.start(NAME)
    await vi.waitFor(() => { expect(relays).toHaveLength(1) })
    fromContainer(0, FRAME.READY, 0)
    await Promise.all([first, second])
    expect(relays).toHaveLength(1)
  })

  it('starts no relay without egress, without relays, or with `sockets`', async () => {
    const plain = build(undefined)
    await plain.create(specFor(), ENV_ID)
    await plain.start(NAME)
    await plain.stop(NAME)
    await plain.remove(NAME, false)
    const bare = build(attachment(false).seam)
    await bare.create(strict(), ENV_ID)
    await bare.start(NAME)
    expect(relays).toHaveLength(0)
    await bare.remove(NAME, false)

    const sockets = build(attachment().seam, { dataStreams: 'sockets' })
    await sockets.create(strict(), ENV_ID.replace('1', '2') as typeof ENV_ID)
    await sockets.start('orsus-env_2')
    expect(relays).toHaveLength(0)
  })

  it('refuses start with a typed error and no relay when the relay never becomes ready', async () => {
    answerReady = false
    const egress = attachment()
    const provider = build(egress.seam, { requestTimeoutMs: 50, egressTunnelRestarts: 0 })
    await provider.create(strict(), ENV_ID)
    const error = await expectCode(provider.start(NAME), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('could not start its egress relay')
    expect(error.cause).toMatchObject({ kind: 'ready-timeout' })
    await vi.waitFor(() => { expect(relays[0]?.socket.destroyed).toBe(true) })
  })

  it('stops waiting for the relay when the caller cancels', async () => {
    answerReady = false
    const provider = build(attachment().seam)
    await provider.create(strict(), ENV_ID)
    const controller = new AbortController()
    const pending = provider.start(NAME, controller.signal)
    await vi.waitFor(() => { expect(relays).toHaveLength(1) })
    controller.abort(new Error('caller left'))
    await expect(pending).rejects.toThrow('caller left')
    await provider.stop(NAME)
    expect(relays[0]?.socket.destroyed).toBe(true)
  })

  it('reports a release during the start', async () => {
    answerReady = false
    const provider = build(attachment().seam)
    await provider.create(strict(), ENV_ID)
    const pending = provider.start(NAME)
    await vi.waitFor(() => { expect(relays).toHaveLength(1) })
    const stopped = provider.stop(NAME)
    await expectCode(pending, 'ENVIRONMENT_INVALID_STATE')
    await stopped
  })

  it('restarts a relay whose exec ended and keeps serving', async () => {
    const { egress } = await started()
    relays[0]?.socket.destroy()
    await vi.waitFor(() => { expect(relays).toHaveLength(2) })
    open(1, 1, 0)
    await vi.waitFor(() => { expect(egress.connects).toEqual([PROXY]) })
  })

  it('keeps the environment when the relay cannot be restarted, and starts it at the next use', async () => {
    const warn = vi.fn()
    const { provider } = await started({ egressTunnelRestarts: 1 }, warn)
    engine.upgradeStatus = 500
    relays[0]?.socket.destroy()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('egress relay')) })
    expect(engine.containers.get(NAME)?.running).toBe(true)
    const error = await expectCode(provider.exec(NAME, ['true']), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('could not start its egress relay')
    engine.upgradeStatus = undefined
    await provider.exec(NAME, ['true'])
    expect(relays).toHaveLength(2)
    await provider.connect(NAME)
    expect(relays).toHaveLength(2)
  })

  it('keeps a running command within reach while the relay is lost, and starts the relay for the next one', async () => {
    const warn = vi.fn()
    const { provider } = await started({ egressTunnelRestarts: 1 }, warn)
    const answer = z.object({ id: z.string() })
    const access = await provider.connect(NAME)
    if (access.kind !== 'remote-helper') throw new Error('expected a helper connection')
    const helper = helpers.clients[0]!
    const asked: string[] = []
    helper.request = (method, _params, result) => {
      asked.push(method)
      return Promise.resolve(result.parse({ id: 'p1' }))
    }
    await access.connection.request('process.prepare', {}, answer)
    engine.upgradeStatus = 500
    relays[0]?.socket.destroy()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('egress relay')) })
    await access.connection.request('process.terminate', { id: 'p1' }, answer)
    await expectCode(access.connection.request('process.prepare', {}, answer), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    engine.upgradeStatus = undefined
    await access.connection.request('process.prepare', {}, answer)
    expect(asked).toEqual(['process.prepare', 'process.terminate', 'process.prepare'])
    expect(relays).toHaveLength(2)
    expect(helpers.clients).toHaveLength(1)
  })

  it('resets a stream the container opens after the attachment was detached', async () => {
    const { provider } = await started()
    await provider.detachMountedEgress()
    open(0, 1, 0)
    await vi.waitFor(() => { expect(relays[0]?.frames.some(item => item.type === FRAME.RESET && item.id === 1)).toBe(true) })
  })

  it('starts the relay for a hydrated running container once egress is attached', async () => {
    const egress = attachment()
    const previous = build(egress.seam)
    await previous.create(strict(), ENV_ID)
    await previous.start(NAME)
    await previous.dispose()
    relays.length = 0
    engine.containers.get(NAME)!.running = true
    const restarted = build(egress.seam)
    restarted.hydrate(NAME, ENV_ID, strict(), true)
    await vi.waitFor(() => { expect(relays).toHaveLength(1) })
  })

  it('leaves a hydrated container that is not running to the next start', async () => {
    const egress = attachment()
    const previous = build(egress.seam)
    await previous.create(strict(), ENV_ID)
    await previous.start(NAME)
    await previous.stop(NAME)
    relays.length = 0
    const restarted = build(egress.seam)
    restarted.hydrate(NAME, ENV_ID, strict(), true)
    await vi.waitFor(() => { expect(egress.connects).toEqual([]) })
    await new Promise((resolve) => { setTimeout(resolve, 30) })
    expect(relays).toHaveLength(0)
    await restarted.start(NAME)
    expect(relays).toHaveLength(1)
  })

  it('ends the relay when the provider is released', async () => {
    const { provider } = await started()
    await provider.dispose()
    expect(relays[0]?.socket.destroyed).toBe(true)
  })
})
