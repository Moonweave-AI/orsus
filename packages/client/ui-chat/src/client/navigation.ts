/** Explicit message destinations retained until their Chat view is mounted. */
import { Service, type Context } from '@moonweaveai/cordis'
import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@moonweaveai/cantilune-client-store'
import type { ChatNode, ChatConversationViewNode } from './contract/chat-nodes.ts'
import type { SessionId, SessionSeq } from '@moonweaveai/cantilune-session/types'
import type {} from '@moonweaveai/cantilune-client-ui-workspace/client'
import type {} from '@moonweaveai/cantilune-client-ui-conversation/client'

/** One replaceable request to reveal an exact logged message. */
export interface ChatMessageDestination {
  readonly seq: SessionSeq
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Opens a conversation at an exact durable message. Authorization remains with the caller and Session host. */
    chatNavigation: ChatNavigationService
  }
}

/** Shared message navigation for references outside the mounted Chat view. */
export class ChatNavigationService extends Service {
  static inject = ['uiWorkspace', 'uiConversation']
  private readonly linkHandlers = new Set<(href: string) => boolean>()
  private readonly destinations = new Map<SessionId, SnapshotStore<ChatMessageDestination | null>>()

  constructor(ctx: Context) {
    super(ctx, 'chatNavigation')
    ctx.effect(() => () => { this.destinations.clear(); this.linkHandlers.clear() })
  }

  /**
   * Open a session and request its exact message without submitting input.
   * @param sessionId - authorized destination session.
   * @param seq - durable message sequence.
   */
  openMessage(sessionId: SessionId, seq: SessionSeq): void {
    this.destination(sessionId).set({ seq })
    this.ctx.uiConversation.requestView(sessionId, { view: 'chat', focus: `message:${seq}` })
    this.ctx.uiWorkspace.openSession(sessionId)
  }

  /**
   * Observe this session's latest explicit destination.
   * @param sessionId - displayed session.
   * @returns stable source for the view's framework hook.
   */
  source(sessionId: SessionId): ObservableSnapshot<ChatMessageDestination | null> {
    return this.destination(sessionId)
  }

  /**
   * Retire a handled destination without consuming a newer navigation request.
   * @param sessionId - displayed session.
   * @param destination - exact request that settled.
   */
  acknowledge(sessionId: SessionId, destination: ChatMessageDestination): void {
    const source = this.destination(sessionId)
    if (source.getSnapshot() === destination) source.set(null)
  }

  /**
   * Register navigation for internal content links contributed by another plugin.
   * @param handler - returns true only for a destination it handles.
   * @returns registration disposer.
   */
  registerContentLinks(handler: (href: string) => boolean): () => void {
    this.linkHandlers.add(handler)
    return () => { this.linkHandlers.delete(handler) }
  }

  /**
   * Route an internal link through its owning content plugin.
   * @param href - authored fragment destination.
   * @returns whether an installed content provider handled it.
   */
  openContentLink(href: string): boolean {
    for (const handler of this.linkHandlers) if (handler(href)) return true
    return false
  }

  private destination(sessionId: SessionId): SnapshotStore<ChatMessageDestination | null> {
    let source = this.destinations.get(sessionId)
    if (source === undefined) {
      source = createSnapshotStore<ChatMessageDestination | null>(null)
      this.destinations.set(sessionId, source)
    }
    return source
  }
}

/**
 * Find the rendered node for an exact durable message, including a settled assistant step.
 * @param nodes - current production Chat projection.
 * @param seq - authorized message sequence.
 * @returns matching node, with no nearest-message fallback.
 */
export function findMessageNode(nodes: readonly ChatConversationViewNode[], seq: SessionSeq): ChatConversationViewNode | undefined {
  return nodes.find((candidate) => {
    const message = candidate as ChatNode
    return message.anchorSeq === seq || (message.kind === 'assistant-step' && message.data.finalNode?.seq === seq)
  })
}
