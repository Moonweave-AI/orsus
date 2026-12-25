/**
 * Model-facing multi-harness discovery, scheduled dispatch, and side-by-side
 * fan-out tools (`list_harnesses`, `dispatch_harness`, `fan_out_harnesses`)
 * backed by `ctx.harnessRegistry` and `ctx.harnessScheduler`.
 *
 * @module @moonweaveai/orsus-tool-subagent/harness-tools
 */

import { symbols, type Context } from '@moonweaveai/cordis'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { defineTool } from '@moonweaveai/orsus-tools'
import type {
  HarnessRunPriority,
} from '@moonweaveai/orsus-subagent'
import { HARNESS_CAPABILITY_KEYS } from '@moonweaveai/orsus-subagent'

/** Agent scopes, or registries for tools registered outside a scope, that already carry the tools. */
const mounted = new WeakSet<object>()

/** @returns the Agent scope of a context, or the registry itself; `ctx.tools` answers a new wrapper on every read. */
function mountKey(ctx: Context): object {
  const scope = scopeOf(ctx)
  if (scope !== undefined) return scope
  const registry: unknown = Reflect.get(ctx.tools, symbols.original)
  return typeof registry === 'object' && registry !== null ? registry : ctx.tools
}

const PRIORITY_VALUES: readonly HarnessRunPriority[] = ['urgent', 'high', 'normal', 'low']

/**
 * Register `list_harnesses`, `dispatch_harness`, and `fan_out_harnesses` once per
 * Agent scope when `ctx.harnessRegistry` and `ctx.harnessScheduler` are mounted; a preset
 * mounts one delegation plugin per provider. The tools leave with the plugin that registered them.
 * All registrations are effect-scoped for clean HMR disposal.
 * @param ctx - Cordis context carrying `tools`, `harnessRegistry`, and `harnessScheduler`.
 */
export function registerHarnessTools(ctx: Context): void {
  ctx.inject(['tools', 'harnessRegistry', 'harnessScheduler'], (scope: Context) => {
    const key = mountKey(scope)
    if (mounted.has(key)) return

    const listHarnessesTool = defineTool({
      name: 'list_harnesses',
      description:
        'List all available execution harnesses (Orsus Native, Claude Code, Codex CLI, OpenCode, Antigravity, Gemini CLI, '
        + 'and custom ACP/CLI harnesses) with live health, version, auth readiness, capabilities, and active slot utilization.',
      parameters: {
        probe: {
          type: 'boolean',
          description: 'Run a fresh live binary/version/auth probe before returning results (default false).',
        },
      },
      output: {
        schema: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              family: { type: 'string', required: true },
              displayName: { type: 'string', required: true },
              protocol: { type: 'string', required: true },
              health: { type: 'string', required: true },
              installed: { type: 'boolean', required: true },
              version: { type: 'string' },
              authReady: { type: 'boolean', required: true },
              activeSlots: { type: 'number', required: true },
              maxSlots: { type: 'number', required: true },
            },
          },
        },
        render: (_args, items) => [{
          type: 'text',
          text: items.length === 0
            ? '(no harnesses registered)'
            : items.map(item =>
              `${item.id} (${item.displayName}) [${item.health}] slots=${String(item.activeSlots)}/${String(item.maxSlots)}`
              + (item.version === undefined ? '' : ` v${item.version}`),
            ).join('\n'),
        }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        const descriptors = args.probe === true
          ? await scope.harnessRegistry.probeAll(exec.signal)
          : scope.harnessRegistry.listHarnesses()
        return descriptors.map(entry => ({
          id: entry.id,
          family: entry.family,
          displayName: entry.displayName,
          protocol: entry.protocol,
          health: entry.health,
          installed: entry.installed,
          ...entry.version === undefined ? {} : { version: entry.version },
          authReady: entry.auth.ready,
          activeSlots: entry.activeSlots,
          maxSlots: entry.maxSlots,
        }))
      },
    })

    const dispatchHarnessTool = defineTool({
      name: 'dispatch_harness',
      description:
        'Dispatch a task through the multi-harness scheduler with concurrency pooling, capability routing, '
        + 'optional isolated Git worktree provisioning, and automatic failover.',
      parameters: {
        description: {
          type: 'string',
          required: true,
          description: 'Short (3-6 word) label describing this task.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'Complete self-contained task prompt for the selected harness.',
        },
        harness: {
          type: 'string',
          description: 'Optional preferred harness id (e.g. orsus, claude-code, codex, opencode, antigravity, gemini-cli, or custom id).',
        },
        required_capabilities: {
          type: 'array',
          items: { type: 'string', enum: [...HARNESS_CAPABILITY_KEYS] },
          description: 'Optional capabilities required from candidate harnesses.',
        },
        priority: {
          type: 'string',
          enum: [...PRIORITY_VALUES],
          description: 'Scheduling priority (urgent, high, normal, low). Defaults to normal.',
        },
        isolate_worktree: {
          type: 'boolean',
          description: 'Provision an isolated Git worktree and branch for this run.',
        },
        allow_failover: {
          type: 'boolean',
          description: 'Fail over automatically to the next healthy harness on startup/quota error (default true).',
        },
        cwd: {
          type: 'string',
          description: 'Optional working directory override.',
        },
        budget_usd: {
          type: 'number',
          description: 'Optional USD budget cap for this run.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            runId: { type: 'string', required: true },
            harnessId: { type: 'string', required: true },
            status: { type: 'string', required: true },
            worktreeBranch: { type: 'string' },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: `dispatched harness run ${value.runId} on ${value.harnessId} [${value.status}]`
            + (value.worktreeBranch === undefined ? '' : ` branch=${value.worktreeBranch}`),
        }],
      },
      isConcurrencySafe: () => true,
      execute(args, exec) {
        const record = scope.harnessScheduler.dispatch({
          prompt: args.prompt,
          label: args.description,
          ...args.harness === undefined ? {} : { preferredHarness: args.harness },
          ...args.required_capabilities === undefined
            ? {}
            : { requiredCapabilities: args.required_capabilities },
          ...args.priority === undefined ? {} : { priority: args.priority },
          ...args.isolate_worktree === undefined ? {} : { isolateWorktree: args.isolate_worktree },
          ...args.allow_failover === undefined ? {} : { allowFailover: args.allow_failover },
          ...args.cwd === undefined ? {} : { cwd: args.cwd },
          ...args.budget_usd === undefined ? {} : { budgetUsd: args.budget_usd },
        }, {
          parent: exec.agent,
        })
        return Promise.resolve({
          runId: record.runId,
          harnessId: record.harnessId,
          status: record.status,
          ...record.worktreeBranch === undefined ? {} : { worktreeBranch: record.worktreeBranch },
        })
      },
    })

    const fanOutHarnessesTool = defineTool({
      name: 'fan_out_harnesses',
      description:
        'Dispatch ONE prompt simultaneously across multiple selected harnesses in isolated Git worktrees '
        + 'for side-by-side output and diff comparison.',
      parameters: {
        description: {
          type: 'string',
          required: true,
          description: 'Short label for the fan-out comparison group.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'Shared task prompt dispatched to every selected harness.',
        },
        harnesses: {
          type: 'array',
          required: true,
          items: { type: 'string' },
          description: 'List of harness ids to run in parallel (e.g. ["orsus", "claude-code", "codex"]).',
        },
        priority: {
          type: 'string',
          enum: [...PRIORITY_VALUES],
          description: 'Scheduling priority applied to every spawned branch.',
        },
        isolate_worktree: {
          type: 'boolean',
          description: 'Provision an isolated Git worktree for each harness (default true).',
        },
        cwd: {
          type: 'string',
          description: 'Optional base repository directory override.',
        },
        budget_usd: {
          type: 'number',
          description: 'Optional per-branch USD budget cap.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            fanOutId: { type: 'string', required: true },
            runIds: { type: 'array', required: true, items: { type: 'string' } },
            status: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{
          type: 'text',
          text: `started fan-out ${value.fanOutId} across ${String(value.runIds.length)} harness(es): ${value.runIds.join(', ')}`,
        }],
      },
      isConcurrencySafe: () => true,
      execute(args, exec) {
        const group = scope.harnessScheduler.fanOut({
          prompt: args.prompt,
          label: args.description,
          harnessIds: args.harnesses,
          ...args.priority === undefined ? {} : { priority: args.priority },
          ...args.isolate_worktree === undefined ? {} : { isolateWorktree: args.isolate_worktree },
          ...args.cwd === undefined ? {} : { cwd: args.cwd },
          ...args.budget_usd === undefined ? {} : { budgetUsd: args.budget_usd },
        }, {
          parent: exec.agent,
        })
        return Promise.resolve({
          fanOutId: group.fanOutId,
          runIds: [...group.runIds],
          status: group.status,
        })
      },
    })

    scope.effect(() => {
      mounted.add(key)
      const disposeList = scope.tools.register(listHarnessesTool)
      const revokeList = scope.tools.attestEffect(listHarnessesTool, {
        plugin: '@moonweaveai/orsus-tool-subagent',
        effect: 'read',
      })
      const disposeDispatch = scope.tools.register(dispatchHarnessTool)
      const revokeDispatch = scope.tools.attestEffect(dispatchHarnessTool, {
        plugin: '@moonweaveai/orsus-tool-subagent',
        effect: 'write',
      })
      const disposeFanOut = scope.tools.register(fanOutHarnessesTool)
      const revokeFanOut = scope.tools.attestEffect(fanOutHarnessesTool, {
        plugin: '@moonweaveai/orsus-tool-subagent',
        effect: 'write',
      })
      return () => {
        mounted.delete(key)
        revokeFanOut()
        disposeFanOut()
        revokeDispatch()
        disposeDispatch()
        revokeList()
        disposeList()
      }
    }, 'tool-subagent: multi-harness tools')
  })
}
