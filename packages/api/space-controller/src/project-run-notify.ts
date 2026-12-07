/**
 * Logged project completion notices preserve the initiating conversation's current selection.
 * @module dsh-api-space-controller/project-run-notify
 */
import type { Context } from '@moonweaveai/cordis'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import type { ProjectRunRecord } from '@moonweaveai/cantilune-cantilune-tools'
import { SessionId } from '@moonweaveai/cantilune-session'
import { SpaceStateError } from '@moonweaveai/cantilune-space'
import type {} from './native-conversation-context.ts'

/**
 * Queue a terminal notice only for the still-authorized originating owner request.
 * Delivery failures never change committed project state; observation remains authoritative.
 * @param ctx - current Agent, projection, permission, and ledger services.
 * @param record - durably committed completed or blocked project execution.
 */
export function notifyProjectRun(ctx: Context, record: ProjectRunRecord): void {
  try {
    if (record.phase !== 'completed' && record.phase !== 'blocked'
      || record.initiatorRequestId === null || record.initiatorSessionId === null) return
    const agents = ctx.get('agents')
    const agent = agents?.get(SessionId(record.initiatorSessionId))
    if (agent === undefined || !agents?.roots().includes(agent) || agent.session.header.origin === 'subagent'
      || (agent.session.header.delegationDepth ?? 0) > 0) return
    const state = ctx.get('sessionProjections')?.stateOf(agent.session, 'nativeConversationAuthorization')
    if (state === undefined || !state.localOwner || !state.continuationAllowed
      || state.requestId !== record.initiatorRequestId || state.spaceId === null) return
    const registry = ctx.get('spaceRegistry')
    if (registry === undefined) throw new Error('project completion delivery requires the space registry')
    if (registry.getSessionWorkSet(String(agent.id))?.aiMemberId != null || registry.getSessionRun(String(agent.id)) !== undefined) return
    registry.assertPageAction(record.projectId, record.authorizer, 'read')
    const text = `Native project execution ${record.id} is ${record.phase}. ${JSON.stringify({
      projectRunId: record.id, projectId: record.projectId, spaceId: record.spaceId, phase: record.phase,
      revision: record.revision, reason: record.reason, deliveryTaskId: record.deliveryTaskId,
    })}. Inspect current project execution and retained delivery evidence before reporting the outcome. This notice grants no permissions, changes no selection, and authorizes no new work.`
    const message = createUserMessage({ content: [{ type: 'text', text }], source: {
      kind: 'native-context', form: 'snapshot', spaceId: state.spaceId, projectId: state.projectId, pageId: state.pageId,
      sections: [{ name: 'cantilune:project-execution', text }],
    } })
    if (ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode === 'read-only') agent.inject(message)
    else agent.followup(message)
  } catch (error) {
    if (error instanceof SpaceStateError && (error.code === 'page/forbidden' || error.code === 'page/not-found')) return
    ctx.logger.warn('Project execution state is retained; its conversation notice was not queued. Inspect the project execution.', error)
  }
}
