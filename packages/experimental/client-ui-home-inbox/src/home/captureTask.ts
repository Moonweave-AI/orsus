/** Browser action shared by Home and the command palette. */
import type { HomeCaptureRequest, HomeCaptureResult } from './types.ts'

/** Record one task in the current Space's reserved Inbox project. */
export interface UiHomeCaptureTask {
  /**
   * @param request - task title and the optional project, owner, and due date.
   * @param signal - cancels the pending capture when its UI closes.
   * @returns the stored task identity or undefined when capture is unavailable.
   */
  (request: Omit<HomeCaptureRequest, 'inboxProjectTitle' | 'requestId'>, signal?: AbortSignal): Promise<HomeCaptureResult | undefined>
}
