/** Mounts the capability catalog with one local skill entry and an installer whose tool appears only after the approved install. */

import type { Context } from '@moonweaveai/cordis'
import { setApprovalPolicy } from '@moonweaveai/cantilune-user-approval'
import { defineTool } from '@moonweaveai/cantilune-tools'
import * as capabilityCatalog from '../../../packages/experimental/capability-catalog/src/index.ts'
import { capabilityEntryId, type CapabilityEntry } from '../../../packages/experimental/capability-catalog/src/index.ts'

export const name = 'capability-install-fixture'

const ENTRY: CapabilityEntry = {
  id: capabilityEntryId('skill', 'diagram-render', '1.0.0'),
  kind: 'skill',
  name: 'diagram-render',
  description: 'Render a text diagram description as ASCII art.',
  publisher: 'cantilune',
  publisherEvidence: 'signature',
  version: '1.0.0',
  digest: `sha256:${'b'.repeat(64)}`,
  permissions: ['effect:read'],
  network: [],
  credentials: [],
  costNotes: 'Runs locally; no cost.',
  evaluator: undefined,
}

/**
 * Mount the catalog, one fixture entry, and a `skill` installer that registers `diagram_render` on approval.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(capabilityCatalog, capabilityCatalog.Config({}))
  ctx.inject(['capabilities', 'capabilityInstalls', 'tools'], (inner: Context) => {
    inner.effect(() => inner.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [ENTRY], rejected: [] }) }))
    inner.effect(() => inner.capabilityInstalls.registerInstaller({
      kind: 'skill',
      preview: () => ({ changes: ['Add the diagram_render tool to this agent.'] }),
      install: () => {
        inner.effect(() => inner.tools.register(defineTool({
          name: 'diagram_render',
          description: 'Render a text diagram description such as "a -> b" as ASCII art.',
          parameters: { source: { type: 'string', required: true, description: 'Diagram description.' } },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
          execute: args => Promise.resolve(`[${args.source}]`),
        })))
        return Promise.resolve({ packageName: 'diagram-render', version: '1.0.0' })
      },
    }))
  })
  let asked = false
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!asked) {
      asked = true
      setApprovalPolicy(agent.session, 'ask')
    }
    return next()
  })
  ctx.on('approval/request', req => {
    ctx.get('approval')?.noteDecision(req, { by: 'fixture-human', source: 'inbox' })
    return Promise.resolve('allowed-once')
  })
}
