/**
 * Opt-in acceptance of `admin-only` stream close against a real Engine: closing a process's data streams, by the
 * helper ending them or by the Host destroying them, finishes within a deadline and leaves no stream bridge process
 * in the container. Skips cleanly without an Engine or `DSH_ENV_IMAGE`.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { preparedSchema } from '@moonweaveai/dsh-remote-helper'
import type { RemoteHelperConnection } from '@moonweaveai/dsh-experimental-environment'
import { discoverTargets, openStack, type Stack } from './support/runtime.ts'

const targets = await discoverTargets()
const CLOSE_DEADLINE_MS = 20_000
/** Matches the built-in bridge's command line and no other process; the bracket keeps this probe from matching itself. */
const BRIDGES_IN_CONTAINER = 'grep -l "lingerM[s]" /proc/[0-9]*/cmdline 2>/dev/null | wc -l'

function helper(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

for (const target of targets) {
  describe.skipIf(!target.ready)(`admin-only stream close on ${target.kind}${target.skipReason === undefined ? '' : ` (skipped: ${target.skipReason})`}`, () => {
    const stacks: Stack[] = []
    afterAll(async () => {
      for (const stack of stacks) await stack.close()
    })

    async function bridgesIn(stack: Stack, container: string): Promise<number> {
      const result = await stack.engine.exec(container, ['sh', '-c', BRIDGES_IN_CONTAINER])
      return Number(result.stdout.trim())
    }

    async function openProcess(how: 'helper' | 'host'): Promise<void> {
      const stack = await openStack({ ...target, dataStreams: 'admin-only' })
      stacks.push(stack)
      const record = await stack.provision()
      const container = `${stack.prefix}-${record.id}`
      const lease = await stack.ctx.environments.lease(record.id, { id: `e2e-close-${how}`, kind: 'system', priority: 'work' })
      try {
        const { connection } = helper(lease.connection)
        await connection.ready
        const prepared = await connection.request('process.prepare', {
          argv: ['sleep', '600'],
          cwd: '/workspace',
          graceMs: 2000,
          stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        }, preparedSchema)
        const endpoints = [prepared.streams.stdin!, prepared.streams.stdout!, prepared.streams.stderr!]
        const streams = await Promise.all(endpoints.map(endpoint => connection.connectStream(endpoint)))
        for (const stream of streams) stream.on('error', () => undefined)
        streams[1]?.resume()
        streams[2]?.resume()
        await connection.request('process.start', { id: prepared.id }, z.object({}).strict())
        expect(await bridgesIn(stack, container)).toBe(3)

        const began = performance.now()
        const closed = Promise.all(streams.map(stream => new Promise<void>((resolve) => { stream.once('close', () => { resolve() }) })))
        if (how === 'helper') await connection.request('process.terminate', { id: prepared.id }, z.null(), undefined, true)
        else for (const stream of streams) stream.destroy()
        await Promise.race([
          closed,
          new Promise<never>((_resolve, reject) => { setTimeout(() => { reject(new Error('streams did not close in time')) }, CLOSE_DEADLINE_MS) }),
        ])
        if (how === 'host') await connection.request('process.terminate', { id: prepared.id }, z.null(), undefined, true)
        expect(performance.now() - began).toBeLessThan(CLOSE_DEADLINE_MS)
        await expect.poll(() => bridgesIn(stack, container), { timeout: CLOSE_DEADLINE_MS, interval: 250 }).toBe(0)
      } finally {
        await lease.release()
      }
    }

    it('closes streams the helper ended and leaves no bridge process', async () => {
      await openProcess('helper')
    }, 180_000)

    it('closes streams the Host destroyed and leaves no bridge process', async () => {
      await openProcess('host')
    }, 180_000)
  })
}
