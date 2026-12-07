/** Owner-local managed process ranges for native transport tests, including descendant cleanup. */
import { Context } from '@moonweaveai/cordis'
import LocalSubprocess from '@moonweaveai/cantilune-subprocess-local'
/**
 * Create an isolated provider whose lifecycle outlives every native test consumer.
 * @returns provider and awaited cleanup; failed setup disposes its partial Context.
 */
export async function managedProcesses() {
  const ctx = new Context()
  try {
    await ctx.plugin(LocalSubprocess).await()
    return { processes: ctx.subprocess, close: () => ctx.fiber.dispose() }
  } catch (error) { await ctx.fiber.dispose(); throw error }
}
