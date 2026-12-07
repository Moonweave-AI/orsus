/** Project business commands delegate to their existing authorized, durable owners. */
import type { InferArgs, ToolRunContext } from '@moonweaveai/cantilune-tools'
import { assertNever } from '@moonweaveai/cantilune-util-values'
import type { JsonValue } from '@moonweaveai/cantilune-util-values'
import { parameters } from './parameters.ts'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { HarnessError } from '@moonweaveai/cantilune-llm'
import { brandString } from '@moonweaveai/cantilune-brand'

/** Closed command alternatives retain each owning operation's strict argument schema. */
export const projectCommandParameters = {
  command: { required: true, oneOf: [
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['project'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.projectApply, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['plan'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.projectPlan, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['task'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.taskApply, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['task_plan'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.taskPlan, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['transition'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.taskTransition, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['dispatch'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.agentDispatch, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['artifact'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.artifactSubmit, required: true } } },
    { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['execution'], required: true }, arguments: { type: 'object', additionalProperties: false, properties: parameters.projectRun, required: true } } },
  ] },
} as const

/**
 * Dispatch through the existing tool pipeline, preserving named policies and nested execution identity.
 * @param agent - Exact owning Agent.
 * @param args - Validated business command.
 * @param exec - Enclosing tool execution and cancellation.
 * @returns Owner result with its request identity; multiple commands are not atomic.
 */
export async function executeProjectCommand(agent: Agent,
  args: InferArgs<typeof projectCommandParameters>, exec: ToolRunContext): Promise<JsonValue> {
  exec.signal.throwIfAborted()
  const command = args.command
  let name: string
  switch (command.kind) {
    case 'project': name = 'canti_project_apply'; break
    case 'plan': name = 'canti_project_plan'; break
    case 'task': name = 'canti_task_apply'; break
    case 'task_plan': name = 'canti_task_plan'; break
    case 'transition': name = 'canti_task_transition'; break
    case 'dispatch': name = 'canti_agent_dispatch'; break
    case 'artifact': name = 'canti_artifact_submit'; break
    case 'execution': name = 'canti_project_run'; break
    default: return assertNever(command)
  }
  const result = await dispatchProjectOperation(agent, name, command.arguments, exec)
  return { operation: command.kind, requestId: command.arguments.requestId, result }
}

/** Dispatch an alias through the target capability's complete policy pipeline.
 * @param agent - Exact owning Agent.
 * @param name - Installed native capability name.
 * @param arguments_ - Validated target arguments.
 * @param exec - Parent execution identity and cancellation.
 * @returns Target result after its policies and output projection.
 */
export async function dispatchProjectOperation(agent: Agent, name: string, arguments_: object,
  exec: ToolRunContext): Promise<JsonValue> {
  const runtime = agent.ctx.get('tools')
  if (runtime === undefined) throw new HarnessError('The tool runtime is unavailable', 'UNAVAILABLE')
  const result = await runtime.execute({ agent, name, arguments: arguments_,
    callId: brandString<ToolRunContext['callId']>(`${exec.callId}:project-command`),
    rootCallId: exec.rootCallId, parent: exec.token, signal: exec.signal })
  for (const context of result.additionalContexts ?? []) exec.deferContext(context)
  if (result.isError) throw new HarnessError(result.error.message, result.error.info?.code ?? 'PROJECT_COMMAND_FAILED', { cause: result.error })
  if (result.concludesTurn) exec.concludeTurn()
  return result.value
}
