/**
 * Binds a resident's Agent to the environment its charter names, probes live container runtime
 * availability for `mode: 'own'` persistent virtual desktops with graceful Host degradation, and
 * follows later charter amendments.
 * @module @moonweaveai/orsus-experimental-environment/resident-binding
 */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { DEFAULT_RESIDENT_CHARTER_ENVIRONMENT, type ResidentCharterAttachment } from '@moonweaveai/orsus-experimental-resident'
import type { EnvironmentBindings, EnvironmentBindOptions } from './binding.ts'
import type { EnvironmentBindingSection, EnvironmentDegradedReason } from './binding-types.ts'
import type { EnvironmentVolumeSpec } from './types.ts'

/** The binding operations {@link bindResidentEnvironment} calls. */
export type ResidentBindingTarget = Pick<EnvironmentBindings, 'decline' | 'current'> & {
  readonly [K in 'bind' | 'rebind']: (...args: Parameters<EnvironmentBindings[K]>) => Promise<unknown>
} & {
  readonly attachResident?: (agent: Agent, residentId: string) => void
  readonly hasLoggedUserChoice?: (agent: Agent, residentId: string) => boolean
}

const DEFAULT_WORKSPACE_VOLUME: EnvironmentVolumeSpec = {
  name: 'workspace',
  scope: 'owner',
  mountPath: '/workspace',
  readOnly: false,
}

const DEFAULT_CHROMIUM_PROFILE_VOLUME: EnvironmentVolumeSpec = {
  name: 'chromium-profile',
  scope: 'owner',
  mountPath: '/workspace/.chromium-profile',
  readOnly: false,
}

/**
 * Enrich a resident's `own` charter environment section with its desktop profile (`gui` by default)
 * and persistent `/workspace` + `/workspace/.chromium-profile` volumes retained across stops and restarts.
 * @param section - charter `environment` section.
 * @returns normalized section ready for provisioning.
 */
export function normalizeResidentEnvironmentSection(section: EnvironmentBindingSection): EnvironmentBindingSection {
  if (section.mode !== 'own') return section
  const desktopProfile = section.request?.desktopProfile ?? section.profile ?? 'gui'
  const existingVolumes = section.request?.volumes ?? []
  const addedVolumes: EnvironmentVolumeSpec[] = []
  if (section.persistentVolumes !== false) {
    if (!existingVolumes.some(volume => volume.mountPath === '/workspace')) {
      addedVolumes.push(DEFAULT_WORKSPACE_VOLUME)
    }
    if (desktopProfile === 'gui' && !existingVolumes.some(volume => volume.mountPath === '/workspace/.chromium-profile')) {
      addedVolumes.push(DEFAULT_CHROMIUM_PROFILE_VOLUME)
    }
  }
  const volumes = addedVolumes.length > 0 ? [...addedVolumes, ...existingVolumes] : existingVolumes
  return {
    ...section,
    profile: section.profile ?? desktopProfile,
    persistentVolumes: section.persistentVolumes ?? true,
    autoFallbackToHost: section.autoFallbackToHost ?? true,
    request: {
      ...section.request,
      profile: section.request?.profile ?? 'isolated',
      desktopProfile,
      volumes,
    },
  }
}

/**
 * Apply the charter `environment` section to the Agent and rebind at the next turn boundary when an amendment changes it.
 * For `mode: 'own'`, dynamically probes `ctx.environments.probeRuntimeAvailability()`:
 * - When an isolated container runtime is ready, provisions/attaches the resident's dedicated persistent desktop container.
 * - When no container runtime is available and `autoFallbackToHost` is `true`, binds gracefully to the Host world with
 *   a structured `degradedReason` so the Agent never crashes at boot and upgrades seamlessly once a runtime starts.
 * A charter without the section keeps the Agent in its Host world and exempts it from the default binding.
 * The lease is released with the Agent; the registered disposer stops following charter amendments.
 * @param bindings - the mounted binding service, or a narrower fake in tests.
 * @param attachment - Agent, resident, and charter readers of the resident thread.
 * @returns resolution once the first binding is applied.
 * @throws Error when the first binding fails and no graceful Host fallback is configured.
 */
export async function bindResidentEnvironment(bindings: ResidentBindingTarget, attachment: ResidentCharterAttachment): Promise<void> {
  const { ctx, agent, residentId } = attachment
  const key = (): string => JSON.stringify(attachment.charter().environment ?? null)
  let applied = key()
  const apply = async (initial: boolean): Promise<void> => {
    const current = bindings.current(agent)
    if (initial && (
      (current !== undefined && current.data.source === 'command')
      || bindings.hasLoggedUserChoice?.(agent, residentId) === true
    )) {
      bindings.attachResident?.(agent, residentId)
      return
    }
    const charterSection = attachment.charter().environment ?? undefined
    const baseOptions: EnvironmentBindOptions = { source: 'charter', residentId }
    if (charterSection === undefined && !initial) {
      if (bindings.current(agent) !== undefined) await bindings.rebind(agent, undefined, baseOptions, 'charter')
      return
    }
    const rawSection: EnvironmentBindingSection = charterSection ?? DEFAULT_RESIDENT_CHARTER_ENVIRONMENT
    const desiredSection = normalizeResidentEnvironmentSection(rawSection)
    let targetSection = desiredSection
    let bindOptions: EnvironmentBindOptions = baseOptions

    if (desiredSection.mode === 'own') {
      const environments = ctx.get('environments')
      if (environments !== undefined) {
        const cachedProbe = typeof environments.cachedRuntimeAvailability === 'function'
          ? environments.cachedRuntimeAvailability.bind(environments)
          : undefined
        const liveProbe = typeof environments.probeRuntimeAvailability === 'function'
          ? environments.probeRuntimeAvailability.bind(environments)
          : undefined
        const probeFn = cachedProbe ?? liveProbe
        if (probeFn !== undefined) {
          const availability = await probeFn()
          if (!availability.isolatedAvailable || availability.runtimeStatus !== 'ready') {
            if (desiredSection.autoFallbackToHost === true && availability.hostAvailable) {
              const degradedReason: EnvironmentDegradedReason = availability.runtimeStatus === 'image-missing'
                ? 'image-missing'
                : 'container-runtime-unavailable'
              ctx.logger.warn(
                `resident '${residentId}': isolated container unavailable (${degradedReason}); degrading cleanly to Host. `
                  + availability.diagnostic,
              )
              targetSection = { ...rawSection, mode: 'host', request: undefined }
              bindOptions = { ...baseOptions, degradedReason, desiredSection }
            }
          }
        }
      }
    }

    if (bindings.current(agent) === undefined) await bindings.bind(agent, targetSection, bindOptions)
    else await bindings.rebind(agent, targetSection, bindOptions, 'charter')
  }
  await apply(true)
  attachment.onDispose(watchCharter(ctx, attachment, key, () => {
    applied = key()
    apply(false).catch((error: unknown) => {
      ctx.logger.warn(`resident '${residentId}': environment rebinding failed: ${String(error)}`)
    })
  }, () => applied))
}

function watchCharter(
  ctx: Context, attachment: ResidentCharterAttachment, key: () => string, rebind: () => void, applied: () => string,
): () => void {
  const { residentId } = attachment
  return ctx.on('domain/changed', (change) => {
    if (!attachment.attached()) return
    if (change.domain !== 'resident' || change.table !== 'residents' || change.key !== residentId) return
    if (attachment.resident(residentId)?.state === 'archived' || key() === applied()) return
    rebind()
  })
}
