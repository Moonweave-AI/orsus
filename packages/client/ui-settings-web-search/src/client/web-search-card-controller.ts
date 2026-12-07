/**
 * The web-search page's staged form over the `web-search-searxng` settings
 * namespace. A blank base URL keeps the provider's local default.
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/cantilune-client-store'
import {
  SettingsFormModel, settingsTextField,
  type SettingsFieldState, type SettingsFormActions, type SettingsFormShell, type SettingsFormScope,
} from '@moonweaveai/cantilune-client-ui-primitives'

/** Namespace of the SearXNG search provider. */
export const WEB_SEARCH_NS = 'web-search-searxng'

/** The SearXNG field this page edits. */
export interface WebSearchSettings {
  /** Instance origin. Blank inherits the provider default. */
  baseURL?: string
}

/** What the web-search page renders. */
export interface WebSearchCardState extends SettingsFormShell {
  /** Endpoint of the SearXNG instance. */
  baseURL: SettingsFieldState
}

/** The registration-side face the web-search page's slot entry injects. */
export interface WebSearchCardFace extends SettingsFormActions {
  hooks: {
    /** Page snapshot bound by the renderer as useWebSearchCard. */
    webSearchCard: SnapshotStore<WebSearchCardState>
  }
}

/** Bridges the SearXNG settings scope onto the page. */
export class WebSearchCardController {
  private readonly form: SettingsFormModel<WebSearchSettings>
  private readonly store: SnapshotStore<WebSearchCardState>
  private readonly unsubscribe: () => void

  /**
   * @param scope - the bound settings scope for `web-search-searxng`.
   */
  constructor(scope: SettingsFormScope<WebSearchSettings>) {
    this.form = new SettingsFormModel(scope, [settingsTextField('baseURL')])
    this.store = createSnapshotStore(this.projection())
    this.unsubscribe = this.form.bind(() => this.form.shell()).subscribe(() => { this.store.set(this.projection()) })
  }

  private projection(): WebSearchCardState {
    return { ...this.form.shell(), baseURL: this.form.field('baseURL') }
  }

  /**
   * Build the face the page's slot registration injects.
   * @returns the page snapshot and its form actions.
   */
  inject(): WebSearchCardFace {
    return {
      hooks: { webSearchCard: this.store },
      edit: (field, text) => { this.form.actions().edit(field, text) },
      resetField: (field) => { this.form.actions().resetField(field) },
      save: () => { void this.form.save() },
      discard: () => { this.form.actions().discard() },
    }
  }

  /** Release the form subscription. */
  dispose(): void {
    this.unsubscribe()
    this.form.dispose()
  }
}
