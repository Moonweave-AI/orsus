/**
 * Host full-screen computer-use provider Cordis plugin (`@moonweaveai/orsus-experimental-computer-use-host-screen`).
 * Selects the OS-native {@link HostScreenDriver} (macOS ScreenCaptureKit + CGEventTap in CU-3;
 * Windows in CU-4; Linux in CU-5), registers in `ctx.computerUse` with `scope: 'host'`, mounts
 * `ScreenDisplayProvider` on `ctx.screenSession`, and provides `ctx.hostScreen`.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-agent'
import type {} from '@moonweaveai/orsus-computer-use'
import type {} from '@moonweaveai/orsus-subprocess'
import type {} from '@moonweaveai/orsus-system-prompt'
import type {} from '@moonweaveai/orsus-tools'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { Config, resolveConfig, type ConfigInput, type ResolvedConfig } from './config.ts'
import { createLinuxHostScreenDriver } from './drivers/linux/index.ts'
import { createMacosHostScreenDriver } from './drivers/macos/index.ts'
import { endStepAsideAfterInput, type RequestOrsusStepAside } from './drivers/step-aside.ts'
import { createWindowsHostScreenDriver } from './drivers/windows/index.ts'
import { mountHostScreenProvider } from './provider.ts'
import { HostScreenDriverError, type HostScreenDriver, type HostScreenProblem, type HostScreenService } from './types.ts'

export { Config, HOST_SCREEN_PERSON_INPUT_POLICIES, resolveConfig } from './config.ts'
export type { ConfigInput, HostScreenPersonInputPolicy, ResolvedConfig } from './config.ts'
export {
  encodeImageBuffer,
  HostScreenFrameCache,
  mimeTypeForFormat,
  prepareModelScreenshotFrame,
  type CachedFullFrame,
  type EncodedBufferResult,
  type PreparedModelFrame,
} from './encode.ts'
export {
  FAKE_HOST_SCREEN_CAPABILITIES,
  FakeHostScreenDriver,
  type FakeHostScreenDriverOptions,
  type FakeInspectTarget,
  type FakeWindowLayer,
  type RecordedFakeInput,
} from './fake-driver.ts'
export { createLinuxHostScreenDriver } from './drivers/linux/index.ts'
export {
  createMacosHostScreenDriver,
  MACOS_HOST_SCREEN_CAPABILITIES,
  type MacosHostScreenDriverOptions,
} from './drivers/macos/index.ts'
export {
  createWindowsHostScreenDriver,
  hwndKey,
  WDA_NONE,
  WIN32_INTEGRITY_LEVELS,
  type WindowsCapturedFrame,
  type WindowsHwnd,
  type WindowsMonitorInfo,
  type WindowsNativeBackend,
  type WindowsScreenWindow,
} from './drivers/windows/index.ts'
export { HOST_SCREEN_PROVIDER_NAME, mountHostScreenProvider, selfTestHostScreen, type MountHostScreenProviderOptions } from './provider.ts'
export {
  CuaInputGrants,
  cuaCallFactsOf,
  cuaExecutionTargetOf,
  describeCuaAction,
  mountCuaApprovalPolicy,
  type CuaCallFacts,
  type CuaExecutionTarget,
} from './approval-policy.ts'
export {
  HostScreenTakeoverCoordinator,
  Tier3SequenceInterruptedError,
  type HostScreenDispatchGuard,
  type HostScreenTakeoverCoordinatorOptions,
  type HostScreenTakeoverTriggerEvent,
  type Tier3SequenceGate,
  type Tier3StepRunResult,
} from './takeover-coordinator.ts'
export * from './types.ts'

/** Cordis plugin name. */
export const name = 'experimental-computer-use-host-screen'

/** Services required before `computer-use-host-screen` activates. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'agents']

/** Factory returning a {@link HostScreenDriver} for custom platforms or tests. */
export type HostScreenDriverFactory = (
  ctx: Context,
  config: ResolvedConfig,
  signal: AbortSignal,
) => Promise<HostScreenDriver> | HostScreenDriver

/** Optional same-process dependencies accepted by {@link createHostScreenPlugin}. */
export interface HostScreenPluginOptions {
  /** Explicit driver instance or factory (used in tests and custom platform integration). */
  readonly driver?: HostScreenDriver | HostScreenDriverFactory | undefined
  /** Optional clock passed to the macOS monitor polling loop. */
  readonly clock?: Clock | undefined
  /** Optional platform override (`process.platform` by default). */
  readonly platform?: NodeJS.Platform | undefined
  /** Optional dynamic provider returning live Orsus Electron process PIDs to exclude from capture. */
  readonly resolveExcludedPids?: (() => readonly number[]) | undefined
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A screen picture or action is about to meet an Orsus window that this process cannot protect, or an action that
     * did was sent.
     * @param request - which Orsus windows must also move out of the way of the action; `done` ends that.
     * @mode emit
     */
    'screen/protect-windows'(request: { readonly stepAside: 'none' | 'bar' | 'all' | 'done' }): void
  }
}

/** Cordis plugin object providing `ctx.hostScreen`, `fullDisplay: true` CUA, and `ScreenDisplayProvider`. */
export interface HostScreenPlugin {
  /** Cordis plugin name. */
  readonly name: typeof name
  /** Required Cordis services. */
  readonly inject: typeof inject
  /** Validated configuration schema. */
  readonly Config: typeof Config
  /**
   * Prepare the selected host-screen driver and register the provider on `ctx`.
   * @param ctx - Host Cordis context.
   * @param config - validated plugin configuration.
   * @returns completion once the driver is prepared and mounted.
   */
  apply(ctx: Context, config: ConfigInput): Promise<void>
}

async function resolveDefaultDriver(
  ctx: Context,
  config: ResolvedConfig,
  options: HostScreenPluginOptions,
  signal: AbortSignal,
): Promise<HostScreenDriver> {
  if (options.driver !== undefined) {
    return typeof options.driver === 'function'
      ? await options.driver(ctx, config, signal)
      : options.driver
  }
  // Only the Desktop can move or protect its own windows; its screen bar bridge forwards this.
  const { request, around } = endStepAsideAfterInput((stepAside) => {
    ctx.emit('screen/protect-windows', { stepAside })
    return Promise.resolve()
  })
  const driver = await createPlatformDriver(ctx, config, options, request, signal)
  const dispatchInput = driver.dispatchInput.bind(driver)
  driver.dispatchInput = (...input) => around(() => dispatchInput(...input))
  // An approval on the bar follows the inspection, so the bar must take the person's click by then.
  const inspectFocusedTarget = driver.inspectFocusedTarget?.bind(driver)
  if (inspectFocusedTarget !== undefined) {
    driver.inspectFocusedTarget = (...target) => around(() => inspectFocusedTarget(...target))
  }
  return driver
}

async function createPlatformDriver(
  ctx: Context,
  config: ResolvedConfig,
  options: HostScreenPluginOptions,
  requestStepAside: RequestOrsusStepAside,
  signal: AbortSignal,
): Promise<HostScreenDriver> {
  const platform = options.platform ?? process.platform
  if (platform === 'darwin') {
    const subprocess = ctx.get('subprocess')
    if (subprocess === undefined) {
      throw new HostScreenDriverError(
        'HELPER_CRASHED',
        'macOS host-screen driver requires the subprocess service (`ctx.subprocess`).',
      )
    }
    return await createMacosHostScreenDriver({
      subprocess,
      config,
      clock: options.clock,
      resolveExcludedPids: options.resolveExcludedPids,
      requestStepAside,
      log: (message) => { ctx.logger.debug(message) },
    }, signal)
  }
  if (platform === 'win32') {
    return createWindowsHostScreenDriver(config, {
      clock: options.clock,
      resolveExcludedPids: options.resolveExcludedPids,
      log: (message) => { ctx.logger.warn(message) },
      requestWindowProtection: requestStepAside,
    })
  }
  if (platform === 'linux') {
    return createLinuxHostScreenDriver(config, {
      resolveExcludedPids: options.resolveExcludedPids,
      requestStepAside,
      log: (message) => { ctx.logger.warn(message) },
    })
  }
  throw new HostScreenDriverError(
    'HOST_SCREEN_DRIVER_UNIMPLEMENTED',
    `Unsupported host-screen platform "${platform}".`,
  )
}

/**
 * Build the host-screen Cordis plugin over explicit test or platform dependencies;
 * the module itself is the default plugin selecting the live OS driver.
 * @param options - driver override, clock, platform override, or excluded PID resolver.
 * @returns Cordis plugin object.
 */
export function createHostScreenPlugin(options: HostScreenPluginOptions = {}): HostScreenPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, configInput) => {
      await start(ctx, configInput, options)
    },
  }
}

function unavailableHostScreen(driver: HostScreenDriver, problem: HostScreenProblem): HostScreenService {
  const refuse = (): Promise<never> => Promise.reject(new HostScreenDriverError(problem.code, problem.message))
  const idle = (): (() => void) => () => {}
  return {
    driverCapabilities: driver.capabilities,
    listDisplays: refuse,
    inspectTarget: refuse,
    cropLatestFrame: refuse,
    selfTest: () => Promise.resolve([{ id: 'load', ok: false, code: problem.code, detail: problem.message }]),
    subscribePersonInput: idle,
    subscribeDisplayChanges: idle,
    releaseHeldInputs: refuse,
    checkPermissions: () => Promise.resolve({
      screenRecording: false, accessibility: false, listenEvent: false, sessionLocked: null, problem,
    }),
  }
}

/**
 * Validate configuration, prepare the platform host-screen driver, and register
 * `ctx.hostScreen`, `fullDisplay: true` CUA, and `ScreenDisplayProvider`.
 * @param ctx - Host Cordis context.
 * @param config - plugin configuration.
 * @returns completion after driver preparation and registration.
 */
export async function apply(ctx: Context, config: ConfigInput = {}): Promise<void> {
  await start(ctx, config, {})
}

async function start(ctx: Context, configInput: ConfigInput, options: HostScreenPluginOptions): Promise<void> {
  const resolved = resolveConfig(configInput)
  const controller = new AbortController()
  const preparing = resolveDefaultDriver(ctx, resolved, options, controller.signal)
  ctx.effect(() => async () => {
    controller.abort()
    await preparing.catch(() => {})
  }, 'computer-use-host-screen.preparation')
  const driver = await preparing.catch((error: unknown) => {
    if (options.driver === undefined && (options.platform ?? process.platform) === 'linux'
      && error instanceof HostScreenDriverError && error.code === 'DISPLAY_UNAVAILABLE') {
      ctx.logger.warn(error.message)
      return undefined
    }
    throw error
  })
  if (driver === undefined) return
  if (controller.signal.aborted || !driver.capabilities.fullDisplay) {
    // A platform that cannot capture at all still states why to whoever asks.
    const problem = controller.signal.aborted ? undefined : (await driver.checkPermissions(controller.signal)).problem
    await driver.dispose()
    controller.signal.throwIfAborted()
    ctx.logger.warn(`[host-screen] Full-display capture is unavailable. Skipping host registration.${problem === undefined ? '' : ` ${problem.code}: ${problem.message}`}`)
    if (problem !== undefined) ctx.effect(() => ctx.provide('hostScreen', unavailableHostScreen(driver, problem)), 'computer-use-host-screen.unavailable')
    return
  }
  await mountHostScreenProvider(ctx, resolved, driver, { clock: options.clock })
}
