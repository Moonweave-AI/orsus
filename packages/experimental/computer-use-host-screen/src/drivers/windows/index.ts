/**
 * Windows host-screen driver placeholder; implemented in CU-4.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/windows
 */

import type { ResolvedConfig } from '../../config.ts'
import { HostScreenDriverError, type HostScreenDriver } from '../../types.ts'

/**
 * Create the Windows host-screen driver. Currently throws `HOST_SCREEN_DRIVER_UNIMPLEMENTED`
 * until the Windows native driver (CU-4) replaces this module.
 * @param _config - validated host-screen configuration.
 * @returns Windows {@link HostScreenDriver} implementation.
 * @throws HostScreenDriverError with code `'HOST_SCREEN_DRIVER_UNIMPLEMENTED'`.
 */
export function createWindowsHostScreenDriver(_config: ResolvedConfig): HostScreenDriver {
  throw new HostScreenDriverError(
    'HOST_SCREEN_DRIVER_UNIMPLEMENTED',
    'Windows host-screen driver is not yet implemented in this build (scheduled for CU-4).',
  )
}
