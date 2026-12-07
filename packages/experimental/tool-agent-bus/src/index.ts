/**
 * Model tools for the agent bus: `bus_send`, `bus_thread_read`, and `bus_list_threads`.
 * @module @moonweaveai/cantilune-experimental-tool-agent-bus
 */

import type { Context } from '@moonweaveai/cordis'
import type { AutonomyService } from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-agent-bus'
import type {} from '@moonweaveai/cantilune-experimental-taint'
import type {} from '@moonweaveai/cantilune-tools'
import { classifyBusCall, classifyBusSink, labelBusResult } from './classify.ts'
import { createBusTools } from './tools.ts'

export { classifyBusCall, classifyBusSink, labelBusResult } from './classify.ts'
export { topicFrom } from './tools.ts'

/** Cordis plugin name. */
export const name = 'tool-agent-bus'

/** Services required to register and execute the tools. */
export const inject = ['tools', 'agentBus', 'residentBindings']

/**
 * Register the bus tools. Each is attested under this package's plugin id: `bus_send` writes, the other two read.
 * When autonomy is mounted, sends to a human are
 * `message-human` and other sends are `message-agent`; reads are `read`.
 * @param ctx - tool registry, agent bus, and resident session bindings.
 */
export function apply(ctx: Context): void {
  const plugin = '@moonweaveai/cantilune-experimental-tool-agent-bus'
  for (const tool of createBusTools({ bus: ctx.agentBus, bindings: ctx.residentBindings })) {
    ctx.tools.register(tool)
    ctx.tools.attestEffect(tool, { plugin, effect: tool.name === 'bus_send' ? 'write' : 'read' })
  }
  // Reading envelopes brings in what other residents wrote, and a send is read by others: both feed the taint of the Session.
  ctx.inject(['taint'], (scope) => {
    scope.effect(() => scope.taint.registerSinkClassifier(classifyBusSink), 'tool-agent-bus.taint-sink')
    scope.effect(() => scope.taint.registerResultLabeler(labelBusResult), 'tool-agent-bus.taint-label')
  })
  ctx.inject(['autonomy'], (scope) => {
    const autonomy: AutonomyService = scope.autonomy
    scope.effect(function* () {
      const stopSend = autonomy.declare('bus_send', 'message-agent')
      const stopRead = autonomy.declare('bus_thread_read', 'read')
      const stopList = autonomy.declare('bus_list_threads', 'read')
      const stopClass = autonomy.registerClassifier(classifyBusCall)
      yield () => {
        stopSend()
        stopRead()
        stopList()
        stopClass()
      }
    })
  })
}
