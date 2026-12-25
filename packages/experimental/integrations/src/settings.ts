/**
 * The values of the Plugins settings page. They are written through `ctx.settings` when the profile offers it, so the
 * configuration has one home; a Host without it keeps the changed values in the package's own storage domain.
 * @module @moonweaveai/orsus-experimental-integrations/settings
 */

import { MAX_POLL_SECONDS, MIN_POLL_SECONDS, RECEIPT_DAYS_RANGE, type Config } from './config.ts'
import { IntegrationError } from './errors.ts'
import type { IntegrationSettings } from './views.ts'

/** Reads and writes {@link IntegrationSettings}. */
export interface SettingsAccess {
  /** @returns the values that apply now. */
  read(): IntegrationSettings
  /**
   * Store changed values.
   * @param change - validated fields.
   * @returns resolution once they apply.
   */
  write(change: Partial<IntegrationSettings>): Promise<void>
}

/** The part of `ctx.settings` that stores a change of one profile entry. */
export interface ProfileWriter {
  update(entry: string, patch: object): Promise<void>
}

/** Changed values kept in the storage domain while no profile writer exists. */
export interface OverrideStore {
  get(): Partial<IntegrationSettings>
  set(value: Partial<IntegrationSettings>): Promise<void>
}

/**
 * Validate a change a member submits.
 * @param change - fields to change; unknown fields are dropped.
 * @returns the known fields.
 * @throws IntegrationError `INTEGRATION_INVALID_INPUT` for a value out of range.
 */
export function settingsChange(change: Partial<IntegrationSettings>): Partial<IntegrationSettings> {
  const whole = (value: number, min: number, max: number, name: string): number => {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new IntegrationError(`${name} must be a whole number from ${min} to ${max}`, 'INTEGRATION_INVALID_INPUT')
    }
    return value
  }
  return {
    ...change.freeOnly === undefined ? {} : { freeOnly:  change.freeOnly },
    ...change.pollSeconds === undefined ? {} : { pollSeconds: whole(change.pollSeconds, MIN_POLL_SECONDS, MAX_POLL_SECONDS, 'The interval in seconds') },
    ...change.receiptDays === undefined ? {} : { receiptDays: whole(change.receiptDays, RECEIPT_DAYS_RANGE.min, RECEIPT_DAYS_RANGE.max, 'The number of days') },
  }
}

/**
 * Bind the settings to their store.
 * @param config - live plugin configuration; gives the defaults.
 * @param profile - profile writer and entry id, when both exist.
 * @param overrides - fallback storage.
 * @returns the access object.
 */
export function createSettings(
  config: Pick<Config, 'freeOnly' | 'pollSeconds' | 'receiptDays'>,
  profile: () => { readonly writer: ProfileWriter; readonly entry: string } | undefined,
  overrides: OverrideStore,
): SettingsAccess {
  return {
    read() {
      const current = { freeOnly: config.freeOnly.get(), pollSeconds: config.pollSeconds.get(), receiptDays: config.receiptDays.get() }
      return profile() === undefined ? { ...current, ...overrides.get() } : current
    },
    async write(change) {
      const target = profile()
      if (target === undefined) await overrides.set({ ...overrides.get(), ...change })
      else await target.writer.update(target.entry, change)
    },
  }
}
