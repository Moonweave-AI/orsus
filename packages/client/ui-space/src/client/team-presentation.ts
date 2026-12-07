/** Localized task states, configured models, and durable Teams activity facts. */
import type { TeamActivity, TeamTask } from '@moonweaveai/cantilune-space/types'
import type { SpaceInjected } from './index.ts'
import type { SpaceKey } from './locales.ts'
import type { SpaceTranslate } from './SpacePage.tsx'

const AUDIT_ACTIONS: Readonly<Record<string, SpaceKey>> = {
  'agent-saved': 'teams.action.member',
  'create-page': 'teams.action.createPage', 'update-page': 'teams.action.edit', edit: 'teams.action.edit',
  'append-revision': 'teams.action.revision', move: 'teams.action.move', restore: 'teams.action.restore',
  rename: 'teams.action.rename', trash: 'teams.action.trash', trashed: 'teams.action.trash', active: 'teams.action.restore',
  purge: 'teams.action.delete', 'delete-original': 'teams.action.delete', 'cross-space-copy': 'teams.action.copy',
  share: 'teams.action.share', publish: 'teams.action.publish', uncite: 'teams.action.unlink',
  invite: 'teams.action.invite', login: 'teams.action.login', 'remove-member': 'teams.action.removeMember',
  'set-role': 'teams.action.permissions', 'set-property': 'teams.action.property',
  'save-property-definition': 'teams.action.property', 'remove-property-definition': 'teams.action.property',
  'start-run': 'teams.action.started', run: 'teams.action.started', accept: 'teams.action.accepted',
  reopen: 'teams.action.reopen', 'agent-reply': 'teams.action.reply', 'work-set': 'teams.action.context',
  conflict: 'teams.action.conflict', batch: 'teams.action.batch',
}
const TEAM_ACTIONS: Readonly<Record<string, SpaceKey>> = {
  'member-responsibility': 'teams.action.responsibility', 'collaborator-message': 'teams.action.message',
  'write-page': 'teams.action.revision', 'read-page': 'teams.action.read', 'collaborator-task': 'teams.action.delegated',
  'task-assigned': 'teams.action.delegated', 'task-agreement': 'teams.action.edit',
  'team-task-created': 'teams.action.created', 'team-task-started': 'teams.action.started',
  'human-task-start': 'teams.action.started', 'human-task-submit': 'teams.action.submitted', 'human-task-accept': 'teams.action.accepted',
  'team-task-file-attached': 'teams.action.attached',
  'run-starting': 'teams.action.started', 'run-running': 'teams.action.started', 'run-waiting': 'teams.action.waiting',
  'run-submitted': 'teams.action.submitted', 'run-failed': 'teams.action.failed', 'run-cancelled': 'teams.action.cancelled',
  'run-archived': 'teams.action.archived', 'approval-requested': 'teams.action.approval',
  'approval-approved': 'teams.action.approved', 'approval-rejected': 'teams.action.rejected',
  'input-requested': 'teams.action.input', 'input-answered': 'teams.action.answered',
}
/**
 * List the activity action codes grouped by their common display label.
 * @returns localized label keys and all known codes shown under each label.
 */
export function teamActivityActionGroups(): readonly { key: SpaceKey; actions: readonly string[] }[] {
  const groups = new Map<SpaceKey, string[]>()
  for (const [action, key] of Object.entries({ ...AUDIT_ACTIONS, ...TEAM_ACTIONS })) {
    const actions = groups.get(key)
    if (actions === undefined) groups.set(key, [action])
    else actions.push(action)
  }
  return [...groups].map(([key, actions]) => ({ key, actions }))
}

const OUTCOMES: Readonly<Record<string, SpaceKey | undefined>> = {
  succeeded: 'teams.outcome.succeeded', failed: 'teams.outcome.failed', denied: 'teams.outcome.denied', partial: 'teams.outcome.partial',
}
const DETAILS: Readonly<Record<string, SpaceKey | undefined>> = {
  'page created': 'teams.action.createPage', 'page creation recovered': 'teams.action.createPage',
  'page updated': 'teams.action.edit', 'page metadata saved': 'teams.action.edit', 'page head advanced': 'teams.action.revision',
  'revision appended': 'teams.action.revision', 'mounted file bytes written': 'teams.action.fileSaved',
  'signed in': 'teams.action.login', password: 'teams.detail.password', 'run started': 'teams.action.started',
  'record prepared for execution': 'teams.action.context', 'property saved': 'teams.action.property',
  'property definition saved': 'teams.action.property', 'property definition removed': 'teams.action.property',
  'property value removed': 'teams.action.property', 'property trigger removed': 'teams.action.property',
  removed: 'teams.action.removeMember', confirm: 'teams.detail.confirm',
}

/**
 * Present the task's current state independently from earlier execution progress.
 * @param task - authoritative task state and optional current progress detail.
 * @param t - localized task-state labels.
 * @returns current progress for active work, otherwise the task's saved state.
 */
export function teamTaskLabel(task: Pick<TeamTask,
  'status' | 'stage' | 'acceptanceReason' | 'historicalAcceptance' | 'verificationFor' | 'workingCopy'>, t: SpaceTranslate): string {
  const label = task.acceptanceReason != null ? t(task.historicalAcceptance?.accepted === true
    ? `teams.acceptance.historical.${task.acceptanceReason}` : `teams.acceptance.${task.acceptanceReason}`)
    : task.status === 'done' && task.workingCopy !== undefined
      ? t(task.workingCopy.outputPageIds.length > 0 ? 'teams.acceptance.workingChanged' : 'teams.acceptance.selectedAccepted')
      : (task.status === 'running' || task.status === 'waiting' || task.status === 'paused' || task.status === 'review') && task.stage
        ? task.stage : t(`status.${task.status}`)
  return task.verificationFor === undefined ? label : `${t(`teams.verification.${task.verificationFor.kind}`)} · ${label}`
}

/**
 * Resolve a stored route through the Host model directory for product display.
 * @param modelId - configured provider/model route.
 * @param catalog - currently loaded model directory.
 * @param t - localized loading and unavailable labels.
 * @returns the provider's friendly model name without exposing an internal route as the label.
 */
export function teamModelName(modelId: string | null, catalog: Awaited<ReturnType<SpaceInjected['loadModels']>> | null,
  t: SpaceTranslate): string {
  if (catalog === null) return t('agent.modelsLoading')
  for (const group of catalog.groups) {
    const model = group.models.find(item => `${group.id}/${item.id}` === modelId)
    if (model !== undefined) return model.name
  }
  return t('teams.modelUnavailable')
}

/**
 * Present a durable action without translating user-authored messages or names.
 * @param item - authorized activity row from the space ledger.
 * @param t - localized operation, outcome, and local-user labels.
 * @returns display fields preserving the event's diagnostic and affected-resource data.
 */
export function teamActivityText(item: TeamActivity, t: SpaceTranslate): { actor: string; action: string; detail: string } {
  const actor = item.actorId === 'owner' && item.actorName === 'owner' ? t('comment.you') : item.actorName
  if ((item.action === 'run' || item.action === 'start-run') && item.detail === 'denied: confirm') {
    return { actor, action: t('teams.action.executionRequested'), detail: t('teams.detail.waitingConfirm') }
  }
  const actionKey = AUDIT_ACTIONS[item.action] ?? TEAM_ACTIONS[item.action]
  let detail = item.detail
  const revisionVerb = item.action === 'write-page' ? 'Saved' : item.action === 'read-page' ? 'Read' : null
  const generatedRevision = /^(Saved|Read) revision [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.exec(detail)
  if (revisionVerb !== null && generatedRevision?.[1] === revisionVerb && actionKey !== undefined) detail = t(actionKey)
  if (AUDIT_ACTIONS[item.action] !== undefined || TEAM_ACTIONS[item.action] === undefined) {
    const match = /^(.*?)(succeeded|failed|denied|partial): (.*)$/su.exec(detail)
    const prefix = match?.[1], status = match?.[2], message = match?.[3]
    if (prefix !== undefined && status !== undefined && message !== undefined) {
      const outcome = OUTCOMES[status]
      const detailKey = DETAILS[message]
      const description = detailKey !== undefined && detailKey === actionKey ? '' : detailKey === undefined ? message : t(detailKey)
      detail = `${prefix}${outcome === undefined ? status : t(outcome)}${description === '' ? '' : ` · ${description}`}`
    }
  } else if (item.action.startsWith('run-') && item.detail === item.action.slice(4) && actionKey !== undefined) {
    detail = t(actionKey)
  }
  return { actor, action: t(actionKey ?? 'teams.action.other'), detail }
}

/**
 * Summarize one activity for the member directory without repeating its action.
 * @param item - authorized activity row from the space ledger.
 * @param t - localized activity labels.
 * @returns the action and any distinct detail, separated by a middle dot.
 */
export function teamActivitySummary(item: TeamActivity, t: SpaceTranslate): string {
  const display = teamActivityText(item, t)
  return display.detail === '' || display.detail === display.action ? display.action : `${display.action} · ${display.detail}`
}
