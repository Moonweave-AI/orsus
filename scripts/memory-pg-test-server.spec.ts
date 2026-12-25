import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  MEMORY_PG_TEST_LABEL,
  formatTestServerEnv,
  readTestServerSpec,
  startTestServer,
  stopTestServer,
  testServerRunArgs,
} from './memory-pg-test-server.ts'

const root = resolve(import.meta.dirname, '..')
const compose = readFileSync(resolve(root, 'memory-system/infra/docker-compose.yml'), 'utf8')

describe('memory PostgreSQL test server', () => {
  it('runs the compose postgres image and options in a labelled container on an ephemeral loopback port without a named volume', () => {
    const spec = readTestServerSpec(compose)
    expect(spec.image).toMatch(/^paradedb\/paradedb:/u)
    expect(spec.command).toContain('max_connections=200')
    const args = testServerRunArgs(spec, 'orsus-memory-pg-test-x')
    expect(args.slice(0, 5)).toEqual(['run', '--detach', '--rm', '--name', 'orsus-memory-pg-test-x'])
    expect(args).toContain('orsus.memory-pg.purpose=test')
    expect(args).toContain('127.0.0.1::5432')
    expect(args.filter(arg => arg.includes(':/var/lib/postgresql'))).toEqual([])
    expect(args.slice(-spec.command.length - 1)).toEqual([spec.image, ...spec.command])
  })

  it('rejects a compose file whose postgres service has no image or command', () => {
    expect(() => readTestServerSpec('services:\n  postgres:\n    image: x\n')).toThrow('services.postgres needs')
  })

  it('uses the label the suites verify before connecting', () => {
    const helper = readFileSync(resolve(root, 'packages/experimental/memory-pg/tests/helpers/pg-test-env.ts'), 'utf8')
    expect(helper).toContain(`key: '${MEMORY_PG_TEST_LABEL.key}'`)
    expect(helper).toContain(`value: '${MEMORY_PG_TEST_LABEL.value}'`)
  })

  it('waits for the memory roles, then reports the published port and container', async () => {
    const calls: string[][] = []
    let probes = 0
    const docker = vi.fn((args: readonly string[]) => {
      calls.push([...args])
      if (args[0] === 'port') return '127.0.0.1:55432\n'
      if (args[0] === 'exec') {
        probes++
        if (probes === 1) throw new Error('connection refused')
        return probes === 2 ? '0\n' : '2\n'
      }
      return ''
    })
    const env = await startTestServer(docker, async () => {}, 5)
    expect(env.MEMORY_PG_HOST).toBe('127.0.0.1')
    expect(env.MEMORY_PG_PORT).toBe('55432')
    expect(env.MEMORY_PG_CONTAINER).toMatch(/^orsus-memory-pg-test-[0-9a-f]{8}$/u)
    expect(probes).toBe(3)
    expect(calls.some(args => args[0] === 'stop')).toBe(false)
    expect(formatTestServerEnv(env)).toBe(`MEMORY_PG_HOST=127.0.0.1\nMEMORY_PG_PORT=55432\nMEMORY_PG_CONTAINER=${env.MEMORY_PG_CONTAINER}\n`)
  })

  it('stops the container it started when the port is not loopback or the roles never appear', async () => {
    const wrongPort = vi.fn((args: readonly string[]) => (args[0] === 'port' ? '0.0.0.0:5439\n' : ''))
    await expect(startTestServer(wrongPort, async () => {}, 1)).rejects.toThrow('expected 127.0.0.1:<port>')
    expect(wrongPort.mock.calls.at(-1)?.[0][0]).toBe('stop')

    const neverReady = vi.fn((args: readonly string[]) => (args[0] === 'port' ? '127.0.0.1:55432\n' : '0\n'))
    await expect(startTestServer(neverReady, async () => {}, 2)).rejects.toThrow('after 2 probes')
    expect(neverReady.mock.calls.at(-1)?.[0][0]).toBe('stop')
  })

  it('stops only containers that carry the test label', () => {
    const labelled = vi.fn((args: readonly string[]) => (args[0] === 'inspect' ? 'test\n' : ''))
    stopTestServer('orsus-memory-pg-test-x', labelled)
    expect(labelled.mock.calls.map(([args]) => args[0])).toEqual(['inspect', 'stop'])

    const developer = vi.fn((args: readonly string[]) => (args[0] === 'inspect' ? '\n' : ''))
    expect(() => { stopTestServer('orsus-memory-pg', developer) }).toThrow('not a memory PostgreSQL test server')
    expect(developer.mock.calls.map(([args]) => args[0])).toEqual(['inspect'])
  })
})
