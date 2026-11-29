/** Browser action shared by Home and the command palette. */
import type { HomeTranslate } from './model.ts'
import type { HomePort } from './port.ts'
import type {
  HomeCaptureRequest, HomeCaptureResult, HomeDuplicateResult, HomeTaskUpdateRequest, HomeTaskUpdateResult, HomeUndoCaptureRequest,
  HomeUndoCaptureResult,
} from './types.ts'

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

/**
 * Bind the optional Host undo method.
 * @param port - the Home Remote connection.
 * @returns an undo action that resolves to the outcome, or undefined when the Host refused; undefined when the Remote is missing.
 */
export function bindHomeUndo(
  port: HomePort,
): ((request: HomeUndoCaptureRequest, signal?: AbortSignal) => Promise<HomeUndoCaptureResult | undefined>) | undefined {
  const undo = port.undoCapture?.bind(port)
  if (undo === undefined) return undefined
  return async (request, signal) => {
    const result = await undo(request, signal)
    return result.ok ? result.value : undefined
  }
}

/**
 * Bind the optional Host task-change method.
 * @param port - the Home Remote connection.
 * @returns a change action that resolves to the outcome, or undefined when the Host refused; undefined when the Remote is missing.
 */
export function bindHomeTaskUpdate(
  port: HomePort,
): ((request: HomeTaskUpdateRequest, signal?: AbortSignal) => Promise<HomeTaskUpdateResult | undefined>) | undefined {
  const update = port.updateTask?.bind(port)
  if (update === undefined) return undefined
  return async (request, signal) => {
    const result = await update(request, signal)
    return result.ok ? result.value : undefined
  }
}

/**
 * Bind the optional Host duplicate search.
 * @param port - the Home Remote connection.
 * @returns a search that resolves to the match or undefined when the Host refused; undefined when the Remote is missing.
 */
export function bindHomeDuplicate(
  port: HomePort,
): ((title: string, signal?: AbortSignal) => Promise<HomeDuplicateResult | undefined>) | undefined {
  const find = port.findDuplicate?.bind(port)
  if (find === undefined) return undefined
  return async (title, signal) => {
    const result = await find({ title }, signal)
    return result.ok ? result.value : undefined
  }
}
