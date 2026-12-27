import { brandString } from '@moonweaveai/orsus-brand'
import type { FeedSourceId } from '@moonweaveai/orsus-feed-collector/types'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedCatalog } from '@moonweaveai/orsus-feed-collector/catalog'
import { DesktopHostFatalError, DesktopHostProcess, DesktopHostUncleanExitError, QUIT_INSPECTION_DEADLINE_MS, type DesktopHostFeedHandlers } from '../src/host-process.ts'

const roots: string[] = []
const hosts: DesktopHostProcess[] = []

const HTTP_HOST = `
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const server = createServer((request, response) => {
  if (request.url === '/fatal') {
    process.send({ type: 'fatal', message: 'plugin unavailable' })
    response.end('reported')
    return
  }
  if (request.url === '/crash') {
    response.end('exiting', () => {
      process.stderr.write('plugin crashed', () => process.exit(7))
    })
    return
  }
  response.setHeader('content-type', 'application/json')
  response.end(JSON.stringify({runtime: process.argv[2], profile: process.argv[3], cwd: process.cwd(), nodePath: process.env.NODE_PATH, registry: process.env.NPM_CONFIG_REGISTRY, nodeOptions: process.env.NODE_OPTIONS, runAsNode: process.env.ELECTRON_RUN_AS_NODE, internals: process.execArgv.includes('--expose-internals')}))
})
server.listen(0, '127.0.0.1', () => {
  process.send({ type: 'ready', url: 'http://127.0.0.1:' + server.address().port + '/?token=fixture' })
})
process.on('message', message => {
  if (message.type === 'boot-injections') {
    process.send({ type: 'boot-injections', requestId: message.requestId, injections: [{ rev: message.requestId }] })
    return
  }
  if (message.type === 'update-tasks') {
    process.send({ type: 'update-tasks', requestId: message.requestId, active: message.action === 'lock' })
    return
  }
  if (message.type === 'quit-inspection') {
    // Ids divisible by three never answer; the others report scheduled work for odd ids.
    if (message.requestId % 3 === 0) return
    process.send({ type: 'quit-inspection', requestId: message.requestId, activeTasks: false, scheduledTasks: message.requestId % 2 === 1 })
    return
  }
  if (message.type !== 'shutdown') return
  server.close(() => {
    writeFileSync(join(process.argv[3], 'stopped'), '')
    process.send({ type: 'shutdown-complete' }, () => process.disconnect())
  })
  server.closeAllConnections()
})
`

function projectWithHost(source = HTTP_HOST): string {
  const project = mkdtempSync(join(tmpdir(), 'orsus-desktop-host-test-'))
  roots.push(project)
  const packageRoot = join(project, 'node_modules', '@moonweaveai', 'orsus-desktop-host')
  mkdirSync(join(packageRoot, 'lib'), { recursive: true })
  writeFileSync(join(packageRoot, 'package.json'), '{"name":"@moonweaveai/orsus-desktop-host","type":"module"}\n')
  writeFileSync(join(packageRoot, 'lib', 'index.js'), source)
  return project
}

function hostProcess(
  runtime: string, profile = runtime, onFailure?: (error: Error) => void, environment = process.env,
): DesktopHostProcess {
  const host = new DesktopHostProcess(process.execPath, runtime, profile, undefined, environment, onFailure)
  hosts.push(host)
  return host
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.stop()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop host process', () => {
  it('carries the native Douban callback only to the requesting Host and cancels its pending window on shutdown', async () => {
    const url = 'https://www.douban.com/service/auth2/auth?client_id=045c09b3d67e222f0d141d1b837a668d&redirect_uri=https://test.douban.com/oauth-callback&response_type=code'
    const callback = 'https://test.douban.com/oauth-callback?code=observed-native-code'
    const interrupted = Promise.withResolvers<undefined>()
    const runtime = projectWithHost(`
      import assert from 'node:assert/strict'
      process.on('message', message => {
        if (message.type === 'desktop-feed-reply' && message.requestId === 1) {
          assert.equal(message.result, ${JSON.stringify(callback)})
          process.send({ type: 'desktop-feed-request', requestId: 2, operation: 'douban-authorize', url: ${JSON.stringify(url)} })
          process.send({ type: 'ready', url: 'http://127.0.0.1/', feedChannel: true })
        } else if (message.type === 'shutdown') {
          process.send({ type: 'shutdown-complete' }, () => process.disconnect())
        }
      })
      process.send({ type: 'desktop-feed-request', requestId: 1, operation: 'douban-authorize', url: ${JSON.stringify(url)} })
    `)
    let attempts = 0
    const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env,
      undefined, undefined, undefined, undefined, {
        catalog: () => [], accountKey: async () => null,
        read: async () => ({ status: 'unavailable' }), search: async () => ({ status: 'unavailable' }),
        detail: async () => ({ status: 'unavailable' }),
        async authorizeDouban(selected, signal) {
          expect(selected).toBe(url)
          if (++attempts === 1) return callback
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => { interrupted.resolve(undefined); resolve() }, { once: true })
          })
          return null
        },
      })
    hosts.push(host)
    await host.start()
    await host.stop(true)
    await interrupted.promise
    expect(attempts).toBe(2)
  })

  it('serves feed reads over the spawned Host channel before renderer readiness and aborts on shutdown', async () => {
    const source = feedCatalog.find(entry => entry.name === '小红书')
    if (source === undefined) throw new Error('Missing feed test source')
    const request = (requestId: number, operation: string, options = {}) => JSON.stringify({
      type: 'desktop-feed-request', requestId, operation, source: source.id, flow: 'F1', ...options,
    })
    const runtime = projectWithHost(`
      import assert from 'node:assert/strict'
      assert.equal(process.argv.at(-1), '--feed-ipc')
      process.on('message', message => {
        if (message.type === 'desktop-feed-reply') {
          if (message.requestId === 1) {
            assert.deepEqual(message.result, [{ id: ${JSON.stringify(source.id)}, flows: ['F1'] }])
            process.send(${request(2, 'account-key')})
          } else if (message.requestId === 2) {
            assert.equal(message.result, 'a'.repeat(64))
            process.send(${request(3, 'read', { input: 'fixture' })})
          } else if (message.requestId === 3) {
            assert.deepEqual(message.result, { status: 'ok', items: [{ id: 'note', title: 'Note' }], fetchedAt: '2026-11-05T00:00:00Z' })
            process.send(${request(4, 'search', { query: 'native query', expectedAccountKey: 'a'.repeat(64) })})
          } else if (message.requestId === 4) {
            assert.deepEqual(message.result, { status: 'ok', items: [{ id: 'native', title: 'Native' }], fetchedAt: '2026-11-05T00:00:00Z' })
            process.send(${request(5, 'detail', { item: { id: 'native' }, expectedAccountKey: 'a'.repeat(64) })})
          } else if (message.requestId === 5) {
            assert.equal(message.result.status, 'auth-required')
            process.send(${request(6, 'read')})
            process.send({ type: 'ready', url: 'http://127.0.0.1/', feedChannel: true })
          }
        } else if (message.type === 'shutdown') {
          process.send({ type: 'shutdown-complete' }, () => process.disconnect())
        }
      })
      process.send(${request(1, 'catalog')})
    `)
    const interrupted = Promise.withResolvers<undefined>()
    const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env,
      undefined, undefined, undefined, undefined, {
        catalog: () => [{ id: brandString<FeedSourceId>(source.id), flows: ['F1'] }],
        async accountKey(id, flow) {
          expect([id, flow]).toEqual([source.id, 'F1'])
          return 'a'.repeat(64)
        },
        async read(id, flow, input, signal) {
          expect([id, flow]).toEqual([source.id, 'F1'])
          if (input === 'fixture') return { status: 'ok', items: [{ id: 'note', title: 'Note' }], fetchedAt: '2026-11-05T00:00:00Z' }
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { interrupted.resolve(undefined); resolve() }, { once: true }) })
          return { status: 'failed' }
        },
        async search(id, query, _signal, expectedAccountKey) {
          expect([id, query, expectedAccountKey]).toEqual([source.id, 'native query', 'a'.repeat(64)])
          return { status: 'ok', items: [{ id: 'native', title: 'Native' }], fetchedAt: '2026-11-05T00:00:00Z' }
        },
        async detail(id, flow, item, _signal, expectedAccountKey) {
          expect([id, flow, item, expectedAccountKey]).toEqual([source.id, 'F1', { id: 'native' }, 'a'.repeat(64)])
          return { status: 'auth-required' }
        },
      })
    hosts.push(host)
    await host.start()
    await host.stop(true)
    await interrupted.promise
  })

  it('fails startup if the Host does not acknowledge its enabled feed channel', async () => {
    const runtime = projectWithHost()
    const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env,
      undefined, undefined, undefined, undefined, {
        catalog: () => [],
        accountKey: async () => null,
        read: async () => ({ status: 'unavailable' }),
        search: async () => ({ status: 'unavailable' }),
        detail: async () => ({ status: 'unavailable' }),
      })
    hosts.push(host)
    await expect(host.start()).rejects.toThrow('did not initialize the feed channel')
  })

  it('keeps two instances of the same flow distinct across Host account and resource requests', async () => {
    const source = feedCatalog.find(entry => entry.name === 'Discourse论坛通用')
    if (source === undefined) throw new Error('Missing Discourse test source')
    const instances = ['https://alpha.example', 'https://beta.example']
    const id = brandString<FeedSourceId>(source.id)
    const catalog = [{ id, flows: ['F2'], inputFlows: { F2: 'site' }, instanceFlows: ['F2'], loginFlows: ['F2'] }] as const
    const reads = vi.fn<DesktopHostFeedHandlers['read']>(async (id, flow, input, _signal, expectedAccountKey) => {
      expect([id, flow]).toEqual([source.id, 'F2'])
      if (input === undefined || !instances.includes(input)) return { status: 'unavailable' }
      expect(expectedAccountKey).toBe(input === instances[0] ? 'a'.repeat(64) : 'b'.repeat(64))
      return { status: 'ok', fetchedAt: '2026-11-05T00:00:00Z', items: [{ id: '7', title: input }] }
    })
    const keys = vi.fn<DesktopHostFeedHandlers['accountKey']>(async (id, flow, _signal, scope, resource) => {
      expect([id, flow, scope]).toEqual([source.id, 'F2', undefined])
      if (resource === undefined || !instances.includes(resource)) return null
      return resource === instances[0] ? 'a'.repeat(64) : 'b'.repeat(64)
    })
    const runtime = projectWithHost(`
      import assert from 'node:assert/strict'
      const [alpha, beta] = ${JSON.stringify(instances)}
      const request = (requestId, fields) => process.send({ type: 'desktop-feed-request', requestId, ...fields })
      const selected = { source: ${JSON.stringify(source.id)}, flow: 'F2' }
      const replies = new Map()
      process.on('message', (message) => {
        if (message.type === 'shutdown') {
          process.send({ type: 'shutdown-complete' }, () => process.disconnect())
          return
        }
        if (message.type !== 'desktop-feed-reply') return
        replies.set(message.requestId, message.result)
        if (replies.size !== 6) return
        assert.deepEqual(replies.get(1), ${JSON.stringify(catalog)})
        assert.equal(replies.get(2), 'a'.repeat(64))
        assert.equal(replies.get(3), 'b'.repeat(64))
        assert.equal(replies.get(4).items[0].title, alpha)
        assert.equal(replies.get(5).items[0].title, beta)
        assert.equal(replies.get(6), null)
        process.send({ type: 'ready', url: 'http://127.0.0.1/', feedChannel: true })
      })
      request(1, { operation: 'catalog' })
      request(2, { ...selected, operation: 'account-key', resource: alpha })
      request(3, { ...selected, operation: 'account-key', resource: beta })
      request(4, { ...selected, operation: 'read', input: alpha, expectedAccountKey: 'a'.repeat(64) })
      request(5, { ...selected, operation: 'read', input: beta, expectedAccountKey: 'b'.repeat(64) })
      request(6, { ...selected, operation: 'account-key' })
    `)
    const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env,
      undefined, undefined, undefined, undefined, {
        catalog: () => catalog,
        accountKey: keys,
        read: reads,
        search: async () => ({ status: 'unavailable' }),
        detail: async () => ({ status: 'unavailable' }),
      })
    hosts.push(host)
    await host.start()
    expect(reads.mock.calls.map(([, , input]) => input)).toEqual(instances)
    expect(keys.mock.calls.map(([, , , , resource]) => resource)).toEqual([...instances, undefined])
    await host.stop(true)
  })

  it('collects new plugin revisions for each renderer boot and refuses a stopped Host', async () => {
    const host = hostProcess(projectWithHost())
    await host.start()
    await expect(host.bootInjections()).resolves.toEqual([{ rev: 1 }])
    await expect(host.bootInjections()).resolves.toEqual([{ rev: 2 }])
    await host.stop(true)
    await expect(host.bootInjections()).rejects.toThrow('desktop web: Host is unavailable')
  })

  it('correlates task inspections and admission changes over private IPC', async () => {
    const host = hostProcess(projectWithHost())
    await expect(host.updateTasks('inspect')).rejects.toThrow('Host is unavailable')
    await host.start()
    expect(await Promise.all([host.updateTasks('inspect'), host.updateTasks('lock'), host.updateTasks('unlock')]))
      .toEqual([false, true, false])
    await host.stop(true)
    await expect(host.updateTasks('inspect')).rejects.toThrow('Host is unavailable')
  })

  it('correlates quit inspections with task requests and fails an unanswered one at its own deadline', async () => {
    const host = hostProcess(projectWithHost())
    await expect(host.inspectQuit()).rejects.toThrow('desktop quit: Host is unavailable')
    await host.start()
    // Request ids 1 and 2: the fixture answers by id parity, so both control kinds share one id space.
    expect(await Promise.all([host.inspectQuit(), host.updateTasks('inspect')]))
      .toEqual([{ activeTasks: false, scheduledTasks: true }, false])
    const started = Date.now()
    await expect(host.inspectQuit()).rejects.toThrow('desktop quit: inspection timed out')
    expect(Date.now() - started).toBeGreaterThanOrEqual(QUIT_INSPECTION_DEADLINE_MS - 50)
    expect(await host.inspectQuit()).toEqual({ activeTasks: false, scheduledTasks: false })
  }, 15_000)

  it.each([
    'process.exit(17)',
    'process.exit(0)',
  ])('refuses installation when exit lacks successful teardown acknowledgement: %s', async (exit) => {
    const host = hostProcess(projectWithHost(`
      process.send({ type: 'ready', url: 'http://127.0.0.1:3080/' })
      process.on('message', message => {
        if (message.type === 'shutdown') process.stderr.write('token=fixture-secret', () => { ${exit} })
      })
    `))
    await host.start()
    const error = await host.stop(true).then(() => undefined, (error: unknown) => error)
    expect(error).toBeInstanceOf(DesktopHostUncleanExitError)
    expect(String(error)).toContain('shutdown acknowledged false')
    expect(String(error)).toContain('graceful deadline exceeded false')
    expect(String(error)).not.toContain('fixture-secret')
    await expect(host.stop()).resolves.toBeUndefined()
  })

  it('returns the Web authentication URL and waits for graceful shutdown', async () => {
    const runtime = projectWithHost()
    const failure = vi.fn()
    const host = hostProcess(runtime, runtime, failure)
    const ready = await host.start()
    expect(new URL(ready.url).searchParams.get('token')).toBe('fixture')
    expect(await host.start()).toEqual(ready)
    expect((await fetch(ready.url)).status).toBe(200)
    await host.stop()
    expect(existsSync(join(runtime, 'stopped'))).toBe(true)
    await expect(fetch(ready.url)).rejects.toThrow()
    expect(failure).not.toHaveBeenCalled()
  })

  it('passes external dependencies and package-manager paths to the Host', async () => {
    const runtime = projectWithHost(HTTP_HOST.replace('runtime: process.argv[2]',
      'pnpm: process.argv[5], nodeBin: process.argv[6], primaryRuntime: process.argv[4], runtime: process.argv[2]'))
    const primaryRuntime = join(runtime, 'external-primary-runtime')
    const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env,
      undefined, primaryRuntime, { pnpm: join(runtime, 'pnpm.mjs'), nodeBin: join(runtime, 'bin') })
    hosts.push(host)
    const { url } = await host.start()
    expect(await (await fetch(url)).json()).toMatchObject({ primaryRuntime, pnpm: join(runtime, 'pnpm.mjs'), nodeBin: join(runtime, 'bin') })
  })

  it('reports a fatal event after readiness once', async () => {
    const runtime = projectWithHost()
    const failure = vi.fn()
    const host = hostProcess(runtime, runtime, failure)
    const { url } = await host.start()
    await fetch(new URL('/fatal', url))
    await expect.poll(() => failure.mock.calls.length).toBe(1)
    await host.stop()
    expect(failure).toHaveBeenCalledTimes(1)
    expect(failure).toHaveBeenCalledWith(new Error('plugin unavailable'))
  })

  it('reports a child crash after readiness with its stderr diagnostic', async () => {
    const runtime = projectWithHost()
    const failure = vi.fn()
    const host = hostProcess(runtime, runtime, failure)
    const { url } = await host.start()
    await fetch(new URL('/crash', url))
    await expect.poll(() => failure.mock.calls.length).toBe(1)
    expect(failure).toHaveBeenCalledWith(new Error('orsus desktop host exited with 7: plugin crashed'))
  })

  it('retains only recent diagnostics from a noisy child', async () => {
    const runtime = projectWithHost('process.stderr.write(\'discarded-prefix\' + \'x\'.repeat(70_000) + \'recent-failure\', () => { process.exitCode = 7; process.disconnect() })')
    const failure = await hostProcess(runtime).start().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    const message = (failure as Error).message
    expect(message).not.toContain('discarded-prefix')
    expect(message.endsWith('recent-failure')).toBe(true)
    expect(message.length).toBeLessThan(66_000)
  })

  it('settles teardown when the executable cannot be spawned', async () => {
    const runtime = projectWithHost()
    const host = new DesktopHostProcess(join(runtime, 'missing-node'), runtime, runtime)
    hosts.push(host)
    await expect(host.start()).rejects.toThrow()
    await host.stop()
  })

  it('loads the resource entry with a separate profile and inherits runtime and package-manager configuration', async () => {
    const runtime = projectWithHost()
    const profile = mkdtempSync(join(tmpdir(), 'desktop-external-profile-'))
    roots.push(profile)
    const host = hostProcess(runtime, profile, undefined, {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--no-warnings', NODE_PATH: '/custom', NPM_CONFIG_REGISTRY: 'https://registry.example.test/',
    })
    const { url } = await host.start()
    const response = await fetch(url)
    expect(await response.json()).toEqual({ runtime, profile, cwd: realpathSync(profile), nodePath: '/custom', registry: 'https://registry.example.test/', nodeOptions: '--no-warnings', internals: true })
  })

  it('spawns the Host in $ORSUS_HOME/workspaces/default when the profile lives under profiles/', async () => {
    const runtime = projectWithHost()
    const orsusHome = mkdtempSync(join(tmpdir(), 'desktop-orsus-home-'))
    roots.push(orsusHome)
    const profile = join(orsusHome, 'profiles', 'desktop')
    mkdirSync(profile, { recursive: true })
    const host = hostProcess(runtime, profile)
    const { url } = await host.start()
    const payload = await (await fetch(url)).json() as { profile: string; cwd: string }
    const expectedWorkspace = join(orsusHome, 'workspaces', 'default')
    expect(existsSync(expectedWorkspace)).toBe(true)
    expect(payload.profile).toBe(profile)
    expect(payload.cwd).toBe(realpathSync(expectedWorkspace))
  })

  it.each([
    ["process.send({ type: 'fatal', message: 'startup failed' }); process.disconnect()", 'startup failed'],
    ["process.send({ type: 'boot-injections', requestId: 1, injections: {} })", 'invalid IPC event'],
    ["process.send({ type: 'ready', url: 4 })", 'invalid IPC event'],
    ["process.send({ type: 'fatal', message: 'startup failed', diagnostic: 42 })", 'invalid IPC event'],
    ['process.exit(0)', 'host stopped'],
  ])('rejects startup when the child fails before readiness: %s', async (source, message) => {
    const host = hostProcess(projectWithHost(source))
    await expect(host.start()).rejects.toThrow(message)
  })

  it('keeps the Host\'s inspected error separate from the message it reports', async () => {
    const diagnostic = "Error: startup failed\\n    at boot (lib/index.js:3:9) {\\n  code: 'ENOENT',\\n  path: '/profile/cordis.yml'\\n}"
    const failures: Error[] = []
    const host = hostProcess(projectWithHost(
      `process.send({ type: 'fatal', message: 'startup failed', diagnostic: ${JSON.stringify(diagnostic)} }); process.disconnect()`,
    ), undefined, (error) => { failures.push(error) })
    await expect(host.start()).rejects.toThrow('startup failed')
    const [failure] = failures
    expect(failure).toBeInstanceOf(DesktopHostFatalError)
    expect((failure as DesktopHostFatalError).diagnostic).toBe(diagnostic)
    expect(Object.keys(failure!)).not.toContain('diagnostic')
  })

  it('keeps what the person can act on, with only its declared fields', async () => {
    const problem = { kind: 'database-busy', databasePath: '/data/orsus.sqlite', waitedMs: 5_000, extra: 'dropped' }
    const host = hostProcess(projectWithHost(
      `process.send({ type: 'fatal', message: 'startup failed', problem: ${JSON.stringify(problem)} }); process.disconnect()`,
    ))
    await expect(host.start()).rejects.toMatchObject({
      startupProblem: { kind: 'database-busy', databasePath: '/data/orsus.sqlite', waitedMs: 5_000 },
    })
    const failure: unknown = await host.start().catch((error: unknown) => error)
    expect(failure).not.toHaveProperty('startupProblem.extra')
  })
})

it.each([null, 'stable-account'])('carries Platform identity %s over private IPC and clears credentials on shutdown', async (userId) => {
  const runtime = projectWithHost(HTTP_HOST.replace("process.send({ type: 'ready'", "process.send({ type: 'platform-session', session: { origin: 'https://platform.deepseek.com', userId: " + JSON.stringify(userId) + ", token: 'fixture-secret', embeddedPageDist: 'feat/test' } }); process.send({ type: 'ready'"))
  const changed = vi.fn()
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env, undefined, undefined, undefined, changed)
  hosts.push(host)
  await host.start()
  expect(changed).toHaveBeenCalledWith({ origin: 'https://platform.deepseek.com', userId, token: 'fixture-secret', embeddedPageDist: 'feat/test' })
  await host.stop()
  expect(changed).toHaveBeenLastCalledWith(null)
})

it.each([undefined, '', 7])('rejects malformed Platform account identity %s on private IPC', async (userId) => {
  const session = { origin: 'https://platform.deepseek.com', token: 'fixture-secret', userId }
  const runtime = projectWithHost(HTTP_HOST.replace("process.send({ type: 'ready'",
    `process.send({ type: 'platform-session', session: ${JSON.stringify(session)} }); process.send({ type: 'ready'`))
  const changed = vi.fn()
  const host = new DesktopHostProcess(process.execPath, runtime, runtime, undefined, process.env, undefined, undefined, undefined, changed)
  hosts.push(host)
  await expect(host.start()).rejects.toThrow('invalid IPC event')
  expect(changed.mock.calls).toEqual([[null]])
  await host.stop()
})
