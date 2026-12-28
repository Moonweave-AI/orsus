import { type ReactNode } from 'react'
import { ApprovalCardView, approvalCardOf } from '@moonweaveai/orsus-client-ui-approval/client'
import { kit, IconShieldOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import { approvalRisk, scopesOf, type AllowScope, type InboxTranslate } from './model.ts'
import type { ApprovalCards } from './approval-cards.ts'
import { requestValues } from './request.ts'
import css from './Inbox.module.css'

/** Props of {@link ApprovalCard}. */
export interface ApprovalCardProps {
  /** The open approval. */
  readonly item: InboxEntity
  /** The agent that asked, when the person is cached. */
  readonly agent: PersonEntity | undefined
  /** Name of the member who decides. */
  readonly approver: string
  readonly t: InboxTranslate
  /** Whether this card binds document-level Cmd/Ctrl+Enter and D shortcuts (default true). */
  readonly globalKeys?: boolean | undefined
  /** Allow with the chosen scope. */
  readonly onAllow: (scope: AllowScope) => void
  /** Deny the request. */
  readonly onDeny: () => void
  /** Cards of sensitive calls, each with its complete arguments; absent, the raw arguments show. */
  readonly cards?: ApprovalCards | undefined
  /** Why this member cannot decide; replaces the allow and deny actions. */
  readonly lock?: { readonly title: string; readonly body: string } | undefined
}

/** Longest argument text shown as a row. */
const INLINE_ARGUMENTS = 60

function actionClassWords(actionClass: string, t: ApprovalCardProps['t']): string {
  switch (actionClass.trim().toLowerCase().replaceAll('_', '-')) {
    case 'read-only':
    case 'workspace-read':
    case 'read-workspace': return t('actionClass.workspaceRead')
    case 'workspace-write':
    case 'write-workspace':
    case 'file-write':
    case 'edit': return t('actionClass.workspaceWrite')
    case 'workspace-delete':
    case 'delete-workspace':
    case 'file-delete': return t('actionClass.workspaceDelete')
    case 'external-fs-read':
    case 'read-external': return t('actionClass.externalRead')
    case 'external-fs-write':
    case 'write-external': return t('actionClass.externalWrite')
    case 'external-send':
    case 'external-comms':
    case 'send-external': return t('actionClass.externalSend')
    case 'shell-exec':
    case 'bash':
    case 'command':
    case 'exec': return t('actionClass.shellExec')
    case 'network-public':
    case 'network':
    case 'http':
    case 'web':
    case 'fetch': return t('actionClass.networkPublic')
    case 'network-local': return t('actionClass.networkLocal')
    case 'browser-automation':
    case 'browser': return t('actionClass.browser')
    case 'desktop-control':
    case 'computer': return t('actionClass.computer')
    case 'credential-access':
    case 'credentials': return t('actionClass.credentials')
    case 'git-local': return t('actionClass.gitLocal')
    case 'git-remote':
    case 'git-push': return t('actionClass.gitRemote')
    case 'merge-deploy':
    case 'deploy': return t('actionClass.mergeDeploy')
    case 'privilege-change':
    case 'permissions':
    case 'autonomy': return t('actionClass.permissions')
    case 'system-settings': return t('actionClass.systemSettings')
    case 'scheduled-persistent':
    case 'schedule':
    case 'automation': return t('actionClass.schedule')
    case 'financial-transaction': return t('actionClass.financial')
    default: return t('actionClass.other')
  }
}

function capabilityWords(capability: string, t: ApprovalCardProps['t']): string {
  switch (capability.trim().toLowerCase().replaceAll('_', '-')) {
    case 'shell-exec':
    case 'bash':
    case 'terminal':
    case 'command':
    case 'exec': return t('capability.shellExec')
    case 'network':
    case 'network-public':
    case 'http':
    case 'web-fetch':
    case 'web-search': return t('capability.network')
    case 'fs-write':
    case 'file-write':
    case 'workspace-write':
    case 'edit-file':
    case 'write-file': return t('capability.fileWrite')
    case 'fs-read':
    case 'file-read':
    case 'workspace-read':
    case 'read-file': return t('capability.fileRead')
    case 'file-delete':
    case 'workspace-delete': return t('capability.fileDelete')
    case 'write-external':
    case 'external-fs-write': return t('capability.externalWrite')
    case 'external-send':
    case 'external-comms':
    case 'send-external': return t('capability.externalSend')
    case 'browser':
    case 'browser-use':
    case 'browser-automation': return t('capability.browser')
    case 'computer':
    case 'computer-use':
    case 'desktop-control': return t('capability.computer')
    case 'git':
    case 'git-local':
    case 'git-remote':
    case 'git-push': return t('capability.git')
    case 'mcp': return t('capability.mcp')
    case 'credential-access':
    case 'credentials': return t('capability.credentials')
    default: return t('capability.other')
  }
}

/** The recorded reason the policy asked, in the reader's language. */
function sourceText(source: NonNullable<InboxEntity['askedBy']>, agent: string, t: ApprovalCardProps['t']): string {
  const action = actionClassWords(source.actionClass, t)
  switch (source.by) {
    case 'level': return t('decisionSource.level', { agent, action })
    case 'mode': return t('decisionSource.mode', { agent })
    case 'sensitive-class': return t('decisionSource.sensitive-class', { action })
    case 'rule': return t('decisionSource.rule', { action })
    default: return t('decisionSource.inputCheck', { agent, action })
  }
}

/**
 * The approval card: who asks, what it causes, the complete tool call, and the allow and deny actions.
 * @param props - item, agent, state, and decision callbacks.
 * @returns the card.
 */
export function ApprovalCard({ item, agent, approver, t, globalKeys = true, onAllow, onDeny, cards, lock }: ApprovalCardProps) {
  const askedBy = item.askedBy
  const asker = agent?.name ?? t(item.agent === 'session' ? 'workSession' : 'unknownMember')
  const call = item.request === undefined ? item.toolCall : undefined
  // The headline of a workspace request sums up the action; its values follow, such as the new instructions of an agent.
  const values = item.request === undefined ? undefined : requestValues(item.toolCall?.arguments)
  // A capability the call's own arguments spell out (`git push` in the command) needs no row of its own.
  const spelledOut = item.capability !== undefined && call?.arguments?.includes(item.capability) === true
  const rows: [string, ReactNode][] = [
    ...askedBy === undefined ? []
      : [[t('decisionSource'), <span key="source" title={askedBy.actionClass}>{sourceText(askedBy, asker, t)}</span>] satisfies [string, ReactNode]],
    ...item.capability === undefined || spelledOut
      ? []
      : [[t('capability'), <span key="cap" title={item.capability}>{capabilityWords(item.capability, t)}</span>] satisfies [string, ReactNode]],
  ]
  const card = cards === undefined || call === undefined
    ? undefined
    : approvalCardOf(call.toolName, call.arguments, { generic: call.freshApproval === true })
  const takeover = cards?.onOpenTakeover
  const scopes = scopesOf(item)
  const similar = scopes.length > 1 ? item.toolCall?.similar : undefined
  // A short call with no dedicated card reads as one more row; longer arguments take the block below the rows.
  const inline = card === undefined && call?.arguments !== undefined && call.arguments.length <= INLINE_ARGUMENTS && !call.arguments.includes('\n')
  if (inline) rows.push([t('arguments'), <span key="args" className={css.mono}>{call.arguments}</span>])
  const preview = cards !== undefined && card !== undefined
    ? <ApprovalCardView card={card} t={cards.t} onOpenTakeover={takeover === undefined ? undefined : () => { takeover(item) }} />
    : values !== undefined
      ? <pre className={css.pre}>{values}</pre>
      : call?.arguments === undefined || inline ? undefined : <pre className={css.pre}>{call.arguments}</pre>
  return (
    <kit.AgentApproval
      fold={false}
      globalKeys={globalKeys}
      lock={lock === undefined ? undefined : { ...lock }}
      actor={{
        name: asker,
        kind: agent?.kind,
        avatar: agent === undefined
          ? <IconShieldOutlineRegular size={16} />
          : <kit.PersonAvatar id={agent.id} kind={agent.kind} name={agent.name} size={24} />,
      }}
      approver={approver}
      title={item.title}
      consequence={item.consequence}
      risk={approvalRisk(item)}
      repeatable={item.repeatable}
      jobScoped={call?.jobScoped === true}
      scopes={scopes}
      similar={similar === undefined ? undefined : cards?.resolveText?.(similar) ?? similar.en}
      rows={rows}
      preview={preview}
      onDecide={(choice) => { if (choice.decision === 'allow') onAllow(choice.scope); else onDeny() }} />
  )
}
