/** Options of the computer size and source selects, shared by the Settings page and the give-computer form. */

import type { SelectOption } from '@moonweaveai/orsus-client-ui-primitives'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'

/**
 * Size presets of a new agent computer.
 * @param t - translator of the environment view dictionary.
 * @returns the options of a size select.
 */
export function deskSizeOptions(t: EnvironmentTranslate): readonly SelectOption[] {
  return [
    { id: 'small', label: t('lifecycle.size.small') },
    { id: 'medium', label: t('lifecycle.size.medium') },
    { id: 'large', label: t('lifecycle.size.large') },
  ]
}

/**
 * Places a new agent computer can run.
 * @param t - translator of the environment view dictionary.
 * @returns the options of a source select.
 */
export function deskSourceOptions(t: EnvironmentTranslate): readonly SelectOption[] {
  return [
    { id: 'local-docker', label: t('lifecycle.source.localDocker') },
    { id: 'remote-ssh', label: t('lifecycle.source.remoteSsh') },
    { id: 'cloud', label: t('lifecycle.source.cloud') },
  ]
}
