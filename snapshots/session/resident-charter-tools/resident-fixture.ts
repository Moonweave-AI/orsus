/** Deterministic charter and draft receipt for Session replay of the two model tools. */

import type { Context } from '@moonweaveai/cordis'
import { CharterProposalId, ResidentId, type Charter, type ResidentCharterService } from '@moonweaveai/dsh-experimental-resident'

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
  throw new Error('This fixture only reads and proposes charter revisions.')
}

/**
 * Mount the deterministic service for the scripted tool calls.
 * @param ctx - the scenario's Host context.
 */
export function apply(ctx: Context): void {
  ctx.provide('residentCharters', {
    applyCharterProposal: unavailable,
    charterForSession: () => charter,
    proposeCharter: (_session, request) => {
      if (request.baseRevision !== charter.revision || request.patch.budget?.dailyTokenLimit !== 500) unavailable()
      return Promise.resolve(CharterProposalId('proposal-1'))
    },
  } satisfies ResidentCharterService)
}
