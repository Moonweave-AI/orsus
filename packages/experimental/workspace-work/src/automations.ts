/**
 * The `schedule` and `automation` entity kinds and their actions (`createSchedule`, `updateSchedule`,
 * `setSchedulePaused`, `deleteSchedule`, `createAutomation`, `updateAutomation`, `setAutomationOn`,
 * `deleteAutomation`, and `runNow`).
 * @module @moonweaveai/dsh-experimental-workspace-work/automations
 */

import { z } from 'zod'
import {
  EntityId, WorkspaceActionInvalid, type ActionDefinition, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/dsh-experimental-workspace-domain'
import { opaqueId } from './ids.ts'
import { ACCESS, Changes, adapterOf, applyPatch, entityOf, ownRow, undoPatch, type WorkDomain } from './kernel.ts'
import { OVERLAP_POLICY, type AutomationRecord, type RunLogRecord, type ScheduleRecord } from './schema.ts'

/** Kind name of recurring schedules. */
export const SCHEDULE_KIND = 'schedule'

/** Kind name of event-driven automations. */
export const AUTOMATION_KIND = 'automation'

const id = z.string().min(1).max(120)
const text = z.string().trim().min(1).max(200)
const idInput = z.object({ id })

const createScheduleInput = z.object({
  id: id.optional(),
  title: text,
  owner: id.optional(),
  every: z.string().trim().min(1).max(120),
  project: id.optional(),
  paused: z.boolean().optional(),
  instruction: z.string().max(4000).optional(),
  overlap: z.enum(OVERLAP_POLICY).optional(),
  notify: z.boolean().optional(),
  rev: z.number().int().positive().optional(),
})
const updateScheduleInput = z.object({
  id,
  patch: z.object({
    title: text.optional(),
    owner: id.optional(),
    every: z.string().trim().min(1).max(120).optional(),
    project: id.nullable().optional(),
    instruction: z.string().max(4000).nullable().optional(),
    overlap: z.enum(OVERLAP_POLICY).nullable().optional(),
    notify: z.boolean().nullable().optional(),
  }),
})
const setSchedulePausedInput = z.object({ id, paused: z.boolean() })

const createAutomationInput = z.object({
  id: id.optional(),
  title: text,
  owner: id.optional(),
  trigger: text,
  project: id.optional(),
  on: z.boolean().optional(),
  instruction: z.string().max(4000).optional(),
  overlap: z.enum(OVERLAP_POLICY).optional(),
  notify: z.boolean().optional(),
  rev: z.number().int().positive().optional(),
})
const updateAutomationInput = z.object({
  id,
  patch: z.object({
    title: text.optional(),
    owner: id.optional(),
    trigger: text.optional(),
    project: id.nullable().optional(),
    instruction: z.string().max(4000).nullable().optional(),
    overlap: z.enum(OVERLAP_POLICY).nullable().optional(),
    notify: z.boolean().nullable().optional(),
  }),
})
const setAutomationOnInput = z.object({ id, on: z.boolean() })
const runNowInput = z.object({
  kind: z.enum([SCHEDULE_KIND, AUTOMATION_KIND]),
  id,
  fail: z.boolean().optional(),
})

/**
 * Register the `schedule` and `automation` kinds and their actions.
 * @param workspace - workspace domain service.
 * @param domain - open work storage domain.
 * @param now - clock in epoch milliseconds.
 * @returns one disposer that removes every registration.
 */
export function registerAutomations(workspace: WorkspaceDomainService, domain: WorkDomain, now: () => number): () => void {
  const disposers = [
    workspace.registerKind(SCHEDULE_KIND, adapterOf(domain, ACCESS.schedule)),
    workspace.registerKind(AUTOMATION_KIND, adapterOf(domain, ACCESS.automation)),
    workspace.registerAction('createSchedule', {
      authority: 'routine',
      input: createScheduleInput,
      plan(input, actor) {
        const schedId = input.id ?? opaqueId('sc')
        if (ACCESS.schedule.get(domain, schedId) !== undefined) throw new WorkspaceActionInvalid({ key: 'schedule.exists' })
        const row: ScheduleRecord = {
          id: schedId,
          spaceId: actor.spaceId,
          title: input.title,
          owner: input.owner ?? actor.id,
          every: input.every,
          paused: input.paused ?? false,
          rev: input.rev ?? 1,
          ...(input.project === undefined ? {} : { project: input.project }),
          ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
          ...(input.overlap === undefined ? {} : { overlap: input.overlap }),
          ...(input.notify === undefined ? {} : { notify: input.notify }),
        }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(schedId), label: row.title },
          text: { key: 'schedule.created', params: { title: row.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, undefined, row).apply(entityOf(row)),
          inverse: () => ({ action: 'deleteSchedule', input: { id: schedId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createScheduleInput>, WorkspaceEntity>),
    workspace.registerAction('updateSchedule', {
      authority: 'routine',
      input: updateScheduleInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        const after: ScheduleRecord = { ...applyPatch(before, input.patch), rev: before.rev + 1 }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: after.title },
          text: { key: 'schedule.updated', params: { title: after.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'updateSchedule', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateScheduleInput>, WorkspaceEntity>),
    workspace.registerAction('setSchedulePaused', {
      authority: 'routine',
      input: setSchedulePausedInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        const { pausedBy: _pausedBy, ...bare } = before
        const after: ScheduleRecord = {
          ...bare,
          paused: input.paused,
          ...(input.paused ? { pausedBy: 'user' as const } : {}),
          rev: before.rev + 1,
        }
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.title },
          text: { key: input.paused ? 'schedule.paused' : 'schedule.resumed', params: { title: before.title } },
          apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'setSchedulePaused', input: { id: before.id, paused: before.paused } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setSchedulePausedInput>, WorkspaceEntity>),
    workspace.registerAction('deleteSchedule', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
        return {
          target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'schedule.deleted', params: { title: before.title } },
          apply: () => new Changes(domain).removing(SCHEDULE_KIND, ACCESS.schedule, before).apply(entityOf(before)),
          inverse: () => ({
            action: 'createSchedule',
            input: {
              id: before.id, title: before.title, owner: before.owner, every: before.every, paused: before.paused, rev: before.rev + 2,
              ...(before.project === undefined ? {} : { project: before.project }),
              ...(before.instruction === undefined ? {} : { instruction: before.instruction }),
              ...(before.overlap === undefined ? {} : { overlap: before.overlap }),
              ...(before.notify === undefined ? {} : { notify: before.notify }),
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, WorkspaceEntity>),
    workspace.registerAction('createAutomation', {
      authority: 'routine',
      input: createAutomationInput,
      plan(input, actor) {
        const autoId = input.id ?? opaqueId('au')
        if (ACCESS.automation.get(domain, autoId) !== undefined) throw new WorkspaceActionInvalid({ key: 'automation.exists' })
        const row: AutomationRecord = {
          id: autoId,
          spaceId: actor.spaceId,
          title: input.title,
          owner: input.owner ?? actor.id,
          trigger: input.trigger,
          on: input.on ?? true,
          rev: input.rev ?? 1,
          ...(input.project === undefined ? {} : { project: input.project }),
          ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
          ...(input.overlap === undefined ? {} : { overlap: input.overlap }),
          ...(input.notify === undefined ? {} : { notify: input.notify }),
        }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(autoId), label: row.title },
          text: { key: 'automation.created', params: { title: row.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, undefined, row).apply(entityOf(row)),
          inverse: () => ({ action: 'deleteAutomation', input: { id: autoId } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof createAutomationInput>, WorkspaceEntity>),
    workspace.registerAction('updateAutomation', {
      authority: 'routine',
      input: updateAutomationInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        const after: AutomationRecord = { ...applyPatch(before, input.patch), rev: before.rev + 1 }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: after.title },
          text: { key: 'automation.updated', params: { title: after.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'updateAutomation', input: { id: before.id, patch: undoPatch(before, input.patch) } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof updateAutomationInput>, WorkspaceEntity>),
    workspace.registerAction('setAutomationOn', {
      authority: 'routine',
      input: setAutomationOnInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        const { pausedBy: _pausedBy, ...bare } = before
        const after: AutomationRecord = {
          ...bare,
          on: input.on,
          ...(input.on ? {} : { pausedBy: 'user' as const }),
          rev: before.rev + 1,
        }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.title },
          text: { key: input.on ? 'automation.enabled' : 'automation.disabled', params: { title: before.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
          inverse: () => ({ action: 'setAutomationOn', input: { id: before.id, on: before.on } }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof setAutomationOnInput>, WorkspaceEntity>),
    workspace.registerAction('deleteAutomation', {
      authority: 'routine',
      input: idInput,
      plan(input, actor) {
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'automation.deleted', params: { title: before.title } },
          apply: () => new Changes(domain).removing(AUTOMATION_KIND, ACCESS.automation, before).apply(entityOf(before)),
          inverse: () => ({
            action: 'createAutomation',
            input: {
              id: before.id, title: before.title, owner: before.owner, trigger: before.trigger, on: before.on, rev: before.rev + 2,
              ...(before.project === undefined ? {} : { project: before.project }),
              ...(before.instruction === undefined ? {} : { instruction: before.instruction }),
              ...(before.overlap === undefined ? {} : { overlap: before.overlap }),
              ...(before.notify === undefined ? {} : { notify: before.notify }),
            },
          }),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof idInput>, WorkspaceEntity>),
    workspace.registerAction('runNow', {
      authority: 'routine',
      input: runNowInput,
      plan(input, actor) {
        const entry: RunLogRecord = {
          id: opaqueId('rl'),
          at: now(),
          status: input.fail === true ? 'failed' : 'ok',
          by: actor.id,
          manual: true,
        }
        if (input.kind === SCHEDULE_KIND) {
          const before = ownRow(domain, ACCESS.schedule, input.id, actor, 'schedule.not-found')
          if (before.paused) throw new WorkspaceActionInvalid({ key: 'run.paused' })
          const after: ScheduleRecord = { ...before, history: [entry, ...(before.history ?? [])], rev: before.rev + 1 }
          return {
            target: { kind: SCHEDULE_KIND, id: EntityId(before.id), label: before.title },
            text: { key: 'run.manual', params: { title: before.title } },
            apply: () => new Changes(domain).put(SCHEDULE_KIND, ACCESS.schedule, before, after).apply(entityOf(after)),
          }
        }
        const before = ownRow(domain, ACCESS.automation, input.id, actor, 'automation.not-found')
        if (!before.on) throw new WorkspaceActionInvalid({ key: 'run.paused' })
        const after: AutomationRecord = { ...before, history: [entry, ...(before.history ?? [])], rev: before.rev + 1 }
        return {
          target: { kind: AUTOMATION_KIND, id: EntityId(before.id), label: before.title },
          text: { key: 'run.manual', params: { title: before.title } },
          apply: () => new Changes(domain).put(AUTOMATION_KIND, ACCESS.automation, before, after).apply(entityOf(after)),
        }
      },
    } satisfies ActionDefinition<z.infer<typeof runNowInput>, WorkspaceEntity>),
  ]
  return () => { for (const dispose of disposers.toReversed()) dispose() }
}
