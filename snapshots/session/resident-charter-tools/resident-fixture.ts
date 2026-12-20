/** Deterministic charter for Session replay of the charter read tool. */

import type { Context } from '@moonweaveai/cordis'
import type { Charter, ResidentCharterService } from '@moonweaveai/orsus-experimental-resident'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { ResidentId } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-resident')
const charter: Charter = {
  residentId: ResidentId('resident-research'),
  revision: 1,
  role: { title: 'Research analyst' },
  purpose: 'Report new research findings.',
  domains: [],
  accountabilities: ['Summarize recent papers'],
  duties: [],
  autonomy: {
    read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
    'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
  },
  budget: { dailyTokenLimit: 1000 },
  scopes: [],
  escalation: [],
  quietHours: [],
  presetId: 'default',
  personaPage: { spaceId: 'research', pageId: 'persona-analyst' },
  kpis: [],
}

function unavailable(): never {
  throw new Error('This fixture only reads the charter.')
}

/**
 * Mount the deterministic service for the scripted tool calls.
 * @param ctx - the scenario's Host context.
 */
export function apply(ctx: Context): void {
  ctx.provide('residentCharters', {
    applyCharterProposal: unavailable,
    charterForSession: () => charter,
    proposeCharter: unavailable,
  } satisfies ResidentCharterService)
}
