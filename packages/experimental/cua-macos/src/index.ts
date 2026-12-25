/** macOS native CUA provider using the shared application and window API. */
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@moonweaveai/cordis'
import { CuaConfig, installCua, registerLinuxCuaDriver, registerWindowsCuaDriver } from '@moonweaveai/orsus-cua'
import { isSourcePackage, nativeExecutablePath, nativeHostArchitecture, prepareNativeExecutable, resolveNativeExecutable } from './native-build.ts'
import { createSharedNativeChannel } from './shared-native.ts'
import { GUIDANCE } from './guidance.ts'
export { GUIDANCE } from './guidance.ts'
export { isSourcePackage, nativeHostArchitecture, prepareNativeExecutable, resolveNativeExecutable, type NativeArchitecture, type NativeBuildSpec } from './native-build.ts'
export { createSharedNativeChannel, type NativeChannel } from './shared-native.ts'

/**
 * Resolve the absolute root directory of `@moonweaveai/orsus-experimental-cua-macos` containing its native Swift helper.
 * @returns absolute package root path.
 */
export function macosNativePackageRoot(): string {
  return resolve(fileURLToPath(new URL('..', import.meta.url)))
}

/** Loader plugin identity. */
export const name = 'experimental-cua-macos'
/** Services required by the shared CUA executor and the native launcher. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']
/** Native preparation, operation bounds, and profile-local application grants. */
export type Config = CuaConfig
/** Validate the shared configuration before preparing the macOS helper. */
export const Config: typeof CuaConfig = CuaConfig

const description = 'Inspect macOS permissions, select an application and window, read AX state, capture screenshots, draw non-acting overlay marks with annotate, or dispatch input. Use appHandle from getApp unless fullDisplay is true; declare intent ("send", "submit", "delete", "publish", "pay", or "none") whenever an input commits an action; verify actions by reading fresh state.'

/**
 * Mount logged native operations with separate Agent connections to the shared helper.
 * @param ctx - Host context with computer-use, subprocess and tool services.
 * @param config - Validated native preparation and operation bounds.
 * @returns Completion after installed payload validation and registration. Source builds wait for the first native request.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (config.helperPath !== undefined) {
    if (!isAbsolute(config.helperPath)) throw new Error('orsus-cua helperPath must be absolute')
    installCua(ctx, config, {
      helperPath: config.helperPath,
      createChannel: createSharedNativeChannel,
      guidance: GUIDANCE,
      description,
      scope: 'host',
      fullDisplay: false,
    })
    return
  }
  if (process.platform === 'win32') {
    registerWindowsCuaDriver(ctx, config)
    return
  }
  if (process.platform === 'linux') {
    registerLinuxCuaDriver(ctx, config)
    return
  }
  const architecture = nativeHostArchitecture(process.platform, process.arch)
  const controller = new AbortController()
  const packageRoot = macosNativePackageRoot()
  const spec = { packageRoot, architecture, subprocess: ctx.subprocess, timeoutMs: config.buildTimeoutMs, graceMs: config.graceMs }
  const prepared = isSourcePackage(packageRoot).then(async (source) => {
    controller.signal.throwIfAborted()
    if (source) return {
      helperPath: nativeExecutablePath(packageRoot, architecture),
      prepareHelperPath: (signal: AbortSignal) => resolveNativeExecutable({ ...spec, signal }),
    }
    return { helperPath: await prepareNativeExecutable({ ...spec, signal: controller.signal }) }
  })
  ctx.effect(() => async () => {
    controller.abort()
    // The Loader receives preparation failures through apply; disposal only awaits quiescence.
    await prepared.catch(() => {})
  }, 'orsus-cua.native-preparation')
  const executable = await prepared
  controller.signal.throwIfAborted()
  installCua(ctx, config, {
    ...executable,
    createChannel: createSharedNativeChannel,
    guidance: GUIDANCE,
    description,
    scope: 'host',
    fullDisplay: false,
  })
}
