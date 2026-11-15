/** Browser view of the `knowledgePage` Remote namespace. */

import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { KnowledgeAnswer, KnowledgeAskRequest, KnowledgeThreadRequest, KnowledgeWriteResult } from '../types.ts'

/** Authenticated question, save, and task calls. */
export interface KnowledgePort {
  /**
   * Ask with the signed-in member's current access.
   * @param request - the question text.
   * @param signal - cancels an obsolete request.
   * @returns the answer or a failure code.
   */
  ask(request: KnowledgeAskRequest, signal?: AbortSignal): Promise<RemoteResult<KnowledgeAnswer>>
  /**
   * Save the thread as a content page.
   * @param request - the thread id returned by {@link KnowledgePort.ask}.
   * @param signal - cancels an obsolete request.
   * @returns the new page id or a failure code.
   */
  saveAsPage(request: KnowledgeThreadRequest, signal?: AbortSignal): Promise<RemoteResult<KnowledgeWriteResult>>
  /**
   * Save the thread as a draft task.
   * @param request - the thread id returned by {@link KnowledgePort.ask}.
   * @param signal - cancels an obsolete request.
   * @returns the new page id or a failure code.
   */
  makeTask(request: KnowledgeThreadRequest, signal?: AbortSignal): Promise<RemoteResult<KnowledgeWriteResult>>
}

declare module '@moonweaveai/dsh-api-gateway/client' {
  interface ClientRemote {
    /** Knowledge questions for the signed-in Space member. */
    knowledgePage: KnowledgePort
  }
}
