import type { Volatile } from '@moonweaveai/cordis'
import type { ManagedAgentPreset } from './types.ts'
/** Public preset roster and selection configuration. */
/** One declared preset and its current activation failure, if any. */
export interface AgentPreset {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  readonly broken?: string
}

/** Registry selection policy. */
export interface Config {
  /** Deployment default when the caller omits a preset. */
  default: string
  /** User-selected default; edited through Settings. */
  selectedDefault: Volatile<string | undefined>
  /** Profile-owned preset forms, applied without replacing existing Agent bindings. */
  managedPresets: Volatile<readonly ManagedAgentPreset[]>
}
