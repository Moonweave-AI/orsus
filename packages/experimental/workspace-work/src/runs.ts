/**
 * The `run` entity kind and its `startRun` and `stopRun` actions.
 * @module @moonweaveai/dsh-experimental-workspace-work/runs
 */

import { z } from 'zod'
import {
  EntityId, type ActionDefinition, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { dayOf, opaqueId } from './ids.ts'
import { ACCESS, Changes, adapterOf, entityOf, ownRow, spaceRows, type WorkDomain } from './kernel.ts'
import type { BlockRecord, RunRecord } from './schema.ts'

/** Kind name of agent runs. */
export const RUN_KIND = 'run'

const id = z.string().min(1).max(120)
const startRunInput = z.object({
  id: id.optional(),
  agent: id.optional(),
  task: id.optional(),
  project: id.optional(),
  session: id.optional(),
  title: z.string().trim().min(1).max(200).optional(),
})
const stopRunInput = z.object({ id })

/**
 * Register the `run` kind and its `startRun` and `stopRun` actions.
 * @param workspace - workspace domain service.
 * @param domain - open work storage domain.
 * @param now - clock in epoch milliseconds.
 * @returns one disposer that removes every registration.
 */
export function registerRuns(workspace: WorkspaceDomainService, domain: WorkDomain, now: () => number): () => void {
  const disposers = [
    workspace.registerKind(RUN_KIND, adapterOf(domain, ACCESS.run)),
    workspace.registerAction('startRun', {
      authority: 'routine',
      input: startRunInput,
      plan(input, actor) {
        const agent = input.agent ?? actor.id
        const task = input.task === undefined ? undefined : ownRow(domain, ACCESS.task, input.task, actor, 'task.not-found')
        const project = input.project ?? task?.project
        const title = input.title ?? `${agent}: ${task?.title ?? 'run'}`
        const runId = input.id ?? opaqueId('run')
        const startedAt = now()
        const run: RunRecord = {
          id: runId,
          spaceId: actor.spaceId,
          agent,
          title,
          status: 'running',
          startedAt,
          rev: 1,
          ...(task === undefined ? {} : { task: task.id }),
          ...(project === undefined ? {} : { project }),
          ...(input.session === undefined ? {} : { session: input.session }),
        }
        const block: BlockRecord = {
          id: opaqueId('b'),
          spaceId: actor.spaceId,
          title,
          day: dayOf(startedAt),
          from: 11,
          to: 12,
          who: agent,
          kind: 'run',
          state: 'running',
          by: actor.id,
          run: runId,
          rev: 1,
          ...(task === undefined ? {} : { task: task.id }),
          ...(project === undefined ? {} : { project }),
        }
        return {
          target: { kind: RUN_KIND, id: EntityId(runId), label: title },
          text: { key: 'run.started', params: { title } },
          apply: () => new Changes(domain)
            .put(RUN_KIND, ACCESS.run, undefined, run)
            .put('block', ACCESS.block, undefined, block)
            .apply(entityOf(run)),
          inverse: () => ({ action: 'stopRun', input: { id: runId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof startRunInput>, WorkspaceEntity>),
    workspace.registerAction('stopRun', {
      authority: 'routine',
      input: stopRunInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.run, input.id, actor, 'run.not-found')
        const after: RunRecord = { ...before, status: 'stopped', rev: before.rev + 1 }
        const blocks = spaceRows(domain, ACCESS.block, actor).filter(block => block.run === before.id && block.state === 'running')
        return {
          target: { kind: RUN_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'run.stopped', params: { title: before.title } },
          apply: () => {
            const changes = new Changes(domain).put(RUN_KIND, ACCESS.run, before, after)
            for (const block of blocks) {
              changes.put('block', ACCESS.block, block, { ...block, state: 'done', rev: block.rev + 1 })
            }
            return changes.apply(entityOf(after))
          },
        }
      },
    } satisfies ActionDefinition<z.infer<typeof stopRunInput>, WorkspaceEntity>),
  ]
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}
