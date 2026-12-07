/**
 * Session log records for space context and page use.
 * These ignorable audit records identify page use and work-set selection.
 * Model-visible text remains in user messages and tool results for replay.
 * @module @moonweaveai/cantilune-api-space-controller/src/events
 */

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /**
     * The space, task, and work set bound to a session.
     * Opening a page does not write this event.
     */
    'space/context': {
      spaceId: string
      taskPageId: string | null
      runId: string | null
      workSetRevision: number | null
      readablePageIds: string[]
      toolPreset: string | null
    }
    /**
     * One page or project file a session considered.
     * `includedInPrompt` is false for a search hit or an open that did not enter the request.
     */
    'page/used': {
      pageId: string | null
      revisionId: string | null
      mountId: string | null
      relativePath: string | null
      digest: string | null
      range: { start: number; end: number; unit: string } | null
      purpose: 'read' | 'search-hit' | 'input' | 'output-check'
      includedInPrompt: boolean
    }
  }
}

export {}
