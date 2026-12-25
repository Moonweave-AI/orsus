/** Scoped confirmation shown before a permission mode is raised to Full access. */
import { useState, type ReactNode } from 'react'
import { RiskConfirmation } from '@moonweaveai/orsus-client-ui-primitives'
import type { UnifiedPermissionMode } from './GrantsPopover.tsx'
import type { SessionTranslate } from './translate.ts'

/**
 * What a Full access change applies to. `agent` changes one agent's permission for all its work, together with the open
 * Session when `session` is set; `session` changes only the open Session; `channel` changes every agent in a conversation.
 */
export type FullAccessScope =
  | { readonly kind: 'agent'; readonly agentName: string; readonly session: boolean }
  | { readonly kind: 'session' }
  | { readonly kind: 'channel' }

/**
 * Report whether a change raises any of the current modes to Full access and therefore needs a confirmation.
 * @param current - the mode of each target before the change.
 * @param next - the requested mode.
 * @returns `true` when `next` is Full access and at least one target is not.
 */
export function raisesToFullAccess(current: readonly UnifiedPermissionMode[], next: UnifiedPermissionMode): boolean {
  return next === 'full' && current.some(mode => mode !== 'full')
}

/** Props of {@link FullAccessConfirmation}. */
export interface FullAccessConfirmationProps {
  /** Who the change applies to; it selects the title and description. */
  readonly scope: FullAccessScope
  /** Translator of the Session chrome namespace. */
  readonly t: SessionTranslate
  /** Keep the previous mode and close the confirmation. */
  readonly onCancel: () => void
  /** Apply Full access and close the confirmation. */
  readonly onConfirm: () => void
}

function copyOf(scope: FullAccessScope, t: SessionTranslate): { readonly title: string; readonly description: string } {
  switch (scope.kind) {
    case 'agent': return {
      title: t('fullAccessConfirmAgentTitle', { agentName: scope.agentName }),
      description: t(scope.session ? 'fullAccessConfirmAgentSessionDesc' : 'fullAccessConfirmAgentDesc', { agentName: scope.agentName }),
    }
    case 'session': return { title: t('fullAccessConfirmSessionTitle'), description: t('fullAccessConfirmSessionDesc') }
    case 'channel': return { title: t('fullAccessConfirmChannelTitle'), description: t('fullAccessConfirmChannelDesc') }
  }
}

/**
 * Render the risk acknowledgement for one pending Full access change. Mount it only while a change is pending, so each
 * request starts unacknowledged.
 * @param props - the scope, translator, and the cancel and confirm callbacks.
 * @returns the confirmation dialog.
 */
export function FullAccessConfirmation({ scope, t, onCancel, onConfirm }: FullAccessConfirmationProps): ReactNode {
  const [acknowledged, setAcknowledged] = useState(false)
  const { title, description } = copyOf(scope, t)
  return (
    <RiskConfirmation
      open
      title={title}
      description={description}
      acknowledgeLabel={t('fullAccessAcknowledge')}
      cancelLabel={t('fullAccessCancel')}
      closeLabel={t('fullAccessCancel')}
      confirmLabel={t('fullAccessConfirm')}
      acknowledged={acknowledged}
      onAcknowledgedChange={setAcknowledged}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}
