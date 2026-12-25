/** The `#/settings/credentials` address opens the Models section on its credential list alone. */
import type { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'

const FOOTER = 'settings.models.footer'

/**
 * Observe whether the current address asks for the credential list and a plugin provides one.
 * @param slots - registry holding the section's footer entries.
 * @returns an observable `true` while only the credential list should show.
 */
export function credentialsAddress(slots: Pick<SlotRegistry, 'entries' | 'subscribe'>): {
  getSnapshot(): boolean
  subscribe(listener: () => void): () => void
} {
  return {
    getSnapshot: () => /^#\/settings\/credentials(?:[/?]|$)/i.test(window.location.hash)
      && slots.entries(FOOTER).some(entry => entry.options['id'] === 'credentials'),
    subscribe: (listener) => {
      const stopSlots = slots.subscribe(FOOTER, listener)
      window.addEventListener('hashchange', listener)
      return () => {
        stopSlots()
        window.removeEventListener('hashchange', listener)
      }
    },
  }
}
