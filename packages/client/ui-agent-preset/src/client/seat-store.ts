/**
 * Hero-chip controller: which preset the NEXT session gets.
 *
 * A pick made before workspace selection waits for an eligible blank Session.
 * A pick made in a bound draft applies only to that Session. The Settings
 * Creator entry also requests its preset at creation and uses the stage for
 * the receiving chip's introduction.
 *
 * The stage is forgotten once applied. The next new session starts from the
 * Host-effective default again.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
// Type-only: pulls the ctx.remote merge into this program.
import type {} from '@moonweaveai/cantilune-api-remotes/client'
import type { SessionSummary } from '@moonweaveai/cantilune-api-session-controller/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/cantilune-client-store'
import type {} from '@moonweaveai/cantilune-agent-preset-registry/types'
import { presetOptions, readRoster } from './settings-store.ts'
import type { AgentPresetOption } from './settings-store.ts'

/** Hero-chip snapshot. */
export interface AgentPresetSeatState {
  /** Presets the deployment supplies; empty means the chip renders nothing. */
  options: readonly AgentPresetOption[]
  /** The staged choice, empty until the roster loads. */
  current: string
  /** An error message; explicit selection failures also carry the preset for a Toast. */
  error: string | { readonly preset: AgentPresetOption; readonly reason: string } | null
  /** Whether the current Session requires its dedicated preset. */
  locked: boolean
  busy: boolean
  /**
   * One-shot cue that the chip should introduce itself (the creator-draft
   * entry staged the pick from another screen, so the user never touched the
   * chip); the renderer clears it via `introduced()` once played.
   */
  introduce: boolean
}

const INITIAL: AgentPresetSeatState = {
  options: [], current: '', error: null, locked: false, busy: false, introduce: false,
}

/** Mutable one-shot preset choice shared across Provider-bound seat controllers. */
export interface AgentPresetStage {
  /** Preset awaiting application; absence means no staged choice. */
  id: string | undefined
  /** Bound draft that owns the choice. An unbound choice waits for a new Session. */
  sessionId?: SessionId | undefined
  /** Whether the receiving chip should announce the applied choice once. */
  introduce: boolean
}

type PresetSession = Pick<SessionSummary, 'id' | 'blank' | 'projectionValues'>

/** Stages the next session's preset and applies it when one appears. */
export class AgentPresetSeatController {
  /** Chip snapshot the renderer subscribes to. */
  readonly store: SnapshotStore<AgentPresetSeatState> = createSnapshotStore(INITIAL)

  /**
   * The Host-effective default, so a consumed stage can fall back to it without
   * re-reading the roster.
   */
  private fallback = ''

  /** Only the newest roster read may publish after overlapping refreshes. */
  private loadGeneration = 0
  /** Completion of the active Host selection; Settings choices wait before staging. */
  private pendingSelection: Promise<undefined> | undefined
  private rosterReady = false
  private lockedPresets = new Set<string>()

  constructor(
    private readonly ctx: ClientContext,
    /** The session the hero is about to hand over to, when there is one. */
    private readonly currentSession: () => PresetSession | undefined,
    private readonly staged: AgentPresetStage = { id: undefined, introduce: false },
    private readonly boundSessionId?: SessionId,
  ) {}

  private set(patch: Partial<AgentPresetSeatState>): void {
    this.store.set({ ...this.store.getSnapshot(), ...patch })
  }

  private clearStage(): void {
    this.staged.id = undefined
    this.staged.sessionId = undefined
    this.staged.introduce = false
  }

  private locked(session: PresetSession | undefined): boolean {
    const preset = presetOf(session)
    return preset !== undefined && this.lockedPresets.has(preset)
  }

  private stagedFor(session: PresetSession | undefined): string | undefined {
    if (this.locked(session)) return undefined
    const target = this.staged.sessionId
    if (target === undefined && session !== undefined && !this.rosterReady) return undefined
    return target === undefined || target === session?.id ? this.staged.id : undefined
  }

  /**
   * Read the roster and open the chip on the Host-effective default.
   * @returns once the snapshot reflects the Host.
   */
  async load(): Promise<void> {
    const generation = ++this.loadGeneration
    const roster = await readRoster(this.ctx)
    if (generation !== this.loadGeneration) return
    // A roster refresh can finish after a selection; leave its announcement for the chip.
    const error = this.store.getSnapshot().error
    if (!roster.ok) {
      if (typeof error !== 'object' || error === null) this.set({ error: roster.error })
      return
    }
    const { presets } = roster.value
    this.lockedPresets = new Set(roster.value.selectionLockedIds)
    this.rosterReady = true
    this.fallback = presets.find(preset => preset.isDefault)?.id ?? presets[0]?.id ?? ''
    const session = this.currentSession()
    const staged = this.stagedFor(session)
    this.set({
      options: presetOptions(presets),
      // Staged pick first, then the composition the current session
      // already carries, then the Host-effective default. The middle term is
      // what keeps a late-landing load from regressing the display after
      // an applied stage was consumed — the chip mounts (and loads) only
      // once the flow's session is current, so the reply can arrive after
      // apply() already composed it.
      current: staged ?? (session === undefined ? this.fallback : presetOf(session) ?? ''),
      error: typeof error === 'object' ? error : null,
      locked: this.locked(session),
      introduce: staged !== undefined && this.staged.introduce,
    })
    await this.apply()
  }

  /**
   * Stage one preset for the next session, applying it immediately when a
   * blank session is already current.
   *
   * The refusal is stored for the chip's announcement and returned to callers
   * such as Settings that also report the result of their own write.
   * @param id - the preset to stage.
   * @returns the refusal text, or undefined once the pick settled.
   */
  async select(id: string): Promise<string | undefined> {
    const session = this.currentSession()
    if (this.store.getSnapshot().busy || this.locked(session)
      || (this.boundSessionId !== undefined && session?.id !== this.boundSessionId)) return undefined
    this.stage(id)
    return await this.apply()
  }

  /**
   * Stage a pick for the current draft or, from the unbound seat, for the
   * next eligible blank Session.
   * @param id - the preset to stage.
   * @param introduce - true when the stage came from another screen and the
   * chip should announce itself on the session it lands on.
   */
  stage(id: string, introduce = false): void {
    this.staged.id = id
    this.staged.sessionId = this.currentSession()?.id
    this.staged.introduce = introduce
    this.set({ current: id, error: null, introduce })
  }

  /** Acknowledge a displayed refusal without dismissing a newer attempt.
   * @param refusal - the selection error whose Toast finished.
   */
  dismissRefusal(refusal: AgentPresetSeatState['error']): void {
    if (refusal !== null && typeof refusal === 'object' && this.store.getSnapshot().error === refusal) {
      this.set({ error: refusal.reason })
    }
  }

  /**
   * Capture the exact blank Session a Settings action may bring along.
   * @returns its id, or undefined outside a blank Session.
   */
  blankSessionId(): SessionSummary['id'] | undefined {
    const session = this.currentSession()
    return session?.blank === true ? session.id : undefined
  }

  /**
   * Apply a Settings choice only if its captured Session is still current and
   * blank after any pending selection settles. The selection uses the existing stage/apply path.
   * @param expectedSessionId - blank Session captured before the Settings write.
   * @param id - the effective default that the write persisted.
   * @returns the Host refusal text, or undefined when applied or no longer relevant.
   */
  async syncBlankSession(
    expectedSessionId: SessionSummary['id'],
    id: string,
  ): Promise<string | undefined> {
    while (this.pendingSelection !== undefined) await this.pendingSelection
    const session = this.currentSession()
    if (session === undefined || !session.blank || session.id !== expectedSessionId || this.locked(session)) return undefined
    this.stage(id)
    return await this.apply()
  }

  /** Acknowledge the introduction cue once the chip has played it. */
  introduced(): void {
    if (!this.store.getSnapshot().introduce) return
    if (this.stagedFor(this.currentSession()) !== undefined) this.staged.introduce = false
    this.set({ introduce: false })
  }

  /**
   * Hand the staged choice to the current session, if there is one to take it.
   *
   * Called both by `select()` and by whoever observes the current session
   * changing, because the session may appear either before or after the pick.
   * List updates do not repeat a selection while its response is pending.
   * @returns this attempt's Host refusal, or undefined when successful or no switch starts.
   */
  async apply(): Promise<string | undefined> {
    if (this.store.getSnapshot().busy) return
    const session = this.currentSession()
    const staged = this.stagedFor(session)
    if (staged === undefined) {
      const current = session === undefined ? this.fallback : presetOf(session) ?? ''
      const locked = this.locked(session)
      const shown = this.store.getSnapshot()
      if (current !== shown.current || locked !== shown.locked) this.set({ current, locked })
      return
    }
    if (session === undefined) return
    // A started session's history was produced under its own composition; the
    // host refuses the swap, so the stage is no longer meaningful.
    if (!session.blank) {
      this.clearStage()
      return
    }
    if (presetOf(session) === staged) {
      const introduce = this.staged.introduce || this.store.getSnapshot().introduce
      this.clearStage()
      this.set({ current: staged, introduce })
      return
    }
    const completion = Promise.withResolvers<undefined>()
    this.pendingSelection = completion.promise
    this.clearStage()
    const refuse = (reason: string) => {
      const receiving = this.currentSession()
      this.set({
        error: { reason, preset: this.store.getSnapshot().options.find(option => option.id === staged) ?? { id: staged } },
        current: this.stagedFor(receiving) ?? presetOf(receiving) ?? '',
      })
      return reason
    }
    try {
      this.set({ busy: true, error: null })
      const result = await this.ctx.remote.agentPresets.select(session.id, staged)
      if (!result.ok) {
        const { error } = result
        // Prefer the bare cause; the Toast already names the rejected preset.
        const refusal = 'reason' in error.details && typeof error.details.reason === 'string'
          ? error.details.reason
          : error.message
        return refuse(refusal)
      }
      const receiving = this.currentSession()
      const current = receiving?.id === session.id ? result.value : presetOf(receiving) ?? this.fallback
      this.set({ current: this.stagedFor(receiving) ?? current })
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error))
    } finally {
      this.pendingSelection = undefined
      this.set({ busy: false })
      completion.resolve(undefined)
    }
  }
}

function presetOf(
  session: Pick<SessionSummary, 'projectionValues'> | undefined,
): string | undefined {
  const value = session?.projectionValues?.agentPreset
  return typeof value === 'string' ? value : undefined
}
