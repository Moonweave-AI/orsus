/**
 * The only writer of the shared agent activity and live work stores: it follows the Host's agent states, so every
 * avatar, badge, and list shows the same answer. A lost connection clears them rather than keeping the last one.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import { RemoteStreamCarrierError } from '@moonweaveai/orsus-api-gateway/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AgentStatesFrame, AgentStateView } from '@moonweaveai/orsus-experimental-resident-profile-controller/types'

const READ_TOOLS: ReadonlySet<string> = new Set([
  'read', 'read_file', 'glob', 'grep', 'workspace_list', 'workspace_get', 'workspace_activity',
  'web_fetch', 'web_search', 'feed_list', 'feed_read', 'feed_search', 'mcp_read_resource', 'read_messages',
])
const WRITE_TOOLS: ReadonlySet<string> = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'workspace_act', 'todo_write', 'present',
])

/**
 * How one shared state is drawn.
 * @param view - state from the Host.
 * @returns the activity every surface renders.
 */
export function activityOfState(view: AgentStateView): kit.Activity {
  switch (view.state) {
    case 'tool': {
      const tool = view.tool ?? ''
      return READ_TOOLS.has(tool) ? 'reading' : WRITE_TOOLS.has(tool) ? 'writing' : 'tool'
    }
    case 'waiting': return 'approval'
    case 'failed': return 'blocked'
    case 'idle':
    case 'thinking':
    case 'paused':
    case 'offline':
      return view.state
  }
}

/**
 * Follow the Host's agent states while the Remote is available.
 * @param ctx - Client Context.
 */
export function followAgentStates(ctx: ClientContext): void {
  ctx.inject(['remote.residentProfile'], (child) => {
    const known = new Set<string>()
    const clear = (): void => {
      kit.setLiveWork(undefined)
      for (const id of known) kit.clearAgentActivity(id)
      known.clear()
    }
    const stream = child.remote.$stream<AgentStatesFrame>({
      name: 'Agent states', open: signal => child.remote.residentProfile.followAgentStates(signal),
      ended: () => new RemoteStreamCarrierError('Agent state stream ended'),
      carrierFailed: clear,
    })
    let disposed = false
    const observing = (async () => {
      try {
        for await (const item of stream) {
          const { revision, agents, activities, sessions } = item.value
          kit.setLiveWork({ revision, activities, sessions })
          const present = new Set(agents.map(view => view.agentId))
          for (const view of agents) {
            known.add(view.agentId)
            kit.setAgentActivity(view.agentId, activityOfState(view))
          }
          for (const id of known) if (!present.has(id)) { known.delete(id); kit.clearAgentActivity(id) }
          item.accept()
        }
      }
      catch (error) {
        // The stream refused (RemoteError: not a signed-in member): no state is shown instead of a stale one.
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- The effect below ends the stream while it is read.
        if (!disposed) { clear(); child.logger.debug('agent states are unavailable', { error }) }
      }
    })()
    child.effect(() => async () => { disposed = true; await stream.dispose(); await observing; clear() }, 'follow agent states')
  })
}
