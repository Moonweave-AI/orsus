/**
 * Role and duty templates shipped by the systems pack, aligned with `@moonweaveai/cantilune-experimental-resident`
 * charter vocabulary (`ActionClass`, `AutonomyLevel`, `DutyKind`, `DutyOutput`, `DutySpec`).
 * @module @moonweaveai/cantilune-experimental-pack-systems/templates/roles
 */

import { brandString } from '@moonweaveai/cantilune-brand'
import type {
  ActionClass,
  AutonomyLevel,
  DutyId,
  DutyKind,
  DutyOutput,
  DutySpec,
  RoleRef,
  SkillRef,
  TopicKeyRule,
  TriggerSpec,
} from '@moonweaveai/cantilune-experimental-resident/types'
import type { SystemsSkillName } from '../skills.ts'

/** Template describing one systems-engineering resident role and its default autonomy matrix. */
export interface SystemsRoleTemplate {
  /** Stable kebab-case identifier of the role template. */
  readonly id: string
  /** Role title compatible with a resident charter's `role` field. */
  readonly role: RoleRef
  /** Concise charter summary of the role's responsibilities and boundaries. */
  readonly summary: string
  /** Bundled systems-pack skills associated with this role. */
  readonly skills: readonly SystemsSkillName[]
  /** Duty template ids recommended for this role. */
  readonly dutyTemplateIds: readonly string[]
  /** Default autonomy levels across the nine charter action classes (`merge-deploy` stays at approval level 2). */
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
}

/** Template describing one standing systems-engineering duty that materializes into a resident {@link DutySpec}. */
export interface SystemsDutyTemplate {
  /** Stable kebab-case identifier of the duty template. */
  readonly id: string
  /** Human-readable duty title. */
  readonly title: string
  /** Standing duty kind. */
  readonly kind: DutyKind
  /** Bundled skill reference governing the duty procedure. */
  readonly procedure: SkillRef
  /** Default trigger specifications for this duty. */
  readonly triggers: readonly TriggerSpec[]
  /** Delivery channel of the duty's output. */
  readonly output: DutyOutput
  /** Default per-duty autonomy ceiling. */
  readonly autonomy: AutonomyLevel
  /** Default topic key rule deriving the thread topic from a trigger payload. */
  readonly topicKey: TopicKeyRule
  /** Minimum cooldown between consecutive activations in milliseconds. */
  readonly cooldownMs: number
  /** Maximum activations permitted per day. */
  readonly maxActivationsPerDay: number
  /** Concise description of what this duty verifies or reports. */
  readonly summary: string
}

/** Built-in role templates shipped by the systems pack. */
export const SYSTEMS_ROLE_TEMPLATES: readonly SystemsRoleTemplate[] = [
  {
    id: 'systems-architect',
    role: { title: 'Systems & Distributed Systems Architect' },
    summary: 'Designs distributed services, authors diagram-backed architecture documents, and reviews OpenTofu/Terraform plans before deployment.',
    skills: ['architecture-design-doc', 'iac-plan-review'],
    dutyTemplateIds: ['iac-plan-review-patrol', 'architecture-design-review'],
    autonomy: {
      read: 4,
      'write-domain': 3,
      task: 3,
      'message-agent': 3,
      'message-human': 2,
      'external-send': 2,
      'merge-deploy': 2,
      spend: 1,
      workforce: 1,
    },
  },
  {
    id: 'site-reliability-engineer',
    role: { title: 'Site Reliability & Incident Engineer' },
    summary: 'Diagnoses distributed-systems incidents from OpenTelemetry traces, verifies workloads in ephemeral kind clusters, and gates risky infrastructure changes.',
    skills: ['trace-incident-analysis', 'kind-cluster-bringup', 'iac-plan-review'],
    dutyTemplateIds: ['trace-incident-triage', 'cluster-readiness-check', 'iac-plan-review-patrol'],
    autonomy: {
      read: 4,
      'write-domain': 3,
      task: 3,
      'message-agent': 3,
      'message-human': 2,
      'external-send': 2,
      'merge-deploy': 2,
      spend: 1,
      workforce: 1,
    },
  },
] as const

/** Built-in duty templates shipped by the systems pack. */
export const SYSTEMS_DUTY_TEMPLATES: readonly SystemsDutyTemplate[] = [
  {
    id: 'iac-plan-review-patrol',
    title: 'IaC plan safety review',
    kind: 'respond',
    procedure: { skill: 'iac-plan-review' },
    triggers: [{ kind: 'webhook', config: { source: 'ci-iac-plan' } }],
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'iac-plan:{{planId}}' },
    cooldownMs: 60_000,
    maxActivationsPerDay: 24,
    summary: 'Reviews Terraform/OpenTofu JSON execution plans for destructive replacements, wide-open ingress, IAM wildcards, missing encryption, and missing tags before human apply approval.',
  },
  {
    id: 'trace-incident-triage',
    title: 'Trace incident triage',
    kind: 'watch',
    procedure: { skill: 'trace-incident-analysis' },
    triggers: [{ kind: 'webhook', config: { source: 'otel-alert' } }],
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'incident:{{service}}:{{alertId}}' },
    cooldownMs: 300_000,
    maxActivationsPerDay: 20,
    summary: 'Analyzes OTLP JSON trace exports on error-rate or latency alerts to isolate root-cause failing spans, error cascades, and retry storms.',
  },
  {
    id: 'cluster-readiness-check',
    title: 'Ephemeral kind cluster verification',
    kind: 'patrol',
    procedure: { skill: 'kind-cluster-bringup' },
    triggers: [{ kind: 'schedule', config: { cron: '0 6 * * 1' } }],
    output: 'report-page',
    autonomy: 3,
    topicKey: { template: 'kind-readiness:{{week}}' },
    cooldownMs: 3_600_000,
    maxActivationsPerDay: 4,
    summary: 'Brings up an isolated local kind cluster inside the environment, validates Helm charts and OTel/Grafana telemetry pipelines, and tears the cluster down.',
  },
  {
    id: 'architecture-design-review',
    title: 'Architecture design doc review',
    kind: 'respond',
    procedure: { skill: 'architecture-design-doc' },
    triggers: [{ kind: 'space-event', config: { topic: 'design-doc' } }],
    output: 'report-page',
    autonomy: 2,
    topicKey: { template: 'design-doc:{{docId}}' },
    cooldownMs: 300_000,
    maxActivationsPerDay: 12,
    summary: 'Drafts or reviews architecture design documents with rendered topology and failure-flow diagrams verified via look.',
  },
] as const

/**
 * Look up a built-in systems role template by id.
 * @param id - role template id (for example `'systems-architect'`).
 * @returns the matching role template, or `undefined` when unknown.
 */
export function getSystemsRoleTemplate(id: string): SystemsRoleTemplate | undefined {
  return SYSTEMS_ROLE_TEMPLATES.find(template => template.id === id)
}

/**
 * Look up a built-in systems duty template by id.
 * @param id - duty template id (for example `'iac-plan-review-patrol'`).
 * @returns the matching duty template, or `undefined` when unknown.
 */
export function getSystemsDutyTemplate(id: string): SystemsDutyTemplate | undefined {
  return SYSTEMS_DUTY_TEMPLATES.find(template => template.id === id)
}

/**
 * Materialize a {@link SystemsDutyTemplate} into a resident {@link DutySpec} with a branded {@link DutyId}.
 * @param template - source duty template.
 * @param overrides - optional duty id, trigger list, or autonomy level overrides.
 * @param overrides.id - custom duty id string; defaults to `template.id`.
 * @param overrides.triggers - custom triggers replacing the template defaults.
 * @param overrides.autonomy - custom autonomy ceiling replacing the template default.
 * @returns a charter-ready {@link DutySpec}.
 */
export function buildSystemsDutySpec(
  template: SystemsDutyTemplate,
  overrides?: {
    readonly id?: string | undefined
    readonly triggers?: readonly TriggerSpec[] | undefined
    readonly autonomy?: AutonomyLevel | undefined
  },
): DutySpec {
  return {
    id: brandString<DutyId>(overrides?.id ?? template.id),
    kind: template.kind,
    triggers: overrides?.triggers ?? template.triggers,
    procedure: template.procedure,
    output: template.output,
    autonomy: overrides?.autonomy ?? template.autonomy,
    topicKey: template.topicKey,
    cooldownMs: template.cooldownMs,
    maxActivationsPerDay: template.maxActivationsPerDay,
  }
}
