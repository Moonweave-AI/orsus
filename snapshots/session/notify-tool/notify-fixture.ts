/** Scenario services: a fixed clock, a charter whose owner is one human, a recording inbox, and the intervention plugin. */

import type { Context } from '@moonweaveai/cordis'
import type { NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { Charter, ResidentCharterService } from '@moonweaveai/orsus-experimental-resident'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'

const { createFakeClock } = await loadFixtureModule('packages/test-support/agent-loop-testkit/src/index.ts') as typeof import('@moonweaveai/orsus-agent-loop-testkit')
const { InboxItemId } = await loadFixtureModule('packages/experimental/human-inbox/src/types.ts') as typeof import('@moonweaveai/orsus-experimental-human-inbox/types')
const { createInterventionPlugin, Config } = await loadFixtureModule('packages/experimental/intervention/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-intervention')
const { ResidentId } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-resident')
export const name = 'notify-tool-fixture'

const charter: Charter = {
  residentId: ResidentId('resident-clerk'),
  revision: 1,
  role: { title: 'Finance clerk' },
  purpose: 'Watch invoices and tell the owner what needs attention.',
  domains: [],
  accountabilities: [],
  duties: [],
  autonomy: {
    read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 2,
    'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
  },
  budget: { dailyTokenLimit: 1000 },
  scopes: [],
  escalation: [{ kind: 'human', principal: 'snapshot-owner' }],
  quietHours: [],
  presetId: 'default',
  personaPage: { spaceId: 'finance', pageId: 'persona-clerk' },
  kpis: [],
}

function unavailable(): never {
  throw new Error('This fixture only reads the charter.')
}

export const inject = []

/**
 * Provide the scenario services and mount the intervention plugin over a fixed Monday noon clock.
 * @param ctx - the scenario's Host context.
 */
export async function apply(ctx: Context): Promise<void> {
  const clock = createFakeClock(new Date('2026-12-07T12:00:00.000Z'))
  ctx.provide('residentCharters', {
    applyCharterProposal: unavailable,
    charterForSession: () => charter,
    proposeCharter: unavailable,
  } satisfies ResidentCharterService)
  let posted = 0
  ctx.provide('humanInbox', {
    post: (item: NewInboxItem) => {
      posted += 1
      return Promise.resolve({
        ...item, id: InboxItemId(`snapshot-item-${posted}`), state: 'open' as const,
        createdAt: clock.now().getTime(), basis: item.basis ?? {},
      })
    },
  } as HumanInboxService)
  await ctx.plugin(createInterventionPlugin({ clock }), Config({}))
}
