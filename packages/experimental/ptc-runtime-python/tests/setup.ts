import { Context } from '@moonweaveai/cordis'
import Sandbox from '@moonweaveai/cantilune-sandbox-local'
import SandboxPolicy from '@moonweaveai/cantilune-sandbox-policy'
import SessionProjections from '@moonweaveai/cantilune-session-projection'
import { onTestFinished } from 'vitest'
import type { SandboxMode } from '@moonweaveai/cantilune-sandbox'

/** Mount the Python runtime's policy and confinement providers with owned teardown. */
export async function createRuntimeContext(policy: { mode?: SandboxMode; workspaceRoot?: string } = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Sandbox, {})
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', ...policy })
  return ctx
}
