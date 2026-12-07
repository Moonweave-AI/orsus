/**
 * Reusable finance resident role and standing duty templates compatible with `@moonweaveai/cantilune-experimental-resident`.
 * Every template is strictly research and analysis only: zero trading, order placement, payment, or transfer privileges.
 * @module @moonweaveai/cantilune-experimental-pack-finance/templates
 */

import { DutyId, type DutySpec, type RoleRef, type SkillRef } from '@moonweaveai/cantilune-experimental-resident/types'
import type { FinanceAdapterId } from './config.ts'

/** Role template descriptor shipped by the finance pack. */
export interface FinanceRoleTemplate {
  /** Stable kebab-case role template identifier. */
  readonly id: string
  /** Resident role title metadata. */
  readonly role: RoleRef
  /** Research-only scope summary. */
  readonly summary: string
  /** Bundled finance skills attached to this role. */
  readonly skills: readonly SkillRef[]
  /** Read-only point-in-time market-data adapters used by this role. */
  readonly adapters: readonly FinanceAdapterId[]
  /** Verifier ids expected in this role's evidence workflow. */
  readonly verifiers: readonly string[]
  /** Explicit statement of permanently prohibited never-class actions. */
  readonly prohibitedActions: readonly ('trade' | 'payment' | 'transfer')[]
}

/** Standing duty template descriptor compatible with resident charters. */
export interface FinanceDutyTemplate {
  /** Stable kebab-case duty template identifier. */
  readonly id: string
  /** Matching {@link FinanceRoleTemplate.id}. */
  readonly roleTemplateId: string
  /** Standing duty definition compatible with `@moonweaveai/cantilune-experimental-resident`. */
  readonly duty: DutySpec
}

const PROHIBITED: readonly ('trade' | 'payment' | 'transfer')[] = Object.freeze(['trade', 'payment', 'transfer'])

const ROLE_TEMPLATES: readonly FinanceRoleTemplate[] = [
  {
    id: 'equity-analyst',
    role: { title: 'Equity Research Analyst' },
    summary: 'Performs point-in-time fundamental teardowns and earnings briefs from SEC EDGAR filings/XBRL, China A-share and Hong Kong disclosures, and FRED macro context, linking every reported number to evidence sources. Never executes trades, payments, or transfers.',
    skills: [{ skill: 'company-teardown-filings' }, { skill: 'earnings-brief' }],
    adapters: ['sec-edgar', 'fred', 'akshare-baostock', 'tushare', 'polygon'],
    verifiers: ['data', 'executable'],
    prohibitedActions: PROHIBITED,
  },
  {
    id: 'quant-researcher',
    role: { title: 'Quantitative Factor Researcher' },
    summary: 'Designs and audits point-in-time factor pipelines in Qlib, vectorbt, LEAN, OpenBB, and pandas-ta, enforcing strict asOf cutoffs and verifying lookahead, survivorship, and transaction/slippage/borrow costs through finance-backtest and data verifiers. Never executes live orders or money movement.',
    skills: [{ skill: 'factor-research-leakage' }],
    adapters: ['sec-edgar', 'fred', 'akshare-baostock', 'tushare', 'polygon', 'databento', 'ccxt-public'],
    verifiers: ['finance-backtest', 'data', 'executable'],
    prohibitedActions: PROHIBITED,
  },
  {
    id: 'risk-analyst',
    role: { title: 'Portfolio Risk Analyst' },
    summary: 'Produces read-only portfolio risk reports covering factor exposures, drawdown, VaR/CVaR, concentration, liquidity, and macro stress scenarios backed by point-in-time market data and evidence hashes. Never executes trades, hedges, payments, or fund transfers.',
    skills: [{ skill: 'portfolio-risk-report' }],
    adapters: ['fred', 'akshare-baostock', 'polygon', 'databento', 'ccxt-public'],
    verifiers: ['finance-backtest', 'data'],
    prohibitedActions: PROHIBITED,
  },
]

/** Canonical finance research role templates (zero trading or money movement). */
export const FINANCE_ROLE_TEMPLATES: readonly FinanceRoleTemplate[] = Object.freeze(ROLE_TEMPLATES)

/** Canonical standing finance duty templates (strictly read-only reporting and verification). */
export const FINANCE_DUTY_TEMPLATES: readonly FinanceDutyTemplate[] = Object.freeze([
  Object.freeze({
    id: 'earnings-brief-watch',
    roleTemplateId: 'equity-analyst',
    duty: Object.freeze({
      id: DutyId('finance-earnings-brief-watch'),
      kind: 'patrol',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 7 * * 1-5' } }]),
      procedure: Object.freeze({ skill: 'earnings-brief' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'finance:earnings-brief:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
  Object.freeze({
    id: 'factor-validity-audit',
    roleTemplateId: 'quant-researcher',
    duty: Object.freeze({
      id: DutyId('finance-factor-validity-audit'),
      kind: 'steward',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 6 * * 1' } }]),
      procedure: Object.freeze({ skill: 'factor-research-leakage' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'finance:factor-audit:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 4,
    }),
  }),
  Object.freeze({
    id: 'portfolio-risk-digest',
    roleTemplateId: 'risk-analyst',
    duty: Object.freeze({
      id: DutyId('finance-portfolio-risk-digest'),
      kind: 'routine',
      triggers: Object.freeze([{ kind: 'schedule', config: { cron: '0 18 * * 1-5' } }]),
      procedure: Object.freeze({ skill: 'portfolio-risk-report' }),
      output: 'report-page',
      autonomy: 3,
      topicKey: Object.freeze({ template: 'finance:risk-digest:{{date}}' }),
      cooldownMs: 3_600_000,
      maxActivationsPerDay: 2,
    }),
  }),
])

/**
 * Return the finance pack's research-only role templates.
 * @returns immutable list of finance role templates.
 */
export function createFinanceRoleTemplates(): readonly FinanceRoleTemplate[] {
  return FINANCE_ROLE_TEMPLATES
}

/**
 * Return the finance pack's standing research-only duty templates.
 * @returns immutable list of finance duty templates.
 */
export function createFinanceDutyTemplates(): readonly FinanceDutyTemplate[] {
  return FINANCE_DUTY_TEMPLATES
}
