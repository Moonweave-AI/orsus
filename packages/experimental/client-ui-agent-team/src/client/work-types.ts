/** The Host's work set as the client reads it; the values the client needs at run time are repeated here. */

export type {
  SwarmTrace, SwarmTraceKind, SwarmTraceNode, SwarmWorkItem, SwarmWorkKind, SwarmWorkRun, SwarmWorkSearch, SwarmWorkSet,
  SwarmWorkState,
} from '@moonweaveai/orsus-experimental-workspace-comms/types'

/** Agent identity the Host gives work of no configured agent. */
export const SWARM_BUILTIN_AGENT_ID = '__builtin_atlas__'
