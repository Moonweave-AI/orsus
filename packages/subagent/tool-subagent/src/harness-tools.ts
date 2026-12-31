/**
 * Model-facing multi-harness discovery, scheduled dispatch, and side-by-side
 * fan-out tools (`list_harnesses`, `dispatch_harness`, `fan_out_harnesses`)
 * backed by `ctx.harnessRegistry` and `ctx.harnessScheduler`.
 *
 * @module @moonweaveai/orsus-tool-subagent/harness-tools
 */

import { symbols, type Context } from '@moonweaveai/cordis'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { defineTool, type ToolExecution } from '@moonweaveai/orsus-tools'
import type {} from '@moonweaveai/orsus-working-directory'
import {
  cliWorkFolder,
  type HarnessRunPriority,
} from '@moonweaveai/orsus-subagent'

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
 * Check the conversation's folder before workers start in it; the scheduler reads it from the conversation. Orsus's own
 * agents also work on an SSH host or an agent computer.
 */
async function checkFolder(ctx: Context, exec: ToolExecution, harnessIds: readonly string[]): Promise<void> {
  const directory = ctx.get('workingDirectory')
  if (exec.agent === undefined || directory === undefined) return
  if (harnessIds.every(id => id === 'orsus')) await directory.ensure(exec.agent, exec.signal)
  else await cliWorkFolder(directory, exec.agent, exec.signal)
}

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
        'List the command-line agents installed on this computer and switched on (Claude Code, Codex, Gemini CLI and others), '
        + 'with their health, version and sign-in state.',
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
              readiness: { type: 'string' },
              installed: { type: 'boolean', required: true },
              version: { type: 'string' },
              needsUpdate: { type: 'boolean' },
              updateCommand: { type: 'string' },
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
              `${item.id} (${item.displayName}) [${item.readiness ?? item.health}] slots=${String(item.activeSlots)}/${String(item.maxSlots)}`
              + (item.version === undefined ? '' : ` v${item.version}`)
              + (item.needsUpdate === true && item.updateCommand !== undefined ? ` (update: ${item.updateCommand})` : ''),
            ).join('\n'),
        }],
      },
      isConcurrencySafe: () => true,
      async execute(args, exec) {
        // The probe cache keeps this cheap; without it an unprobed CLI would read as missing.
        const descriptors = await scope.harnessRegistry.probeAll(exec.signal, { force: args.probe === true })
        return descriptors.filter(entry => entry.id !== 'orsus' && entry.installed && entry.enabled).map(entry => ({
          id: entry.id,
          family: entry.family,
          displayName: entry.displayName,
          protocol: entry.protocol,
          health: entry.health,
          ...entry.readiness === undefined ? {} : { readiness: entry.readiness },
          installed: entry.installed,
          ...entry.version === undefined ? {} : { version: entry.version },
          ...entry.needsUpdate === undefined ? {} : { needsUpdate: entry.needsUpdate },
          ...entry.updateCommand === undefined ? {} : { updateCommand: entry.updateCommand },
          authReady: entry.auth.ready,
          activeSlots: entry.activeSlots,
          maxSlots: entry.maxSlots,
        }))
      },
    })

    const dispatchHarnessTool = defineTool({
      name: 'dispatch_harness',
      description:
        'Start another command-line agent (Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Cursor, Grok and more; '
        + 'see list_harnesses) as a worker on one part of the current task. It runs in this folder under this Session\'s '
        + 'approvals while you keep working, and its result reaches you as a message; do not poll or repeat its work. '
        + 'The worker does not see this conversation, so give it everything it needs in the prompt.',
      parameters: {
        description: {
          type: 'string',
          required: true,
          description: 'Short (3-6 word) name of the task, shown to the person.',
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'Complete self-contained task for the worker.',
        },
        harness: {
          type: 'string',
          required: true,
          description: 'CLI agent id from list_harnesses, e.g. claude-code, codex, gemini-cli, grok.',
        },
        isolate_worktree: {
          type: 'boolean',
          description: 'Run in a separate Git worktree and branch, for workers that edit the same files.',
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
      async execute(args, exec) {
        await checkFolder(scope, exec, [args.harness])
        // An unchecked CLI reads as missing; the probe cache keeps a second call cheap.
        if (scope.harnessRegistry.getHarness(args.harness) !== undefined)
          await scope.harnessRegistry.probeHarness(args.harness, exec.signal)
        const record = scope.harnessScheduler.dispatch({
          prompt: args.prompt,
          label: args.description,
          preferredHarness: args.harness,
          ...args.isolate_worktree === undefined ? {} : { isolateWorktree: args.isolate_worktree },
        }, {
          parent: exec.agent,
        })
        return {
          runId: record.runId,
          harnessId: record.harnessId,
          status: record.status,
          ...record.worktreeBranch === undefined ? {} : { worktreeBranch: record.worktreeBranch },
        }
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
      async execute(args, exec) {
        // An unchecked CLI would be replaced by another one.
        await Promise.all(args.harnesses.filter(id => scope.harnessRegistry.getHarness(id) !== undefined)
          .map(id => scope.harnessRegistry.probeHarness(id, exec.signal)))
        await checkFolder(scope, exec, args.harnesses)
        const group = scope.harnessScheduler.fanOut({
          prompt: args.prompt,
          label: args.description,
          harnessIds: args.harnesses,
          ...args.priority === undefined ? {} : { priority: args.priority },
          ...args.isolate_worktree === undefined ? {} : { isolateWorktree: args.isolate_worktree },
          ...args.budget_usd === undefined ? {} : { budgetUsd: args.budget_usd },
        }, {
          parent: exec.agent,
        })
        return ({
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
