/** Label keys and fact commands that the memory list and the inspector share. */

import type {
  MemoryExplorerBatchAction,
  MemoryExplorerKind,
  MemoryExplorerLayer,
} from '../../../types.ts'
import type { KnowledgeKey } from '../../locales.ts'

/** Locale key of each memory layer. */
export const LAYER_KEYS: Readonly<Record<MemoryExplorerLayer, KnowledgeKey>> = {
  global: 'memory.layer.global',
  space: 'memory.layer.space',
  project: 'memory.layer.project',
  agent: 'memory.layer.agent',
  session: 'memory.layer.session',
}

/** Locale key of each memory kind. */
export const KIND_KEYS: Readonly<Record<MemoryExplorerKind, KnowledgeKey>> = {
  fact: 'memory.kind.fact',
  preference: 'memory.kind.preference',
  procedure: 'memory.kind.procedure',
  episode: 'memory.kind.episode',
}

/** Commands a fact view offers on one fact or on a selection of facts. */
export interface MemoryFactCommands {
  readonly onPinFact: (factId: string, pinned: boolean) => void
  readonly onPauseFact: (factId: string, paused: boolean) => void
  readonly onVerifyFact: (factId: string) => void
  readonly onForgetFact: (factId: string) => void
  readonly onRestoreFact: (factId: string) => void
  readonly onBatchAction: (factIds: readonly string[], action: MemoryExplorerBatchAction) => void
}
