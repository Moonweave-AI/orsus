/** Client-safe payloads and event declarations owned by the agent-preset domain. */
import type { SessionId } from '@moonweaveai/cantilune-session/types'


/**
 * One declared preset as a client reads it.
 */
export interface AgentPresetRow {
  /** Stable identifier; also the label's fallback. */
  readonly id: string
  /** Whether a session naming no preset composes this one. */
  readonly isDefault: boolean
  /** Display name the preset published. */
  readonly name?: string
  /** One sentence on what this preset is for. */
  readonly description?: string
  /** Why this preset cannot compose a session; absent when it can. */
  readonly broken?: string
}

/** The roster one deployment currently supplies. */
export interface AgentPresetRoster {
  /** Presets offered for general selection, including a configured default and activation failures. */
  readonly presets: readonly AgentPresetRow[]
  /** Declared presets that a blank Session cannot switch away from, including dedicated creators. */
  readonly selectionLockedIds?: readonly string[]
}

/** A profile-owned preset edited by the Settings form. Tools are fixed product capabilities. */
export interface ManagedAgentPreset {
  /** Stable profile-generated identity used by Sessions. */
  readonly id: string
  /** Preset name displayed in the roster and session picker. */
  readonly name: string
  /** Optional summary displayed alongside the name; empty omits it. */
  readonly description: string
  /** Literal system prompt text appended for Sessions using this preset. */
  readonly instructions: string
  /** File capabilities exposed through the profile’s filesystem permissions. */
  readonly tools: readonly ManagedAgentTool[]
  /** Omit from new selections while continuing to resolve Sessions that already use it. */
  readonly archived?: boolean
}

/** File capabilities configurable without installing plugins. */
export type ManagedAgentTool = 'read' | 'edit' | 'search'

/** One preset's declared composition, rendered for reading. */
export interface AgentPresetDocument {
  /** The preset the composition belongs to. */
  readonly agentPreset: string
  /** The declared child plugin list as entry-list YAML, `!!js` expressions included. */
  readonly content: string
  /** Display name the preset published. */
  readonly name?: string
  /** One sentence on what this preset is for. */
  readonly description?: string
}

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** No declaration supplies the requested identity. */
    'agent-preset/not-found': { readonly agentPreset: string; readonly available: readonly string[] }
    /** The id is unusable, already taken, or its composition cannot be installed. */
    'agent-preset/invalid': { readonly agentPreset: string; readonly reason: string }
    /** The Session started a turn or its current preset reserves its composition. */
    'agent-preset/locked': { readonly sessionId: SessionId; readonly agentPreset: string }
  }
}

declare module '@moonweaveai/cantilune-session-projection/types' {
  interface SessionProjectionStateMap {
    agentPreset: string | null
  }
  interface SessionProjectionMap {
    /** Preset the Session runs, or null when the deployment composes none. */
    agentPreset: string | null
  }
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * One session committed a different agent preset to its durable log.
     * Consumers invalidate only state derived from that session's composition.
     * @mode emit
     * @param sessionId - the session whose composition changed.
     * @param agentPreset - the preset recorded by the committed selection.
     */
    'agent-preset/selected'(sessionId: SessionId, agentPreset: string): void
  }
}

export {}
