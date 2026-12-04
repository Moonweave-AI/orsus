/**
 * Opt-in acceptance against real Docker and rootless Podman Engines. Each target skips cleanly when
 * its socket does not answer or `DSH_ENV_IMAGE` is unset. Set `DSH_ENV_DOCKER_SOCKET` and
 * `DSH_ENV_PODMAN_SOCKET` to override the default socket paths.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { doneSchema, preparedSchema } from '@moonweaveai/dsh-remote-helper'
import type { EnvironmentLease, RemoteHelperConnection } from '@moonweaveai/dsh-experimental-environment'
import { discoverTargets, openStack, type Stack } from './support/runtime.ts'

const targets = await discoverTargets()

function helper(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

for (const target of targets) {
  describe.skipIf(!target.ready)(`${target.kind} Engine through the environment binding${target.skipReason === undefined ? '' : ` (skipped: ${target.skipReason})`}`, () => {
    const stacks: Stack[] = []
    afterAll(async () => {
      for (const stack of stacks) await stack.close()
    })

    async function open(): Promise<Stack> {
      const stack = await openStack(target)
      stacks.push(stack)
      return stack
    }

    it('verifies the in-image helper over exec-stdio and answers a heartbeat', async () => {
      const stack = await open()
      const record = await stack.provision()
      const lease = await stack.ctx.environments.lease(record.id, { id: 'e2e-turn', kind: 'system', priority: 'work' })
      try {
        const connection = helper(lease.connection)
        expect(connection.transport).toBe('exec-stdio')
        const hello = await connection.connection.ready
        expect(hello.hash).toMatch(/^[0-9a-f]{64}$/u)
        expect(await connection.connection.request('heartbeat', {}, z.null())).toBeNull()
      } finally {
        await lease.release()
      }
    }, 120_000)

    it('lists a workspace directory through the verified in-image helper', async () => {
      const stack = await open()
      const record = await stack.provision()
      const began = performance.now()
      const lease = await stack.ctx.environments.lease(record.id, { id: 'e2e-list', kind: 'system', priority: 'work' })
      try {
        const name = `${stack.prefix}-${record.id}`
        expect((await stack.engine.exec(name, ['sh', '-c', 'mkdir /workspace/sub && echo hi > /workspace/note.txt'])).exitCode).toBe(0)
        const connection = helper(lease.connection)
        const hello = await connection.connection.ready
        expect(hello.platform).toBe('linux')
        process.stderr.write(`HELPER_READY_MS ${Math.round(performance.now() - began)}\n`)
        const entries = await connection.connection.request(
          'fs.list',
          { target: { targetKey: '/workspace', displayPath: '/workspace' } },
          z.array(z.object({ name: z.string(), type: z.string() }).loose()),
        )
        expect(entries.map(entry => `${entry.name}:${entry.type}`).sort()).toEqual(['note.txt:file', 'sub:directory'])
      } finally {
        await lease.release()
      }
    }, 120_000)

    it.runIf(target.dataStreams === 'sockets')('starts a process through a data stream and reads its output', async () => {
      const stack = await open()
      const record = await stack.provision()
      const lease = await stack.ctx.environments.lease(record.id, { id: 'e2e-stream', kind: 'system', priority: 'work' })
      try {
        const { connection } = helper(lease.connection)
        await connection.ready
        const prepared = await connection.request('process.prepare', {
          argv: ['sh', '-c', 'printf stream-ok'],
          cwd: '/workspace',
          graceMs: 5000,
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        }, preparedSchema)
        const stdout = await connection.connectStream(prepared.streams.stdout!)
        const stderr = await connection.connectStream(prepared.streams.stderr!)
        const chunks: Buffer[] = []
        stdout.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        stdout.resume()
        stderr.resume()
        await connection.request('process.start', { id: prepared.id }, z.object({}).strict())
        const done = await connection.request('process.done', { id: prepared.id }, doneSchema, undefined, true)
        expect(done.outcome.exitCode).toBe(0)
        expect(Buffer.concat(chunks).toString('utf8')).toBe('stream-ok')
        stdout.destroy()
        stderr.destroy()
      } finally {
        await lease.release()
      }
    }, 120_000)

    it.runIf(target.dataStreams === 'admin-only')('keeps administrative requests and rejects data streams with a typed error', async () => {
      const stack = await open()
      const record = await stack.provision()
      const lease = await stack.ctx.environments.lease(record.id, { id: 'e2e-admin-only', kind: 'system', priority: 'work' })
      try {
        const { connection } = helper(lease.connection)
        await connection.ready
        const prepared = await connection.request('process.prepare', {
          argv: ['sh', '-c', 'printf admin-only'],
          cwd: '/workspace',
          graceMs: 5000,
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        }, preparedSchema)
        await expect(connection.connectStream(prepared.streams.stdout!)).rejects.toThrow('administrative helper requests')
      } finally {
        await lease.release()
      }
    }, 120_000)

    it('keeps volume contents across suspend and resume, and removes every object on destroy', async () => {
      const stack = await open()
      const record = await stack.provision()
      const name = `${stack.prefix}-${record.id}`
      let lease: EnvironmentLease = await stack.ctx.environments.lease(record.id, { id: 'turn-1', kind: 'system', priority: 'work' })
      expect((await stack.engine.exec(name, ['sh', '-c', 'echo kept > /workspace/note'])).exitCode).toBe(0)
      await lease.release()
      await stack.ctx.environments.suspend(record.id, { force: true })
      expect((await stack.engine.inspectContainer(name))?.running).toBe(false)

      lease = await stack.ctx.environments.lease(record.id, { id: 'turn-2', kind: 'system', priority: 'work' })
      expect(await stack.engine.exec(name, ['cat', '/workspace/note'])).toMatchObject({ exitCode: 0, stdout: 'kept\n' })
      await lease.release()

      await stack.ctx.environments.destroy(record.id, stack.actor, { keepVolumes: false })
      expect(await stack.engine.listOwned(stack.prefix)).toEqual({ containers: [], networks: [], volumes: [] })
    }, 180_000)

    it('retains volumes when destroyed with keepVolumes', async () => {
      const stack = await open()
      const record = await stack.provision()
      await stack.ctx.environments.destroy(record.id, stack.actor, { keepVolumes: true })
      const left = await stack.engine.listOwned(stack.prefix)
      expect(left.containers).toEqual([])
      expect(left.networks).toEqual([])
      expect(left.volumes).toEqual([`${stack.prefix}-vol-${record.id}-workspace`])
    }, 120_000)
  })
}
