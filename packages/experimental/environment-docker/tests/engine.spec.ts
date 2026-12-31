import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EngineClient, EngineError, FrameParser, MAX_STREAM_FRAME_BYTES } from '../src/index.ts'
import { FakeEngine, frame } from './support/fake-engine.ts'

let engine: FakeEngine
let client: EngineClient

beforeEach(async () => {
  engine = await FakeEngine.start()
  client = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 1000 })
})

afterEach(async () => {
  await engine.close()
})

async function failure(promise: Promise<unknown>): Promise<EngineError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EngineError)
    return error as EngineError
  }
  throw new Error('expected a rejection')
}

describe('Engine API requests', () => {
  it('reads and validates the version and info documents under the configured API prefix', async () => {
    await expect(client.ping()).resolves.toBe(true)
    await expect(client.version()).resolves.toMatchObject({ Version: '27.1.0', ApiVersion: '1.46' })
    await expect(client.info()).resolves.toMatchObject({ Name: 'host' })
    expect(engine.requests.map(request => request.path)).toEqual(['/_ping', '/version', '/info'])
  })

  it('reports a malformed document as a protocol failure', async () => {
    engine.version = { Version: 5 }
    const error = await failure(client.version())
    expect(error).toMatchObject({ kind: 'protocol', message: 'Container engine sent an unexpected response (read version).' })
  })

  it('reports an unparsable body as a protocol failure', async () => {
    engine.rules.push({ match: request => request.path === '/info', status: 200, body: '<html>' })
    expect((await failure(client.info())).kind).toBe('protocol')
  })

  it('keeps Host paths out of the message and in the detail of an API failure', async () => {
    engine.rules.push({ match: request => request.path === '/info', status: 500, message: 'open /home/alice/secret: denied' })
    const error = await failure(client.info())
    expect(error).toMatchObject({ kind: 'api', status: 500, detail: 'open /home/alice/secret: denied' })
    expect(error.message).toBe('Container engine rejected read info with status 500.')
    engine.rules.push({ match: request => request.path === '/version', status: 500 })
    expect((await failure(client.version())).detail).toContain('injected failure')
  })

  it('uses the response text when an error body is not an Engine message', async () => {
    engine.rules.push({ match: request => request.path === '/info', status: 502, body: 'Bad Gateway' })
    expect(await failure(client.info())).toMatchObject({ status: 502, detail: 'Bad Gateway' })
  })

  it('names the failure class without the socket path when the socket is unreachable', async () => {
    const lost = new EngineClient({ socketPath: '/tmp/orsus-docker-missing/engine.sock', apiVersion: '1.41', requestTimeoutMs: 1000 })
    const error = await failure(lost.version())
    expect(error.kind).toBe('unreachable')
    expect(error.message).not.toContain('/tmp')
    expect(error.cause).toBeInstanceOf(Error)
  })

  it('reports a dropped connection as unreachable', async () => {
    engine.rules.push({ match: () => true, status: 0, destroy: true })
    expect((await failure(client.version())).kind).toBe('unreachable')
  })

  it('uses one connection for requests that follow each other, until it is closed', async () => {
    const before = engine.accepted
    await client.version()
    await client.info()
    await client.listOwned('p')
    expect(engine.accepted - before).toBeLessThanOrEqual(3)
    const kept = engine.accepted
    for (let request = 0; request < 5; request++) await client.version()
    expect(engine.accepted).toBe(kept)
    client.close()
    await client.version()
    expect(engine.accepted).toBe(kept + 1)
  })

  it('repeats a request on a new connection when the engine closed the kept one', async () => {
    await client.version()
    let closed = 0
    engine.rules.push({ match: () => closed++ === 0, status: 0, destroy: true })
    await expect(client.version()).resolves.toMatchObject({ Version: '27.1.0' })
    expect(closed).toBe(2)
  })

  it('times out a request the engine never answers', async () => {
    const fast = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 50 })
    engine.rules.push({ match: () => true, status: 0, hang: true })
    expect((await failure(fast.version())).kind).toBe('timeout')
  })

  it('rethrows the caller abort reason instead of a failure class', async () => {
    const controller = new AbortController()
    engine.rules.push({ match: () => true, status: 0, hang: true })
    const pending = client.version(controller.signal)
    controller.abort(new Error('caller cancelled'))
    await expect(pending).rejects.toThrow('caller cancelled')
  })
})

describe('API version negotiation', () => {
  it('speaks the Engine\'s own newest version when none is configured and reads it once', async () => {
    const negotiating = new EngineClient({ socketPath: engine.socketPath, apiVersion: '', requestTimeoutMs: 1000 })
    await negotiating.info()
    await negotiating.listOwned('p')
    const versioned = engine.requests.filter(request => request.prefix !== '')
    expect(versioned.length).toBeGreaterThan(0)
    expect(new Set(versioned.map(request => request.prefix))).toEqual(new Set(['/v1.46']))
    expect(engine.requests.filter(request => request.path === '/version')).toEqual([expect.objectContaining({ prefix: '' })])
  })

  it('keeps a configured version and reads `/version` without a prefix', async () => {
    await client.info()
    await client.version()
    expect(engine.requests.map(request => `${request.path}${request.prefix}`)).toEqual(['/info/v1.41', '/version'])
  })

  it('negotiates the exec start request too and retries after a failed negotiation', async () => {
    const negotiating = new EngineClient({ socketPath: engine.socketPath, apiVersion: '', requestTimeoutMs: 1000 })
    engine.rules.push({ match: request => request.path === '/version', status: 500 })
    expect((await failure(negotiating.info())).kind).toBe('api')
    engine.rules.length = 0
    await client.createContainer('c', {}, '')
    const session = await negotiating.openExecSession('c', ['h'], {}, new AbortController().signal)
    await session.terminate()
    expect(engine.requests.filter(request => request.path.endsWith('/start')).map(request => request.prefix)).toEqual(['/v1.46'])
  })
})

describe('images, networks, and volumes', () => {
  it('pulls only what is absent and passes the platform', async () => {
    expect(await client.hasImage('repo/app@sha256:1')).toBe(false)
    await client.pullImage('repo/app@sha256:1', 'linux/arm64', 1000)
    expect(engine.pulls).toEqual(['repo/app@sha256:1'])
    expect(engine.requests.at(-1)?.query.get('platform')).toBe('linux/arm64')
    expect(await client.hasImage('repo/app@sha256:1')).toBe(true)
    await client.pullImage('repo/other@sha256:2', '', 1000)
    expect(engine.requests.at(-1)?.query.has('platform')).toBe(false)
  })

  it('fails a pull whose progress stream reports an error, and ignores unparsable progress lines', async () => {
    engine.pullLines = ['not json', '{"error":"manifest unknown: /registry/path"}']
    const error = await failure(client.pullImage('repo/app@sha256:1', '', 1000))
    expect(error).toMatchObject({ kind: 'api', detail: 'manifest unknown: /registry/path' })
    expect(error.message).not.toContain('/registry')
  })

  it('creates an internal bridge network without egress and removes it idempotently', async () => {
    await client.createInternalNetwork('net-a', { 'orsus.prefix': 'p' }, '10.213.0.0/28')
    expect(engine.networks.get('net-a')?.body).toMatchObject({ Driver: 'bridge', Internal: true, Attachable: false, EnableIPv6: false, IPAM: { Config: [{ Subnet: '10.213.0.0/28' }] } })
    await client.removeNetwork('net-a')
    await expect(client.removeNetwork('net-a')).resolves.toBeUndefined()
    await client.createInternalNetwork('net-a', {}, '10.213.0.0/28')
    expect((await failure(client.createInternalNetwork('net-a', {}, '10.213.0.16/28'))).status).toBe(409)
  })

  it('lists the subnets of every network, skipping networks without address settings', async () => {
    await client.createInternalNetwork('net-a', { 'orsus.prefix': 'p' }, '10.213.0.0/28')
    engine.networks.set('host', { labels: {}, body: {} })
    engine.networks.set('none', { labels: {}, body: { IPAM: { Config: null } } })
    engine.networks.set('dual', { labels: {}, body: { IPAM: { Config: [{ Subnet: 'fd00::/64' }, {}] } } })
    await expect(client.listNetworkSubnets()).resolves.toEqual(['10.213.0.0/28', 'fd00::/64'])
  })

  it('creates, lists by label, and removes volumes', async () => {
    await client.createVolume('vol-a', { 'orsus.environment': 'env_1' })
    await client.createVolume('vol-b', { 'orsus.environment': 'env_2' })
    expect(await client.listVolumesByLabel('orsus.environment=env_1')).toEqual(['vol-a'])
    expect(await client.listVolumesByLabel('orsus.environment=env_9')).toEqual([])
    await client.removeVolume('vol-a')
    await expect(client.removeVolume('vol-a')).resolves.toBeUndefined()
  })
})

describe('containers', () => {
  it('creates, inspects, starts, stops, and removes with the documented tolerated statuses', async () => {
    const id = await client.createContainer('c1', { Labels: { a: 'b' } }, 'linux/amd64')
    expect(id).toMatch(/^container-/u)
    expect(engine.requests.at(-1)?.query.get('platform')).toBe('linux/amd64')
    expect(await client.inspectContainer('c1')).toEqual({ id, running: false, labels: { a: 'b' }, startedAt: undefined })
    engine.startClock = () => new Date('2026-12-03T10:00:00Z')
    await client.startContainer('c1')
    await client.startContainer('c1')
    expect((await client.inspectContainer('c1'))?.running).toBe(true)
    expect((await client.inspectContainer('c1'))?.startedAt).toBe(Date.parse('2026-12-03T10:00:00Z'))
    await client.stopContainer('c1', 7)
    expect(engine.requestsMatching('POST', /stop/u).at(-1)?.query.get('t')).toBe('7')
    await client.stopContainer('c1', 7)
    await client.removeContainer('c1')
    await expect(client.removeContainer('c1')).resolves.toBeUndefined()
    await expect(client.stopContainer('c1', 1)).resolves.toBeUndefined()
    expect(await client.inspectContainer('c1')).toBeUndefined()
    expect((await failure(client.startContainer('c1'))).status).toBe(404)
  })

  it('treats an inspect answer without a start time as never started', async () => {
    await client.createContainer('c4', {}, '')
    engine.rules.push({
      match: request => request.method === 'GET' && request.path === '/containers/c4/json',
      status: 200,
      body: JSON.stringify({ Id: 'x', State: { Running: false }, Config: {} }),
      once: true,
    })
    expect((await client.inspectContainer('c4'))?.startedAt).toBeUndefined()
  })

  it('reads empty labels and omits the platform when none is configured', async () => {
    await client.createContainer('c2', {}, '')
    expect(engine.requests.at(-1)?.query.has('platform')).toBe(false)
    expect(await client.inspectContainer('c2')).toMatchObject({ labels: {} })
  })

  it('reports working-set memory and CPU time', async () => {
    await client.createContainer('c3', {}, '')
    expect(await client.containerUsage('c3')).toEqual({ memoryBytes: 200 * 1024 * 1024, cpuNanoseconds: 2_500_000_000 })
    engine.stats = { memory_stats: { usage: 10, stats: { cache: 4 } }, cpu_stats: { cpu_usage: { total_usage: 1 } } }
    expect((await client.containerUsage('c3')).memoryBytes).toBe(6)
    engine.stats = { memory_stats: { usage: 1, stats: {} }, cpu_stats: { cpu_usage: { total_usage: 1 } } }
    expect((await client.containerUsage('c3')).memoryBytes).toBe(1)
    engine.stats = { memory_stats: {}, cpu_stats: { cpu_usage: { total_usage: 1 } } }
    expect((await client.containerUsage('c3')).memoryBytes).toBe(0)
    engine.stats = { memory_stats: { usage: 1, stats: { inactive_file: 5 } }, cpu_stats: { cpu_usage: { total_usage: 1 } } }
    expect((await client.containerUsage('c3')).memoryBytes).toBe(0)
  })

  it('lists the objects of one name prefix, sorted', async () => {
    await client.createContainer('b', { Labels: { 'orsus.prefix': 'p' } }, '')
    await client.createContainer('a', { Labels: { 'orsus.prefix': 'p' } }, '')
    await client.createContainer('z', { Labels: { 'orsus.prefix': 'other' } }, '')
    await client.createInternalNetwork('net', { 'orsus.prefix': 'p' }, '10.213.0.0/28')
    await client.createVolume('vol', { 'orsus.prefix': 'p' })
    expect(await client.listOwned('p')).toEqual({ containers: ['a', 'b'], networks: ['net'], volumes: ['vol'] })
    expect(await client.listOwned('none')).toEqual({ containers: [], networks: [], volumes: [] })
  })
})

describe('exec', () => {
  beforeEach(async () => {
    await client.createContainer('c', {}, '')
  })

  it('captures output and exit status and forwards user, directory, and environment', async () => {
    engine.execOutcome = () => ({ stdout: 'out', stderr: 'err', exitCode: 3 })
    const result = await client.exec('c', ['sh', '-c', 'x'], { user: 'agent', workingDir: '/workspace', env: ['A=1'] })
    expect(result).toEqual({ exitCode: 3, stdout: 'out', stderr: 'err' })
    expect([...engine.execs.values()].at(-1)).toMatchObject({ cmd: ['sh', '-c', 'x'], body: { AttachStdin: false, Tty: false, User: 'agent', WorkingDir: '/workspace', Env: ['A=1'] } })
  })

  it('omits optional exec fields and waits until the exec finishes', async () => {
    engine.execRunningPolls = 2
    await expect(client.exec('c', ['true'])).resolves.toMatchObject({ exitCode: 0 })
    expect([...engine.execs.values()].at(-1)?.body).not.toHaveProperty('User')
    expect(engine.requestsMatching('GET', /\/exec\/.*\/json/u)).toHaveLength(3)
  })

  it('fails when the Engine reports a finished exec without an exit code', async () => {
    engine.forgetExitCodes = true
    expect((await failure(client.exec('c', ['true']))).kind).toBe('protocol')
  })

  it('rejects an exec stream that announces an oversized frame', async () => {
    const header = Buffer.alloc(8)
    header[0] = 1
    header.writeUInt32BE(MAX_STREAM_FRAME_BYTES + 1, 4)
    engine.execOutcome = () => ({ raw: header, exitCode: 0 })
    expect((await failure(client.exec('c', ['x']))).kind).toBe('protocol')
  })

  it('lets a command run longer than the deadline of one request', async () => {
    const fast = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 150 })
    engine.execDelayMs = 400
    engine.execOutcome = () => ({ stdout: 'done', exitCode: 0 })
    await expect(fast.exec('c', ['sleep'])).resolves.toMatchObject({ exitCode: 0, stdout: 'done' })
  })

  it('cancels the exec request with the caller signal', async () => {
    const controller = new AbortController()
    controller.abort(new Error('stop'))
    await expect(client.exec('c', ['x'], { signal: controller.signal })).rejects.toThrow('stop')
  })
})

describe('frame parser', () => {
  it('decodes frames split at every byte boundary and routes streams', () => {
    const bytes = Buffer.concat([frame('stdout', 'hello'), frame('stderr', 'oops'), Buffer.concat([Buffer.from([3, 0, 0, 0, 0, 0, 0, 2]), Buffer.from('zz')])])
    const parser = new FrameParser()
    const seen: [string, string][] = []
    for (const byte of bytes) parser.push(Buffer.from([byte]), (stream, payload) => seen.push([stream, payload.toString()]))
    expect(seen).toEqual([['stdout', 'hello'], ['stderr', 'oops'], ['stderr', 'zz']])
  })

  it('decodes several frames from one chunk and keeps a partial frame for the next', () => {
    const parser = new FrameParser()
    const seen: string[] = []
    const whole = Buffer.concat([frame('stdout', 'a'), frame('stdout', 'bc')])
    expect(parser.push(whole.subarray(0, whole.length - 1), (_stream, payload) => seen.push(payload.toString()))).toBeUndefined()
    expect(parser.push(whole.subarray(whole.length - 1), (_stream, payload) => seen.push(payload.toString()))).toBeUndefined()
    expect(seen).toEqual(['a', 'bc'])
  })

  it('returns a protocol error for an oversized frame', () => {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(MAX_STREAM_FRAME_BYTES + 1, 4)
    expect(new FrameParser().push(header, () => undefined)?.kind).toBe('protocol')
  })
})

describe('interactive exec session', () => {
  beforeEach(async () => {
    await client.createContainer('c', {}, '')
  })

  async function read(stream: NodeJS.ReadableStream, length: number): Promise<string> {
    let text = ''
    for await (const chunk of stream) {
      text += (chunk as Buffer).toString()
      if (text.length >= length) break
    }
    return text
  }

  it('carries stdin and stdout over the upgraded connection and ends it on terminate', async () => {
    const session = await client.openExecSession('c', ['/opt/orsus/helper'], { env: ['NODE_OPTIONS=--disable-sigusr1'] }, new AbortController().signal)
    expect([...engine.execs.values()].at(-1)).toMatchObject({ cmd: ['/opt/orsus/helper'], body: { AttachStdin: true, Env: ['NODE_OPTIONS=--disable-sigusr1'] } })
    expect(engine.requests.at(-1)?.body).toEqual({ Detach: false, Tty: false })
    session.output.write('ping')
    expect(await read(session.input, 4)).toBe('ping')
    await session.terminate()
    await expect(session.exited).resolves.toBeUndefined()
    await session.terminate()
  })

  it('delivers bytes that arrive in the same segment as the upgrade headers', async () => {
    engine.upgradeBanner = frame('stdout', 'early')
    const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
    expect(await read(session.input, 5)).toBe('early')
    await session.terminate()
  })

  it('keeps stderr frames out of the input, reports their tail as the diagnostic, and ends the input when the engine closes the stream', async () => {
    engine.session = (socket) => {
      socket.write(Buffer.concat([frame('stderr', 'noise'), frame('stdout', 'data'), frame('stderr', 'x'.repeat(3000))]))
      socket.end()
    }
    const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
    expect(await read(session.input, 4)).toBe('data')
    await session.exited
    expect(session.diagnostic?.()).toBe('x'.repeat(2048))
  })

  it('stops reading when the consumer is slow and resumes without losing bytes', async () => {
    const big = Buffer.alloc(512 * 1024, 7)
    engine.session = (socket) => {
      socket.write(frame('stdout', big))
      setTimeout(() => { socket.end(frame('stdout', 'tail')) }, 200)
    }
    const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
    let received = 0
    for await (const chunk of session.input) received += (chunk as Buffer).length
    expect(received).toBe(big.length + 4)
    await session.exited
  })

  it('destroys a stream that announces an oversized frame', async () => {
    const header = Buffer.alloc(8)
    header[0] = 1
    header.writeUInt32BE(MAX_STREAM_FRAME_BYTES + 1, 4)
    engine.session = (socket) => { socket.write(header) }
    const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
    await session.exited
    await expect(read(session.input, 1)).resolves.toBe('')
  })

  it('fails when the Engine answers without upgrading', async () => {
    engine.upgradeStatus = 500
    const error = await failure(client.openExecSession('c', ['h'], {}, new AbortController().signal))
    expect(error).toMatchObject({ kind: 'api', status: 500 })
  })

  it('reports a dropped upgrade as unreachable and an unanswered one as a timeout', async () => {
    engine.rules.push({ match: request => /\/start$/u.test(request.path), status: 0, destroy: true, once: true })
    expect((await failure(client.openExecSession('c', ['h'], {}, new AbortController().signal))).kind).toBe('unreachable')
    const fast = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 100 })
    engine.rules.push({ match: request => /\/start$/u.test(request.path), status: 0, hang: true, once: true })
    expect((await failure(fast.openExecSession('c', ['h'], {}, new AbortController().signal))).kind).toBe('timeout')
  })

  it('names the exec by its Engine id', async () => {
    const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
    expect(engine.execs.has(session.execId)).toBe(true)
    await session.terminate()
  })

  describe('stopExec', () => {
    it('reports an exec that stopped by itself without running the reaper', async () => {
      const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
      await expect(client.stopExec('c', session, ['reap'], 200)).resolves.toBe(true)
      expect([...engine.execs.values()].some(exec => exec.cmd[0] === 'reap')).toBe(false)
      await session.terminate()
    })

    it('waits for a slow exec within the linger', async () => {
      const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
      engine.execRunningPolls = 3
      await expect(client.stopExec('c', session, undefined, 2000)).resolves.toBe(true)
      await session.terminate()
    })

    it('reports a running exec as not stopped when there is no reaper', async () => {
      const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
      engine.stuckExecs.add(session.execId)
      await expect(client.stopExec('c', session, undefined, 60)).resolves.toBe(false)
      expect([...engine.execs.values()].map(exec => exec.cmd[0])).toEqual(['h'])
      await session.terminate()
    })

    it('runs the reaper in the container for an exec still running after the linger', async () => {
      const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
      engine.stuckExecs.add(session.execId)
      const reaped = client.stopExec('c', session, ['reap', 'it'], 60)
      await expect.poll(() => [...engine.execs.values()].some(exec => exec.cmd[0] === 'reap')).toBe(true)
      engine.stuckExecs.delete(session.execId)
      await expect(reaped).resolves.toBe(true)
      await session.terminate()
    })

    it('reports an exec that outlives its reaper as not stopped', async () => {
      const session = await client.openExecSession('c', ['h'], {}, new AbortController().signal)
      engine.stuckExecs.add(session.execId)
      const short = new EngineClient({ socketPath: engine.socketPath, apiVersion: '1.41', requestTimeoutMs: 80 })
      await expect(short.stopExec('c', session, ['reap'], 40)).resolves.toBe(false)
      await session.terminate()
    })
  })

  it('stops opening when the caller aborts and never observes the signal afterwards', async () => {
    const controller = new AbortController()
    engine.rules.push({ match: request => /\/start$/u.test(request.path), status: 0, hang: true, once: true })
    const pending = client.openExecSession('c', ['h'], {}, controller.signal)
    await new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')

    const live = new AbortController()
    const session = await client.openExecSession('c', ['h'], {}, live.signal)
    live.abort(new Error('late'))
    session.output.write('still')
    expect(await read(session.input, 5)).toBe('still')
    await session.terminate()
  })
})
