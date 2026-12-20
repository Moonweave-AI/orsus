/** Model-visible charter field schemas. */

import { ACTION_CLASSES, DUTY_KINDS, DUTY_OUTPUTS } from '@moonweaveai/orsus-experimental-resident'
import type { ParameterSchemaSpec } from '@moonweaveai/orsus-tools'

const text = { type: 'string' } as const
const integer = { type: 'integer' } as const
const number = { type: 'number' } as const
const boolean = { type: 'boolean' } as const
const requiredText = { ...text, required: true } as const
const requiredInteger = { ...integer, required: true } as const
const level = { ...requiredInteger, enum: [0, 1, 2, 3, 4] } as const

function object<const P extends ParameterSchemaSpec>(properties: P) {
  return { type: 'object', properties, additionalProperties: false } as const
}

const scope = object({
  kind: { ...requiredText, enum: ['space-page', 'project-object'] },
  id: requiredText,
})

const member = {
  oneOf: [
    object({ kind: { ...requiredText, const: 'human' }, principal: requiredText }),
    object({ kind: { ...requiredText, const: 'agent' }, resident: requiredText }),
  ],
} as const

const duty = object({
  id: requiredText,
  kind: { ...requiredText, enum: DUTY_KINDS },
  triggers: {
    type: 'array',
    required: true,
    items: object({
      kind: requiredText,
      config: { type: 'object', required: true, additionalProperties: true },
    }),
  },
  procedure: { required: true, oneOf: [text, object({ skill: requiredText })] },
  output: { ...requiredText, enum: DUTY_OUTPUTS },
  autonomy: level,
  topicKey: { ...object({ template: requiredText }), required: true },
  cooldownMs: requiredInteger,
  maxActivationsPerDay: requiredInteger,
  responseDeadlineMs: integer,
})

const fields = {
  role: object({ title: requiredText, roleId: text }),
  purpose: text,
  domains: { type: 'array', items: scope },
  accountabilities: { type: 'array', items: text },
  duties: { type: 'array', items: duty },
  autonomy: object(Object.fromEntries(ACTION_CLASSES.map(action => [action, level]))),
  budget: object({ dailyTokenLimit: integer, dailyCostLimitUsd: { type: 'number' } }),
  scopes: { type: 'array', items: object({
    scope: { ...scope, required: true },
    access: { ...requiredText, enum: ['read', 'write'] },
  }) },
  escalation: { type: 'array', items: member },
  quietHours: { type: 'array', items: object({ cron: requiredText, durationMinutes: requiredInteger, timeZone: text }) },
  presetId: text,
  personaPage: object({ spaceId: requiredText, pageId: requiredText }),
  kpis: { type: 'array', items: object({ metric: requiredText, target: { type: 'number' } }) },
} as const satisfies ParameterSchemaSpec

const environmentRequest = object({
  provider: text,
  providers: { type: 'array', items: text },
  profile: { ...text, enum: ['isolated', 'session'] },
  desktopProfile: { ...text, enum: ['gui', 'core'] },
  image: text,
  volumes: {
    type: 'array',
    items: object({ name: requiredText, mountPath: requiredText, readOnly: { ...boolean, required: true } }),
  },
  network: object({
    posture: { ...requiredText, enum: ['balanced', 'strict', 'disabled'] },
    policyId: text,
    allow: { type: 'array', items: text },
    deny: { type: 'array', items: text },
  }),
  resources: object({ cpus: number, memoryMiB: integer, gpus: integer }),
  idleSuspendMinutes: integer,
  destroyAfterDays: integer,
  guiIdleStopMinutes: integer,
})

const environment = object({
  mode: { ...requiredText, enum: ['own', 'project', 'host', 'ephemeral'] },
  profile: { ...text, enum: ['gui', 'core'] },
  persistentVolumes: boolean,
  autoFallbackToHost: boolean,
  request: environmentRequest,
})

/** Current applied charter returned to the model. */
export const READ_OUTPUT = object({
  ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, { ...value, required: true } as const])),
  environment,
  residentId: requiredText,
  revision: requiredInteger,
})

const plugin = object({ id: requiredText, permission: { ...requiredText, enum: ['read', 'ask', 'write'] } })

/** Parameters of the lifecycle tools. A `requestId` names the call so a retry is the same operation. */
export const LIFECYCLE_PARAMETERS = {
  create: {
    requestId: requiredText,
    name: requiredText,
    model: requiredText,
    systemPrompt: requiredText,
    plugins: { type: 'array', required: true, items: plugin },
  },
  configure: {
    requestId: requiredText,
    residentId: requiredText,
    expectedRevision: requiredInteger,
    name: text,
    model: text,
    systemPrompt: text,
    plugins: { type: 'array', items: plugin },
  },
  retire: { requestId: requiredText, residentId: requiredText },
  restore: { requestId: requiredText, residentId: requiredText },
} as const satisfies Record<string, ParameterSchemaSpec>

/** Result of a lifecycle tool: the service result as JSON. */
export const LIFECYCLE_OUTPUT = { type: 'object', additionalProperties: true } as const
