/** Preset hiring recipes grouped by the template sheet's import catalog. */

import { en, type TemplateKey } from './locales.ts'
import type { PortableTemplate } from './types.ts'

interface CatalogRecipe {
  readonly key: TemplateKey
  readonly detail: TemplateKey
  readonly template: PortableTemplate
}

/**
 * Build catalog documents using local assembly roles. These recipes contain no connector settings, privileges, or schedules.
 * @returns catalog summaries and portable rosters with locale-independent entry identities.
 */
export function templateCatalog(): readonly CatalogRecipe[] {
  return [
    {
      key: 'catalog.launch',
      detail: 'catalog.launch.detail',
      template: {
        kind: 'team', name: en['catalog.launch'],
        members: [
          { name: 'Loom Chief', role: 'Chief of Staff' },
          { name: 'Selvage QA', role: 'Reviewer' },
        ],
        pausedRoutines: ['Launch readiness stand-up', 'Pre-release regression sweep'],
      },
    },
    {
      key: 'catalog.security',
      detail: 'catalog.security.detail',
      template: {
        kind: 'bot', name: 'Aegis', members: [{ name: 'Aegis', role: 'Reviewer' }],
        pausedRoutines: ['Dependency change review'],
      },
    },
    {
      key: 'catalog.revenue',
      detail: 'catalog.revenue.detail',
      template: {
        kind: 'team', name: en['catalog.revenue'], members: [{ name: 'Ledger', role: 'Analyst' }],
        pausedRoutines: ['Weekly revenue and retention digest'],
      },
    },
  ]
}
