/**
 * Client mirror of the member's stored preferences: loads them through the
 * Host Remote, applies each change locally first, writes with the revision the
 * page last saw, and re-reads when another window changes them.
 */
import { DEFAULT_APPEARANCE, normalizeAppearance, type AppearancePrefs } from '../member-appearance.ts'
import type { ThemeSpec } from '../theme-spec.ts'

/** One custom theme as the Host stores it. */
export interface StoredTheme {
  /** Stable id, prefixed `custom:`. */
  id: string
  /** Display name. */
  name: string
  /** Generator input. */
  spec: ThemeSpec
}

/** Appearance fields the page changes; typography merges field by field. */
export type AppearancePatch = Partial<Omit<AppearancePrefs, 'typography'>> & { typography?: Partial<AppearancePrefs['typography']> }

/** One member's preferences as the page reads them. */
export interface MemberView {
  /** Revision of the stored profile. */
  revision: number
  /** Appearance preferences. */
  appearance: AppearancePrefs
  /** Custom themes in creation order. */
  themes: readonly StoredTheme[]
}

/** Result of one Remote call, with the refusal reduced to what the page shows. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

/** Host operations the service needs; the plugin binds them to `ctx.remote.memberPreferences`. */
export interface MemberPort {
  /** Read the preferences. */
  get(): Promise<Outcome<MemberView>>
  /** Merge an appearance patch at a revision. */
  update(patch: { appearance: AppearancePatch }, revision: number): Promise<Outcome<MemberView>>
  /** Reset appearance at a revision. */
  reset(revision: number): Promise<Outcome<MemberView>>
  /** Create or replace a custom theme. */
  saveTheme(
    theme: { id?: string; name: string; spec: ThemeSpec },
    revision: number,
  ): Promise<Outcome<{ theme: StoredTheme; view: MemberView }>>
  /** Delete a custom theme. */
  deleteTheme(id: string, revision: number): Promise<Outcome<MemberView>>
}

/** Loading state of the mirror. */
export interface MemberState {
  /** `unavailable` when the Host serves no member preferences. */
  status: 'loading' | 'ready' | 'unavailable'
  /** Latest known preferences. */
  view?: MemberView
  /** Message of the last refused write, cleared by the next accepted one. */
  error?: string
}

/**
 * Apply an appearance patch to preferences without the Host.
 * @param appearance - current appearance.
 * @param patch - fields to change.
 * @returns the merged appearance.
 */
export function mergeAppearance(appearance: AppearancePrefs, patch: AppearancePatch): AppearancePrefs {
  return normalizeAppearance({ ...appearance, ...patch, typography: { ...appearance.typography, ...patch.typography } })
}

/** Preferences of a Host that has stored nothing yet, for display before the first answer. */
export const EMPTY_VIEW: MemberView = Object.freeze({ revision: 0, appearance: DEFAULT_APPEARANCE, themes: [] })

/** Mirror with optimistic, revision-checked writes; one write runs at a time. */
export class MemberAppearanceService {
  private state: MemberState = { status: 'loading' }
  private readonly listeners = new Set<() => void>()
  private queue: Promise<unknown> = Promise.resolve()

  /** @param port - Host operations. */
  constructor(private readonly port: MemberPort) {}

  /**
   * Subscribe to state changes.
   * @param listener - called after every change.
   * @returns the unsubscribe function.
   */
  subscribe = (listener: () => void): () => void => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * Read the current member appearance snapshot.
   * @returns the current state; the reference is stable until the next change.
   */
  getSnapshot = (): MemberState => this.state

  /** Read the preferences from the Host. */
  async load(): Promise<void> {
    const result = await this.port.get()
    if (!result.ok) {
      if (this.state.view === undefined) this.set({ status: 'unavailable' })
      return
    }
    if (this.state.view !== undefined && result.value.revision < this.state.view.revision) return
    this.set({ status: 'ready', view: result.value })
  }

  /**
   * Handle the Host's change notice.
   * @param revision - revision another window or device wrote.
   */
  changed(revision: number): void {
    if (this.state.view === undefined || revision > this.state.view.revision) void this.load()
  }

  /**
   * Change appearance fields: shown at once, then written.
   * @param patch - fields to change.
   * @returns settlement after the Host answered.
   */
  async update(patch: AppearancePatch): Promise<void> {
    const view = this.state.view
    if (view !== undefined) this.set({ ...this.state, view: { ...view, appearance: mergeAppearance(view.appearance, patch) } })
    await this.write(revision => this.port.update({ appearance: patch }, revision))
  }

  /**
   * Return appearance to the defaults, including resetting full-width layout state.
   * @returns settlement after the Host answered.
   */
  async reset(): Promise<void> {
    const view = this.state.view
    if (view !== undefined) this.set({ ...this.state, view: { ...view, appearance: DEFAULT_APPEARANCE } })
    if (typeof document !== 'undefined') {
      document.body.dataset.layoutFullWidth = 'false'
    }
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem('lab.pagelayout.v1')
        if (raw !== null) {
          const parsed = JSON.parse(raw) as { defaultFull?: boolean; pages?: Record<string, boolean> }
          localStorage.setItem('lab.pagelayout.v1', JSON.stringify({ ...parsed, defaultFull: false }))
        }
      } catch (_error: unknown) {
        // Storage access can be unavailable in restricted browser contexts.
      }
    }
    await this.write(revision => this.port.reset(revision))
  }

  /**
   * Create or replace a custom theme.
   * @param theme - `id` replaces that theme; omit to create.
   * @returns the stored theme, or the refusal message.
   */
  async saveTheme(theme: { id?: string; name: string; spec: ThemeSpec }): Promise<{ theme: StoredTheme } | { error: string }> {
    let outcome: { theme: StoredTheme } | { error: string } = { error: 'unknown' }
    await this.write(async (revision) => {
      const result = await this.port.saveTheme(theme, revision)
      if (!result.ok) {
        outcome = { error: result.message }
        return result
      }
      outcome = { theme: result.value.theme }
      return { ok: true, value: result.value.view }
    })
    return outcome
  }

  /**
   * Delete a custom theme.
   * @param id - theme id.
   * @returns the refusal message, if any.
   */
  deleteTheme(id: string): Promise<string | undefined> {
    return this.write(revision => this.port.deleteTheme(id, revision))
  }

  private write(send: (revision: number) => Promise<Outcome<MemberView>>): Promise<string | undefined> {
    const run = this.queue.then(async () => {
      for (let attempt = 0; ; attempt++) {
        const result = await send(this.state.view?.revision ?? 0)
        if (result.ok) {
          this.set({ status: 'ready', view: result.value })
          return undefined
        }
        if (result.code !== 'member-preferences/conflict' || attempt === 1) {
          await this.load()
          this.set({ ...this.state, error: result.message })
          return result.message
        }
        await this.load()
      }
    })
    this.queue = run
    return run
  }

  private set(next: MemberState): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }
}
