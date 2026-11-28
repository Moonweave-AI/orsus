/** Browser action shared by Home and the command palette. */
import type { HomeTranslate } from './model.ts'
import type { HomePort } from './port.ts'
import type { HomeCaptureRequest, HomeCaptureResult } from './types.ts'

/** Record one task in the current Space's reserved Inbox project. */
export interface UiHomeCaptureTask {
  /**
   * @param request - task title, caller-owned retry identity, and the optional project and owner.
   * @param signal - cancels the pending capture when its UI closes.
   * @returns the stored task identity or undefined when capture is unavailable.
   */
  (request: Omit<HomeCaptureRequest, 'inboxProjectTitle'>, signal?: AbortSignal): Promise<HomeCaptureResult | undefined>
}

/**
 * Bind the optional Host capture method and its localized project title.
 * @param port - the Home Remote connection.
 * @param t - translates the Inbox project's initial title.
 * @returns a capture action that resolves to its task identity, or undefined if the Remote is unavailable.
 */
export function bindHomeCapture(port: HomePort, t: HomeTranslate): UiHomeCaptureTask | undefined {
  const capture = port.capture?.bind(port)
  if (capture === undefined) return undefined
  return async (request, signal) => {
    const result = await capture({ ...request, inboxProjectTitle: t('capture.project') }, signal)
    return result.ok ? result.value : undefined
  }
}
