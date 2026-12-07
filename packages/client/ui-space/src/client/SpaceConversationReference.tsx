/** A reference keeps navigation failures beside the message that owns it. */
import { useState } from 'react'
import { Button, ReferenceChip } from '@moonweaveai/cantilune-client-ui-primitives'
import type { UserTextNodeProps } from '@moonweaveai/cantilune-client-ui-conversation/client'
import type { InjectFace, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from './conversation-references.ts'

/** Current-reader navigation callback, never a grant carried by the reference itself. */
export interface SpaceConversationReferenceInjected {
  readonly openContentReference: (url: string) => Promise<void>
}

/**
 * Present a persisted workspace mention and preserve its source on navigation failure.
 * @param props - parsed reference, interaction policy, navigation, and localized copy.
 * @returns inline reference with local retry feedback.
 */
export function SpaceConversationReference({ node, raw, interactive, openContentReference, t }:
  Pick<UserTextNodeProps<'workspace-content'>, 'node' | 'raw' | 'interactive'> & InjectFace<SpaceConversationReferenceInjected> & PropsLocale<'space'>) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = (): void => {
    if (pending) return
    setPending(true)
    setError(null)
    void openContentReference(node.data.url).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : t('reference.openFailed'))
    }).finally(() => { setPending(false) })
  }
  return <span aria-busy={pending}>
    <ReferenceChip label={node.data.label} appearance={node.data.appearance} title={raw}
      {...interactive ? { onActivate: open } : {}} />
    {error === null ? null : <span role="alert">{error} <Button size="sm" variant="ghost" disabled={pending}
      onClick={open}>{t('reference.retry')}</Button></span>}
  </span>
}

/** Shared navigation failure visible in the conversation that still owns the failed link. */
export interface SpaceReferenceFeedbackInjected {
  readonly hooks: {
    readonly referenceError: import('@moonweaveai/cantilune-client-store').ObservableSnapshot<string | null>
  }
  readonly dismiss: () => void
}

/**
 * Keep failed draft or Markdown-link navigation visible without discarding the conversation.
 * @param props - current navigation error and dismissal.
 * @returns localized failure feedback, or no overlay.
 */
export function SpaceReferenceFeedback({ useReferenceError, dismiss, t }:
  InjectFace<SpaceReferenceFeedbackInjected> & PropsLocale<'space'>) {
  const error = useReferenceError(value => value)
  return error === null ? null : <div role="alert">{error} <Button size="sm" variant="ghost" onClick={dismiss}>
    {t('reference.close')}
  </Button></div>
}
