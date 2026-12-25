/** Pure mutation dispatchers and CSV export helpers for the Goals controller. */
import { toSpreadsheetText } from '@moonweaveai/orsus-client-ui-primitives'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { GoalFields } from './entity.ts'
import type { GoalPeekOps } from './GoalParts.tsx'
import type { GoalActionOptions, GoalOutcome } from './Goals.tsx'
import { goalDate, goalHealth, isoDateOf, type GoalsTranslate } from './model.ts'

type GoalWithId = GoalFields & { readonly id: string }

/**
 * Extract a string entity id from a store action result value.
 * @param value - action return value.
 * @returns non-empty id string, or `undefined`.
 */
export function idOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value !== '') return value
  if (value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'string') {
    return value.id
  }
  return undefined
}

/**
 * Download `goals.csv` with spreadsheet-formula escaping for all live and archived goals.
 * @param goals - non-trashed goals.
 * @param displayName - resolver for owner display names.
 */
export function downloadGoalsCsv(
  goals: readonly GoalWithId[],
  displayName: (id: string | null | undefined) => string,
): void {
  const pct = (value: number): string => `${Math.round(value * 100)}%`
  const rows = [
    ['title', 'owner', 'start', 'due', 'progress', 'health', 'key_results'],
    ...goals.map(goal => [
      goal.title,
      goal.owner === null ? '' : displayName(goal.owner),
      isoDateOf(goal.startsAt),
      isoDateOf(goal.endsAt),
      pct(goal.progress),
      goalHealth(goal) ?? '',
      String(goal.krs.length),
    ]),
  ]
  const csv = rows.map(row => row.map(cell => `"${toSpreadsheetText(cell).replaceAll('"', '""')}"`).join(',')).join('\n')
  try {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    link.download = 'goals.csv'
    link.click()
  } catch (_error: unknown) {
    // Sandboxed webviews or jsdom without URL.createObjectURL still report the export notice.
  }
}

/** Dependencies of {@link buildGoalOps}. */
export interface BuildGoalOpsContext {
  readonly t: GoalsTranslate
  readonly goal: GoalWithId
  readonly viewerId?: string | undefined
  readonly displayName: (id: string | null | undefined) => string
  readonly run: (action: string, input: JsonValue, options?: GoalActionOptions) => Promise<GoalOutcome>
  readonly act: (action: string, input: JsonValue, okText: string, options?: GoalActionOptions) => Promise<GoalOutcome>
  readonly clearNotice: () => void
  readonly reportError: (key: GoalOutcome & { readonly ok: false }) => void
  readonly selectGoal: (goalId: string) => void
  readonly requestDelete: (goalId: string) => void
  readonly launchAgent?: ((agentId?: string) => void) | undefined
}

/**
 * Construct the {@link GoalPeekOps} callbacks bound to one goal record.
 * @param ctx - translator, goal, viewer id, and store runners.
 * @returns bound goal operations.
 */
export function buildGoalOps(ctx: BuildGoalOpsContext): GoalPeekOps {
  const { t, goal, viewerId, displayName, run, act, clearNotice, reportError, selectGoal, requestDelete, launchAgent } = ctx
  return {
    updateGoal: (edit) => {
      const [patch, said]: readonly [Record<string, JsonValue>, string] = 'title' in edit
        ? [{ title: edit.title }, t('done.renamed', { title: edit.title })]
        : 'desc' in edit
          ? [{ desc: edit.desc }, t('done.desc')]
          : 'confidence' in edit
            ? [{ confidence: edit.confidence }, t('done.health', { health: t(`health.${edit.confidence}`) })]
            : 'owner' in edit
              ? [
                { owner: edit.owner, people: [...edit.people] },
                edit.owner === null ? t('done.updated') : t('done.owner', { name: displayName(edit.owner) }),
              ]
              : 'people' in edit
                ? [{ people: [...edit.people] }, t('done.people')]
                : 'start' in edit
                  ? [{ start: edit.start }, t('done.start', { date: goalDate(t, Date.parse(`${edit.start}T00:00:00Z`)) })]
                  : 'done' in edit
                    ? [{ done: edit.done }, t(edit.done ? 'done.achieved' : 'done.reopened')]
                    : [{ end: edit.end }, t('done.due', { date: goalDate(t, Date.parse(`${edit.end}T00:00:00Z`)) })]
      void act('updateGoal', { id: goal.id, patch }, said)
    },
    updateKr: (kr, edit) => {
      const [patch, said]: readonly [Record<string, JsonValue>, string] = 'name' in edit
        ? [{ name: edit.name }, t('done.krRenamed', { name: edit.name })]
        : 'current' in edit
          ? [
            { current: edit.current, ...(edit.note === undefined ? {} : { note: edit.note }) },
            t('done.krCurrent', { name: kr.name, value: edit.current }),
          ]
          : 'note' in edit
            ? [{ note: edit.note }, t('done.krNote', { name: kr.name })]
            : [{ target: edit.target }, t('done.krTarget', { name: kr.name, value: edit.target })]
      void act('updateKeyResult', { goal: goal.id, kr: kr.id, patch }, said)
    },
    addKr: (name, start, target, unit) => {
      void act('createKeyResult', { goal: goal.id, name, start, target, unit }, t('done.krAdded', { name }))
    },
    deleteKr: (kr, name) => { void act('deleteKeyResult', { goal: goal.id, kr }, t('done.krDeleted', { name })) },
    moveKr: (kr, by) => { void act('moveKeyResult', { goal: goal.id, kr, by }, t('done.reordered')) },
    postCheckIn: (health, text, draft = false) => {
      clearNotice()
      return (async () => {
        if (!draft) {
          const updated = await run('updateGoal', { id: goal.id, patch: { confidence: health } })
          if (!updated.ok) { reportError(updated); return false }
        }
        return (await act('checkIn', { goal: goal.id, health, text, draft }, t(draft ? 'done.checkInDraft' : 'done.checkInPosted'))).ok
      })()
    },
    publishCheckIn: (checkin) => { void act('publishCheckIn', { goal: goal.id, checkin }, t('done.checkInPublished')) },
    discardCheckIn: (checkin) => { void act('discardCheckIn', { goal: goal.id, checkin }, t('done.checkInDiscarded')) },
    deleteCheckIn: (checkin) => { void act('deleteCheckIn', { goal: goal.id, checkin }, t('done.checkInDeleted')) },
    linkProject: (project, name) => { void act('linkProject', { goal: goal.id, project }, t('projects.linked', { name })) },
    unlinkProject: (project, name) => { void act('linkProject', { goal: goal.id, project, unlink: true }, t('projects.unlinked', { name })) },
    createAndLinkProject: (name) => {
      clearNotice()
      void (async () => {
        const created = await run('createProject', { name, ...(viewerId === undefined ? {} : { lead: viewerId }) })
        if (!created.ok) { reportError(created); return }
        const projectId = idOf(created.value)
        if (projectId !== undefined) await act('linkProject', { goal: goal.id, project: projectId }, t('projects.createdLinked', { name }))
      })()
    },
    duplicate: () => {
      void (async () => {
        const created = await act('createGoal', {
          title: `${goal.title}${t('duplicate.suffix')}`,
          ...(goal.desc === undefined ? {} : { desc: goal.desc }),
          ...(viewerId === undefined ? {} : { owner: viewerId }),
          end: isoDateOf(goal.endsAt),
          people: goal.people,
          projects: goal.projects,
          keyResults: goal.krs.map(kr => ({
            name: kr.name, start: kr.start, target: kr.target, unit: kr.unit,
            ...(kr.weight === undefined ? {} : { weight: kr.weight }),
          })),
        }, t('duplicated'))
        const newId = created.ok ? idOf(created.value) : undefined
        if (newId !== undefined) selectGoal(newId)
      })()
    },
    toggleArchive: () => {
      const next = goal.archived !== true
      void act('archiveGoal', next ? { id: goal.id } : { id: goal.id, archived: false }, t(next ? 'done.archived' : 'done.restored'))
    },
    requestDelete: () => { requestDelete(goal.id) },
    ...(launchAgent === undefined ? {} : { openAgentSession: launchAgent }),
  }
}
