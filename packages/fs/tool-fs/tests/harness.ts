import { Context } from '@moonweaveai/cordis'
import WorkingDirectory from '@moonweaveai/cantilune-working-directory'
import type { Agent } from '@moonweaveai/cantilune-agent'
import AgentLoop from '@moonweaveai/cantilune-agent-loop'
import { mountAgentLoopTestDependencies } from '@moonweaveai/cantilune-agent-loop-testkit'
import LocalFileSystem from '@moonweaveai/cantilune-fs-local'
import * as FsPolicy from '@moonweaveai/cantilune-fs-observation-policy'
import * as ToolFs from '@moonweaveai/cantilune-tool-fs'
import * as LlmCantilune from '@moonweaveai/cantilune-llm-cantilune-api-key'

/**
 * Build the real fs-tool stack for with-key e2e tests. Agents have no session
 * cwd, so `fsCwd` is their workspace; `persona` configures the deployment prompt.
 * This helper lives outside the e2e glob so imports do not register tests.
 */
export async function fsHarness(fsCwd: string, persona = ''): Promise<Context> {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { personaPrefix: persona } })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(LlmCantilune)
  await ctx.plugin(LocalFileSystem, { cwd: fsCwd })
  await ctx.plugin(WorkingDirectory, { defaultDirectory: fsCwd })
  await ctx.plugin(FsPolicy)
  await ctx.plugin(ToolFs)
  return ctx
}

export function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') {
        dispose()
        resolve()
      }
    })
  })
}
