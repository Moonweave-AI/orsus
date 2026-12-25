/**
 * Role and duty templates for design residents: product designer and design-systems steward charters,
 * plus standing duties for DTCG token audits, visual QA review, and SVG/asset hygiene patrols.
 * @module @moonweaveai/orsus-experimental-pack-design/templates
 */

import { brandString } from '@moonweaveai/orsus-brand'
import type { CharterDraft, DutyId, DutySpec, PageRef, ScopeRef } from '@moonweaveai/orsus-experimental-resident/types'
import { DESIGN_SKILL_NAMES } from './skills.ts'

/** Deployment-owned references required to instantiate a design role charter draft. */
export interface DesignRoleTemplateInput {
  /** Agent preset id mounted by the resident. */
  readonly presetId: string
  /** Space page holding the resident's persona and charter record. */
  readonly personaPage: PageRef
  /** Authorized design workspace scopes (Space pages or project objects). */
  readonly domains: readonly ScopeRef[]
  /** Optional IANA time zone for scheduled duty triggers; defaults to `'UTC'`. */
  readonly timeZone?: string | undefined
}

/** Declarative summary of a design role template for discovery and catalogs. */
export interface DesignRoleTemplateMeta {
  readonly id: 'product-designer' | 'design-systems-steward'
  readonly title: string
  readonly summary: string
  readonly skills: readonly string[]
  readonly defaultDuties: readonly ('design-token-audit' | 'visual-qa-review' | 'asset-hygiene-patrol')[]
}

/** Declarative summary of a design duty template for discovery and catalogs. */
export interface DesignDutyTemplateMeta {
  readonly id: 'design-token-audit' | 'visual-qa-review' | 'asset-hygiene-patrol'
  readonly kind: DutySpec['kind']
  readonly summary: string
  readonly skill: string
}

/** Catalog metadata of the role templates exported by the design pack. */
export const DESIGN_ROLE_TEMPLATES: readonly DesignRoleTemplateMeta[] = [
  {
    id: 'product-designer',
    title: 'product-designer',
    summary: 'Creates brand visuals, HTML prototypes with screenshot critiques, icon sets, and slides while requiring human approval before publishing to shared design files.',
    skills: [...DESIGN_SKILL_NAMES],
    defaultDuties: ['visual-qa-review'],
  },
  {
    id: 'design-systems-steward',
    title: 'design-systems-steward',
    summary: 'Maintains W3C DTCG token trees, WCAG/APCA accessibility compliance, and SVG icon library hygiene across design deliverables.',
    skills: ['design-tokens-from-brief', 'design-svg-icon-set', 'design-html-prototype-critique'],
    defaultDuties: ['design-token-audit', 'asset-hygiene-patrol'],
  },
]

/** Catalog metadata of the standing duty templates exported by the design pack. */
export const DESIGN_DUTY_TEMPLATES: readonly DesignDutyTemplateMeta[] = [
  {
    id: 'design-token-audit',
    kind: 'routine',
    summary: 'Validate DTCG token schemas, alias graphs, and WCAG/APCA contrast across semantic pairs on a weekly cadence.',
    skill: 'design-tokens-from-brief',
  },
  {
    id: 'visual-qa-review',
    kind: 'respond',
    summary: 'Render HTML prototypes and slide decks across target viewports, inspect screenshots with look, and report concrete visual defects.',
    skill: 'design-html-prototype-critique',
  },
  {
    id: 'asset-hygiene-patrol',
    kind: 'patrol',
    summary: 'Check delivered SVG icon sets for viewBox discipline, currentColor compliance, security hygiene, and SVGO optimization readiness.',
    skill: 'design-svg-icon-set',
  },
]

const ONE_HOUR_MS = 3_600_000
const ONE_DAY_MS = 86_400_000

/**
 * Build the `design-token-audit` standing duty specification.
 * @param timeZone - IANA time zone for the weekly schedule; defaults to `'UTC'`.
 * @returns a validated {@link DutySpec} ready for a resident charter.
 */
export function designTokenAuditDuty(timeZone: string = 'UTC'): DutySpec {
  return {
    id: brandString<DutyId>('design-token-audit'),
    kind: 'routine',
    triggers: [{ kind: 'schedule', config: { cron: '0 9 * * 1', timeZone } }],
    procedure: { skill: 'design-tokens-from-brief' },
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'design-token-audit:{{date}}' },
    cooldownMs: ONE_DAY_MS,
    maxActivationsPerDay: 1,
  }
}

/**
 * Build the `visual-qa-review` standing duty specification.
 * @returns a validated {@link DutySpec} responding to review requests.
 */
export function visualQaReviewDuty(): DutySpec {
  return {
    id: brandString<DutyId>('visual-qa-review'),
    kind: 'respond',
    triggers: [{ kind: 'space-event', config: { topic: 'design.review.requested' } }],
    procedure: { skill: 'design-html-prototype-critique' },
    output: 'message',
    autonomy: 2,
    topicKey: { template: 'visual-qa:{{artifactId}}' },
    cooldownMs: ONE_HOUR_MS,
    maxActivationsPerDay: 8,
  }
}

/**
 * Build the `asset-hygiene-patrol` standing duty specification.
 * @param timeZone - IANA time zone for the patrol schedule; defaults to `'UTC'`.
 * @returns a validated {@link DutySpec} patrolling SVG and vector asset quality.
 */
export function assetHygienePatrolDuty(timeZone: string = 'UTC'): DutySpec {
  return {
    id: brandString<DutyId>('asset-hygiene-patrol'),
    kind: 'patrol',
    triggers: [{ kind: 'schedule', config: { cron: '0 10 * * 4', timeZone } }],
    procedure: { skill: 'design-svg-icon-set' },
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'asset-hygiene:{{date}}' },
    cooldownMs: ONE_DAY_MS,
    maxActivationsPerDay: 1,
  }
}

/** Role-specific parts of a design charter draft; {@link designRoleCharter} supplies the rest. */
type DesignRole = Pick<CharterDraft, 'purpose' | 'accountabilities' | 'duties' | 'kpis'> & { readonly title: string }

/**
 * Compose a design role charter draft. Both design roles share least-privilege autonomy (outbound sends, merges, and
 * workforce changes are refused; shared-file publishing stays approval-gated) and write access to every authorized scope.
 * @param input - preset id, persona page, and authorized workspace scopes.
 * @param role - role title, purpose, accountabilities, duties, and KPIs.
 * @returns a fresh {@link CharterDraft} for the resident registry's approval flow.
 */
function designRoleCharter(input: DesignRoleTemplateInput, role: DesignRole): CharterDraft {
  return {
    role: { title: role.title },
    purpose: role.purpose,
    domains: input.domains.map(domain => ({ ...domain })),
    accountabilities: role.accountabilities,
    duties: role.duties,
    autonomy: {
      read: 3,
      'write-domain': 2,
      task: 2,
      'message-agent': 2,
      'message-human': 2,
      'external-send': 0,
      'merge-deploy': 0,
      spend: 1,
      workforce: 0,
    },
    budget: {},
    scopes: input.domains.map(scope => ({ scope: { ...scope }, access: 'write' })),
    escalation: [],
    quietHours: [],
    presetId: input.presetId,
    personaPage: { ...input.personaPage },
    kpis: role.kpis,
  }
}

/**
 * Compose a `product-designer` charter draft with least-privilege autonomy (shared-file publishing stays approval-gated).
 * @param input - preset id, persona page, and authorized workspace scopes.
 * @returns a fresh {@link CharterDraft} for the resident registry's approval flow.
 */
export function productDesignerCharter(input: DesignRoleTemplateInput): CharterDraft {
  return designRoleCharter(input, {
    title: 'product-designer',
    purpose: 'Produce brand-consistent visual assets, accessible design tokens, interactive HTML prototypes verified by screenshot critique, SVG icons, and presentation decks.',
    accountabilities: [
      'Validate every token set against W3C DTCG rules and WCAG 2.1 / APCA contrast thresholds before delivery.',
      'Inspect rendered pixels with render and look before signing off on HTML prototypes, icon sets, or slide decks.',
      'Never publish directly to shared Penpot or Figma files without explicit human approval.',
    ],
    duties: [visualQaReviewDuty()],
    kpis: [
      { metric: 'dtcg_token_validation_pass_rate', target: 1 },
      { metric: 'wcag_aa_contrast_pass_rate', target: 1 },
    ],
  })
}

/**
 * Compose a `design-systems-steward` charter draft with weekly DTCG token audits and SVG hygiene patrols.
 * @param input - preset id, persona page, authorized scopes, and optional schedule time zone.
 * @returns a fresh {@link CharterDraft} for the resident registry's approval flow.
 */
export function designSystemStewardCharter(input: DesignRoleTemplateInput): CharterDraft {
  const tz = input.timeZone ?? 'UTC'
  return designRoleCharter(input, {
    title: 'design-systems-steward',
    purpose: 'Steward shared W3C DTCG design tokens, color accessibility ratios, and vector icon asset standards.',
    accountabilities: [
      'Keep DTCG token trees free of unresolved aliases, cycles, and malformed values.',
      'Enforce WCAG 2.1 AA and APCA perceptual contrast minimums across every semantic token pair.',
      'Keep SVG icon sets compliant with viewBox, currentColor, and SVGO optimization standards.',
    ],
    duties: [designTokenAuditDuty(tz), assetHygienePatrolDuty(tz)],
    kpis: [
      { metric: 'dtcg_token_validation_pass_rate', target: 1 },
      { metric: 'svg_hygiene_pass_rate', target: 1 },
    ],
  })
}
