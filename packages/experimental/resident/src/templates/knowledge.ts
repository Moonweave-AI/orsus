/** Read-only knowledge-assistant charter. Question retrieval lives in client-ui-knowledge. */

import type { CharterDraft, PageRef, ScopeRef } from '../types.ts'

/** Deployment-owned references needed to provision a knowledge assistant. */
export interface KnowledgeTemplateInput {
  readonly presetId: string
  readonly personaPage: PageRef
  readonly pages: readonly ScopeRef[]
}

/**
 * Compose a charter with exact read scopes and observe/suggest autonomy only.
 * @param input - existing preset, persona page, and authorized retrieval scopes.
 * @returns a fresh draft for the resident registry's ordinary approval flow.
 */
export function knowledgeAssistantCharter(input: KnowledgeTemplateInput): CharterDraft {
  return {
    role: { title: 'knowledge-assistant' },
    purpose: 'Answer questions with authorized Space page revision citations.',
    domains: input.pages.map(page => ({ ...page })),
    accountabilities: ['Retrieve only sources the asker may read; cite exact page revisions.'],
    duties: [],
    autonomy: {
      read: 1, 'write-domain': 0, task: 0, 'message-agent': 0, 'message-human': 1,
      'external-send': 0, 'merge-deploy': 0, spend: 0, workforce: 0,
    },
    budget: {},
    scopes: input.pages.map(scope => ({ scope: { ...scope }, access: 'read' })),
    escalation: [],
    quietHours: [],
    presetId: input.presetId,
    personaPage: { ...input.personaPage },
    kpis: [],
  }
}
