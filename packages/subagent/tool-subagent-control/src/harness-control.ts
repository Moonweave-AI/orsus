/**
 * Model-facing multi-harness fleet control tool (`harness_run_control`)
 * exposing run listing, steering, pausing/resuming, cancellation, diff
 * inspection, and fan-out winner merge over `ctx.harnessScheduler`.
 *
 * @module @moonweaveai/orsus-tool-subagent-control/harness-control
 */

import type { Context } from '@moonweaveai/cordis'
import { defineTool } from '@moonweaveai/orsus-tools'
import { assertNever } from '@moonweaveai/orsus-util-values'

type HarnessControlAction = 'list' | 'steer' | 'pause' | 'resume' | 'cancel' | 'diff' | 'accept_winner'

const CONTROL_ACTIONS: readonly HarnessControlAction[] = [
  'list',
  'steer',
  'pause',
  'resume',
  'cancel',
  'diff',
  'accept_winner',
]

/**
 * Register `harness_run_control` when `ctx.harnessScheduler` is mounted.
 * @param ctx - Cordis context carrying `tools` and optional `harnessScheduler`.
 */
export function registerHarnessControlTool(ctx: Context): void {
  ctx.inject(['tools', 'harnessScheduler'], (scope: Context) => {
    const controlTool = defineTool({
      name: 'harness_run_control',
      description:
        'Inspect and control multi-harness scheduled runs and fan-out groups: list active runs/budget, steer a live run, '
        + 'pause/resume/cancel a run, inspect a worktree diff, or accept and merge a fan-out winner.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: [...CONTROL_ACTIONS],
          description: 'Control action to execute (list, steer, pause, resume, cancel, diff, accept_winner).',
        },
        run_id: {
          type: 'string',
          description: 'Target run id (required for steer, pause, resume, cancel, diff, accept_winner).',
        },
        fan_out_id: {
          type: 'string',
          description: 'Fan-out comparison group id (required for accept_winner).',
        },
        message: {
          type: 'string',
          description: 'Message for the worker (required for steer); a finished worker starts another turn with it.',
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', required: true },
            summary: { type: 'string', required: true },
            accepted: { type: 'boolean' },
            filesChanged: { type: 'number' },
            insertions: { type: 'number' },
            deletions: { type: 'number' },
            mergedBranch: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.summary }],
      },
      async execute(args, exec) {
        const action = args.action
        const requireRunId = (): string => {
          const id = args.run_id?.trim()
          if (id === undefined || id.length === 0) {
            throw new Error(`harness_run_control: run_id is required for action "${action}"`)
          }
          return id
        }

        switch (action) {
          case 'list': {
            const snap = scope.harnessScheduler.getSnapshot()
            const lines = snap.runs.length === 0
              ? ['(no harness runs)']
              : snap.runs.map(run =>
                `${run.runId} [${run.harnessId}/${run.status}]`
                + (run.worktreeBranch === undefined ? '' : ` branch=${run.worktreeBranch}`)
                + ` tokens=${String(run.telemetry.totalTokens)} cost=$${run.telemetry.costUsd.toFixed(4)}`,
              )
            lines.push(
              `Total budget: ${String(snap.budget.totalTokens)} tokens, $${snap.budget.totalCostUsd.toFixed(4)} USD`,
            )
            return { action, summary: lines.join('\n') }
          }
          case 'steer': {
            const runId = requireRunId()
            const message = args.message?.trim()
            if (message === undefined || message.length === 0) {
              throw new Error('harness_run_control: message is required for action "steer"')
            }
            const accepted = await scope.harnessScheduler.sendToRun(runId, message)
            return {
              action,
              accepted,
              summary: accepted ? `Steered run ${runId}` : `Run ${runId} did not accept steering`,
            }
          }
          case 'pause': {
            const runId = requireRunId()
            const paused = await scope.harnessScheduler.pauseRun(runId)
            return {
              action,
              accepted: paused,
              summary: paused ? `Paused run ${runId}` : `Run ${runId} cannot be paused`,
            }
          }
          case 'resume': {
            const runId = requireRunId()
            const resumed = await scope.harnessScheduler.resumeRun(runId)
            return {
              action,
              accepted: resumed,
              summary: resumed ? `Resumed run ${runId}` : `Run ${runId} is not paused`,
            }
          }
          case 'cancel': {
            const runId = requireRunId()
            const cancelled = await scope.harnessScheduler.cancelRun(runId)
            return {
              action,
              accepted: cancelled,
              summary: cancelled ? `Cancelled run ${runId}` : `Run ${runId} was already settled`,
            }
          }
          case 'diff': {
            const runId = requireRunId()
            const diff = await scope.harnessScheduler.getRunDiff(runId, exec.signal)
            const header = `Diff for ${runId}: ${String(diff.filesChanged)} file(s), +${String(diff.insertions)}/-${String(diff.deletions)}`
            const summary = diff.patch.length > 0 ? `${header}\n${diff.patch}` : header
            return {
              action,
              filesChanged: diff.filesChanged,
              insertions: diff.insertions,
              deletions: diff.deletions,
              summary,
            }
          }
          case 'accept_winner': {
            const runId = requireRunId()
            const fanOutId = args.fan_out_id?.trim()
            if (fanOutId === undefined || fanOutId.length === 0) {
              throw new Error('harness_run_control: fan_out_id is required for action "accept_winner"')
            }
            const result = await scope.harnessScheduler.acceptWinner(fanOutId, runId, exec.signal)
            return {
              action,
              accepted: true,
              ...result.mergedBranch === undefined ? {} : { mergedBranch: result.mergedBranch },
              summary: `Accepted winner ${runId} for ${fanOutId}`
                + (result.mergedBranch === undefined ? '' : ` (merged ${result.mergedBranch})`)
                + `; disposed ${String(result.disposedWorktrees.length)} losing worktree(s)`,
            }
          }
          default:
            return assertNever(action, 'harness_run_control action')
        }
      },
    })

    scope.effect(() => {
      const dispose = scope.tools.register(controlTool)
      const revoke = scope.tools.attestEffect(controlTool, {
        plugin: '@moonweaveai/orsus-tool-subagent-control',
        effect: 'write',
      })
      return () => {
        revoke()
        dispose()
      }
    }, 'tool-subagent-control: harness_run_control')
  })
}
