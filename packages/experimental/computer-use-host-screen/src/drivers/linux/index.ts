/**
 * Linux host-screen driver placeholder; implemented in CU-5.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux
 */

import type { ResolvedConfig } from '../../config.ts'
import { HostScreenDriverError, type HostScreenDriver } from '../../types.ts'

/**
 * Create the Linux host-screen driver. Currently throws `HOST_SCREEN_DRIVER_UNIMPLEMENTED`
 * until the Linux native driver (CU-5) replaces this module.
 * @param _config - validated host-screen configuration.
 * @returns Linux {@link HostScreenDriver} implementation.
 * @throws HostScreenDriverError with code `'HOST_SCREEN_DRIVER_UNIMPLEMENTED'`.
 */
export function createLinuxHostScreenDriver(_config: ResolvedConfig): HostScreenDriver {
  throw new HostScreenDriverError(
    'HOST_SCREEN_DRIVER_UNIMPLEMENTED',
    'Linux host-screen driver is not yet implemented in this build (scheduled for CU-5).',
  )
}
