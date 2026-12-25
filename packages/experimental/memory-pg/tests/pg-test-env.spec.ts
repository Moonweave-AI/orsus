import { describe, expect, it, vi } from 'vitest'
import { resolveTestPgServer } from './helpers/pg-test-env.ts'
import type { TestPgContainerFacts } from './helpers/pg-test-env.ts'

const testServer: TestPgContainerFacts = {
  labels: { 'orsus.memory-pg.purpose': 'test' },
  ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55432' }] },
}

const env = { MEMORY_PG_PORT: '55432', MEMORY_PG_CONTAINER: 'orsus-memory-pg-test-1' }

describe('memory PostgreSQL test server resolution', () => {
  it('accepts a labelled container that publishes the configured port', () => {
    const inspect = vi.fn(() => testServer)
    expect(resolveTestPgServer(env, inspect)).toEqual({ host: '127.0.0.1', port: 55432, container: 'orsus-memory-pg-test-1' })
    expect(inspect).toHaveBeenCalledWith('orsus-memory-pg-test-1')
  })

  it('has no default server: without a port or container it refuses before inspecting anything', () => {
    const inspect = vi.fn(() => testServer)
    expect(() => resolveTestPgServer({}, inspect)).toThrow('The suites have no default server')
    expect(() => resolveTestPgServer({ MEMORY_PG_PORT: '5439' }, inspect)).toThrow('pnpm run memory-pg:test-server start')
    expect(() => resolveTestPgServer({ MEMORY_PG_CONTAINER: 'orsus-memory-pg-test-1' }, inspect)).toThrow('no default server')
    expect(inspect).not.toHaveBeenCalled()
  })

  it('refuses a developer database container that lacks the test label', () => {
    const developer: TestPgContainerFacts = { labels: { 'com.docker.compose.service': 'postgres' }, ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '5439' }] } }
    expect(() => resolveTestPgServer({ MEMORY_PG_PORT: '5439', MEMORY_PG_CONTAINER: 'orsus-memory-pg' }, () => developer)).toThrow('lacks the label orsus.memory-pg.purpose=test')
    expect(() => resolveTestPgServer(env, () => ({ labels: null, ports: testServer.ports }))).toThrow('lacks the label')
  })

  it('refuses when the configured address belongs to a different container than MEMORY_PG_CONTAINER', () => {
    expect(() => resolveTestPgServer({ ...env, MEMORY_PG_PORT: '5439' }, () => testServer)).toThrow('does not publish 5432 at 127.0.0.1:5439')
    expect(() => resolveTestPgServer({ ...env, MEMORY_PG_HOST: '10.0.0.5' }, () => testServer)).toThrow('does not publish 5432 at 10.0.0.5:55432')
    expect(() => resolveTestPgServer(env, () => ({ labels: testServer.labels, ports: { '5432/tcp': null } }))).toThrow('does not publish')
  })

  it('accepts a wildcard binding and reports a missing container as a configuration error', () => {
    const wildcard: TestPgContainerFacts = { labels: testServer.labels, ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: '55432' }] } }
    expect(resolveTestPgServer(env, () => wildcard).port).toBe(55432)
    const missing = (): TestPgContainerFacts => {
      throw new Error('No such object: orsus-memory-pg-test-1')
    }
    expect(() => resolveTestPgServer(env, missing)).toThrow('MEMORY_PG_CONTAINER must name a running test server')
  })
})
