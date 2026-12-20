/** Model tool for reading the calling resident's applied charter. */

import type { Context } from '@moonweaveai/cordis'
import type { Charter, CharterEnvironment, CharterEnvironmentRequest } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-resident-profile-controller'
import { defineTool, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { classifyOrsusCall } from '@moonweaveai/orsus-workspace-tools'
import { createLifecycleTools } from './lifecycle-tools.ts'
import { READ_OUTPUT } from './schemas.ts'

const PLUGIN = '@moonweaveai/orsus-experimental-tool-resident'

/** Cordis plugin name. */
export const name = 'tool-resident'

/** Services that own tool registration and durable charters. */
export const inject = ['tools', 'residentCharters']

function sessionOf(exec: ToolRunContext) {
  if (exec.agent === undefined) throw new Error('Charter tools require a calling Agent.')
  exec.signal.throwIfAborted()
  return exec.agent.session.id
}

function compactEnvironmentRequest(request: CharterEnvironmentRequest) {
  return {
    ...(request.provider === undefined ? {} : { provider: request.provider }),
    ...(request.providers === undefined ? {} : { providers: [...request.providers] }),
    ...(request.profile === undefined ? {} : { profile: request.profile }),
    ...(request.desktopProfile === undefined ? {} : { desktopProfile: request.desktopProfile }),
    ...(request.image === undefined ? {} : { image: request.image }),
    ...(request.volumes === undefined
      ? {}
      : { volumes: request.volumes.map(volume => ({ name: volume.name, mountPath: volume.mountPath, readOnly: volume.readOnly })) }),
    ...(request.network === undefined ? {} : {
      network: {
        posture: request.network.posture,
        ...(request.network.policyId === undefined ? {} : { policyId: request.network.policyId }),
        ...(request.network.allow === undefined ? {} : { allow: [...request.network.allow] }),
        ...(request.network.deny === undefined ? {} : { deny: [...request.network.deny] }),
      },
    }),
    ...(request.resources === undefined ? {} : {
      resources: {
        ...(request.resources.cpus === undefined ? {} : { cpus: request.resources.cpus }),
        ...(request.resources.memoryMiB === undefined ? {} : { memoryMiB: request.resources.memoryMiB }),
        ...(request.resources.gpus === undefined ? {} : { gpus: request.resources.gpus }),
      },
    }),
    ...(request.idleSuspendMinutes === undefined ? {} : { idleSuspendMinutes: request.idleSuspendMinutes }),
    ...(request.destroyAfterDays === undefined ? {} : { destroyAfterDays: request.destroyAfterDays }),
    ...(request.guiIdleStopMinutes === undefined ? {} : { guiIdleStopMinutes: request.guiIdleStopMinutes }),
  }
}

function compactEnvironment(environment: CharterEnvironment) {
  return {
    mode: environment.mode,
    ...(environment.profile === undefined ? {} : { profile: environment.profile }),
    ...(environment.persistentVolumes === undefined ? {} : { persistentVolumes: environment.persistentVolumes }),
    ...(environment.autoFallbackToHost === undefined ? {} : { autoFallbackToHost: environment.autoFallbackToHost }),
    ...(environment.request === undefined ? {} : { request: compactEnvironmentRequest(environment.request) }),
  }
}

function charterOutput(charter: Charter) {
  const { environment, ...rest } = charter
  return environment === undefined ? rest : { environment: compactEnvironment(environment), ...rest }
}

/**
 * Register the charter read tool, the autonomy classifier of the `canti_*` operation catalog, and the agent lifecycle
 * tools while the autonomy gate and the agent lifecycle
 * service are both mounted, so a lifecycle tool never runs ungated.
 * @param ctx - tool and resident registries.
 */
export function apply(ctx: Context): void {
  const readCharter = defineTool({
    name: 'resident_charter_read',
    description: 'Read your current applied charter, including your duties, autonomy, and permissions.',
    parameters: {},
    output: {
      schema: READ_OUTPUT,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(_args, exec) {
      return Promise.resolve(charterOutput(ctx.residentCharters.charterForSession(sessionOf(exec))))
    },
    presentCall: () => ({ card: 'generic', kind: 'read', title: 'Read charter' }),
    presentResult: (_args, result) => result.isError ? undefined : { card: 'generic', title: 'Read charter' },
  })
  ctx.tools.register(readCharter)
  ctx.tools.attestEffect(readCharter, { plugin: PLUGIN, intrinsic: true, effect: 'read' })
  ctx.inject(['autonomy'], (scope) => {
    scope.effect(() => scope.autonomy.registerClassifier(classifyOrsusCall), 'tool-resident.orsus-classifier')
  })
  ctx.inject(['autonomy', 'agentLifecycle'], (scope) => {
    for (const tool of createLifecycleTools(scope)) {
      scope.tools.register(tool)
      scope.tools.attestEffect(tool, { plugin: PLUGIN, effect: 'write' })
      scope.effect(() => scope.autonomy.declare(tool.name, 'workforce'), `tool-resident.${tool.name}`)
    }
  })
}
