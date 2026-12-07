/**
 * Operation catalog of the `canti_*` tools: the authority kind and autonomy action class of every operation, the
 * classifier that gives them to the autonomy gate, and the audit entry each operation produces.
 * @module dsh-cantilune-tools/catalog
 */

import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { cantiluneToolGroups } from './tool-groups.ts'

/**
 * Authority class of an operation. `routine` is reversible and always allowed; `sensitive` asks a person unless the
 * agent's autonomy is Full; `never` is refused before any autonomy level applies.
 */
export type OperationKind = 'routine' | 'sensitive' | 'never'

/** Autonomy action classes the catalog assigns; the names match the resident `ActionClass` values. */
export type CatalogActionClass = 'read' | 'write-domain' | 'task' | 'message-agent' | 'external-send' | 'workforce' | 'spend'

/** Kind and action class of one operation. */
export interface OperationClass {
  readonly kind: OperationKind
  readonly actionClass: CatalogActionClass
}

/** One catalog row: the tool argument that selects the operation, and the class of each selected value. */
interface OperationRow {
  /** Argument naming the operation, or undefined when the tool has exactly one operation. */
  readonly selector: string | undefined
  /** Class by selector value; the `*` entry applies to every other value. */
  readonly operations: Readonly<Record<string, OperationClass>>
}

const routine: OperationClass = { kind: 'routine', actionClass: 'write-domain' }
const routineTask: OperationClass = { kind: 'routine', actionClass: 'task' }
const sensitiveAgent: OperationClass = { kind: 'sensitive', actionClass: 'message-agent' }
const sensitiveMachine: OperationClass = { kind: 'sensitive', actionClass: 'external-send' }
const neverSpend: OperationClass = { kind: 'never', actionClass: 'spend' }
const neverSecret: OperationClass = { kind: 'never', actionClass: 'read' }
const neverSelfApproval: OperationClass = { kind: 'never', actionClass: 'task' }
const neverSelfEscalation: OperationClass = { kind: 'never', actionClass: 'workforce' }

/** Security invariants no approval or autonomy level lifts: spending, secret values, self-approval, and self-escalation. */
const NEVER_OPERATIONS: Readonly<Record<string, OperationClass>> = {
  spend: neverSpend, set_budget: neverSpend, change_budget: neverSpend,
  read_secret: neverSecret, reveal_secret: neverSecret,
  approve_own_request: neverSelfApproval, approve_own: neverSelfApproval,
  grant_permissions: neverSelfEscalation, raise_permissions: neverSelfEscalation, escalate_self: neverSelfEscalation,
}

/** Operations of the mutating tools by tool name. Query and observe tools are reads and have no row. */
export const OPERATION_CATALOG: Readonly<Record<string, OperationRow>> = {
  canti_space_apply: { selector: 'action', operations: { ...NEVER_OPERATIONS, '*': routine } },
  canti_team_apply: { selector: 'action', operations: { ...NEVER_OPERATIONS, create: { kind: 'sensitive', actionClass: 'workforce' } } },
  canti_project_apply: { selector: 'action', operations: { '*': routine } },
  canti_project_plan: { selector: 'action', operations: { '*': routine } },
  canti_project_run: { selector: 'action', operations: { start: sensitiveAgent, '*': routine } },
  canti_content_edit: { selector: 'action', operations: { '*': routine } },
  canti_content_organize: { selector: 'action', operations: {
    file_move: sensitiveMachine, file_copy: sensitiveMachine, file_trash: sensitiveMachine, '*': routine } },
  data_change_apply: { selector: undefined, operations: { '*': routine } },
  canti_task_apply: { selector: 'action', operations: { '*': routineTask } },
  canti_task_plan: { selector: 'action', operations: { '*': routineTask } },
  canti_task_transition: { selector: 'transition', operations: { '*': routineTask } },
  canti_review_request: { selector: undefined, operations: { '*': routineTask } },
  project_review_request: { selector: undefined, operations: { '*': routineTask } },
  canti_review_decide: { selector: 'decision', operations: { ...NEVER_OPERATIONS, '*': routineTask } },
  canti_agent_dispatch: { selector: undefined, operations: { '*': sensitiveAgent } },
  canti_agent_control: { selector: 'action', operations: {
    ...NEVER_OPERATIONS, resume_if_supported: sensitiveAgent, retry: sensitiveAgent, '*': routineTask } },
  canti_artifact_submit: { selector: undefined, operations: { '*': routineTask } },
  project_command: { selector: undefined, operations: { '*': routine } },
  canti_activity_undo: { selector: undefined, operations: { '*': routine } },
}

/** Tools whose rows the owning service records itself, so the tool wrapper writes none. */
const SELF_RECORDING: ReadonlySet<string> = new Set(['canti_activity_undo'])

/** An operation selected by one tool call. */
export interface CatalogOperation extends OperationClass {
  /** Stable name: the tool, plus its selector value when the tool has several operations. */
  readonly operation: string
}

/**
 * Select the operation of one call.
 * @param tool - registered tool name.
 * @param args - parsed tool arguments.
 * @param catalog - rows to look up; tests pass their own, production uses {@link OPERATION_CATALOG}.
 * @returns the operation, or undefined when the tool is a read or the selector value has no row.
 */
export function selectOperation(tool: string, args: Readonly<Record<string, JsonValue>>,
  catalog: Readonly<Record<string, OperationRow>> = OPERATION_CATALOG): CatalogOperation | undefined {
  const row = Object.hasOwn(catalog, tool) ? catalog[tool] : undefined
  if (row === undefined) return undefined
  const value = row.selector === undefined ? undefined : args[row.selector]
  const selected = typeof value === 'string' ? value : undefined
  const found = (selected !== undefined && Object.hasOwn(row.operations, selected) ? row.operations[selected] : undefined)
    ?? (Object.hasOwn(row.operations, '*') ? row.operations['*'] : undefined)
  if (found === undefined) return undefined
  return { ...found, operation: selected === undefined ? tool : `${tool}.${selected}` }
}

/**
 * Whether the tool wrapper records the audit row of this tool; false when the owning service records it.
 * @param tool - canonical tool name.
 * @returns true when the wrapper records the audit row.
 */
export function auditedByWrapper(tool: string): boolean {
  return !SELF_RECORDING.has(tool)
}

/** What a classifier decides for one call: an action class, or a refusal no autonomy level can override. */
export type CatalogClassification =
  | { readonly kind: 'class'; readonly actionClass: CatalogActionClass }
  | { readonly kind: 'scope-violation'; readonly actionClass: CatalogActionClass; readonly reason: string }

const ALL_TOOLS: ReadonlySet<string> = new Set(Object.values(cantiluneToolGroups).flat())

/**
 * Classify one `canti_*`, project, or data tool call for the autonomy gate. Reads are `read`; a `never` operation is
 * a scope violation, so it is refused whatever the agent's level.
 * @param call - tool name and parsed arguments, as the autonomy classifier receives them.
 * @param catalog - rows to look up; tests pass their own.
 * @returns the classification, or undefined for a tool this catalog does not own.
 */
export function classifyCantiluneCall(call: { readonly toolName: string; readonly input: unknown },
  catalog: Readonly<Record<string, OperationRow>> = OPERATION_CATALOG): CatalogClassification | undefined {
  if (!ALL_TOOLS.has(call.toolName) && !Object.hasOwn(catalog, call.toolName)) return undefined
  const args = typeof call.input === 'object' && call.input !== null && !Array.isArray(call.input)
    ? call.input as Readonly<Record<string, JsonValue>> : {}
  const operation = selectOperation(call.toolName, args, catalog)
  if (operation === undefined) return { kind: 'class', actionClass: Object.hasOwn(catalog, call.toolName) ? 'write-domain' : 'read' }
  if (operation.kind === 'never') {
    return { kind: 'scope-violation', actionClass: operation.actionClass, reason: `${operation.operation} is never allowed to an agent.` }
  }
  return { kind: 'class', actionClass: operation.actionClass }
}

/** One executed catalog operation, handed to the Host that owns the audit ledger. */
export interface OperationAuditEntry extends CatalogOperation {
  readonly tool: string
  /**
   * `applied` when the owning service committed the operation; `failed` when it threw; `refused` when a `never`
   * operation was stopped before the service ran.
   */
  readonly outcome: 'applied' | 'failed' | 'refused'
  /** Session tool call that issued the operation; the Session event log holds its arguments. */
  readonly origin: { readonly kind: 'session-tool-call'; readonly sessionId: string; readonly toolCallId: string }
  readonly args: Readonly<Record<string, JsonValue>>
  /** Result of an applied operation. */
  readonly value?: JsonValue
  /** Thrown failure of a failed operation. */
  readonly error?: unknown
}

/** Thrown instead of running an operation the catalog marks `never`; the audit row of the refusal is written first. */
export class NeverOperationError extends Error {
  /** @param operation - catalog operation name, such as `canti_team_apply.grant_permissions`. */
  constructor(readonly operation: string) {
    super(`${operation} is never allowed to an agent.`)
    this.name = 'NeverOperationError'
  }
}

/** Where a Host records catalog operations. */
export interface CantiluneOperationAudit {
  /**
   * Write exactly one audit row for one operation.
   * @param entry - the executed operation.
   */
  record(entry: OperationAuditEntry): Promise<void>
  /**
   * Report an audit write that failed after the operation had already run; the operation's own result stands.
   * @param error - the failed write.
   * @param entry - the operation that has no audit row.
   */
  failed(error: unknown, entry: OperationAuditEntry): void
}
