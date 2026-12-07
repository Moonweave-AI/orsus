/** Expose the active product locale to formatting code in personal panels. */
import { useCallback, useSyncExternalStore } from 'react'
import type { HostObservable } from '@moonweaveai/cantilune-client-ui-slots'

/** Active formatting locale, using the environment default when absent. */
export type FormatLocale = HostObservable<string | undefined>

const defaultLocale: FormatLocale = {
  getSnapshot: () => undefined,
  subscribe: () => () => {},
}

/**
 * Expose a locale service's active language as a scalar.
 * @param locale - product locale runtime.
 * @returns source for localized dates, times, and numbers.
 */
export function formatLocaleSource(locale: {
  getLocale(): { active: string }
  subscribe(listener: () => void): () => void
}): FormatLocale {
  return {
    getSnapshot: () => {
      const { active } = locale.getLocale()
      return active === 'zh' ? 'zh-CN' : active
    },
    subscribe: listener => locale.subscribe(listener),
  }
}

/**
 * Read the active product locale, falling back to the environment when unbound.
 * @param source - optional locale source from the browser registration.
 * @returns BCP 47 locale for the platform formatter.
 */
export function useFormatLocale(source: FormatLocale = defaultLocale): string | undefined {
  const subscribe = useCallback((listener: () => void) => source.subscribe(listener), [source])
  return useSyncExternalStore(subscribe, () => source.getSnapshot())
}
