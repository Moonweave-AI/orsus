/** Retained standard Conversation occurrence for one person's AI member conversation. */
import { useEffect, useState } from 'react'
import type { SessionReference } from '@moonweaveai/cantilune-api-session-controller/client'
import type { InjectFace, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'
import { Button, StateDot } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceAgentConversation.module.css'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface SlotMap {
    /** Independent Session lifetime inside the AI member page. */
    'space.agent.conversation': { kind: 'single'; scope: 'root'; owner: { sessionId: string } }
    /** Shared transcript and composer in the retained Session scope. */
    'space.agent.session': { kind: 'single'; scope: 'session' }
  }
}

declare module '@moonweaveai/cantilune-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** AI member page's embedded transcript and composer. */
    spaceAgentConversation: unknown
  }
}

/** Root-owned acquisition and localized failure presentation. */
export interface SpaceAgentConversationInjected {
  readonly retainConversation: (sessionId: string) => SessionReference
  readonly t: SpaceTranslate
}

/**
 * Acquire one real Session reference for the visible AI member page and release it on navigation.
 * @param props - session identity, acquisition operation, and authorized Session renderer.
 * @returns the shared Conversation or a retryable opening failure.
 */
export function SpaceAgentConversation({ sessionId, retainConversation, SessionProvider, renderSlot, t }:
PropsRuntime<'space.agent.conversation'> & PropsRenderSlots<'space.agent.session'> & InjectFace<SpaceAgentConversationInjected>) {
  const [attempt, setAttempt] = useState(0)
  const [opened, setOpened] = useState<{ sessionId: string; reference: SessionReference } | null>(null)
  const [error, setError] = useState<string | null>(null)
  // This effect owns the external Session reference; asynchronous completion cannot publish after release.
  useEffect(() => {
    let active = true
    let reference: SessionReference
    try { reference = retainConversation(sessionId) } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      return
    }
    setError(null)
    void reference.ready.then(() => {
      if (active) setOpened({ sessionId, reference })
    }, (failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : String(failure))
    })
    return () => { active = false; reference.release() }
  }, [sessionId, retainConversation, attempt])
  return <div className={css.conversation}>
    {error !== null ? <div role="alert" className={css.failure}>{error}
      <Button size="sm" variant="ghost" onClick={() => { setOpened(null); setAttempt(value => value + 1) }}>{t('editor.retry')}</Button>
    </div> : opened?.sessionId !== sessionId ? <div className={css.loading}><StateDot state="ongoing" /></div>
      : <SessionProvider session={opened.reference}>{renderSlot('space.agent.session', {})}</SessionProvider>}
  </div>
}

/**
 * Render the production streaming transcript and composer in an existing Session scope.
 * @param props - authorized factory renderer.
 * @returns the embedded Conversation content.
 */
export function SpaceAgentSession({ renderFactorySlot }: PropsRuntime<'space.agent.session'> & PropsRenderFactories) {
  return renderFactorySlot('conversation.content', { variant: 'embedded', phase: 'active', hero: false })
}
