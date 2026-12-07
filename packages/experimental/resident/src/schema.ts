/**
 * Durable form of residents: record schemas and the `resident` storage domain.
 * The domain holds its tables in one unit because the charter amendment writes
 * a charter revision and the resident record in one transaction, and a
 * transaction cannot span domains.
 * @module @moonweaveai/orsus-experimental-resident/src/schema
 */

import { brandString } from '@moonweaveai/orsus-brand'
import { z } from 'zod'
import { SessionId } from '@moonweaveai/orsus-session'
import { defineDomain, domainTable } from '@moonweaveai/orsus-storage-domain'
import type { ExtractionId } from '@moonweaveai/orsus-experimental-memory'
import { extractionJobSchema, type ExtractionJob } from './episodes-schema.ts'
import { CharterProposalId } from './charter-proposal.ts'
import { pendingForgetRequestSchema, type PendingForgetRequest } from './memory-link.ts'
import type { OffboardingFenceOwner, ThreadFreezeRecord } from './controls-types.ts'
import type { ResidentThreadRecord } from './threads-types.ts'
import { threadFreezeSchema } from './controls-schema.ts'
import { residentThreadRecordSchema } from './threads-schema.ts'
import { ACTION_CLASSES, DUTY_KINDS, DUTY_OUTPUTS, DutyId, PLUGIN_PERMISSIONS, ResidentId, selectedPluginIds } from './types.ts'
import type {
  ActionClass, ApprovalRecord, AutonomyLevel, BudgetPolicy, Charter, CharterPatch, CronWindow, DutySpec, KpiBinding, MemberRef, PageRef,
  RoleRef, ScopeGrant, ScopeRef, SkillRef, TopicKeyRule, TriggerSpec,
} from './types.ts'

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch (_error: unknown) {
    // Intl throws RangeError for an unknown zone; the refinement reports it as invalid.
    return false
  }
}

const residentId = z.string().min(1).transform(value => ResidentId(value))
const epochMs = z.number().int().nonnegative()
const count = z.number().int().nonnegative()

const autonomyLevel: z.ZodType<AutonomyLevel> = z.union([
  z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4),
])

/** Schema of a stored {@link MemberRef}. */
export const memberRefSchema: z.ZodType<MemberRef> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const scopeRef: z.ZodType<ScopeRef> = z.object({
  kind: z.enum(['space-page', 'project-object']),
  id: z.string().min(1),
})

const scopeGrant: z.ZodType<ScopeGrant> = z.object({ scope: scopeRef, access: z.enum(['read', 'write']) })

const roleRef: z.ZodType<RoleRef> = z.object({ title: z.string().min(1), roleId: z.string().min(1).optional() })

const budgetPolicy: z.ZodType<BudgetPolicy> = z.object({
  dailyTokenLimit: count.optional(),
  dailyCostLimitUsd: z.number().nonnegative().optional(),
})

const cronWindow: z.ZodType<CronWindow> = z.object({
  cron: z.string().min(1),
  durationMinutes: z.number().int().min(1),
  timeZone: z.string().min(1).optional(),
})

const pageRef: z.ZodType<PageRef> = z.object({ spaceId: z.string().min(1), pageId: z.string().min(1) })

const kpiBinding: z.ZodType<KpiBinding> = z.object({
  metric: z.string().min(1),
  target: z.number().optional(),
})

const skillRef: z.ZodType<SkillRef> = z.object({ skill: z.string().min(1) })

const triggerSpec: z.ZodType<TriggerSpec> = z.object({
  kind: z.string().min(1),
  config: z.record(z.string(), z.json()),
})

const topicKeyRule: z.ZodType<TopicKeyRule> = z.object({ template: z.string().min(1) })

const dutySpec: z.ZodType<DutySpec> = z.object({
  id: z.string().min(1).transform(value => DutyId(value)),
  kind: z.enum(DUTY_KINDS),
  triggers: z.array(triggerSpec),
  procedure: z.union([skillRef, z.string().min(1)]),
  output: z.enum(DUTY_OUTPUTS),
  autonomy: autonomyLevel,
  topicKey: topicKeyRule,
  cooldownMs: count,
  maxActivationsPerDay: count,
  responseDeadlineMs: count.optional(),
})

const autonomyMatrix = z.object(
  Object.fromEntries(ACTION_CLASSES.map(action => [action, autonomyLevel])) as Record<ActionClass, typeof autonomyLevel>,
)

/** Validates capability selections stored by the resident and hiring domains. */
export const agentCapabilityConfigSchema = z.strictObject({
  model: z.string().trim().min(1),
  systemPrompt: z.string(),
  skills: z.array(z.string().min(1)),
  mcpServers: z.array(z.string().min(1)),
  plugins: z.array(z.string().min(1)),
  pluginPermissions: z.record(z.string(), z.enum(PLUGIN_PERMISSIONS)).optional(),
}).superRefine((config, refinement) => {
  const selected = new Set(selectedPluginIds(config))
  for (const id of Object.keys(config.pluginPermissions ?? {})) {
    if (selected.has(id)) continue
    refinement.addIssue({
      code: 'custom',
      path: ['pluginPermissions', id],
      message: `'${id}' is not a selected plugin; add it to plugins or mcpServers, or remove its permission`,
    })
  }
})

const environmentRequestSchema = z.strictObject({
  provider: z.string().min(1).optional(),
  providers: z.array(z.string().min(1)).optional(),
  profile: z.enum(['isolated', 'session']).optional(),
  desktopProfile: z.enum(['gui', 'core']).optional(),
  image: z.string().min(1).optional(),
  volumes: z.array(z.strictObject({ name: z.string().min(1), mountPath: z.string().min(1), readOnly: z.boolean() })).optional(),
  network: z.strictObject({
    posture: z.enum(['balanced', 'strict', 'disabled']),
    policyId: z.string().min(1).optional(),
    allow: z.array(z.string().min(1)).optional(),
    deny: z.array(z.string().min(1)).optional(),
  }).optional(),
  resources: z.strictObject({
    cpus: z.number().positive().optional(),
    memoryMiB: z.number().int().positive().optional(),
    gpus: z.number().int().min(0).optional(),
  }).optional(),
  idleSuspendMinutes: z.number().int().min(1).optional(),
  destroyAfterDays: z.number().int().min(1).optional(),
  guiIdleStopMinutes: z.number().int().min(1).optional(),
})

/** Stored charter `environment` section. */
export const environmentSectionSchema = z.strictObject({
  mode: z.enum(['own', 'project', 'host', 'ephemeral']),
  profile: z.enum(['gui', 'core']).optional(),
  persistentVolumes: z.boolean().optional(),
  autoFallbackToHost: z.boolean().optional(),
  request: environmentRequestSchema.optional(),
})

const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, 'expected HH:MM on a 24-hour clock')

const heartbeatWindow = z.strictObject({ start: clockTime, end: clockTime }).refine(
  window => window.start !== window.end,
  { message: 'a window must not start and end at the same time', path: ['end'] },
)

/** Stored charter `heartbeat` section. */
export const heartbeatSectionSchema = z.strictObject({
  intervalMinutes: z.number().int().min(1).optional(),
  jitterMinutes: z.number().int().min(0).optional(),
  timeZone: z.string().min(1).refine(isTimeZone, { message: 'expected an IANA time zone' }).optional(),
  activeHours: heartbeatWindow.optional(),
  quietHours: z.array(heartbeatWindow).max(8).optional(),
  checklist: z.array(z.string().trim().min(1).max(280)).max(24).optional(),
  idleBudgetShare: z.number().min(0).max(1).optional(),
}).refine(
  section => section.intervalMinutes === undefined || section.jitterMinutes === undefined
    || section.jitterMinutes < section.intervalMinutes,
  { message: 'jitterMinutes must be below intervalMinutes', path: ['jitterMinutes'] },
)

const charterFields = z.strictObject({
  heartbeat: heartbeatSectionSchema.optional(),
  environment: environmentSectionSchema.optional(),
  capabilities: agentCapabilityConfigSchema.optional(),
  role: roleRef.optional(),
  purpose: z.string(),
  domains: z.array(scopeRef),
  accountabilities: z.array(z.string()),
  duties: z.array(dutySpec),
  autonomy: autonomyMatrix,
  budget: budgetPolicy,
  scopes: z.array(scopeGrant),
  escalation: z.array(memberRefSchema),
  quietHours: z.array(cronWindow),
  presetId: z.string().min(1),
  personaPage: pageRef,
  kpis: z.array(kpiBinding),
})

/** Caller-supplied charter fields. An absent field keeps its current value. */
export const charterPatchSchema = charterFields.partial().transform((patch): CharterPatch =>
  Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)))

/** Validated, detached charter proposal input. */
export const charterProposalRequestSchema = z.strictObject({
  baseRevision: z.number().int().min(1),
  patch: charterPatchSchema,
  reason: z.string().trim().min(1),
})

/** Stored charter, one per revision. */
export const charterSchema: z.ZodType<Charter> = charterFields.extend({
  residentId,
  revision: z.number().int().min(1),
}).strip()

/** Stored human approval. */
export const approvalRecordSchema: z.ZodType<ApprovalRecord> = z.object({
  kind: z.literal('human'),
  principal: z.string().min(1),
  at: epochMs,
  requestId: z.string().min(1),
})

/** Stored resident record; its current charter is the revision record named by `charterRevision`. */
export const residentRecordSchema = z.object({
  id: residentId,
  name: z.string().min(1),
  state: z.enum(['probation', 'active', 'dormant', 'archived']),
  charterRevision: z.number().int().min(1),
  createdAt: epochMs,
  archivedAt: epochMs.optional(),
  selfSummary: z.string().trim().max(8000).refine(text => text === '' || text.split(/\s+/u).length <= 200).optional(),
  selfSummaryTrust: z.enum(['internal', 'untrusted']).optional(),
  archivedBy: approvalRecordSchema.optional(),
  reactivation: z.object({ approvedBy: approvalRecordSchema, reason: z.string().trim().min(1) }).optional(),
}).refine(
  record => (record.archivedAt !== undefined) === (record.state === 'archived'),
  { message: 'archivedAt must be present exactly when state is archived', path: ['archivedAt'] },
).refine(
  record => (record.archivedBy !== undefined) === (record.state === 'archived'),
  { message: 'archivedBy must be present exactly when state is archived', path: ['archivedBy'] },
)

/** One stored resident. */
export type ResidentRecord = z.infer<typeof residentRecordSchema>

/** Stored charter revision. Records are appended and never rewritten. */
const legacyCharterRevisionSchema = z.object({
  residentId,
  revision: z.number().int().min(1),
  charter: charterSchema,
  approvedBy: approvalRecordSchema.optional(),
  createdAt: epochMs,
})

/** Applied charter revision at its numbered key. */
export const appliedCharterRevisionSchema = legacyCharterRevisionSchema.extend({ state: z.literal('applied') }).refine(
  record => record.charter.residentId === record.residentId && record.charter.revision === record.revision,
  { message: 'charter must carry the record\'s resident id and revision', path: ['charter'] },
)

/** Draft at its independent proposal key. */
export const draftCharterRevisionSchema = z.strictObject({
  state: z.literal('draft'),
  id: z.string().min(1).transform(CharterProposalId),
  residentId,
  baseRevision: z.number().int().min(1),
  charter: charterSchema,
  reason: z.string().trim().min(1),
  proposer: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('agent'), residentId, sessionId: z.string().min(1).transform(SessionId) }),
    z.strictObject({ kind: z.literal('human'), principal: z.string().min(1) }),
  ]),
  createdAt: epochMs,
}).refine(
  draft => draft.charter.residentId === draft.residentId
    && (draft.proposer.kind === 'human' || draft.proposer.residentId === draft.residentId)
    && draft.charter.revision === draft.baseRevision + 1,
  { message: 'draft and proposer must match the resident and the candidate must follow the base revision' },
)

const charterRevisionRecordSchema = z.discriminatedUnion('state', [appliedCharterRevisionSchema, draftCharterRevisionSchema])

/** One stored charter revision or proposal. */
export type CharterRevisionRecord = z.infer<typeof charterRevisionRecordSchema>

/** Parse legacy rows into applied records under their existing keys. */
export const legacyCharterRevisionTableSchema = z.record(
  z.string(),
  legacyCharterRevisionSchema.transform(record => appliedCharterRevisionSchema.parse({ ...record, state: 'applied' })),
)

/**
 * Storage key of a charter revision.
 * @param id - owning resident.
 * @param revision - revision number, starting at 1.
 * @returns the key of that revision in the `charter_revisions` table.
 */
export function charterRevisionKey(id: ResidentId, revision: number): string {
  return `${id}:${revision}`
}

/**
 * The `resident` domain: `residents` keyed by resident id, append-only
 * `charter_revisions` keyed by {@link charterRevisionKey}, and
 * `resident_thread` keyed by the thread's Session id, pending forget requests keyed by resident and fact, and
 * `thread_freezes` keyed by the frozen thread's Session id.
 */
export const residentDomainSpec = defineDomain({
  name: 'resident',
  version: 6,
  tables: {
    residents: domainTable<ResidentId, ResidentRecord>(residentRecordSchema),
    admission_freezes: domainTable<ResidentId, string>(z.string().min(1)),
    offboarding_admission_fences: domainTable<ResidentId, OffboardingFenceOwner>(
      z.string().min(1).transform(value => brandString<OffboardingFenceOwner>(value)),
    ),
    charter_revisions: domainTable<string, CharterRevisionRecord>(charterRevisionRecordSchema),
    resident_thread: domainTable<SessionId, ResidentThreadRecord>(residentThreadRecordSchema),
    episode_extraction_jobs: domainTable<ExtractionId, ExtractionJob>(extractionJobSchema),
    pending_forget_requests: domainTable<string, PendingForgetRequest>(pendingForgetRequestSchema),
    thread_freezes: domainTable<SessionId, ThreadFreezeRecord>(threadFreezeSchema),
  },
})
