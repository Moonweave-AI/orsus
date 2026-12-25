/** The sentence each plugin load refusal reads as: what happened and what to do about it. */

import type { ManagementErrorCode } from '@moonweaveai/orsus-client-ui-plugin-manager/client'
import type { CustomizeKey, CustomizeT } from './locales.ts'

const KEYS = {
  'management-required': 'pluginError.management-required',
  'unaddressable': 'pluginError.unaddressable',
  'unknown-plugin': 'pluginError.unknown-plugin',
  'invalid-spec': 'pluginError.invalid-spec',
  'already-installed': 'pluginError.already-installed',
  'ambiguous-install': 'pluginError.ambiguous-install',
  'not-bundle': 'pluginError.not-bundle',
  'not-removable': 'pluginError.not-removable',
  'stop-profile': 'pluginError.stop-profile',
  'bundle-in-use': 'pluginError.bundle-in-use',
  'stale-approval': 'pluginError.stale-approval',
  'incompatible-version': 'pluginError.incompatible-version',
  'invalid-signature': 'pluginError.invalid-signature',
  'content-mismatch': 'pluginError.content-mismatch',
  'operation-error': 'pluginError.operation-error',
} satisfies Record<ManagementErrorCode, CustomizeKey>

/**
 * Explain a plugin's load refusal.
 * @param code - refusal code the Host recorded on the plugin; a newer Host may send one this page does not know.
 * @param t - translator of the `customize` namespace.
 * @returns what happened and what to do.
 */
export function pluginErrorText(code: string, t: CustomizeT): string {
  const known: Readonly<Record<string, CustomizeKey>> = KEYS
  return t((Object.hasOwn(known, code) ? known[code] : undefined) ?? 'pluginError.unknown')
}
