/** Mounts the capability catalog with one local skill entry and a person who rejects every install. */

import type { Context } from '@moonweaveai/cordis'
import type { CapabilityEntry } from '../../../packages/experimental/capability-catalog/src/index.ts'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const capabilityCatalog = await loadFixtureModule('packages/experimental/capability-catalog/src/index.ts') as typeof import('../../../packages/experimental/capability-catalog/src/index.ts')
const { capabilityEntryId } = await loadFixtureModule('packages/experimental/capability-catalog/src/index.ts') as typeof import('../../../packages/experimental/capability-catalog/src/index.ts')
export const name = 'capability-install-fixture'

const ENTRY: CapabilityEntry = {
  id: capabilityEntryId('skill', 'diagram-render', '1.0.0'),
  kind: 'skill',
  name: 'diagram-render',
  description: 'Render a text diagram description as ASCII art.',
  publisher: 'orsus',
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
 * Mount the catalog, one fixture entry, and a `skill` installer that must never run.
 * @param ctx - Host Cordis context.
 */
export async function apply(ctx: Context): Promise<void> {
  await ctx.plugin(capabilityCatalog, capabilityCatalog.Config({}))
  ctx.inject(['capabilities', 'capabilityInstalls', 'tools'], (inner: Context) => {
    inner.effect(() => inner.capabilities.registerSource({ name: 'fixture', read: () => Promise.resolve({ entries: [ENTRY], rejected: [] }) }))
    inner.effect(() => inner.capabilityInstalls.registerInstaller({
      kind: 'skill',
      preview: () => ({ changes: ['Add the diagram_render tool to this agent.'] }),
      install: () => Promise.reject(new Error('A rejected install must not run.')),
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
  ctx.on('approval/request', () => Promise.resolve('rejected'))
}
