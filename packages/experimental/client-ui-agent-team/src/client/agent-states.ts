/**
 * The only writer of the shared agent activity and live work stores: it follows the Host's agent states, so every
 * avatar, badge, and list shows the same answer. A lost connection clears them rather than keeping the last one.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import { RemoteStreamCarrierError } from '@moonweaveai/orsus-api-gateway/client'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { AgentStatesFrame, AgentStateView } from '@moonweaveai/orsus-experimental-resident-profile-controller/types'

/**
 * How one shared state is drawn.
 * @param view - state from the Host.
 * @returns the activity every surface renders.
 */
export function activityOfState(view: AgentStateView): kit.Activity {
  switch (view.state) {
    case 'thinking':
    case 'tool':
    case 'waiting':
      return kit.activityOfWork(view.state, view.tool)
    case 'failed': return 'blocked'
    case 'idle':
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
