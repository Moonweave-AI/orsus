/**
 * The `attemptForbidden` action: logs and refuses security-invariant operations with localized `NEVER_REASON` text.
 * @module @moonweaveai/orsus-experimental-workspace-domain/forbidden
 */

import { z } from 'zod'
import type { ActionDefinition, WorkspaceDomainService } from './definition.ts'
import { WorkspaceActionForbidden } from './errors.ts'
import { EntityId } from './types.ts'

/** Bilingual refusal reasons (`[zh, en]`) for the ten security invariants that can never run. */
export const NEVER_REASON: Readonly<Record<string, readonly [string, string]>> = {
  'approve.own': ['智能体不能批准自己的请求', 'An agent cannot approve its own request'],
  'access.raise-self': ['智能体不能给自己提权', 'An agent cannot raise its own access'],
  'access.exceed-creator': ['不能授予超过自己的权限', 'Nobody can give more access than they hold'],
  'sandbox.bypass': ['沙箱不能被绕过', 'The sandbox cannot be bypassed'],
  'money.spend': ['智能体不能花钱或改预算', 'Agents cannot spend money or change budgets'],
  'secrets.read': ['智能体不能读取密钥', 'Agents cannot read secrets'],
  'act.frozen': ['冻结或已归档的智能体不能行动', 'A frozen or archived agent cannot act'],
  'act.viewer': ['查看者只能阅读', 'Viewers can only read'],
  'act.manager-decides': ['只有空间所有者或管理员可以批准此操作', 'Only a Space owner or admin can approve this'],
  'allowance.grant-by-agent': ['只有成员能授予临时许可', 'Only members can grant an allowance'],
  'settings.agent-change': ['智能体不能修改自主程度', 'Agents cannot change autonomy'],
}

const attemptForbiddenInput = z.object({ op: z.string().min(1) })

/**
 * Register `attemptForbidden` on the workspace domain.
 * @param workspace - the domain to register with.
 * @returns the disposer that removes the registration.
 */
export function registerForbidden(workspace: WorkspaceDomainService): () => void {
  return workspace.registerAction('attemptForbidden', {
    authority: 'never',
    input: attemptForbiddenInput,
    plan(input, actor) {
      const pair = NEVER_REASON[input.op]
      const text = pair === undefined ? { key: input.op } : { key: input.op, params: { zh: pair[0], en: pair[1] } }
      throw new WorkspaceActionForbidden(text, { kind: 'person', id: EntityId(actor.id) }, text)
    },
  } satisfies ActionDefinition<z.infer<typeof attemptForbiddenInput>>)
}
