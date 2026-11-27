/**
 * The Cordis seam through which other pages show and create agents without importing this package's components.
 * A consumer injects `uiResidentAgents` and imports only this package's types.
 */

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Agent profile and agent creation in the side peek. */
    uiResidentAgents: ResidentAgents
  }
}

/** Open an agent's drawer, start creating an agent, and observe agent changes. */
export interface ResidentAgents {
  /**
   * Show an agent's profile in the side peek; its expand command opens the full page.
   * @param residentId - agent.
   * @returns false when the right side or an unsaved sheet refused.
   */
  open(residentId: string): boolean
  /**
   * Show the create form in the side peek. An unfinished creation keeps its fields.
   * @param request - optional vacant role to preselect.
   * @returns false when the right side or an unsaved sheet refused.
   */
  create(request?: { readonly roleId?: string }): boolean
  /**
   * Observe agents created, configured, archived, restored, paused, or rebound through these pages, including
   * calls whose outcome is unknown.
   * @param listener - rereads the caller's own agent data.
   * @returns the disposer.
   */
  subscribe(listener: () => void): () => void
}
