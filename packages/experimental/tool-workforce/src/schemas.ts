/** Model-visible parameter and result schemas of the workforce tools. */

import { OFFBOARDING_REASON_KINDS, REQUISITION_KINDS } from '@moonweaveai/dsh-experimental-workforce'

const text = { type: 'string' } as const
const requiredText = { ...text, required: true } as const

const scopeGrant = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scope: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: { kind: { ...requiredText, enum: ['space-page', 'project-object'] }, id: requiredText },
    },
    access: { ...requiredText, enum: ['read', 'write'] },
  },
} as const

/** Arguments of `workforce_draft_requisition`. */
export const DRAFT_PARAMETERS = {
  role: { ...requiredText, description: 'Role title the new resident will fill.' },
  circleId: { ...requiredText, description: 'Circle the resident joins.' },
  purpose: requiredText,
  accountabilities: { type: 'array', required: true, items: text },
  skills: { type: 'array', required: true, items: text },
  tools: { type: 'array', required: true, items: text },
  scopes: {
    type: 'array',
    required: true,
    items: scopeGrant,
    description: 'Access the resident needs. Each grant must be within your own charter scopes.',
  },
  kpis: {
    type: 'array',
    required: true,
    items: { type: 'object', additionalProperties: false, properties: { metric: requiredText, target: { type: 'number' } } },
  },
  budget: {
    type: 'object',
    required: true,
    additionalProperties: false,
    properties: { dailyCostLimitUsd: { type: 'number' }, dailyTokenLimit: { type: 'integer' } },
  },
  justification: { ...requiredText, description: 'Why existing members cannot take the work.' },
  kind: {
    ...requiredText,
    enum: REQUISITION_KINDS,
    description: 'standing needs the owner; temporary may be approved by the circle coordinator.',
  },
  expiresAt: {
    ...text,
    description: 'Temporary only: ISO 8601 UTC end of the engagement. '
      + 'Temporary requisitions are limited to read-only scopes, a short term, '
      + 'and a small daily cost limit; omit for standing.',
  },
  reviewer: { ...text, description: 'Resident id that reviews the new resident\'s work.' },
  signalId: { ...text, description: 'Signal from workforce_read that this requisition answers.' },
} as const

/** Result of `workforce_draft_requisition`. */
export const DRAFT_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: requiredText,
    state: requiredText,
    revision: { type: 'integer', required: true },
  },
} as const

/** Arguments of `workforce_propose_offboarding`. */
export const OFFBOARD_PARAMETERS = {
  residentId: { ...requiredText, description: 'Resident to offboard.' },
  kind: { ...requiredText, enum: OFFBOARDING_REASON_KINDS.filter(kind => kind !== 'other') },
  detail: { ...requiredText, description: 'Reason shown to the owner who decides.' },
} as const

/** Result of `workforce_propose_offboarding`. */
export const OFFBOARD_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: requiredText,
    residentId: requiredText,
    state: requiredText,
  },
} as const

/** Arguments of `workforce_read`. */
export const READ_PARAMETERS = {
  view: {
    ...requiredText,
    enum: ['requisitions', 'signals', 'record'],
    description: 'requisitions: newest first; signals: gaps and overloads awaiting a requisition; record: one resident\'s lifecycle.',
  },
  residentId: { ...text, description: 'Resident whose record to read; required for the record view.' },
} as const

/** Result of `workforce_read`. */
export const READ_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    trust: { ...requiredText, enum: ['untrusted-data'] },
    view: requiredText,
    total: { type: 'integer', required: true },
    truncated: { type: 'boolean', required: true },
    items: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
  },
} as const
