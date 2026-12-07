/** Test environment for placement specs: a local subprocess runtime stands in for the environment's execution world. */
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { Context } from '@moonweaveai/cordis'
import LocalSubprocessRuntime from '@moonweaveai/cantilune-subprocess-local'
import type { McpPlacementProvider, McpPlacementTarget } from '../src/placement.ts'

export const placedServer = fileURLToPath(new URL('./fixtures/placed-server.mjs', import.meta.url))

/** A fake placement provider with observable opens and closes. */
export interface FakeProvider extends McpPlacementProvider {
  readonly opened: number
  readonly closedCount: () => number
  /** End the newest target the way a rebinding does. */
  endTarget(): void
  dispose(): Promise<void>
}

/**
 * Build a provider whose targets run processes through a local runtime.
 * @param refuse - when set, `open` rejects with this message.
 */
export async function fakeProvider(refuse?: string): Promise<FakeProvider> {
  const ctx = new Context()
  await ctx.plugin(LocalSubprocessRuntime)
  const ends: Array<() => void> = []
  let opened = 0
  let closed = 0
  return {
    get opened() { return opened },
    closedCount: () => closed,
    endTarget: () => { ends.at(-1)?.() },
    dispose: () => ctx.fiber.dispose(),
    open: (): Promise<McpPlacementTarget> => {
      if (refuse !== undefined) return Promise.reject(new Error(refuse))
      opened++
      const gone: PromiseWithResolvers<void> = Promise.withResolvers()
      ends.push(() => { gone.resolve() })
      let closing: Promise<void> | undefined
      return Promise.resolve({
        world: 'environment', subprocess: ctx.subprocess,
        workspace: process.cwd(),
        closed: gone.promise,
        close: () => closing ??= Promise.resolve().then(() => { closed++ }),
      })
    },
  }
}

/** Reserve a free loopback port. */
export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise<void>(resolve => server.close(() => { resolve() }))
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}
