/** Directory collaborator for consumer-only tests with structural Agent stubs. */
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import type { Session } from '@moonweaveai/orsus-session'

/**
 * Supply fixed directory values without filesystem checks or durable changes.
 * @param ctx - context owning this test collaborator.
 * @param defaultDirectory - fallback for fixtures without a Session directory.
 */
export function provideWorkingDirectoryFixture(ctx: Context, defaultDirectory = process.cwd()): void {
  const get = (session: Session): string => session.header.cwd ?? defaultDirectory
  ctx.provide('workingDirectory', {
    defaultDirectory,
    get,
    location: () => ({ kind: 'host' as const }),
    ensure: (agent: Agent): Promise<string> => Promise.resolve(get(agent.session)),
  })
}
