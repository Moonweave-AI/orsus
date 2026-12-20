/** Scoped model-facing tools for the opt-in Agent Teams runtime. */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type { Agent } from '@moonweaveai/orsus-agent'
import { TeamTaskId } from '@moonweaveai/orsus-experimental-agent-team'
import type { ResolvedOrgResident, ResolvedSessionSwarmMode, SwarmWaveTaskInput, TeamMemberView } from '@moonweaveai/orsus-experimental-agent-team'
import { defineTool } from '@moonweaveai/orsus-tools'
import type { InferValue, ToolDefinition, ValueSchemaSpec } from '@moonweaveai/orsus-tools'

/** Cordis plugin name. */
export const name = 'tool-agent-team'
/** Services required by the Team tool plugin. */
export const inject = ['agents', 'agentTeams', 'tools', 'systemPrompt']

const PLUGIN_ID = '@moonweaveai/orsus-experimental-tool-agent-team'

/** Tool routing configuration. */
export interface Config {
  /** Register `interrupt_agent` and its policy guidance. Defaults to true; false leaves the domain API available. */
  readonly interrupt?: boolean
  /** Continuable-subagent provider used for fresh teammates. */
  readonly freshProvider?: string
  /** Continuable-subagent provider used for completed-prefix fork teammates. */
  readonly forkProvider?: string
}

/** Loader schema for the opt-in Team tool plugin. */
export const Config: z<Config> = z.object({
  interrupt: z.boolean().default(true),
  freshProvider: z.string().default('spawn'),
  forkProvider: z.string().default('fork'),
})

/** Model-facing collaboration guidance shared by Lead and teammates. */
function teamPolicy(
  interrupt: boolean,
  orgResidents: readonly ResolvedOrgResident[] = [],
  leadOrg?: ResolvedOrgResident,
  swarmMode?: ResolvedSessionSwarmMode,
): string {
  const base = `Agent Teams is available in this session

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Prefer read/edit/write for file changes. If a file operation returns FS_STALE_VERSION, read the current file, rebase your intended change onto the new content, and retry. Bash, formatters, code generators, and scripts are not fully protected by the filesystem version guard; coordinate them explicitly and have the Lead review the final diff and run tests.

Use the target returned by spawn_teammate or list_agents — or an active Org Resident's exact display name (e.g. "test role B"), slug, or resident_id — for send_message${interrupt ? ' and interrupt_agent' : ''}, or as owner when assigning or filtering shared tasks. When the Lead calls send_message targeting an active Org Resident that has not been spawned in this Team yet, the runtime automatically spawns that Org Resident teammate and delivers the prompt immediately. send_message steers a running target at its nearest step boundary and starts or resumes an inactive target. inactive means no turn is executing; it does not describe task completion, success, failure, or waiting for other agents. provisioning means member creation is in progress; failed means member creation failed. A peer message starts with its sender name. A successful send does not mean the recipient has processed it. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. Before wait_agent, use list_agents and make sure another required member is running or provisioning; use send_message first when the required member is inactive. wait_agent observes only changes after that call starts, never wakes a member, and returns noProgress immediately when no other member can produce a change. Re-list after wakeup or timeout. The Lead must wait for required teammates before giving the final answer.

For structured multi-agent orchestration, prefer dispatch_swarm_wave to fan out a parallel DAG of scoped worker subtasks, handoff_teammate to transfer work with a compressed ContextPacket instead of raw history, and record_team_insight / query_team_memory to share verified facts, decisions, artifacts, and risks through the shared blackboard.`

  const delegatableResidents = leadOrg === undefined
    ? orgResidents
    : orgResidents.filter(resident => resident.residentId !== leadOrg.residentId)

  const swarmDirective = swarmMode?.enabled === true
    ? (() => {
      const selected = swarmMode.selectedAgentIds.length > 0
        ? delegatableResidents.filter(resident => swarmMode.selectedAgentIds.includes(resident.residentId))
        : swarmMode.teamId !== undefined
          ? delegatableResidents.filter(resident => resident.teamId === swarmMode.teamId)
          : delegatableResidents
      const crewSummary = selected.length > 0
        ? selected.map(resident => `${resident.displayName} (resident_id="${resident.residentId}"${resident.roleTitle === undefined ? '' : `, role="${resident.roleTitle}"`})`).join(', ')
        : 'distinct specialized workers'
      const rule = selected.length > 0
        ? 'Delegate directly to the listed OTHER Org Resident agents by passing their resident_id and display_name, or spawn distinct specialized workers. Never spawn yourself or reuse your own resident_id / display_name.'
        : 'Spawn distinct specialized worker teammates with concise role names (never spawn yourself or reuse your own resident_id / display_name).'
      return `\n\n[Active Swarm Mode · Crew: ${crewSummary}]\nSwarm Mode is enabled for this session. Coordinate multi-step or multi-faceted requests as a multi-agent swarm using dispatch_swarm_wave, handoff_teammate, and record_team_insight. ${rule}`
    })()
    : ''

  if (delegatableResidents.length === 0 && leadOrg === undefined) return `${base}${swarmDirective}`

  const leadNote = leadOrg === undefined
    ? 'The Team Lead is the coordinator and must only spawn OTHER Org teammates or specialized workers (never spawning itself).'
    : `The Team Lead (${leadOrg.displayName}, resident_id="${leadOrg.residentId}") is the coordinator and must only spawn OTHER Org teammates or specialized workers (never spawning itself or reusing its own resident_id / display_name).`

  if (delegatableResidents.length === 0) {
    return `${base}

${leadNote}${swarmDirective}`
  }

  const rosterLines = delegatableResidents.map((resident) => {
    const parts = [
      `resident_id="${resident.residentId}"`,
      `name="${resident.displayName}"`,
      resident.roleTitle !== undefined ? `role="${resident.roleTitle}"` : '',
      resident.teamName !== undefined ? `team="${resident.teamName}"` : '',
      resident.model !== undefined ? `model="${resident.model}"` : '',
    ].filter(part => part.length > 0)
    return `- ${parts.join(', ')}`
  })

  return `${base}

${leadNote}
Active Org Resident teammates available for delegation (delegate to these OTHER canonical Org agents first by passing resident_id and display_name to spawn_teammate or dispatch_swarm_wave):
${rosterLines.join('\n')}${swarmDirective}`
}

const ACTIVE_WAIT_STATUSES: ReadonlySet<TeamMemberView['status']> = new Set(['running', 'provisioning'])
const NO_ACTIVE_PEER_MESSAGE = 'No other Team member is running or provisioning. wait_agent cannot make progress or wake inactive teammates. Re-list with list_agents and team_task_list, then use send_message to wake each required inactive teammate before waiting again.'

/**
 * One model-facing roster row. The Lead pseudo-row omits the
 * teammate-only provisioning fields, so only identity, role, status, and
 * diagnostics are required.
 */
const MEMBER_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    target: { type: 'string', required: true },
    role: { type: 'string', required: true, enum: ['lead', 'teammate'] },
    status: { type: 'string', required: true, enum: ['running', 'inactive', 'provisioning', 'failed'] },
    description: { type: 'string' },
    provider: { type: 'string' },
    context: { type: 'string', enum: ['fresh', 'fork'] },
    model: { type: 'string' },
    residentId: { type: 'string' },
    displayName: { type: 'string' },
    roleTitle: { type: 'string' },
    teamId: { type: 'string' },
    teamName: { type: 'string' },
    ownerId: { type: 'string' },
    avatarSeed: { type: 'string' },
    diagnostics: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

/** Expose the member name as its model-facing target. */
function modelMember(member: TeamMemberView): InferValue<typeof MEMBER_VIEW_SCHEMA> {
  const { id: _id, name, ...details } = member
  return { target: name, ...details }
}

/** One shared task, matching the public `TeamTaskView`. */
const TASK_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    revision: { type: 'integer', required: true },
    subject: { type: 'string', required: true },
    description: { type: 'string', required: true },
    status: { type: 'string', required: true, enum: ['pending', 'in_progress', 'completed', 'deleted'] },
    ownerName: { type: 'string' },
    blockedBy: { type: 'array', required: true, items: { type: 'string' } },
    writeScopes: { type: 'array', required: true, items: { type: 'string' } },
    ready: { type: 'boolean', required: true },
    writeScopeWarnings: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

const CONTEXT_PACKET_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    objective: { type: 'string', required: true },
    constraints: { type: 'array', required: true, items: { type: 'string' } },
    keyFacts: { type: 'array', required: true, items: { type: 'string' } },
    artifactPaths: { type: 'array', required: true, items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
    tokenBudget: { type: 'integer', required: true },
    compressionRatio: { type: 'number', required: true },
    droppedNoiseSummary: { type: 'string' },
  },
} as const

const WAVE_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    label: { type: 'string', required: true },
    status: { type: 'string', required: true, enum: ['queued', 'running', 'completed', 'failed'] },
    taskIds: { type: 'array', required: true, items: { type: 'string' } },
    memberNames: { type: 'array', required: true, items: { type: 'string' } },
    parentAgent: { type: 'string', required: true },
    startedAt: { type: 'integer', required: true },
    endedAt: { type: 'integer' },
    summary: { type: 'string' },
  },
} as const

const DISPATCH_WAVE_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    wave: { ...WAVE_VIEW_SCHEMA, required: true },
    tasks: { type: 'array', required: true, items: TASK_VIEW_SCHEMA },
    taskMappings: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          localId: { type: 'string', required: true },
          taskId: { type: 'string', required: true },
        },
      },
    },
    spawnedMembers: { type: 'array', required: true, items: MEMBER_VIEW_SCHEMA },
    blockedTaskIds: { type: 'array', required: true, items: { type: 'string' } },
    synthesisSummary: { type: 'string', required: true },
  },
} as const

const HANDOFF_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    delivered: { type: 'boolean', required: true, const: true },
    handoff: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        id: { type: 'string', required: true },
        fromAgent: { type: 'string', required: true },
        toAgent: { type: 'string', required: true },
        timestamp: { type: 'integer', required: true },
        packet: { ...CONTEXT_PACKET_SCHEMA, required: true },
        taskId: { type: 'string' },
      },
    },
  },
} as const

const INSIGHT_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    key: { type: 'string', required: true },
    kind: { type: 'string', required: true, enum: ['fact', 'decision', 'artifact', 'risk'] },
    summary: { type: 'string', required: true },
    authorAgent: { type: 'string', required: true },
    confidence: { type: 'number', required: true },
    tags: { type: 'array', required: true, items: { type: 'string' } },
    linksTo: { type: 'array', required: true, items: { type: 'string' } },
    timestamp: { type: 'integer', required: true },
    revision: { type: 'integer', required: true },
  },
} as const

const MEMORY_QUERY_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    insights: { type: 'array', required: true, items: INSIGHT_VIEW_SCHEMA },
  },
} as const

const SPAWN_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    member: { ...MEMBER_VIEW_SCHEMA, required: true },
  },
} as const

const MEMBER_LIST_VALUE_SCHEMA = { type: 'array', items: MEMBER_VIEW_SCHEMA } as const

const SEND_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sent: { type: 'boolean', required: true, const: true },
  },
} as const

/** `noProgress` is present only on the model-only shortcut that skips the wait. */
const WAIT_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    timedOut: { type: 'boolean', required: true },
    noProgress: {
      type: 'object',
      additionalProperties: false,
      properties: {
        reason: { type: 'string', required: true, const: 'no-active-peer' },
        message: { type: 'string', required: true },
      },
    },
  },
} as const

const INTERRUPT_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    previousStatus: { type: 'string', required: true, enum: ['running', 'inactive'] },
  },
} as const

const TASK_LIST_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tasks: { type: 'array', required: true, items: TASK_VIEW_SCHEMA },
    nextCursor: { type: 'integer' },
  },
} as const

/**
 * Declare one canonical output schema with compact model-facing JSON. Every
 * Team result is a fixed record, so the declared schema is what makes the
 * compiler check `execute` against the value the model is promised.
 * @param schema - canonical value schema for one tool.
 * @returns the `output` declaration accepted by {@link defineTool}.
 */
function jsonOutput<const S extends ValueSchemaSpec>(schema: S): {
  schema: S
  render: (args: unknown, value: InferValue<S>) => [{ type: 'text'; text: string }]
} {
  return {
    schema,
    render: (_args: unknown, value: InferValue<S>) => [{ type: 'text', text: JSON.stringify(value) }],
  }
}

/** Recover the exact caller guaranteed by Agent-scoped tool discovery. */
function callingAgent(agent: Agent | undefined, toolName: string): Agent {
  /* v8 ignore next 2 -- Team tools are registered only in an exact Agent scope, so discovery supplies this carrier. */
  if (agent === undefined) throw new Error(`${toolName} requires a calling Agent`)
  return agent
}

type TeamAutonomyActionClass = 'read' | 'task' | 'message-agent'

interface OptionalTeamAutonomyFace {
  declare?(toolName: string, actionClass: TeamAutonomyActionClass): () => void
}

const TEAM_TOOL_ACTION_CLASSES: Readonly<Record<string, TeamAutonomyActionClass>> = {
  list_agents: 'read',
  list_tasks: 'read',
  get_task: 'read',
  wait_agent: 'read',
  query_team_memory: 'read',
  create_task: 'task',
  update_task: 'task',
  record_team_insight: 'task',
  spawn_teammate: 'message-agent',
  send_message: 'message-agent',
  interrupt_agent: 'message-agent',
  shutdown_teammate: 'message-agent',
  handoff_teammate: 'message-agent',
  dispatch_swarm_wave: 'message-agent',
}

function isChatResidentSession(ctx: Context, agent: Agent): boolean {
  const bindings = (ctx as {
    get(key: 'residentBindings'): { boundResidentId?(id: string): string | undefined } | undefined
  }).get('residentBindings')
  const residents = (ctx as {
    get(key: 'residents'): {
      threads?(id: string): readonly { readonly sessionId: string; readonly topicKey: string }[]
      list?(): readonly { readonly id: string }[]
    } | undefined
  }).get('residents')
  const residentId = bindings?.boundResidentId?.(agent.id)
  if (residentId !== undefined) {
    const threads = residents?.threads?.(residentId)
    if (threads?.some(thread => thread.sessionId === agent.id && thread.topicKey.startsWith('chat:')) === true) {
      return true
    }
  }
  if (typeof residents?.list === 'function' && typeof residents.threads === 'function') {
    for (const resident of residents.list()) {
      if (residents.threads(resident.id).some(thread => thread.sessionId === agent.id && thread.topicKey.startsWith('chat:'))) {
        return true
      }
    }
  }
  return false
}

/** Register the complete Team tool set in one exact Agent scope with effect attestations. */
function install(agent: Agent, ctx: Context, config: Required<Config>, onDetached?: () => void): () => void {
  const scoped = agent.ctx
  const autonomy = ctx.get('autonomy' as string) as OptionalTeamAutonomyFace | undefined
  const disposers: Array<() => unknown> = []
  const register = (disposer: () => unknown): void => { disposers.push(disposer) }
  const registerTool = (tool: ToolDefinition, effect: 'read' | 'write'): void => {
    register(scoped.tools.register(tool))
    register(scoped.tools.attestEffect(tool, { plugin: PLUGIN_ID, effect }))
    const actionClass = TEAM_TOOL_ACTION_CLASSES[tool.name]
    if (actionClass !== undefined && typeof autonomy?.declare === 'function') {
      register(autonomy.declare(tool.name, actionClass))
    }
  }
  try {
    register(scoped.on('system-prompt/assemble', async (_assembly, _request, next) => {
      if (isChatResidentSession(ctx, agent)) {
        onDetached?.()
        return await next()
      }
      return await next()
    }, { prepend: true }))
    register(scoped.systemPrompt.section({
      name: 'team:policy',
      order: scoped.systemPrompt.getSectionOrder('TEAM_POLICY'),
      text: () => {
        if (isChatResidentSession(ctx, agent)) return ''
        const membership = ctx.agentTeams.tryMembership(agent)
        const rootId = membership?.root.id ?? agent.id
        const leadOrg = ctx.agentTeams.resolveLeadOrgResident(rootId)
        const swarmMode = ctx.agentTeams.resolveSessionSwarmMode(rootId)
        return teamPolicy(config.interrupt, ctx.agentTeams.listOrgResidents(), leadOrg, swarmMode)
      },
    }))
    register(scoped.systemPrompt.context({
      name: 'team:identity',
      order: scoped.systemPrompt.getContextOrder('TEAM_IDENTITY'),
      required: true,
      text: () => {
        if (isChatResidentSession(ctx, agent)) return ''
        const { role, name } = ctx.agentTeams.membership(agent)
        return `${role === 'lead'
          ? 'You are the Team Lead named "lead".'
          : `You are teammate "${name}".\nYour Team Lead is named "lead".\nTo message your Team Lead, use send_message({ target: "lead", message: "..." }).`}
Use list_agents({}) to find your teammates and their names.
To message another teammate, use send_message({ target: "<teammate name>", message: "..." }).`
      },
    }))

    registerTool(defineTool({
      name: 'spawn_teammate',
      description: 'Create one named, durable teammate. Only the Team Lead may call this tool.',
      parameters: {
        name: { type: 'string', required: true, description: 'Unique lower-kebab-case teammate name.' },
        description: { type: 'string', required: true, description: 'Short description of the delegated responsibility.' },
        prompt: { type: 'string', required: true, description: 'Complete initial task for the teammate.' },
        context: {
          type: 'string',
          enum: ['fresh', 'fork'],
          description: 'fresh starts without Lead history; fork inherits completed Lead turns. Defaults to fresh.',
        },
        resident_id: {
          type: 'string',
          description: 'Optional canonical Org Resident agent id to bind this teammate to.',
        },
        display_name: {
          type: 'string',
          description: 'Optional human-facing display name for this teammate.',
        },
      },
      output: jsonOutput(SPAWN_VALUE_SCHEMA),
      async execute(args, exec) {
        const caller = callingAgent(exec.agent, 'spawn_teammate')
        const context = args.context ?? 'fresh'
        const result = await ctx.agentTeams.spawnTeammate(caller, {
          name: args.name,
          description: args.description,
          prompt: [{ type: 'text', text: args.prompt }],
          context,
          provider: context === 'fork' ? config.forkProvider : config.freshProvider,
          ...args.resident_id === undefined ? {} : { residentId: args.resident_id },
          ...args.display_name === undefined ? {} : { displayName: args.display_name },
          signal: exec.signal,
        })
        return { member: modelMember(result.member) }
      },
    }), 'write')

    registerTool(defineTool({
      name: 'send_message',
      description: 'Send one message to another Team member. A running target receives it at the nearest step boundary; an inactive target starts or resumes a turn.',
      parameters: {
        target: { type: 'string', required: true, description: 'Member target returned by spawn_teammate or list_agents, including lead.' },
        message: { type: 'string', required: true, description: 'Self-contained message for the target.' },
      },
      output: jsonOutput(SEND_VALUE_SCHEMA),
      async execute(args, exec) {
        await ctx.agentTeams.sendMessage(callingAgent(exec.agent, 'send_message'), {
          target: args.target,
          content: [{ type: 'text', text: args.message }],
          signal: exec.signal,
        })
        return { sent: true }
      },
    }), 'write')

    registerTool(defineTool({
      name: 'list_agents',
      description: 'List the Lead and every durable teammate with an addressable target and current availability. inactive means no turn is executing, not a task result. provisioning and failed describe member creation.',
      parameters: {},
      output: jsonOutput(MEMBER_LIST_VALUE_SCHEMA),
      execute(_args, exec) {
        return Promise.resolve(ctx.agentTeams.listMembers(callingAgent(exec.agent, 'list_agents')).map(modelMember))
      },
    }), 'read')

    registerTool(defineTool({
      name: 'wait_agent',
      description: 'Wait for the next teammate status, message, or shared-task change after this call starts. This never wakes inactive members and returns noProgress immediately when no other member is running or provisioning. Re-list after wakeup or timeout instead of polling.',
      parameters: {
        timeout_ms: {
          type: 'integer',
          description: 'Wait duration in milliseconds, from 10000 through 3600000. Defaults to 30000.',
        },
      },
      output: jsonOutput(WAIT_VALUE_SCHEMA),
      async execute(args, exec) {
        const caller = callingAgent(exec.agent, 'wait_agent')
        const timeoutMs = args.timeout_ms ?? 30_000
        // Preserve TeamService's authoritative timeout validation before the
        // model-only no-progress shortcut.
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 3_600_000) {
          return await ctx.agentTeams.waitForChange(caller, timeoutMs, exec.signal)
        }
        // The active-peer read and waiter registration must remain one synchronous
        // span; awaiting between them can lose the only peer-status edge.
        const hasActivePeer = ctx.agentTeams.listMembers(caller).some(member =>
          member.id !== caller.id && ACTIVE_WAIT_STATUSES.has(member.status))
        if (!hasActivePeer) {
          return {
            timedOut: false,
            noProgress: {
              reason: 'no-active-peer' as const,
              message: NO_ACTIVE_PEER_MESSAGE,
            },
          }
        }
        return await ctx.agentTeams.waitForChange(caller, timeoutMs, exec.signal)
      },
    }), 'read')

    if (config.interrupt) {
      registerTool(defineTool({
        name: 'interrupt_agent',
        description: 'Interrupt one teammate\'s current turn while preserving its pending inbox. Team Lead only.',
        parameters: {
          target: { type: 'string', required: true, description: 'Teammate target returned by spawn_teammate or list_agents.' },
        },
        output: jsonOutput(INTERRUPT_VALUE_SCHEMA),
        execute(args, exec) {
          return Promise.resolve(ctx.agentTeams.interrupt(callingAgent(exec.agent, 'interrupt_agent'), args.target))
        },
      }), 'write')
    }

    registerTool(defineTool({
      name: 'team_task_create',
      description: 'Create one unowned pending task on the shared Team task board.',
      parameters: {
        subject: { type: 'string', required: true, description: 'Concise task title.' },
        description: { type: 'string', required: true, description: 'Complete task details and acceptance criteria.' },
        blocked_by: { type: 'array', items: { type: 'string' }, description: 'Task ids that must complete first.' },
        write_scopes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Advisory workspace-relative file or directory prefixes this task expects to modify.',
        },
      },
      output: jsonOutput(TASK_VIEW_SCHEMA),
      async execute(args, exec) {
        return await ctx.agentTeams.createTask(callingAgent(exec.agent, 'team_task_create'), {
          subject: args.subject,
          description: args.description,
          ...args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by.map(TeamTaskId) },
          ...args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes },
        })
      },
    }), 'write')

    registerTool(defineTool({
      name: 'team_task_list',
      description: 'List shared tasks, including readiness, owner, revision, blockers, and write-scope warnings.',
      parameters: {
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed'],
          description: 'Optional exact status filter.',
        },
        owner: { type: 'string', description: 'Optional member target from spawn_teammate or list_agents, matching ownerName; use unowned for tasks without an owner.' },
        ready: { type: 'boolean', description: 'Optional readiness filter.' },
        cursor: { type: 'integer', description: 'Zero-based result offset. Defaults to 0.' },
        limit: { type: 'integer', description: 'Number of rows, 1 through 100. Defaults to 50.' },
      },
      output: jsonOutput(TASK_LIST_VALUE_SCHEMA),
      execute(args, exec) {
        const status = args.status
        const filtered = ctx.agentTeams.listTasks(callingAgent(exec.agent, 'team_task_list')).filter(task =>
          (status === undefined || task.status === status)
          && (args.owner === undefined || (args.owner === 'unowned' ? task.ownerName === undefined : task.ownerName === args.owner))
          && (args.ready === undefined || task.ready === args.ready))
        const cursor = args.cursor ?? 0
        const limit = args.limit ?? 50
        if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('cursor must be a non-negative safe integer')
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer from 1 through 100')
        return Promise.resolve({
          tasks: filtered.slice(cursor, cursor + limit),
          ...(cursor + limit < filtered.length ? { nextCursor: cursor + limit } : {}),
        })
      },
    }), 'read')

    registerTool(defineTool({
      name: 'team_task_get',
      description: 'Read the complete latest value of one shared task before changing or executing it.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Shared task id.' },
      },
      output: jsonOutput(TASK_VIEW_SCHEMA),
      async execute(args, exec) {
        return Promise.resolve(ctx.agentTeams.getTask(
          callingAgent(exec.agent, 'team_task_get'),
          TeamTaskId(args.task_id),
        ))
      },
    }), 'read')

    registerTool(defineTool({
      name: 'team_task_update',
      description: 'Compare-and-set a shared task action using the latest revision from team_task_get or team_task_list.',
      parameters: {
        task_id: { type: 'string', required: true, description: 'Shared task id.' },
        expected_revision: { type: 'integer', required: true, description: 'Current task revision used as the CAS precondition.' },
        action: {
          type: 'string',
          required: true,
          enum: ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'],
          description: 'Task transition to apply.',
        },
        subject: { type: 'string', description: 'Replacement title for edit.' },
        description: { type: 'string', description: 'Replacement details for edit.' },
        blocked_by: { type: 'array', items: { type: 'string' }, description: 'Complete blocker list for set_dependencies.' },
        write_scopes: { type: 'array', items: { type: 'string' }, description: 'Replacement advisory write scopes for edit.' },
        owner: { type: 'string', description: 'Member target from spawn_teammate or list_agents for Lead-only reassign; omit to unassign.' },
      },
      output: jsonOutput(TASK_VIEW_SCHEMA),
      async execute(args, exec) {
        return await ctx.agentTeams.updateTask(callingAgent(exec.agent, 'team_task_update'), {
          taskId: TeamTaskId(args.task_id),
          expectedRevision: args.expected_revision,
          action: args.action,
          ...args.subject === undefined ? {} : { subject: args.subject },
          ...args.description === undefined ? {} : { description: args.description },
          ...args.blocked_by === undefined ? {} : { blockedBy: args.blocked_by.map(TeamTaskId) },
          ...args.write_scopes === undefined ? {} : { writeScopes: args.write_scopes },
          ...args.owner === undefined ? {} : { owner: args.owner },
        })
      },
    }), 'write')

    registerTool(defineTool({
      name: 'dispatch_swarm_wave',
      description: 'Fan out a parallel DAG wave of scoped worker subtasks with isolated worker contexts, automatic dependency unlocking via blockedBy, and a synthesis summary. Team Lead only.',
      parameters: {
        label: { type: 'string', description: 'Short human-readable wave title.' },
        tasks: {
          type: 'array',
          required: true,
          description: 'Scoped subtasks forming a DAG wave.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true, description: 'Wave-local task identifier referenced by depends_on.' },
              role: { type: 'string', required: true, description: 'Worker role or teammate name.' },
              title: { type: 'string', description: 'Optional concise task and trace span title (<= 36 characters).' },
              resident_id: { type: 'string', description: 'Optional canonical Org Resident agent id to bind this task worker to.' },
              display_name: { type: 'string', description: 'Optional human-facing display name for this task worker.' },
              objective: { type: 'string', required: true, description: 'Concrete subtask objective (maximum 2048 characters).' },
              depends_on: { type: 'array', items: { type: 'string' }, description: 'Wave-local ids or existing task ids that must complete first.' },
              write_scope: { type: 'array', items: { type: 'string' }, description: 'Advisory workspace-relative paths this subtask owns.' },
              context: { type: 'string', enum: ['fresh', 'fork'], description: 'Worker context isolation mode. Defaults to fresh.' },
              constraints: { type: 'array', items: { type: 'string' }, description: 'Hard constraints for the worker ContextPacket.' },
              key_facts: { type: 'array', items: { type: 'string' }, description: 'High-signal verified facts for the worker ContextPacket.' },
              artifact_paths: { type: 'array', items: { type: 'string' }, description: 'Relevant files or artifact paths.' },
              open_questions: { type: 'array', items: { type: 'string' }, description: 'Unresolved questions for the worker.' },
              token_budget: { type: 'integer', description: 'Target token budget for the worker ContextPacket.' },
              dropped_noise_summary: { type: 'string', description: 'Summary of raw parent transcript omitted from this handoff.' },
            },
          },
        },
      },
      output: jsonOutput(DISPATCH_WAVE_VALUE_SCHEMA),
      async execute(args, exec) {
        const caller = callingAgent(exec.agent, 'dispatch_swarm_wave')
        const tasks: SwarmWaveTaskInput[] = args.tasks.map((item) => {
          const contextPacket = item.constraints !== undefined
            || item.key_facts !== undefined
            || item.artifact_paths !== undefined
            || item.open_questions !== undefined
            || item.token_budget !== undefined
            || item.dropped_noise_summary !== undefined
            ? {
              ...item.constraints === undefined ? {} : { constraints: item.constraints },
              ...item.key_facts === undefined ? {} : { keyFacts: item.key_facts },
              ...item.artifact_paths === undefined ? {} : { artifactPaths: item.artifact_paths },
              ...item.open_questions === undefined ? {} : { openQuestions: item.open_questions },
              ...item.token_budget === undefined ? {} : { tokenBudget: item.token_budget },
              ...item.dropped_noise_summary === undefined ? {} : { droppedNoiseSummary: item.dropped_noise_summary },
            }
            : undefined
          return {
            id: item.id,
            role: item.role,
            ...item.title === undefined ? {} : { title: item.title },
            objective: item.objective,
            ...item.resident_id === undefined ? {} : { residentId: item.resident_id },
            ...item.display_name === undefined ? {} : { displayName: item.display_name },
            ...item.depends_on === undefined ? {} : { dependsOn: item.depends_on },
            ...item.write_scope === undefined ? {} : { writeScope: item.write_scope },
            ...item.context === undefined ? {} : { context: item.context },
            ...contextPacket === undefined ? {} : { contextPacket },
          }
        })
        const result = await ctx.agentTeams.dispatchWave(caller, {
          ...args.label === undefined ? {} : { label: args.label },
          tasks,
          freshProvider: config.freshProvider,
          forkProvider: config.forkProvider,
          signal: exec.signal,
        })
        return {
          wave: result.wave,
          tasks: result.tasks,
          taskMappings: Object.entries(result.taskIdMap).map(([localId, taskId]) => ({ localId, taskId })),
          spawnedMembers: result.spawnedMembers.map(modelMember),
          blockedTaskIds: result.blockedTaskIds,
          synthesisSummary: result.synthesisSummary,
        }
      },
    }), 'write')

    registerTool(defineTool({
      name: 'handoff_teammate',
      description: 'Transfer ownership or delegate a subtask with a compressed ContextPacket so the receiving agent starts with minimal high-signal context instead of raw conversation noise.',
      parameters: {
        target: { type: 'string', required: true, description: 'Recipient member target returned by spawn_teammate or list_agents, including lead.' },
        objective: { type: 'string', required: true, description: 'Precise goal the receiving member must accomplish.' },
        constraints: { type: 'array', items: { type: 'string' }, description: 'Hard constraints and invariants to preserve.' },
        key_facts: { type: 'array', items: { type: 'string' }, description: 'Verified facts extracted from prior work.' },
        artifact_paths: { type: 'array', items: { type: 'string' }, description: 'Files or artifacts the recipient should inspect.' },
        open_questions: { type: 'array', items: { type: 'string' }, description: 'Open decisions or uncertainties to resolve.' },
        token_budget: { type: 'integer', description: 'Target token budget for the handoff packet.' },
        dropped_noise_summary: { type: 'string', description: 'Concise note of low-signal transcript omitted from this packet.' },
        task_id: { type: 'string', description: 'Optional shared task id associated with this handoff.' },
      },
      output: jsonOutput(HANDOFF_VALUE_SCHEMA),
      async execute(args, exec) {
        const result = await ctx.agentTeams.handoffTeammate(callingAgent(exec.agent, 'handoff_teammate'), {
          target: args.target,
          objective: args.objective,
          ...args.constraints === undefined ? {} : { constraints: args.constraints },
          ...args.key_facts === undefined ? {} : { keyFacts: args.key_facts },
          ...args.artifact_paths === undefined ? {} : { artifactPaths: args.artifact_paths },
          ...args.open_questions === undefined ? {} : { openQuestions: args.open_questions },
          ...args.token_budget === undefined ? {} : { tokenBudget: args.token_budget },
          ...args.dropped_noise_summary === undefined ? {} : { droppedNoiseSummary: args.dropped_noise_summary },
          ...args.task_id === undefined ? {} : { taskId: TeamTaskId(args.task_id) },
          signal: exec.signal,
        })
        return { delivered: true as const, handoff: result.handoff }
      },
    }), 'write')

    registerTool(defineTool({
      name: 'record_team_insight',
      description: 'Write or update a verified fact, architecture decision, artifact reference, or risk node in the shared Team Blackboard / Memory Graph.',
      parameters: {
        key: { type: 'string', required: true, description: 'Stable deduplication key for this knowledge node.' },
        kind: { type: 'string', required: true, enum: ['fact', 'decision', 'artifact', 'risk'], description: 'Knowledge node category.' },
        summary: { type: 'string', required: true, description: 'Concise, verified summary shared with all Team members.' },
        confidence: { type: 'number', description: 'Confidence score from 0 through 1. Defaults to 0.9.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Searchable topic tags.' },
        links_to: { type: 'array', items: { type: 'string' }, description: 'Keys or ids of related blackboard nodes.' },
      },
      output: jsonOutput(INSIGHT_VIEW_SCHEMA),
      async execute(args, exec) {
        return await ctx.agentTeams.recordInsight(callingAgent(exec.agent, 'record_team_insight'), {
          key: args.key,
          kind: args.kind,
          summary: args.summary,
          ...args.confidence === undefined ? {} : { confidence: args.confidence },
          ...args.tags === undefined ? {} : { tags: args.tags },
          ...args.links_to === undefined ? {} : { linksTo: args.links_to },
        })
      },
    }), 'write')

    registerTool(defineTool({
      name: 'query_team_memory',
      description: 'Query verified facts, decisions, artifacts, and risks from the shared Team Blackboard / Memory Graph.',
      parameters: {
        kind: { type: 'string', enum: ['fact', 'decision', 'artifact', 'risk'], description: 'Optional category filter.' },
        tag: { type: 'string', description: 'Optional exact tag filter.' },
        author: { type: 'string', description: 'Optional author member name filter.' },
        search: { type: 'string', description: 'Optional substring query across key, summary, and tags.' },
        limit: { type: 'integer', description: 'Maximum nodes to return (1 through 200). Defaults to 50.' },
      },
      output: jsonOutput(MEMORY_QUERY_VALUE_SCHEMA),
      execute(args, exec) {
        const insights = ctx.agentTeams.queryMemory(callingAgent(exec.agent, 'query_team_memory'), {
          ...args.kind === undefined ? {} : { kind: args.kind },
          ...args.tag === undefined ? {} : { tag: args.tag },
          ...args.author === undefined ? {} : { author: args.author },
          ...args.search === undefined ? {} : { search: args.search },
          ...args.limit === undefined ? {} : { limit: args.limit },
        })
        return Promise.resolve({ insights })
      },
    }), 'read')
  } catch (error: unknown) {
    for (const dispose of disposers.reverse()) void dispose()
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) void dispose()
  }
}

/**
 * Install Team tools in every live or subsequently published Team member scope.
 * @param ctx - Cordis context carrying agents, agentTeams, tools, and systemPrompt.
 * @param config - Optional routing and interrupt tool configuration.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const resolved: Required<Config> = {
    interrupt: config.interrupt ?? true,
    freshProvider: config.freshProvider ?? 'spawn',
    forkProvider: config.forkProvider ?? 'fork',
  }
  const installed = new Map<Agent, () => void>()
  const maybeInstall = (agent: Agent): void => {
    if (installed.has(agent) || ctx.agentTeams.tryMembership(agent) === undefined) return
    if (isChatResidentSession(ctx, agent)) return
    installed.set(agent, install(agent, ctx, resolved, () => {
      installed.get(agent)?.()
      installed.delete(agent)
    }))
  }
  for (const agent of ctx.agents.list()) maybeInstall(agent)
  ctx.on('agent/created', ({ agent }) => { maybeInstall(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    installed.get(agent)?.()
    installed.delete(agent)
  })
  ctx.effect(() => () => {
    for (const dispose of installed.values()) dispose()
    installed.clear()
  }, 'tool-team.scopedTools()')
}
