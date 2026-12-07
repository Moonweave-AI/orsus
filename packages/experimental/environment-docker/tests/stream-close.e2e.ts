/**
 * Opt-in acceptance of `admin-only` stream close against a real Engine: closing a process's data streams, by the
 * helper ending them or by the Host destroying them, finishes within a deadline and leaves no stream bridge process
 * in the container. Skips cleanly without an Engine or `DSH_ENV_IMAGE`.
 */
import { text } from 'node:stream/consumers'
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { doneSchema, preparedSchema, streamEndpointSchema } from '@moonweaveai/cantilune-remote-helper'
import type { RemoteHelperConnection } from '@moonweaveai/cantilune-experimental-environment'
import { Config } from '../src/index.ts'
import { discoverTargets, openStack, type Stack } from './support/runtime.ts'

const targets = await discoverTargets()
const CLOSE_DEADLINE_MS = 20_000
/** Matches the built-in bridge's command line and no other process; the bracket keeps this probe from matching itself. */
const BRIDGES_IN_CONTAINER = 'grep -l "lingerM[s]" /proc/[0-9]*/cmdline 2>/dev/null | wc -l'

/** Fail when `work` outlasts the close deadline; the timer never outlives the call. */
async function withinDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { reject(new Error('streams did not close in time')) }, CLOSE_DEADLINE_MS)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
  }
}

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

    /** Open a process with piped stdio, or a terminal, over its data streams, close them, and check the container. */
    async function closeStreams(kind: 'process' | 'terminal', how: 'helper' | 'host'): Promise<void> {
      const stack = await openStack({ ...target, dataStreams: 'admin-only' })
      stacks.push(stack)
      const record = await stack.provision()
      const container = `${stack.prefix}-${record.id}`
      const lease = await stack.ctx.environments.lease(record.id, { id: `e2e-close-${kind}-${how}`, kind: 'system', priority: 'work' })
      try {
        const { connection } = helper(lease.connection)
        await connection.ready
        const prepared = await connection.request('process.prepare', {
          argv: ['sh', '-c', 'while [ ! -e /tmp/stop-streams ]; do sleep 0.1; done'],
          cwd: '/workspace',
          graceMs: 2000,
          ...(kind === 'process'
            ? { stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } }
            : { terminal: { terminalType: 'xterm-256color', rows: 24, cols: 80 } }),
        }, preparedSchema)
        const endpoints = Object.values(prepared.streams)
        const streams = await Promise.all(endpoints.map(endpoint => connection.connectStream(endpoint)))
        for (const stream of streams) stream.on('error', () => undefined)
        // The helper ends every stream but `stdin`; a reader that sees such an end ends its own side, as the subprocess runtime does.
        const outputs = streams.filter((_stream, index) => !endpoints[index]?.path.endsWith('/stdin'))
        for (const stream of outputs) {
          stream.once('end', () => { stream.end() })
          stream.resume()
        }
        await connection.request('process.start', { id: prepared.id }, z.object({}).loose())
        expect(await bridgesIn(stack, container)).toBe(streams.length)

        const began = performance.now()
        const closing = streams.map(stream => new Promise<void>((resolve) => { stream.once('close', () => { resolve() }) }))
        if (how === 'helper') {
          // The process ends by itself, so the helper ends the output streams and nothing destroys them from the Host.
          await stack.engine.exec(container, ['touch', '/tmp/stop-streams'])
          await withinDeadline(Promise.all(closing.filter((_closing, index) => outputs.includes(streams[index]!))))
          // The Host-written stdin stream is closed by its owner.
          for (const stream of streams) if (!outputs.includes(stream)) stream.destroy()
        } else {
          for (const stream of streams) stream.destroy()
        }
        await withinDeadline(Promise.all(closing))
        await connection.request('process.terminate', { id: prepared.id }, z.null(), undefined, true)
        process.stderr.write(`STREAM_CLOSE_MS ${kind} ${how} ${Math.round(performance.now() - began)}\n`)
        await expect.poll(() => bridgesIn(stack, container), { timeout: CLOSE_DEADLINE_MS, interval: 250 }).toBe(0)
      } finally {
        await lease.release()
      }
    }

    it.each([
      ['process', 'helper'],
      ['process', 'host'],
      ['terminal', 'helper'],
      ['terminal', 'host'],
    ] as const)('closes the %s streams the %s ends and leaves no bridge process', async (kind, how) => {
      await closeStreams(kind, how)
    }, 180_000)

    it('a long-lived piped process outlives streamLingerMs', async () => {
      const stack = await openStack({ ...target, dataStreams: 'admin-only' })
      stacks.push(stack)
      const record = await stack.provision()
      const container = `${stack.prefix}-${record.id}`
      const lease = await stack.ctx.environments.lease(record.id, { id: 'e2e-late-output', kind: 'system', priority: 'work' })
      try {
        const { connection } = helper(lease.connection)
        await connection.ready
        // The Host gives closed bridges twice the linger to exit before reaping.
        const seconds = Math.ceil(2 * Config({}).streamLingerMs / 1000) + 1
        const prepared = await connection.request('process.prepare', {
          argv: ['sh', '-c', 'sleep "$1"; echo late-stdout; echo late-stderr >&2', 'late-output', String(seconds)],
          cwd: '/workspace',
          graceMs: 2000,
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        }, preparedSchema)
        const endpoints = [prepared.streams.stdout, prepared.streams.stderr].map(endpoint => streamEndpointSchema.parse(endpoint))
        const streams = await Promise.all(endpoints.map(endpoint => connection.connectStream(endpoint)))
        try {
          const output = Promise.all(streams.map((stream) => {
            stream.end()
            return text(stream)
          }))
          const done = connection.request('process.start', { id: prepared.id }, z.object({}).loose())
            .then(() => connection.request('process.done', { id: prepared.id }, doneSchema, undefined, true))
          const [received, result] = await withinDeadline(Promise.all([output, done]))
          expect(result.outcome).toEqual({ exitCode: 0, signal: null })
          expect(received).toEqual(['late-stdout\n', 'late-stderr\n'])
          await expect.poll(() => bridgesIn(stack, container), { timeout: CLOSE_DEADLINE_MS, interval: 250 }).toBe(0)
        } finally {
          for (const stream of streams) stream.destroy()
        }
      } finally {
        await lease.release()
      }
    }, 180_000)
  })
}
